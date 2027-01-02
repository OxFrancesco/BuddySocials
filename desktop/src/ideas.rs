//! Ideas: products, the trends found for them and the posts made from those. The person's own agent does the work,
//! either Claude in Studio or any agent connected through the MCP server.
//! A finished post is a draft, so it opens in Studio, where it is approved, scheduled or deleted.

use rune::{Cursor, El, TextEdit, col, row, text, text_input};
use serde_json::{Value as Json, json};

use crate::{App, Tab, fmt, pages, studio, theme, ui};

const MAX_PRODUCTS: usize = 5;
/// What the app says while a request waits for the person's agent. Matches `ASK` in `shared/agent.ts`.
const ASK_PRODUCT: &str = "Page not read yet";
const ASK_TRENDS: &str = "Waiting for trends";
const ASK_POST: &str = "Draft requested";
const ASK_TAPPED: &str = "Requested";
const ASK_ADD: &str = "Add product";
const ASK_AGAIN: &str = "Request new trends";
const ASK_COPY: &str = "Copy prompt";
const ASK_PROMPT: &str = "Call the BuddySocials get_ideas tool and complete everything that is waiting. Save everything you make as drafts in BuddySocials and do not publish anything.";

/// Whether anything the person asked for is still waiting for an agent.
fn waiting(data: &Json) -> bool {
    list(data, "products").iter().any(|product| product["status"] == "reading" || (product["status"] == "ready" && product["searchingSince"].is_number()))
        || list(data, "posts").iter().any(|post| post["state"] == "making")
}

fn overview(s: &App) -> Option<&Json> {
    s.query("agent:overview", json!({})).filter(|data| data.is_object())
}

fn list<'a>(value: &'a Json, field: &str) -> &'a [Json] {
    value[field].as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn host(url: &str) -> &str {
    let rest = url.trim_start_matches("https://").trim_start_matches("http://").trim_start_matches("www.");
    rest.split('/').next().unwrap_or(rest)
}

fn name(product: &Json) -> &str {
    product["name"].as_str().unwrap_or_else(|| host(product["url"].as_str().unwrap_or("")))
}

fn add_product(s: &mut App) {
    let url = s.product_url.text.trim().to_string();
    if url.is_empty() {
        return;
    }
    s.mutate("agent:addProduct", json!({ "url": url }));
    s.product_url = TextEdit::new("");
    // The newest product comes first, so the one just added is shown.
    s.product = None;
}

fn add_form(s: &App) -> El {
    row()
        .px(24.0)
        .gap(12.0)
        .center_y()
        .child(
            row().w(420.0).h(32.0).px(10.0).center_y().border(2.0, theme::FG).child(
                text_input(&s.product_url, theme::mono(14.0))
                    .key("product-url")
                    .single_line()
                    .grow(1.0)
                    .color(theme::FG)
                    .caret(theme::coral(), theme::coral().alpha(0.4))
                    .placeholder("Website or app link", theme::FAINT)
                    .on_edit(|s: &mut App| &mut s.product_url)
                    .on_submit(|s: &mut App, _tx| add_product(s)),
            ),
        )
        .child(ui::button("add-product", ASK_ADD, ui::Kind::Primary).on_press(add_product))
}

fn source(index: usize, trend: &str, post: &Json) -> El {
    let platform = post["platform"].as_str().unwrap_or("");
    let mut facts = vec![theme::platform_label(platform).to_string()];
    if let Some(author) = post["author"].as_str() {
        facts.push(format!("@{}", author.trim_start_matches('@')));
    }
    if let Some(views) = post["views"].as_f64() {
        facts.push(format!("{} views", fmt::compact(views)));
    }
    let words: String = post["text"].as_str().unwrap_or("").chars().take(150).collect();
    col()
        .key(format!("source-{trend}-{index}"))
        .role("link")
        .label(&words)
        .py(8.0)
        .gap(2.0)
        .cursor(Cursor::Pointer)
        .hover(theme::FG.alpha(0.08))
        .on_press_tx(pages::open(post["url"].as_str().unwrap_or("").to_string()))
        .child(text(words).font(theme::mono(12.0)).color(theme::FG).wrap())
        .child(text(facts.join(" · ").to_uppercase()).font(theme::label(9.0)).color(theme::FAINT))
}

