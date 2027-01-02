//! The network side of the app, on its own thread: the Convex connection, the
//! signed-in session, every live query, and the loopback Studio MCP bridge for
//! embedded Claude Code. The window never waits on it. Results arrive as events
//! that `poll` folds into state.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use convex::{ConvexClient, FunctionResult, Value};
use futures::StreamExt;
use serde_json::Value as Json;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::auth::{self, Session};
use crate::config;
use crate::studio_bridge::{self, BridgeInfo, DraftPatch, Snapshot};

#[derive(Clone, PartialEq, Debug)]
pub enum AuthState {
    /// Reading the stored session.
    Loading,
    SignedOut,
    /// The browser is open on the sign-in page.
    WaitingForBrowser,
    SignedIn { email: Option<String> },
}

#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub struct QuerySpec {
    pub name: &'static str,
    /// The arguments as JSON text, so the spec can be a map key.
    pub args: String,
}

impl QuerySpec {
    pub fn new(name: &'static str, args: Json) -> QuerySpec {
        QuerySpec { name, args: args.to_string() }
    }

    pub fn key(&self) -> String {
        format!("{}|{}", self.name, self.args)
    }
}

/// By draft: the `base` its last save started from, the one it left behind, and when.
type Saves = tokio::sync::Mutex<HashMap<String, (Json, Json, std::time::Instant)>>;
/// How long a save may still have been written before the one before it was answered.
const OVERLAP: Duration = Duration::from_secs(20);

/// Saves one at a time. One that was written before the previous was answered still names the old `base`, so it gets the new one.
async fn save_draft(client: &mut ConvexClient, draft: &mut Json, saves: &Saves) -> anyhow::Result<FunctionResult> {
    let mut last = saves.lock().await;
    let id = draft["draftId"].as_str().map(str::to_string);
    let named = draft.get("base").cloned();
    if let (Some(id), Some(base)) = (&id, &named) {
        if let Some((_, left, _)) = last.get(id).filter(|(from, _, at)| from == base && at.elapsed() < OVERLAP) {
            draft["base"] = left.clone();
        }
    }
    let result = client.mutation("drafts:save", args_of(&draft.to_string())).await;
    if let (Ok(FunctionResult::Value(_)), Some(id), Some(base)) = (&result, id, named) {
        last.insert(id, (base, crate::studio::base_of(draft), std::time::Instant::now()));
    }
    result
}

