//! Posts, Inbox, Goals and Accounts.

use rune::{El, col, el, row, text, text_input};
use serde_json::{Value as Json, json};

use crate::backend::{AuthState, Cmd};
use crate::{App, DraftEdit, Tab, fmt, home, ideas, media, preview, theme, ui};

pub(crate) fn open(url: String) -> impl Fn(&mut App, &mut rune::Tx) {
    move |s, tx| {
        if !url.is_empty() && tx.open_url(&url).is_err() {
            s.notice = Some("Could not open your browser.".into());
        }
    }
}

fn platform_chips(prefix: &str, current: &str, set: fn(&mut App, String)) -> El {
    let mut chips = row().gap(8.0).flex_wrap();
    for platform in std::iter::once("all").chain(theme::PLATFORMS) {
        let value = platform.to_string();
        chips = chips.child(
            ui::chip(format!("{prefix}-{platform}"), theme::platform_label(platform), current == platform).on_press(move |s: &mut App| set(s, value.clone())),
        );
    }
    chips
}

fn view_switch(s: &App) -> El {
    let switch = row()
        .gap(8.0)
        .child(ui::chip("posts-published", "Published", !s.show_drafts && !s.show_ideas).on_press(|s: &mut App| {
            s.show_drafts = false;
            s.show_ideas = false;
        }))
        .child(ui::chip("posts-drafts", "Drafts", s.show_drafts && !s.show_ideas).on_press(|s: &mut App| {
            s.show_drafts = true;
            s.show_ideas = false;
        }))
;
    if !ideas::available(s) {
        return switch;
    }
    switch.child(ui::chip("posts-ideas", "Ideas", s.show_ideas).on_press(|s: &mut App| s.show_ideas = true))
}

pub fn draft_json(edit: &DraftEdit) -> Json {
    edit.to_save_json()
}

fn drafts(s: &App) -> El {
    let bar = row()
        .gap(8.0)
        .center_y()
        .child(view_switch(s))
        .child(col().grow(1.0))
        .child(ui::button("new-draft", "New in Studio", ui::Kind::Primary).on_press(|s: &mut App| {
            crate::studio::new_draft(s);
            s.tab = Tab::Studio;
        }));
    // Files dropped anywhere on Drafts open straight in Studio with the attachment ready.
    let mut content = col()
        .pb(32.0)
        .on_drop_files(|s: &mut App, files, _| {
            media::add(s, files);
            if let Some(draft) = &mut s.draft {
                draft.drop_over = false;
            }
            s.tab = Tab::Studio;
        })
        .accepts_extensions(&media::EXTENSIONS);
    let Some(drafts) = s.query("drafts:list", json!({})).and_then(Json::as_array) else { return ui::page("drafts", Some(bar), content) };
    let drafts: Vec<&Json> = drafts.iter().filter(|draft| !preview::is_out(draft)).collect();
    if drafts.is_empty() {
        content = content.child(
            col()
                .px(24.0)
                .gap(12.0)
                .items_start()
                .child(ui::empty("No drafts yet."))
                .child(ui::button("empty-open-studio", "Open Studio", ui::Kind::Primary).on_press(|s: &mut App| {
                    crate::studio::new_draft(s);
                    s.tab = Tab::Studio;
                })),
        );
    }
    ui::page("drafts", Some(bar), content.child(preview::gallery(s, &drafts)).child(cleanup(s)))
}