fn trend_card(product_id: &str, trend: &Json, posts: &[&Json]) -> El {
    let id = trend["_id"].as_str().unwrap_or("").to_string();
    // A request shows on its own button, so nothing on the page moves when it is pressed.
    let request = |kind: &str| posts.iter().find(|post| post["trendId"] == trend["_id"] && post["kind"] == kind && post["state"] == "making").and_then(|post| post["_id"].as_str());
    let mut sources = col();
    for (index, post) in list(trend, "posts").iter().enumerate() {
        sources = sources.child(source(index, &id, post));
    }
    let mut actions = row().gap(12.0);
    for (kind, label) in [("images", "Make images"), ("text", "Write posts")] {
        if let Some(asked) = request(kind) {
            let asked = asked.to_string();
            actions = actions.child(
                row()
                    .gap(4.0)
                    .center_y()
                    .child(text(ASK_TAPPED).font(theme::mono(12.0)).color(theme::DIM))
                    .child(ui::button(format!("cancel-{asked}"), "Cancel", ui::Kind::Ghost).on_press(move |s: &mut App| s.mutate("agent:dismiss", json!({ "agentPostId": asked })))),
            );
            continue;
        }
        let args = json!({ "productId": product_id, "trendId": id, "kind": kind });
        actions = actions.child(ui::button(format!("make-{kind}-{id}"), label, ui::Kind::Outline).on_press(move |s: &mut App| s.mutate("agent:make", args.clone())));
    }
    col()
        .key(format!("trend-{id}"))
        .w(400.0)
        .px(20.0)
        .py(20.0)
        .gap(12.0)
        .border(2.0, theme::line())
        .child(text(trend["title"].as_str().unwrap_or("").to_uppercase()).font(theme::display(22.0)).color(theme::FG).wrap())
        .child(text(trend["angle"].as_str().unwrap_or("").to_string()).font(theme::mono(13.0)).color(theme::FG).wrap())
        .child(sources)
        .child(actions)
}

fn made(product: &Json, post: &Json) -> El {
    let id = post["_id"].as_str().unwrap_or("").to_string();
    let title = list(product, "trends").iter().find(|trend| trend["_id"] == post["trendId"]).and_then(|trend| trend["title"].as_str()).unwrap_or_else(|| name(product));
    let kind = match post["kind"].as_str() {
        Some("images") => "Image set",
        Some("video") => "Video",
        _ => "Written post",
    };
    let mut line = row()
        .key(format!("made-{id}"))
        .py(12.0)
        .gap(16.0)
        .center_y()
        .child(col().grow(1.0).gap(2.0).child(text(title.to_string()).font(theme::mono(14.0)).color(theme::FG)).child(text(kind.to_uppercase()).font(theme::label(9.0)).color(theme::FAINT)));
    match post["state"].as_str() {
        Some("ready") => {
            let draft = post["draftId"].as_str().unwrap_or("").to_string();
            line = line.child(ui::button(format!("review-{id}"), "Review", ui::Kind::Primary).on_press(move |s: &mut App| {
                studio::open_draft_by_id(s, &draft);
                s.tab = Tab::Studio;
            }));
        }
        Some("failed") => {
            let reason = post["error"].as_str().unwrap_or("Failed").to_string();
            line = line
                .child(text(reason).font(theme::mono(12.0)).color(theme::coral()))
                .child(ui::button(format!("dismiss-{id}"), "Dismiss", ui::Kind::Ghost).on_press(move |s: &mut App| s.mutate("agent:dismiss", json!({ "agentPostId": id }))));
        }
        _ => {
            line = line
                .child(text(ASK_POST).font(theme::mono(12.0)).color(theme::DIM))
                .child(ui::button(format!("cancel-{id}"), "Cancel", ui::Kind::Ghost).on_press(move |s: &mut App| s.mutate("agent:dismiss", json!({ "agentPostId": id }))));
        }
    }
    line
}