pub enum Cmd {
    SignIn,
    SignOut,
    /// The full set of queries the window wants live. Anything else is dropped.
    Subscribe(Vec<QuerySpec>),
    Mutation { name: &'static str, args: Json },
    /// Calls a Convex action (e.g. updating YouTube video visibility).
    Action { name: &'static str, args: Json, success: Option<String> },
    /// Saves the draft and reports back its ID so Studio stays attached to it.
    SaveDraft { draft: Json, quiet: bool },
    /// Saves the draft, then publishes it (all remaining targets or only `account_ids`).
    PublishDraft { draft: Json, account_ids: Option<Vec<String>> },
    /// Saves the draft, then schedules it for `at` (Unix ms).
    ScheduleDraft { draft: Json, at: f64 },
    /// Starts connecting a platform account; the browser does the rest.
    Connect { platform: String, another: bool, pages: bool, dma: bool, account_id: Option<String> },
    /// Sends a file to storage and registers it, so a draft can hold it.
    Upload { key: u64, path: PathBuf, mime: String, name: String },
    /// Sends a JPEG cover image to storage and registers it.
    UploadCover { key: u64, path: PathBuf, mime: String, name: String },
    /// Fetches a saved attachment to a local file.
    Download { key: u64, url: String, to: PathBuf },
    /// Asks whether a newer build of the app exists.
    CheckUpdate,
    /// Downloads that build and puts it in place of this one.
    InstallUpdate(crate::update::Latest),
}

pub enum Event {
    Auth(AuthState),
    OpenUrl(String),
    Data { key: String, value: Json },
    /// Something the person should read, already worded for them.
    Notice(String),
    /// The server's record of an uploaded file, or why it didn't arrive.
    Uploaded { key: u64, result: Result<Json, String> },
    /// The server's record of an uploaded video cover, or why it didn't arrive.
    CoverUploaded { key: u64, result: Result<Json, String> },
    Downloaded { key: u64, result: Result<PathBuf, String> },
    UpdateAvailable(crate::update::Latest),
    /// The new build is installed and how to start it, or why it couldn't be.
    UpdateInstalled(Result<crate::update::Relaunch, String>),
    /// A draft save completed and returned its Convex ID.
    /// The draft's ID and what was sent for it.
    DraftSaved(String, Json),
    /// The loopback Studio MCP server is listening and ready for Claude Code.
    BridgeReady(BridgeInfo),
    /// Claude Code created or updated a draft via the Studio MCP bridge.
    StudioApplyDraft(DraftPatch),
    /// Claude Code switched Studio to another saved draft.
    StudioOpenDraft(String),
    /// Claude Code uploaded a local file and wants it attached to the open draft.
    StudioAttachUploaded { path: PathBuf, record: Json, as_cover: bool },
}

enum Internal {
    SignedIn(anyhow::Result<Session>),
}

#[derive(Clone)]
pub(crate) struct Out {
    events: Arc<Mutex<Vec<Event>>>,
    wake: rune::Waker,
}

impl Out {
    pub(crate) fn push(&self, event: Event) {
        self.events.lock().unwrap().push(event);
        (self.wake)();
    }
}

pub struct Backend {
    cmds: mpsc::UnboundedSender<Cmd>,
    events: Arc<Mutex<Vec<Event>>>,
    snapshot: Arc<Mutex<Snapshot>>,
}

impl Backend {
    pub fn start(wake: rune::Waker) -> Backend {
        let (cmds, receiver) = mpsc::unbounded_channel();
        let events = Arc::new(Mutex::new(Vec::new()));
        let snapshot = Arc::new(Mutex::new(Snapshot::default()));
        let out = Out { events: events.clone(), wake };
        let snap_bg = snapshot.clone();
        std::thread::Builder::new()
            .name("backend".into())
            .spawn(move || {
                let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("tokio runtime");
                runtime.block_on(run(receiver, out, snap_bg));
            })
            .expect("backend thread");
        Backend { cmds, events, snapshot }
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.cmds.send(cmd);
    }

    pub fn drain(&self) -> Vec<Event> {
        std::mem::take(&mut *self.events.lock().unwrap())
    }

    pub fn set_snapshot(&self, next: Snapshot) {
        *self.snapshot.lock().unwrap() = next;
    }
}

pub(crate) fn args_of(json: &str) -> BTreeMap<String, Value> {
    let Ok(Json::Object(map)) = serde_json::from_str::<Json>(json) else { return BTreeMap::new() };
    map.into_iter().filter_map(|(key, value)| Value::try_from(value).ok().map(|value| (key, value))).collect()
}

/// Convex prefixes thrown errors with where they came from. People only need the sentence.
fn readable(message: &str) -> String {
    let line = message.lines().find(|line| line.contains("Uncaught Error: ")).or_else(|| message.lines().next()).unwrap_or("");
    let text = line.rsplit("Uncaught Error: ").next().unwrap_or(line).trim();
    if text.is_empty() { "Something went wrong. Try again.".to_string() } else { text.to_string() }
}

pub(crate) fn failure(result: &FunctionResult) -> Option<String> {
    match result {
        FunctionResult::Value(_) => None,
        FunctionResult::ErrorMessage(message) => Some(readable(message)),
        FunctionResult::ConvexError(error) => Some(readable(&error.message)),
    }
}

async fn connect(out: &Out) -> ConvexClient {
    let mut told = false;
    loop {
        match ConvexClient::new(&config::convex_url()).await {
            Ok(client) => return client,
            Err(_) => {
                if !told {
                    out.push(Event::Notice("Can't reach BuddySocials. Check your connection.".into()));
                    told = true;
                }
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
        }
    }
}

async fn run(mut cmds: mpsc::UnboundedReceiver<Cmd>, out: Out, snapshot: Arc<Mutex<Snapshot>>) {
    // Before anything else, so an app too old to connect can still update itself.
    check_update(out.clone());
    let mut client = connect(&out).await;
    // Start the local loopback MCP bridge for embedded Claude Code.
    let _bridge = studio_bridge::start(client.clone(), snapshot, out.clone()).await;

    let (internal_tx, mut internal) = mpsc::unbounded_channel::<Internal>();
    let mut subscriptions: HashMap<QuerySpec, JoinHandle<()>> = HashMap::new();
    let mut sign_in: Option<JoinHandle<()>> = None;

    let mut session = auth::load();
    if let Some(current) = session.clone() {
        if current.seconds_left() < 60 {
            session = renew(&current).await;
        }
    }
    apply(&mut client, &session, &out).await;
    let saves: Arc<Saves> = Arc::default();

    loop {
        // Renew a minute before the token runs out; retry soon when the last attempt found no network.
        let renew_in = match &session {
            Some(current) => Duration::from_secs((current.seconds_left() - 60).clamp(20, 86_400) as u64),
            None => Duration::from_secs(86_400),
        };
        tokio::select! {
            cmd = cmds.recv() => {
                let Some(cmd) = cmd else { return };
                match cmd {
                    Cmd::SignIn => {
                        if let Some(task) = sign_in.take() { task.abort(); }
                        match auth::begin().await {
                            Ok(pending) => {
                                out.push(Event::OpenUrl(pending.url.clone()));
                                out.push(Event::Auth(AuthState::WaitingForBrowser));
                                let done = internal_tx.clone();
                                sign_in = Some(tokio::spawn(async move {
                                    let _ = done.send(Internal::SignedIn(auth::finish(pending).await));
                                }));
                            }
                            Err(error) => out.push(Event::Notice(error.to_string())),
                        }
                    }
                    Cmd::SignOut => {
                        if let Some(task) = sign_in.take() { task.abort(); }
                        auth::clear();
                        session = None;
                        apply(&mut client, &session, &out).await;
                    }
                    Cmd::Subscribe(wanted) => {
                        subscriptions.retain(|spec, task| {
                            let keep = wanted.contains(spec);
                            if !keep { task.abort(); }
                            keep
                        });
                        for spec in wanted {
                            if subscriptions.contains_key(&spec) { continue; }
                            subscriptions.insert(spec.clone(), tokio::spawn(watch(client.clone(), spec, out.clone())));
                        }
                    }
                    Cmd::Mutation { name, args } => {
                        let mut client = client.clone();
                        let out = out.clone();
                        tokio::spawn(async move {
                            match client.mutation(name, args_of(&args.to_string())).await {
                                Ok(result) => if let Some(message) = failure(&result) { out.push(Event::Notice(message)) },
                                Err(_) => out.push(Event::Notice("That didn't go through. Try again.".into())),
                            }
                        });
                    }
                    Cmd::Action { name, args, success } => {
                        let mut client = client.clone();
                        let out = out.clone();
                        tokio::spawn(async move {
                            match client.action(name, args_of(&args.to_string())).await {
                                Ok(result) => {
                                    if let Some(message) = failure(&result) {
                                        out.push(Event::Notice(message));
                                    } else if let Some(ok) = success {
                                        out.push(Event::Notice(ok));
                                    }
                                }
                                Err(_) => out.push(Event::Notice("That didn't go through. Try again.".into())),
                            }
                        });
                    }
                    Cmd::SaveDraft { mut draft, quiet } => {
                        let saves = saves.clone();
                        let mut client = client.clone();
                        let out = out.clone();
                        tokio::spawn(async move {
                            match save_draft(&mut client, &mut draft, &saves).await {
                                Ok(FunctionResult::Value(Value::String(id))) => {
                                    out.push(Event::DraftSaved(id, draft));
                                    if !quiet {
                                        out.push(Event::Notice("Draft saved.".into()));
                                    }
                                }
                                Ok(result) => out.push(Event::Notice(failure(&result).unwrap_or_else(|| "The draft could not be saved.".into()))),
                                Err(_) => out.push(Event::Notice("The draft could not be saved.".into())),
                            }
                        });
                    }
                    Cmd::PublishDraft { mut draft, account_ids } => {
                        let saves = saves.clone();
                        let mut client = client.clone();
                        let out = out.clone();
                        tokio::spawn(async move {
                            let saved = save_draft(&mut client, &mut draft, &saves).await;
                            let draft_id = match saved {
                                Ok(FunctionResult::Value(Value::String(id))) => id,
                                Ok(result) => return out.push(Event::Notice(failure(&result).unwrap_or_else(|| "The draft could not be saved.".into()))),
                                Err(_) => return out.push(Event::Notice("The draft could not be saved.".into())),
                            };
                            out.push(Event::DraftSaved(draft_id.clone(), draft));
                            let mut args = serde_json::json!({ "draftId": draft_id });
                            if let Some(ids) = account_ids {
                                args["accountIds"] = serde_json::json!(ids);
                            }
                            match client.mutation("drafts:publish", args_of(&args.to_string())).await {
                                Ok(result) => if let Some(message) = failure(&result) { out.push(Event::Notice(message)) },
                                Err(_) => out.push(Event::Notice("That didn't go through. Try again.".into())),
                            }
                        });
                    }
                    Cmd::ScheduleDraft { mut draft, at } => {
                        let saves = saves.clone();
                        let mut client = client.clone();
                        let out = out.clone();
                        tokio::spawn(async move {
                            let saved = save_draft(&mut client, &mut draft, &saves).await;
                            let draft_id = match saved {
                                Ok(FunctionResult::Value(Value::String(id))) => id,
                                Ok(result) => return out.push(Event::Notice(failure(&result).unwrap_or_else(|| "The draft could not be saved.".into()))),
                                Err(_) => return out.push(Event::Notice("The draft could not be saved.".into())),
                            };
                            out.push(Event::DraftSaved(draft_id.clone(), draft));
                            let args = serde_json::json!({ "draftId": draft_id, "at": at });
                            match client.mutation("drafts:schedule", args_of(&args.to_string())).await {
                                Ok(result) => {
                                    if let Some(message) = failure(&result) {
                                        out.push(Event::Notice(message));
                                    }
                                }
                                Err(_) => out.push(Event::Notice("Could not schedule this draft. Try again.".into())),
                            }
                        });
                    }
                    Cmd::Upload { key, path, mime, name } => {
                        let mut client = client.clone();
                        let out = out.clone();
                        tokio::spawn(async move {
                            let result = upload(&mut client, &path, &mime, &name).await;
                            out.push(Event::Uploaded { key, result });
                        });
                    }
                    Cmd::UploadCover { key, path, mime, name } => {
                        let mut client = client.clone();
                        let out = out.clone();
                        tokio::spawn(async move {
                            let result = upload(&mut client, &path, &mime, &name).await;
                            out.push(Event::CoverUploaded { key, result });
                        });
                    }
                    Cmd::Download { key, url, to } => {
                        let out = out.clone();
                        tokio::spawn(async move {
                            let result = download(&url, &to).await.map(|()| to).map_err(|_| "This attachment could not be loaded.".to_string());
                            out.push(Event::Downloaded { key, result });
                        });
                    }
                    Cmd::CheckUpdate => check_update(out.clone()),
                    Cmd::InstallUpdate(latest) => {
                        let out = out.clone();
                        tokio::spawn(async move {
                            let result = crate::update::install(&latest).await.map_err(|error| error.to_string());
                            out.push(Event::UpdateInstalled(result));
                        });
                    }
                    Cmd::Connect { platform, another, pages, dma, account_id } => {
                        let mut client = client.clone();
                        let out = out.clone();
                        tokio::spawn(async move {
                            let mut args = serde_json::json!({ "platform": platform, "another": another, "client": "desktop", "pages": pages });
                            if dma {
                                args["dma"] = serde_json::json!(true);
                            }
                            if let Some(id) = account_id {
                                args["accountId"] = serde_json::json!(id);
                            }
                            match client.action("connect:begin", args_of(&args.to_string())).await {
                                Ok(FunctionResult::Value(Value::String(url))) => out.push(Event::OpenUrl(url)),
                                Ok(result) => out.push(Event::Notice(failure(&result).unwrap_or_else(|| "Could not start sign-in.".into()))),
                                Err(_) => out.push(Event::Notice("Could not start sign-in.".into())),
                            }
                        });
                    }
                }
            }
            message = internal.recv() => {
                let Some(Internal::SignedIn(result)) = message else { continue };
                sign_in = None;
                match result {
                    Ok(next) => {
                        if auth::save(&next).is_err() {
                            out.push(Event::Notice("Signed in, but the session could not be saved to the keychain.".into()));
                        }
                        session = Some(next);
                    }
                    Err(error) => out.push(Event::Notice(error.to_string())),
                }
                apply(&mut client, &session, &out).await;
            }
            _ = tokio::time::sleep(renew_in), if session.is_some() => {
                let current = session.clone().expect("guarded by the select condition");
                let next = renew(&current).await;
                let changed = next.as_ref().map(|s| &s.id_token) != Some(&current.id_token);
                session = next;
                if changed { apply(&mut client, &session, &out).await; }
            }
        }
    }
}

/// Looks for a newer build in the background. No news means this one is current, or the check couldn't run.
fn check_update(out: Out) {
    tokio::spawn(async move {
        if let Ok(Some(latest)) = crate::update::check().await {
            out.push(Event::UpdateAvailable(latest));
        }
    });
}

/// Cloudflare refuses request bodies over 100 MB, so anything larger goes up in parts of one size. Same as shared/files.ts.
const SINGLE_UPLOAD_BYTES: u64 = 95_000_000;
const PART_BYTES: u64 = 32 * 1024 * 1024;

async fn answer(request: reqwest::RequestBuilder) -> anyhow::Result<Json> {
    Ok(request.send().await?.error_for_status()?.json().await?)
}

async fn send_parts(mut file: tokio::fs::File, target: &str, mime: &str, length: u64) -> anyhow::Result<Json> {
    use tokio::io::AsyncReadExt;
    let client = reqwest::Client::new();
    let started = answer(client.post(format!("{target}&step=start")).header(reqwest::header::CONTENT_TYPE, mime).body("")).await?;
    let id = started["uploadId"].as_str().ok_or_else(|| anyhow::anyhow!("no upload ID"))?;
    let mut parts = Vec::new();
    for part in 1..=length.div_ceil(PART_BYTES) {
        let mut bytes = Vec::with_capacity(PART_BYTES as usize);
        (&mut file).take(PART_BYTES).read_to_end(&mut bytes).await?;
        parts.push(answer(client.put(target).query(&[("uploadId", id), ("part", &part.to_string())]).body(bytes)).await?);
    }
    let finish = client.post(target).query(&[("uploadId", id), ("step", "finish")]);
    answer(finish.header(reqwest::header::CONTENT_TYPE, "application/json").body(serde_json::json!({ "parts": parts }).to_string())).await
}

/// Uploads a file in three steps: ask where, send the bytes, tell the server it arrived.
pub async fn upload(client: &mut ConvexClient, path: &Path, mime: &str, name: &str) -> Result<Json, String> {
    let failed = || "The upload didn't go through. Try again.".to_string();
    let target = match client.mutation("drafts:generateUploadUrl", BTreeMap::new()).await {
        Ok(FunctionResult::Value(Value::String(url))) => url,
        Ok(result) => return Err(failure(&result).unwrap_or_else(failed)),
        Err(_) => return Err(failed()),
    };
    let file = tokio::fs::File::open(path).await.map_err(|_| "That file could not be read.".to_string())?;
    let length = file.metadata().await.map_err(|_| failed())?.len();
    let stored = if length > SINGLE_UPLOAD_BYTES {
        send_parts(file, &target, mime, length).await
    } else {
        // Streamed from disk, so a large video never sits in memory whole.
        let request = reqwest::Client::new().post(target).header(reqwest::header::CONTENT_LENGTH, length);
        answer(request.header(reqwest::header::CONTENT_TYPE, mime).body(reqwest::Body::from(file))).await
    }
    .map_err(|_| failed())?;
    let Some(storage_id) = stored["storageId"].as_str() else { return Err(failed()) };
    let args = serde_json::json!({ "storageId": storage_id, "filename": name });
    match client.mutation("media:attach", args_of(&args.to_string())).await {
        Ok(FunctionResult::Value(value)) => Ok(Json::from(value)),
        Ok(result) => Err(failure(&result).unwrap_or_else(failed)),
        Err(_) => Err(failed()),
    }
}

async fn download(url: &str, to: &Path) -> anyhow::Result<()> {
    use tokio::io::AsyncWriteExt;
    let mut response = reqwest::get(url).await?.error_for_status()?;
    let mut file = tokio::fs::File::create(to).await?;
    while let Some(chunk) = response.chunk().await? {
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    Ok(())
}

/// A fresh session, the same one when the network is down, or none when the sign-in is no longer valid.
async fn renew(current: &Session) -> Option<Session> {
    match auth::refresh(current).await {
        Ok(next) => {
            let _ = auth::save(&next);
            Some(next)
        }
        Err(error) if error.downcast_ref::<auth::Rejected>().is_some() => {
            auth::clear();
            None
        }
        Err(_) => Some(current.clone()),
    }
}

async fn apply(client: &mut ConvexClient, session: &Option<Session>, out: &Out) {
    client.set_auth(session.as_ref().map(|s| s.id_token.clone())).await;
    out.push(Event::Auth(match session {
        Some(session) => AuthState::SignedIn { email: session.email.clone() },
        None => AuthState::SignedOut,
    }));
}

async fn watch(mut client: ConvexClient, spec: QuerySpec, out: Out) {
    let key = spec.key();
    let Ok(mut subscription) = client.subscribe(spec.name, args_of(&spec.args)).await else { return };
    while let Some(result) = subscription.next().await {
        // A failed query keeps the last good result on screen; the next push replaces it.
        if let FunctionResult::Value(value) = result {
            out.push(Event::Data { key: key.clone(), value: Json::from(value) });
        }
    }
}
