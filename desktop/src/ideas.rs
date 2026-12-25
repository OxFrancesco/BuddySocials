//! Ideas: the marketing agent's products, the trends it found and the posts it made.
//! A finished post is a draft, so it opens in Studio, where it is approved, scheduled or deleted.

use rune::{Cursor, El, TextEdit, col, row, text, text_input};
use serde_json::{Value as Json, json};

use crate::{App, Tab, fmt, pages, studio, theme, ui};

const MAX_PRODUCTS: usize = 5;
/// Work that hasn't ended after this long was cut off part way. Matches `shared/agent.ts`.
const STALLED_MS: f64 = 15.0 * 60_000.0;
const STALLED: &str = "Stopped before finishing. Try again.";

/// True once a job that started at `since` has run for too long.
fn late(s: &App, since: &Json) -> bool {
    since.as_f64().is_some_and(|since| s.now - since > STALLED_MS)
}

/// The same rule for Claude, which reads the agent's work as JSON: cut-off work is reported as failed.
pub fn settled(mut view: Json, now: f64) -> Json {
    let late = |since: &Json| since.as_f64().is_some_and(|since| now - since > STALLED_MS);
    for product in view["products"].as_array_mut().into_iter().flatten() {
        let searching = product["searchingSince"].as_f64().is_some() && !late(&product["searchingSince"]);
        product["searching"] = json!(searching);
        if product["status"] == "reading" && late(&product["readingSince"]) {
            product["status"] = json!("failed");
            product["error"] = json!(STALLED);
        }
    }
    for post in view["posts"].as_array_mut().into_iter().flatten() {
        if post["state"] == "making" && late(&post["updatedAt"]) {
            post["state"] = json!("failed");
            post["error"] = json!(STALLED);
        }
    }
    view
}