fn product_view(s: &App, data: &Json, product: &Json) -> El {
    let id = product["_id"].as_str().unwrap_or("").to_string();
    let posts: Vec<&Json> = list(data, "posts").iter().filter(|post| post["productId"] == product["_id"]).collect();
    let mut view = col().px(24.0).gap(20.0);
    if let Some(summary) = product["summary"].as_str() {
        view = view.child(text(summary.to_string()).font(theme::mono(14.0)).color(theme::FG).wrap());
    }
    let listed: Vec<&Json> = posts.iter().copied().filter(|post| post["state"] != "making" || !list(product, "trends").iter().any(|trend| trend["_id"] == post["trendId"])).collect();
    if !listed.is_empty() {
        let mut rows = col();
        for post in &listed {
            rows = rows.child(made(product, post));
        }
        view = view.child(rows);
    }
    let reading = product["status"] == "reading";
    let searching = !reading && product["searchingSince"].is_number();
    let failed = product["status"] == "failed";
    if reading {
        view = view.child(text(ASK_PRODUCT).key("agent-waiting").font(theme::mono(13.0)).color(theme::DIM));
    } else if let (false, Some(problem)) = (searching, product[if failed { "error" } else { "trendsError" }].as_str()) {
        view = view.child(text(problem.to_string()).font(theme::mono(13.0)).color(theme::coral()).wrap());
    }
    let mut trends = row().gap(16.0).flex_wrap().items_start();
    for trend in list(product, "trends") {
        trends = trends.child(trend_card(&id, trend, &posts));
    }
    view = view.child(trends);
    let mut actions = row().gap(12.0).center_y();
    if reading {
        // Nothing to ask for until this ends, but a wrong link can still be removed.
    } else if searching {
        actions = actions.child(text(ASK_TRENDS).key("agent-waiting").font(theme::mono(12.0)).color(theme::DIM));
    } else if failed {
        let url = product["url"].as_str().unwrap_or("").to_string();
        actions = actions.child(ui::button("retry-product", "Try again", ui::Kind::Outline).on_press(move |s: &mut App| s.mutate("agent:addProduct", json!({ "url": url }))));
    } else {
        let search = id.clone();
        actions = actions.child(ui::button("find-trends", ASK_AGAIN, ui::Kind::Outline).on_press(move |s: &mut App| s.mutate("agent:findTrends", json!({ "productId": search }))));
    }
    // Removing a product deletes its ideas, so the button asks once more.
    let confirming = s.confirm_remove_product.as_deref() == Some(id.as_str());
    actions = actions.child(ui::button("remove-product", if confirming { "Remove its ideas too?" } else { "Remove" }, ui::Kind::Ghost).on_press(move |s: &mut App| {
        if s.confirm_remove_product.as_deref() == Some(id.as_str()) {
            s.confirm_remove_product = None;
            s.product = None;
            s.mutate("agent:removeProduct", json!({ "productId": id }));
        } else {
            s.confirm_remove_product = Some(id.clone());
        }
    }));
    view.child(actions)
}

/// Requests wait until an agent is told about them: Claude in Studio with one press, or another agent with the words to paste.
fn ask_agent(s: &App) -> El {
    let mut actions = row().gap(12.0);
    if s.studio.has_claude {
        actions = actions.child(ui::button("ask-claude", "Ask Claude", ui::Kind::Primary).on_press(|s: &mut App| {
            if s.studio.thread.running {
                s.notice = Some("Claude is still working. Ask again when it's done.".into());
                return;
            }
            studio::send_prompt(s, ASK_PROMPT.to_string());
            s.tab = Tab::Studio;
        }));
    }
    actions = actions.child(ui::button("copy-prompt", ASK_COPY, ui::Kind::Outline).on_press_tx(|s: &mut App, tx: &mut rune::Tx| {
        tx.copy(ASK_PROMPT.to_string());
        s.notice = Some("Copied.".into());
    }));
    actions.key("ask-agent")
}