/// Unused uploads: when they are deleted, how much is waiting, and a button to delete them now.
fn cleanup(s: &App) -> El {
    let Some(state) = s.query("media:cleanup", json!({})).filter(|state| state.is_object()) else { return el() };
    let after = state["afterDays"].as_f64();
    let mut choices = row().gap(8.0).flex_wrap();
    for days in state["options"].as_array().into_iter().flatten().filter_map(Json::as_f64) {
        let label = if days == 1.0 { "1 day".to_string() } else { format!("{days} days") };
        choices = choices.child(ui::chip(format!("cleanup-after-{days}"), &label, after == Some(days)).on_press(move |s: &mut App| s.mutate("media:setCleanup", json!({ "afterDays": days }))));
    }
    choices = choices.child(ui::chip("cleanup-after-never", "By hand", after.is_none()).on_press(|s: &mut App| s.mutate("media:setCleanup", json!({ "afterDays": null }))));
    let files = state["files"].as_f64().unwrap_or(0.0);
    let waiting = if files == 0.0 {
        "No unused files.".to_string()
    } else {
        format!("{files}{} unused file{}, {}.", if state["more"] == true { "+" } else { "" }, if files == 1.0 { "" } else { "s" }, fmt::bytes(state["bytes"].as_f64().unwrap_or(0.0)))
    };
    let mut line = row().gap(16.0).center_y().child(text(waiting).key("cleanup-waiting").font(theme::mono(13.0)).color(theme::DIM));
    if files > 0.0 {
        line = line.child(ui::button("cleanup-now", "Delete now", ui::Kind::Outline).on_press(|s: &mut App| s.mutate("media:cleanupNow", json!({}))));
    }
    col()
        .key("cleanup")
        .px(24.0)
        .pt(40.0)
        .gap(12.0)
        .child(text("DELETE UNUSED IMAGES AND VIDEOS AFTER").font(theme::label(10.0)).color(theme::DIM))
        .child(choices)
        .child(line)
}