pub fn available(s: &App) -> bool {
    overview(s).is_some_and(|data| data["available"] == true)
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
        .child(ui::button("add-product", "Find ideas", ui::Kind::Primary).on_press(add_product))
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

fn trend_card(s: &App, product_id: &str, trend: &Json, posts: &[&Json]) -> El {
    let id = trend["_id"].as_str().unwrap_or("").to_string();
    let making = |kind: &str| posts.iter().any(|post| post["trendId"] == trend["_id"] && post["kind"] == kind && post["state"] == "making" && !late(s, &post["updatedAt"]));
    let mut sources = col();
    for (index, post) in list(trend, "posts").iter().enumerate() {
        sources = sources.child(source(index, &id, post));
    }
    let mut actions = row().gap(12.0);
    for (kind, label, busy) in [("images", "Make images", "Making"), ("text", "Write posts", "Writing")] {
        let working = making(kind);
        let mut button = ui::button(format!("make-{kind}-{id}"), if working { busy } else { label }, if working { ui::Kind::Ghost } else { ui::Kind::Outline });
        if !working {
            let args = json!({ "productId": product_id, "trendId": id, "kind": kind });
            button = button.on_press(move |s: &mut App| s.mutate("agent:make", args.clone()));
        }
        actions = actions.child(button);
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

fn made(s: &App, product: &Json, post: &Json) -> El {
    let stalled = post["state"] == "making" && late(s, &post["updatedAt"]);
    let id = post["_id"].as_str().unwrap_or("").to_string();
    let title = list(product, "trends").iter().find(|trend| trend["_id"] == post["trendId"]).and_then(|trend| trend["title"].as_str()).unwrap_or_else(|| name(product));
    let kind = if post["kind"] == "images" { "Image set" } else { "Written post" };
    let mut line = row()
        .key(format!("made-{id}"))
        .py(12.0)
        .gap(16.0)
        .center_y()
        .child(col().grow(1.0).gap(2.0).child(text(title.to_string()).font(theme::mono(14.0)).color(theme::FG)).child(text(kind.to_uppercase()).font(theme::label(9.0)).color(theme::FAINT)));
    match if stalled { Some("failed") } else { post["state"].as_str() } {
        Some("ready") => {
            let draft = post["draftId"].as_str().unwrap_or("").to_string();
            line = line.child(ui::button(format!("review-{id}"), "Review", ui::Kind::Primary).on_press(move |s: &mut App| {
                studio::open_draft_by_id(s, &draft);
                s.tab = Tab::Studio;
            }));
        }
        Some("failed") => {
            let reason = if stalled { STALLED } else { post["error"].as_str().unwrap_or("Failed") }.to_string();
            line = line
                .child(text(reason).font(theme::mono(12.0)).color(theme::coral()))
                .child(ui::button(format!("dismiss-{id}"), "Dismiss", ui::Kind::Ghost).on_press(move |s: &mut App| s.mutate("agent:dismiss", json!({ "agentPostId": id }))));
        }
        _ => line = line.child(text("Making post").font(theme::mono(12.0)).color(theme::DIM)),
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
    if !posts.is_empty() {
        let mut rows = col();
        for post in &posts {
            rows = rows.child(made(s, product, post));
        }
        view = view.child(rows);
    }
    let stalled = product["status"] == "reading" && late(s, &product["readingSince"]);
    let waiting = if product["status"] == "reading" && !stalled {
        Some("Reading the page")
    } else if product["searchingSince"].as_f64().is_some() && !late(s, &product["searchingSince"]) {
        Some("Finding popular posts")
    } else {
        None
    };
    let failed = stalled || product["status"] == "failed";
    if let Some(waiting) = waiting {
        view = view.child(text(waiting).key("agent-waiting").font(theme::mono(13.0)).color(theme::DIM));
    } else if let Some(problem) = if stalled { Some(STALLED) } else { product[if failed { "error" } else { "trendsError" }].as_str() } {
        view = view.child(text(problem.to_string()).font(theme::mono(13.0)).color(theme::coral()).wrap());
    }
    let mut trends = row().gap(16.0).flex_wrap().items_start();
    for trend in list(product, "trends") {
        trends = trends.child(trend_card(s, &id, trend, &posts));
    }
    view = view.child(trends);
    let mut actions = row().gap(12.0);
    if waiting.is_some() {
        // Nothing to ask for until this ends, but a wrong link can still be removed.
    } else if failed {
        let url = product["url"].as_str().unwrap_or("").to_string();
        actions = actions.child(ui::button("retry-product", "Try again", ui::Kind::Outline).on_press(move |s: &mut App| s.mutate("agent:addProduct", json!({ "url": url }))));
    } else {
        let search = id.clone();
        actions = actions.child(ui::button("find-trends", "Refresh ideas", ui::Kind::Outline).on_press(move |s: &mut App| s.mutate("agent:findTrends", json!({ "productId": search }))));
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

pub fn view(s: &App, switch: El) -> El {
    let Some(data) = overview(s) else { return ui::page("ideas", Some(switch), col()) };
    let products = list(data, "products");
    if data["available"] != true {
        return ui::page("ideas", Some(switch), col().px(24.0).child(ui::empty("Ideas aren't available yet.")));
    }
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
        "available": true,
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
            { "_id": "a3", "productId": "p1", "trendId": "t2", "kind": "images", "state": "failed", "error": "Couldn't generate an image. Try again." },
        ],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn work_cut_off_part_way_is_reported_as_failed() {
        let now = 100.0 * 60_000.0;
        let (old, fresh) = (now - 20.0 * 60_000.0, now - 60_000.0);
        let view = settled(
            json!({
                "products": [{ "status": "reading", "readingSince": old, "searchingSince": null }, { "status": "ready", "readingSince": old, "searchingSince": fresh as i64 }],
                "posts": [{ "state": "making", "updatedAt": old }, { "state": "making", "updatedAt": fresh }],
            }),
            now,
        );
        assert_eq!((&view["products"][0]["status"], &view["products"][0]["error"]), (&json!("failed"), &json!(STALLED)));
        assert_eq!(view["products"][1]["searching"], true);
        assert_eq!((&view["posts"][0]["state"], &view["posts"][1]["state"]), (&json!("failed"), &json!("making")));
    }
}