pub fn view(s: &App, switch: El) -> El {
    let Some(data) = overview(s) else { return ui::page("ideas", Some(switch), col()) };
    let products = list(data, "products");
    let adding = products.is_empty() || s.product.as_deref() == Some("new");
    let chosen = products.iter().find(|product| product["_id"].as_str() == s.product.as_deref()).or(products.first());
    let mut bar = row().gap(24.0).flex_wrap().child(switch);
    if !products.is_empty() {
        let mut chips = row().gap(8.0).flex_wrap();
        for product in products {
            let id = product["_id"].as_str().unwrap_or("").to_string();
            let active = !adding && chosen.is_some_and(|chosen| chosen["_id"] == product["_id"]);
            chips = chips.child(ui::chip(format!("product-{id}"), name(product), active).on_press(move |s: &mut App| {
                s.product = Some(id.clone());
                s.confirm_remove_product = None;
            }));
        }
        if products.len() < MAX_PRODUCTS {
            chips = chips.child(ui::chip("product-new", "Add", adding).on_press(|s: &mut App| s.product = Some("new".into())));
        }
        bar = bar.child(chips);
    }
    let content = match chosen {
        Some(product) if !adding => product_view(s, data, product),
        _ => add_form(s),
    };
    if waiting(data) {
        bar = bar.child(ask_agent(s));
    }
    ui::page("ideas", Some(bar), col().pt(8.0).pb(32.0).child(content))
}

/// Made-up data for the headless scene.
pub fn sample() -> Json {
    let post = |platform: &str, author: &str, words: &str, views: Option<f64>| {
        let mut post = json!({ "platform": platform, "url": "https://example.com", "author": author, "text": words });
        if let Some(views) = views {
            post["views"] = json!(views);
        }
        post
    };
    json!({
        "products": [
            { "_id": "p1", "url": "https://tidepool.example/", "status": "ready", "name": "Tidepool", "summary": "A habit tracker that shows your month instead of a streak.", "trends": [
                { "_id": "t1", "title": "Missing one day", "angle": "Show the month view the morning after an off day.", "format": "relatable", "posts": [
                    post("tiktok", "maya.builds", "I missed one day and my habit app acted like I'd never started", Some(1_100_000.0)),
                    post("instagram", "slowmornings", "What nobody tells you about a 200 day streak", Some(542_000.0)),
                    post("linkedin", "Jon Reyes", "I stopped counting streaks in January. Here's what I count now.", None),
                ] },
                { "_id": "t2", "title": "Set up in two minutes", "angle": "Three steps to a month view, with Tidepool as the second one.", "format": "steps", "posts": [
                    post("youtube", "deskandpaper", "This habit tracker takes two minutes to set up", Some(204_000.0)),
                    post("tiktok", "planwithme", "Your 2027 habit tracker, start to finish", Some(8_600.0)),
                ] },
            ] },
            { "_id": "p2", "url": "https://www.lumen.example/app", "status": "reading", "trends": [] },
        ],
        "posts": [
            { "_id": "a1", "productId": "p1", "trendId": "t1", "kind": "images", "state": "ready", "draftId": "d1" },
            { "_id": "a2", "productId": "p1", "trendId": "t2", "kind": "text", "state": "making" },
            { "_id": "a3", "productId": "p1", "trendId": "t2", "kind": "images", "state": "failed", "error": "The page shows no prices, so I need them first." },
        ],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_open_requests_wait_for_an_agent() {
        assert!(waiting(&sample()));
        let done = json!({ "products": [{ "status": "ready", "searchingSince": null }, { "status": "failed", "searchingSince": null }], "posts": [{ "state": "ready" }, { "state": "failed" }] });
        assert!(!waiting(&done));
        assert!(waiting(&json!({ "products": [{ "status": "ready", "searchingSince": 1.0 }], "posts": [] })));
    }
}