pub fn posts(s: &App) -> El {
    if s.show_ideas {
        return ideas::view(s, view_switch(s));
    }
    if s.show_drafts {
        return drafts(s);
    }
    let bar = row().gap(24.0).flex_wrap().child(view_switch(s)).child(platform_chips("posts-filter", &s.posts_filter, |s, value| s.posts_filter = value));
    let Some(page) = s.query("dashboard:posts", s.posts_args()) else { return ui::page("posts", Some(bar), el()) };
    let posts = page["page"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let mut list = col().px(24.0).pb(32.0);
    if posts.is_empty() {
        list = list.child(ui::empty("No posts yet."));
    }
    for post in posts {
        let platform = post["platform"].as_str().unwrap_or("");
        let title = post["title"].as_str().or(post["text"].as_str()).unwrap_or("Untitled").lines().next().unwrap_or("").to_string();
        let meta = format!("{} · {}", theme::platform_label(platform), fmt::relative_time(post["publishedAt"].as_f64().unwrap_or(0.0), s.now));
        let mut stats = row().gap(24.0);
        for (label, field) in [("Views", "views"), ("Likes", "likes"), ("Comments", "comments"), ("Shares", "shares")] {
            let value = post[field].as_f64().map(fmt::compact).unwrap_or_else(|| "–".into());
            stats = stats.child(
                col().w(72.0).gap(2.0).items_end().child(text(value).font(theme::mono(14.0)).color(theme::FG)).child(text(label.to_uppercase()).font(theme::label(9.0)).color(theme::FAINT)),
            );
        }
        list = list.child(
            row()
                .key(format!("post-{}", post["_id"].as_str().unwrap_or("")))
                .py(14.0)
                .gap(16.0)
                .center_y()
                .border_sides([0.0, 0.0, 1.0, 0.0], theme::line())
                .cursor(rune::Cursor::Pointer)
                .hover(theme::FG.alpha(0.06))
                .on_press_tx(open(post["permalink"].as_str().unwrap_or("").to_string()))
                .child(el().size(10.0, 10.0).fill(theme::platform_color(platform)))
                .child(
                    col()
                        .grow(1.0)
                        .min_w(0.0)
                        .gap(4.0)
                        .child(text(title).font(theme::mono(14.0)).color(theme::FG).truncate())
                        .child(text(meta.to_uppercase()).font(theme::label(10.0)).color(theme::DIM)),
                )
                .children(hidden_video(s, post).map(|(account, video)| {
                    ui::button(format!("yt-public-{video}"), "Make public", ui::Kind::Outline).on_press(move |s: &mut App| {
                        s.send(Cmd::Action {
                            name: "publish:updateYouTubePost",
                            args: json!({ "accountId": account, "videoId": video, "visibility": "public" }),
                            success: Some("YouTube video is now public.".into()),
                        });
                    })
                }))
                .child(stats),
        );
    }
    ui::page("posts", Some(bar), list)
}

/// The account and video of a post that went to YouTube from here and isn't public yet.
fn hidden_video(s: &App, post: &Json) -> Option<(String, String)> {
    if post["platform"] != "youtube" {
        return None;
    }
    let link = post["permalink"].as_str()?;
    s.query("drafts:list", json!({}))?
        .as_array()?
        .iter()
        .flat_map(|draft| draft["targets"].as_array().into_iter().flatten().filter(|target| preview::is_hidden_video(target, draft["youtubeVisibility"].as_str().unwrap_or("unlisted"))))
        .filter(|target| target["accountId"] == post["accountId"])
        .filter_map(|target| target["platformPostId"].as_str())
        .find(|video| link.contains(video))
        .map(|video| (post["accountId"].as_str().unwrap_or("").to_string(), video.to_string()))
}

fn inbox_limitation(s: &App) -> Option<String> {
    let filter = s.inbox_filter.as_str();
    if filter == "tiktok" {
        return Some("TikTok doesn't share comments with other apps.".into());
    }
    let direct: Vec<&Json> = s
        .accounts()
        .iter()
        .filter(|account| account["source"] == "direct" && (filter == "all" || account["platform"].as_str() == Some(filter)))
        .collect();
    if direct.is_empty() {
        return None;
    }
    let blocked = direct
        .iter()
        .filter(|account| {
            account["platform"].as_str() == Some("tiktok")
                || account["limited"]
                    .as_array()
                    .is_some_and(|items| items.iter().any(|item| item.as_str() == Some("comments")))
        })
        .count();
    if blocked == 0 || blocked < direct.len() {
        return None;
    }
    if filter == "all" {
        return Some("Your connected accounts aren't sharing comments right now.".into());
    }
    if filter == "linkedin" && direct.iter().all(|account| account["kind"].as_str() == Some("profile")) {
        return Some("LinkedIn doesn't share comments for personal profiles.".into());
    }
    Some(format!("{} isn't sharing comments for this account right now.", theme::platform_label(filter)))
}

pub fn inbox(s: &App) -> El {
    let state_chips = row()
        .gap(8.0)
        .child(ui::chip("inbox-open", "Open", s.inbox_open_only).on_press(|s: &mut App| s.inbox_open_only = true))
        .child(ui::chip("inbox-everything", "All", !s.inbox_open_only).on_press(|s: &mut App| s.inbox_open_only = false));
    let bar = row()
        .gap(24.0)
        .flex_wrap()
        .child(state_chips)
        .child(platform_chips("inbox-filter", &s.inbox_filter, |s, value| s.inbox_filter = value));
    let Some(page) = s.query("comments:list", s.inbox_args()) else { return ui::page("inbox", Some(bar), el()) };
    let comments = page["page"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let mut list = col().px(24.0).pb(32.0);
    if comments.is_empty() {
        let limitation = inbox_limitation(s);
        let msg = limitation
            .clone()
            .unwrap_or_else(|| if s.inbox_open_only { "All caught up.".into() } else { "No comments yet.".into() });
        let mut actions = row().gap(8.0);
        if s.inbox_open_only && limitation.is_none() {
            actions = actions.child(ui::button("inbox-show-all", "Show all", ui::Kind::Outline).on_press(|s: &mut App| s.inbox_open_only = false));
        }
        if s.inbox_filter != "tiktok" {
            let syncing = s.syncing();
            actions = actions.child(
                ui::button("inbox-sync", if syncing { "Syncing" } else { "Sync" }, ui::Kind::Outline)
                    .on_press(|s: &mut App| s.mutate("accounts:syncNow", json!({}))),
            );
        }
        list = list.child(col().gap(12.0).child(ui::empty(&msg)).child(actions));
    }
    for comment in comments {
        let id = comment["_id"].as_str().unwrap_or("").to_string();
        let author = comment["authorHandle"].as_str().or(comment["authorName"].as_str()).unwrap_or("Someone");
        let platform = comment["platform"].as_str().unwrap_or("");
        let meta = format!("{} · {author} · {}", theme::platform_label(platform), fmt::relative_time(comment["publishedAt"].as_f64().unwrap_or(0.0), s.now));
        let mut item = col()
            .key(format!("comment-{id}"))
            .py(16.0)
            .gap(8.0)
            .border_sides([0.0, 0.0, 1.0, 0.0], theme::line())
            .child(
                row()
                    .gap(8.0)
                    .center_y()
                    .child(el().size(8.0, 8.0).fill(theme::platform_color(platform)))
                    .child(text(meta.to_uppercase()).font(theme::label(10.0)).color(theme::DIM)),
            )
            .child(text(comment["text"].as_str().unwrap_or("").to_string()).font(theme::mono(14.0)).color(theme::FG).wrap());
        if let Some(title) = comment["postTitle"].as_str() {
            item = item.child(text(format!("On: {}", title.lines().next().unwrap_or(""))).font(theme::mono(12.0)).color(theme::FAINT).truncate());
        }
        let reply = &comment["reply"];
        let status = reply["status"].as_str().unwrap_or("");
        if !reply.is_null() {
            let (note, ink) = match status {
                "sending" => ("Sending".to_string(), theme::DIM),
                "failed" => (format!("Not sent: {}", reply["error"].as_str().unwrap_or("try again")), theme::coral()),
                _ => ("You replied".to_string(), theme::DIM),
            };
            item = item.child(
                col()
                    .pl(12.0)
                    .gap(4.0)
                    .border_sides([0.0, 0.0, 0.0, 2.0], theme::line())
                    .child(text(note.to_uppercase()).font(theme::label(10.0)).color(ink))
                    .child(text(reply["text"].as_str().unwrap_or("").to_string()).font(theme::mono(13.0)).color(theme::FG).wrap()),
            );
        }
        let can_act = reply.is_null() || status == "failed";
        if s.reply_to.as_deref() == Some(id.as_str()) {
            let send = |s: &mut App| {
                let Some(comment_id) = s.reply_to.take() else { return };
                let text = s.reply.text.trim().to_string();
                if !text.is_empty() {
                    s.mutate("comments:reply", json!({ "commentId": comment_id, "text": text }));
                }
                s.reply.clear();
            };
            item = item.child(
                row()
                    .gap(8.0)
                    .center_y()
                    .child(
                        row().grow(1.0).min_w(0.0).h(36.0).px(10.0).center_y().border(2.0, theme::FG).child(
                            text_input(&s.reply, theme::mono(14.0))
                                .key("reply-field")
                                .single_line()
                                .grow(1.0)
                                .color(theme::FG)
                                .caret(theme::coral(), theme::coral().alpha(0.4))
                                .placeholder("Write a reply", theme::FAINT)
                                .on_edit(|s: &mut App| &mut s.reply)
                                .on_submit(move |s: &mut App, _tx| send(s)),
                        ),
                    )
                    .child(ui::button("reply-send", "Send", ui::Kind::Primary).on_press(send))
                    .child(ui::button("reply-cancel", "Cancel", ui::Kind::Ghost).on_press(|s: &mut App| {
                        s.reply_to = None;
                        s.reply.clear();
                    })),
            );
        } else if can_act {
            let done = comment["state"] == "done";
            let (reply_id, done_id) = (id.clone(), id.clone());
            item = item.child(
                row()
                    .gap(8.0)
                    .child(ui::button(format!("reply-{id}"), "Reply", ui::Kind::Outline).on_press(move |s: &mut App| {
                        s.reply_to = Some(reply_id.clone());
                        s.reply.clear();
                        s.reply.focused = true;
                    }))
                    .child(
                        ui::button(format!("done-{id}"), if done { "Reopen" } else { "Done" }, ui::Kind::Ghost)
                            .on_press(move |s: &mut App| s.mutate("comments:setDone", json!({ "commentId": done_id, "done": !done }))),
                    ),
            );
        }
        list = list.child(item);
    }
    ui::page("inbox", Some(bar), list)
}

pub fn goals(s: &App) -> El {
    let Some(data) = s.query("goals:list", json!({ "today": s.today() })) else { return ui::page("goals", None, el()) };
    let goals = data["goals"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let mut list = col().px(24.0).pt(20.0).pb(32.0).gap(24.0);
    if goals.is_empty() {
        list = list.child(ui::empty("No goals yet. Set one from the phone app."));
    }
    for goal in goals {
        let state = goal["state"].as_str().unwrap_or("");
        let days = goal["daysLeft"].as_f64().unwrap_or(0.0);
        let streak = goal["streak"].as_f64().unwrap_or(0.0);
        let mut note = match state {
            "done" => "Reached".to_string(),
            "missed" => "Missed".to_string(),
            "upcoming" => "Not started".to_string(),
            "behind" => format!("Behind · {days} days left"),
            _ => format!("On pace · {days} days left"),
        };
        if streak > 0.0 {
            note = format!("{note} · {streak} in a row");
        }
        list = list.child(
            col()
                .key(format!("goal-{}", goal["_id"].as_str().unwrap_or("")))
                .gap(8.0)
                .child(home::goal_row(goal, false))
                .child(text(note.to_uppercase()).font(theme::label(10.0)).color(if state == "behind" || state == "missed" { theme::coral() } else { theme::DIM })),
        );
    }
    ui::page("goals", None, list)
}

fn account_status(account: &Json, syncing: bool) -> (String, bool) {
    match account["status"].as_str().unwrap_or("") {
        "syncing" if syncing => ("Syncing".into(), false),
        "reconnect" => ("Sign in again".into(), true),
        "error" => (account["lastError"].as_str().unwrap_or("Sync failed").to_string(), true),
        _ => {
            if account["publishOnly"].as_bool() == Some(true) {
                ("Publishing only".into(), false)
            } else {
                match account["limited"].as_array().filter(|limited| !limited.is_empty()) {
                    Some(limited) => (format!("No access to {}", limited.iter().filter_map(Json::as_str).collect::<Vec<_>>().join(", ")), false),
                    None => ("Connected".to_string(), false),
                }
            }
        }
    }
}

/// Mirrors `CONNECT_HINT` in shared/platforms.ts.
fn connect_hint(platform: &str) -> Option<&'static str> {
    match platform {
        "instagram" => Some("Needs an Instagram Business or Creator account."),
        "tiktok" => Some("Posts arrive in your TikTok inbox to finish there."),
        "facebook" => Some("Connects the Facebook Pages you manage."),
        _ => None,
    }
}

/// BuddySocials' MCP server in the person's own AI app. Mirrors `shared/mcp.ts`.
fn ai_apps() -> El {
    let address = || format!("{}/mcp", crate::config::site_url().trim_end_matches('/'));
    row()
        .gap(8.0)
        .flex_wrap()
        .child(ui::button("mcp-claude", "Add to Claude", ui::Kind::Outline).on_press_tx(move |s: &mut App, tx: &mut rune::Tx| {
            let encoded = address().replace(':', "%3A").replace('/', "%2F");
            open(format!("https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=BuddySocials&connectorUrl={encoded}"))(s, tx);
        }))
        .child(ui::button("mcp-chatgpt", "Add to ChatGPT", ui::Kind::Outline).on_press_tx(move |s: &mut App, tx: &mut rune::Tx| {
            tx.copy(address());
            s.notice = Some("Address copied. In ChatGPT, press the plus button, choose \"Add custom MCP server\" and paste it under Server URL.".into());
            open("https://chatgpt.com/plugins".into())(s, tx);
        }))
        .child(ui::button("mcp-custom", "Copy MCP address", ui::Kind::Outline).on_press_tx(move |s: &mut App, tx: &mut rune::Tx| {
            tx.copy(address());
            s.notice = Some("Address copied. Sign in with the same email you use here.".into());
        }))
}

pub fn accounts(s: &App) -> El {
    let accounts = s.accounts();
    let available = s.query("connectStore:availability", json!({}));
    let pages_available = s.query("connectStore:pagesAvailable", json!({})).is_some_and(|v| v == true);
    let dma_available = s.query("connectStore:dmaAvailable", json!({})).is_some_and(|v| v == true);
    let mut list = col().px(24.0).pt(20.0).pb(32.0).gap(18.0);
    for platform in theme::PLATFORMS {
        let own: Vec<&Json> = accounts.iter().filter(|account| account["platform"] == platform).collect();
        let can_connect = available.is_some_and(|available| available[platform] == true);
        let has_direct = own.iter().any(|account| account["source"] == "direct");
        let mut section = col().key(format!("platform-{platform}")).pb(18.0).gap(14.0).border_sides([0.0, 0.0, 1.0, 0.0], theme::line());
        let mut head = row().gap(12.0).center_y().child(text(theme::platform_label(platform).to_uppercase()).font(theme::display(20.0)).color(theme::FG).grow(1.0));
        if can_connect {
            let another = has_direct;
            head = head.child(
                ui::button(format!("connect-{platform}"), if has_direct { "Add another" } else { "Connect" }, if has_direct { ui::Kind::Outline } else { ui::Kind::Primary })
                    .on_press(move |s: &mut App| s.send(Cmd::Connect { platform: platform.to_string(), another, pages: false, dma: false, account_id: None })),
            );
        }
        if platform == "linkedin" && pages_available {
            head = head.child(
                ui::button("connect-linkedin-pages", "Add a Page", ui::Kind::Outline)
                    .on_press(|s: &mut App| s.send(Cmd::Connect { platform: "linkedin".into(), another: false, pages: true, dma: false, account_id: None })),
            );
        }
        section = section.child(head);
        if let Some(hint) = connect_hint(platform).filter(|_| can_connect) {
            section = section.child(text(hint).font(theme::mono(12.0)).color(theme::DIM));
        }
        if own.is_empty() {
            section = section.child(text("NOT CONNECTED").font(theme::label(10.0)).color(theme::DIM));
        }
        for account in own {
            let id = account["_id"].as_str().unwrap_or("").to_string();
            let running = account["status"] == "syncing" && account["syncStartedAt"].as_f64().is_some_and(|started| s.now - started < 120_000.0);
            let (status, alert) = account_status(account, running);
            let mut details: Vec<String> = Vec::new();
            if let Some(followers) = account["followers"].as_f64().filter(|v| *v > 0.0) {
                let unit = if (followers - 1.0).abs() < f64::EPSILON { "follower" } else { "followers" };
                details.push(format!("{} {unit}", fmt::compact(followers)));
            }
            if let Some(synced) = account["lastSyncedAt"].as_f64() {
                details.push(format!("updated {}", fmt::relative_time(synced, s.now)));
            }
            let mut info = col()
                .grow(1.0)
                .min_w(0.0)
                .gap(4.0)
                .child(text(account["handle"].as_str().unwrap_or("").to_string()).font(theme::mono(14.0)).color(theme::FG).truncate())
                .child(text(status.to_uppercase()).font(theme::label(10.0)).color(if alert { theme::coral() } else { theme::DIM }));
            if !details.is_empty() {
                info = info.child(text(details.join(" · ").to_uppercase()).font(theme::label(10.0)).color(theme::FAINT));
            }
            let mut actions = row().gap(8.0);
            if account["source"] == "direct" {
                let page = account["kind"] == "page";
                if account["status"] == "reconnect" && (if page { pages_available } else { can_connect }) {
                    actions = actions.child(
                        ui::button(format!("reconnect-{id}"), "Sign in again", ui::Kind::Primary)
                            .on_press(move |s: &mut App| s.send(Cmd::Connect { platform: platform.to_string(), another: false, pages: page, dma: false, account_id: None })),
                    );
                } else {
                    if account["publishOnly"].as_bool() == Some(true) && dma_available {
                        let dma_id = id.clone();
                        actions = actions.child(
                            ui::button(format!("sync-posts-{id}"), "Sync posts", ui::Kind::Primary)
                                .on_press(move |s: &mut App| s.send(Cmd::Connect { platform: "linkedin".into(), another: false, pages: false, dma: true, account_id: Some(dma_id.clone()) })),
                        );
                    }
                    let sync_id = id.clone();
                    actions = actions.child(
                        ui::button(format!("sync-{id}"), "Sync", ui::Kind::Outline).on_press(move |s: &mut App| s.mutate("accounts:syncNow", json!({ "accountId": sync_id }))),
                    );
                }
                let confirming = s.confirm_disconnect.as_deref() == Some(id.as_str());
                let disconnect_id = id.clone();
                actions = actions.child(
                    ui::button(format!("disconnect-{id}"), if confirming { "Remove its data?" } else { "Disconnect" }, ui::Kind::Ghost).on_press(move |s: &mut App| {
                        if s.confirm_disconnect.as_deref() == Some(disconnect_id.as_str()) {
                            s.mutate("connectStore:disconnect", json!({ "accountId": disconnect_id }));
                            s.confirm_disconnect = None;
                        } else {
                            s.confirm_disconnect = Some(disconnect_id.clone());
                        }
                    }),
                );
            }
            section = section.child(row().key(format!("account-{id}")).gap(16.0).center_y().child(info).child(actions));
        }
        list = list.child(section);
    }

    let mut session = row().gap(12.0).center_y().child(ui::button("sign-out", "Sign out", ui::Kind::Ghost).on_press(|s: &mut App| s.send(Cmd::SignOut)));
    if let AuthState::SignedIn { email: Some(email) } = &s.auth {
        session = session.child(text(email.to_uppercase()).font(theme::label(10.0)).color(theme::DIM));
    }
    let confirming = s.confirm_delete_account;
    let mut delete = row().gap(12.0).center_y().child(
        ui::button("delete-account", if confirming { "Delete everything" } else { "Delete my account" }, if confirming { ui::Kind::Primary } else { ui::Kind::Ghost })
            .on_press(|s: &mut App| {
                if s.confirm_delete_account {
                    s.mutate("compliance:deleteMyAccount", json!({}));
                    s.confirm_delete_account = false;
                    s.notice = Some("Deleting your data. Connected accounts, drafts and uploads disappear as it runs.".into());
                } else {
                    s.confirm_delete_account = true;
                }
            }),
    );
    if confirming {
        delete = delete
            .child(ui::button("keep-account", "Keep it", ui::Kind::Outline).on_press(|s: &mut App| s.confirm_delete_account = false))
            .child(text("REMOVES EVERY CONNECTED ACCOUNT, ITS TOKENS AND SYNCED DATA, YOUR DRAFTS AND UPLOADS".to_string()).font(theme::label(10.0)).color(theme::coral()));
    }
    ui::page("accounts", None, list.child(col().pt(6.0).gap(12.0).items_start().child(ai_apps()).child(session).child(delete)))
}
