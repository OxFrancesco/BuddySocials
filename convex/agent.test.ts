import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { convexTest } from "convex-test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { api, internal } from "./_generated/api";
import { TOOLS } from "./lib/mcpTools";
import schema from "./schema";
import { receipt } from "../shared/files";
import { isPostLink, productUrl } from "../shared/agent";

/** Agents do the work in Ideas, so these tests act as one, through the same tools the MCP server and the CLI use. */

const modules = Object.fromEntries(
  ["accounts", "agent", "comments", "compliance", "connect", "connectStore", "dashboard", "drafts", "goals", "layouts", "library", "mcp", "media", "profiles", "slides"].map((name) => [`./${name}.ts`, () => import(`./${name}`)]),
);
modules["./_generated/api.js"] = () => import("./_generated/api");

// Its types need Vite, which this project doesn't have, so the name is kept from the type checker.
const RATE_LIMITER_TEST: string = "@convex-dev/rate-limiter/test";
const { register: registerRateLimiter } = (await import(RATE_LIMITER_TEST)) as { register: (t: unknown) => void };

// With fake timers, work a mutation schedules for later never starts by itself.
beforeAll(() => void jest.useFakeTimers());
afterAll(() => void jest.useRealTimers());

const SECRET = "test-secret";
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const realFetch = globalThis.fetch;
/** Every address the server asked for. */
let asked: string[] = [];

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  asked.push(url);
  if (url.includes("cdn.jsdelivr.net")) return realFetch(url);
  if (url.startsWith("https://files.test/upload/")) {
    const bytes = new Uint8Array(init?.body as ArrayBuffer);
    const mimeType = new Headers(init?.headers).get("content-type")!;
    if (mimeType === "image/jpeg") expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
    return Response.json({ storageId: await receipt(SECRET, { key: new URL(url).pathname.split("/").pop()!, byteSize: bytes.byteLength, mimeType, sha256: null }) });
  }
  if (url.startsWith("https://files.test/")) return new Response(PIXEL);
  throw new Error(`Unexpected request to ${url}`);
}

beforeEach(() => {
  asked = [];
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(process.env, { MEDIA_URL: "https://files.test", MEDIA_SECRET: SECRET, CONVEX_SITE_URL: "https://site.test", X_CLIENT_ID: "x", X_CLIENT_SECRET: "x" });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of ["MEDIA_URL", "MEDIA_SECRET", "CONVEX_SITE_URL", "X_CLIENT_ID", "X_CLIENT_SECRET"]) delete process.env[name];
});

const TIDEPOOL = { name: "Tidepool", summary: "Shows your month instead of a streak.", audience: "Busy people", problem: "One missed day resets everything", facts: ["Shows the whole month"] };
const TREND = {
  title: "Missed days",
  why: "Everyone has them.",
  angle: "Show the month.",
  format: "relatable",
  posts: [{ platform: "tiktok", url: "https://www.tiktok.com/@a/video/1", author: "a", text: "I missed one day", views: 1_100_000, posted_at: "2026-12-20T10:00:00Z" }],
};

async function setUp() {
  const t = convexTest(schema, modules);
  registerRateLimiter(t);
  const as = (owner: string) => {
    const user = t.withIdentity({ tokenIdentifier: owner, subject: owner, issuer: "test", email: `${owner}@test.dev`, emailVerified: true });
    /** Runs a tool and returns its answer, or throws with the reason it gave. */
    const tool = async (name: string, args: Record<string, unknown> = {}): Promise<any> => {
      const result = await user.action(api.mcp.call, { name, args });
      if ("error" in result) throw new Error(result.error);
      return JSON.parse(result.value);
    };
    return { user, tool };
  };
  const { user: me, tool } = as("me");
  await me.mutation(api.profiles.ensure, {});
  const account = { owner: "me", source: "direct" as const, handle: "me", displayName: "Me", status: "connected" as const };
  const [linkedin, tiktok] = await t.run(async (ctx) => [
    await ctx.db.insert("accounts", { ...account, platform: "linkedin", platformAccountId: "1" }),
    await ctx.db.insert("accounts", { ...account, platform: "tiktok", platformAccountId: "2" }),
  ]);
  const upload = async (bytes: Uint8Array = PIXEL, type = "image/png") => {
    const { upload_url } = await tool("create_media_upload");
    return ((await (await fetch(upload_url, { method: "POST", headers: { "content-type": type }, body: bytes as BodyInit })).json()) as { storageId: string }).storageId;
  };
  return { t, me, tool, as, upload, linkedin: linkedin!, tiktok: tiktok! };
}

test("what someone asks for in the app reaches their agent, and its post waits as a draft", async () => {
  const { t, me, tool, upload, linkedin } = await setUp();
  const productId = await me.mutation(api.agent.addProduct, { url: "tidepool.app" });
  expect((await tool("get_ideas")).requests).toEqual([{ do: "save_product", product_id: productId, url: "https://tidepool.app/" }]);

  await tool("save_product", { product_id: productId, ...TIDEPOOL });
  expect((await tool("get_ideas")).requests).toEqual([{ do: "save_trends", product_id: productId, product: "Tidepool" }]);

  const { trend_ids } = await tool("save_trends", { product_id: productId, trends: [TREND] });
  expect((await tool("get_ideas")).requests).toEqual([]);
  const view = (await me.query(api.agent.overview, {}))!;
  expect(view.products[0]!.trends[0]).toMatchObject({ _id: trend_ids[0], posts: [{ views: 1_100_000, postedAt: Date.parse("2026-12-20T10:00:00Z") }] });

  const requestId = await me.mutation(api.agent.make, { productId, trendId: trend_ids[0], kind: "images", note: "Mention the month view" });
  // A double press asks for the same post.
  expect(await me.mutation(api.agent.make, { productId, trendId: trend_ids[0], kind: "images", note: "Mention the month view" })).toBe(requestId);
  expect((await tool("get_ideas")).requests).toMatchObject([{ do: "save_idea_post", request_id: requestId, kind: "images", format: "relatable", note: "Mention the month view" }]);

  const slide = await tool("make_slide", { media_id: await upload(), text: "One missed day isn't failure" });
  const second = await tool("make_slide", { media_id: await upload(), text: "Look at the month" });
  const saved = await tool("save_idea_post", { request_id: requestId, title: "Missed days", text: "Words", platform_text: { linkedin: "Longer words" }, media_ids: [slide.media_id, second.media_id] });
  const [draft] = await me.query(api.drafts.list, {});
  expect(draft).toMatchObject({ _id: saved.draft_id, status: "draft", scheduledFor: null, title: "Missed days", platformText: { linkedin: "Longer words" } });
  expect(draft!.media.map((item) => item.mimeType)).toEqual(["image/jpeg", "image/jpeg"]);
  // Images go to LinkedIn and never to TikTok, which only takes video.
  expect(draft!.targets.map((target) => [target.accountId, target.issues])).toEqual([[linkedin, []]]);
  expect(await t.run((ctx) => ctx.db.query("draftDeliveries").take(1))).toEqual([]);
  expect((await me.query(api.agent.overview, {}))!.posts).toMatchObject([{ _id: requestId, state: "ready", draftId: saved.draft_id }]);
  await expect(tool("save_idea_post", { request_id: requestId, text: "Again" })).rejects.toThrow("This request already has a draft.");

  await me.mutation(api.drafts.remove, { draftId: draft!._id });
  expect((await me.query(api.agent.overview, {}))!.posts).toEqual([]);
  // Nothing was sent to an AI model or a search service. The slides' font may come from its CDN.
  expect([...new Set(asked.map((url) => new URL(url).host))].filter((host) => host !== "cdn.jsdelivr.net")).toEqual(["files.test"]);
});

test("an agent can start from its own conversation, and says why when it can't help", async () => {
  const { me, tool, upload } = await setUp();
  const { product_id } = await tool("save_product", { url: "tidepool.app", ...TIDEPOOL });
  // Nobody is waiting in the app, so nothing is asked for.
  expect((await tool("get_ideas")).requests).toEqual([]);
  const saved = await tool("save_idea_post", { product_id, kind: "text", format: "question", text: "Did you miss a day?" });
  expect(saved.targets).toEqual([{ platform: "linkedin", handle: "me", issues: [] }]);
  await expect(tool("save_idea_post", { product_id, kind: "text", text: "With one", media_ids: [await upload()] })).rejects.toThrow("takes no media");
  await expect(tool("save_idea_post", { product_id, kind: "images", text: "No pictures" })).rejects.toThrow("An image set needs 1 to 4 images");
  await expect(tool("save_idea_post", { product_id, kind: "video", text: "A picture", media_ids: [await upload()] })).rejects.toThrow("A video post needs one video");

  const requestId = await me.mutation(api.agent.make, { productId: product_id, kind: "text" });
  await tool("decline_request", { request_id: requestId, reason: "I need to know the price first." });
  expect((await me.query(api.agent.overview, {}))!.posts.find((post) => post._id === requestId)).toMatchObject({ state: "failed", error: "I need to know the price first." });
  await me.mutation(api.agent.dismiss, { agentPostId: requestId });

  const other = await me.mutation(api.agent.addProduct, { url: "gone.example.com" });
  await tool("decline_request", { product_id: other, reason: "The page doesn't open." });
  expect((await me.query(api.agent.overview, {}))!.products.find((product) => product._id === other)).toMatchObject({ status: "failed", error: "The page doesn't open." });
  await me.mutation(api.agent.addProduct, { url: "gone.example.com" });
  expect((await tool("get_ideas")).requests).toMatchObject([{ do: "save_product", product_id: other }]);
});

test("trends need links to real posts on the network they name", async () => {
  const { tool } = await setUp();
  const { product_id } = await tool("save_product", { url: "tidepool.app", ...TIDEPOOL });
  const save = (post: Record<string, unknown>) => tool("save_trends", { product_id, trends: [{ ...TREND, posts: [{ ...TREND.posts[0], ...post }] }] });
  await expect(save({ url: "https://tiktok.com.evil.example/@a/video/1" })).rejects.toThrow("is not a link to a public tiktok post");
  await expect(save({ platform: "youtube", url: "https://www.youtube.com/watch?v=1" })).rejects.toThrow("platform must be");
  await expect(save({ views: -5 })).rejects.toThrow("from zero up");
  await expect(save({ views: 1e300 })).rejects.toThrow("from zero up");
  await expect(save({ url: `https://www.tiktok.com/@a/${"x".repeat(3000)}` })).rejects.toThrow("up to 2000 characters");
  expect(isPostLink("x", "https://x.com/a/status/1")).toBe(true);
  expect((["http://x.com/a", "https://x.com/", "https://a:b@x.com/a", "https://notx.com/a"] as const).filter((url) => isPostLink("x", url))).toEqual([]);
  expect(["http://localhost:3000", "https://127.0.0.1/", "https://10.0.0.1", "file:///etc/passwd", "https://a:b@x.com", "printer.local", "hello"].map(productUrl)).toEqual(Array(7).fill(null));
  expect(productUrl(" Example.com/app#top ")).toBe("https://example.com/app");
});

test("every feature of the apps has a tool", () => {
  /** What an agent uses for each function the apps call. A string that isn't a tool says why there is none. */
  const covered: Record<string, string> = {
    "accounts.list": "list_accounts",
    "accounts.syncNow": "sync_accounts",
    "accounts.syncOnOpen": "(the app's own refresh)",
    "agent.overview": "get_ideas",
    "agent.available": "(older apps)",
    "agent.addProduct": "save_product",
    "agent.removeProduct": "remove_product",
    "agent.findTrends": "save_trends",
    "agent.make": "save_idea_post",
    "agent.dismiss": "remove_request",
    "comments.list": "list_comments",
    "comments.openSummary": "list_comments",
    "comments.forPost": "get_post",
    "comments.reply": "reply_to_comment",
    "comments.setDone": "set_comment_done",
    "compliance.deleteMyAccount": "delete_all_my_data",
    "connect.begin": "connect_account",
    "connectStore.availability": "list_connections",
    "connectStore.pagesAvailable": "list_connections",
    "connectStore.dmaAvailable": "list_connections",
    "connectStore.tiktokBusinessAvailable": "list_connections",
    "connectStore.disconnect": "disconnect_account",
    "dashboard.overview": "get_overview",
    "dashboard.topPosts": "top_posts",
    "dashboard.latestPost": "list_posts",
    "dashboard.posts": "list_posts",
    "dashboard.post": "get_post",
    "drafts.list": "list_drafts",
    "drafts.save": "save_draft",
    "drafts.remove": "delete_draft",
    "drafts.publish": "publish_draft",
    "drafts.schedule": "schedule_draft",
    "drafts.cancelSchedule": "schedule_draft",
    "drafts.generateUploadUrl": "create_media_upload",
    "goals.list": "list_goals",
    "goals.create": "save_goal",
    "goals.update": "save_goal",
    "goals.remove": "delete_goal",
    "goals.markCelebrated": "(remembers an animation was shown)",
    "homeWidgets.issueToken": "(a phone's own widget key)",
    "layouts.get": "get_home_layout",
    "layouts.save": "save_home_layout",
    "mcp.call": "(runs the tools)",
    "mcp.tools": "(lists the tools)",
    "media.attach": "save_draft",
    "media.cleanup": "get_media_cleanup",
    "media.setCleanup": "set_media_cleanup",
    "media.cleanupNow": "clean_up_media",
    "profiles.ensure": "(the app's sign-in)",
    "publish.updateYouTubePost": "update_youtube_video",
  };
  const functions = readdirSync(import.meta.dir)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap((file) => [...readFileSync(join(import.meta.dir, file), "utf8").matchAll(/^export const (\w+) = (?:query|mutation|action)\(/gm)].map((match) => `${file.slice(0, -3)}.${match[1]}`));
  // A new function in the apps has to be added here, with the tool that does the same.
  expect(functions.sort()).toEqual(Object.keys(covered).sort());
  const names = new Set(TOOLS.map((tool) => tool.name));
  expect(Object.values(covered).filter((tool) => !tool.startsWith("(") && !names.has(tool))).toEqual([]);
  // The library's page writes over HTTP, so its functions are named here too.
  expect([...readFileSync(join(import.meta.dir, "library.ts"), "utf8").matchAll(/^export const (\w+) = internal/gm)].map((match) => match[1])).toEqual(["list", "file", "add", "edit", "remove", "addNoteFile", "uploadLink"]);
});

test("goals, comments, home screen, clean-up and connections work through the tools", async () => {
  const { t, tool, me, linkedin, upload } = await setUp();
  const { goal_id } = await tool("save_goal", { metric: "views", target: 1000 });
  await tool("save_goal", { goal_id, target: 2000 });
  expect((await tool("list_goals")).goals).toMatchObject([{ _id: goal_id, metric: "views", platform: "all", target: 2000, period: "week", repeat: true }]);
  await expect(tool("save_goal", { metric: "views", target: 5, period: "range" })).rejects.toThrow("A range needs start_day and end_day.");
  await tool("delete_goal", { goal_id });
  await expect(tool("delete_goal", { goal_id })).rejects.toThrow("Goal not found.");
  expect((await tool("list_goals")).goals).toEqual([]);

  const ids = await t.run(async (ctx) => {
    const post = { owner: "me", accountId: linkedin, platform: "linkedin" as const, kind: "text" as const, native: {}, lastSyncedAt: 0 };
    const first = await ctx.db.insert("posts", { ...post, platformPostId: "1", text: "First", publishedAt: Date.now() - 2000, counters: { views: 50 } });
    await ctx.db.insert("posts", { ...post, platformPostId: "2", text: "Second", publishedAt: Date.now() - 1000, counters: { views: 10 } });
    const comment = { owner: "me", accountId: linkedin, platform: "linkedin" as const, postId: first, authorName: "Ana", publishedAt: Date.now(), state: "open" as const };
    return { first, comment: await ctx.db.insert("comments", { ...comment, platformCommentId: "c1", text: "Nice" }), later: await ctx.db.insert("comments", { ...comment, platformCommentId: "c2", text: "Price?" }) };
  });
  expect((await tool("top_posts")).map((post: { text: string }) => post.text)).toEqual(["First", "Second"]);
  const [newest] = await tool("list_posts", { limit: 1 });
  expect((await tool("list_posts", { before: newest.publishedAt })).map((post: { text: string }) => post.text)).toEqual(["First"]);
  expect((await tool("get_post", { post_id: ids.first })).comments_list).toHaveLength(2);
  await tool("reply_to_comment", { comment_id: ids.comment, text: "Thanks" });
  await expect(tool("reply_to_comment", { comment_id: ids.comment, text: "Again" })).rejects.toThrow("still being sent");
  await expect(tool("set_comment_done", { comment_id: ids.comment })).rejects.toThrow("already has a reply");
  await tool("set_comment_done", { comment_id: ids.later });
  expect(await tool("list_comments")).toEqual([]);
  expect((await tool("list_comments", { open_only: false })).map((comment: { state: string }) => comment.state).sort()).toEqual(["done", "replied"]);

  const layout = await tool("save_home_layout", { widgets: [{ type: "goals" }, { type: "metric", size: "m", config: { metric: "likes" } }] });
  expect(layout.widgets).toMatchObject([{ type: "goals", size: "m" }, { type: "metric", size: "m", config: { metric: "likes", range: 28, platform: "all" } }]);
  expect(await me.query(api.layouts.get, {})).toEqual(layout.widgets);
  await expect(tool("save_home_layout", { widgets: [{ type: "clock" }] })).rejects.toThrow("type must be one of");

  await tool("save_draft", { text: "With a picture", account_ids: [linkedin], media_ids: [await upload()] });
  const draft = (await tool("list_drafts"))[0];
  await tool("save_draft", { draft_id: draft._id, text: "Without", account_ids: [linkedin], media_ids: [] });
  await tool("set_media_cleanup", { after_days: null });
  expect(await tool("get_media_cleanup")).toMatchObject({ afterDays: null, files: 1 });
  expect(await tool("clean_up_media")).toEqual({ deleted: 1, more: false });

  expect((await tool("connect_account", { platform: "x" })).sign_in_url).toStartWith("https://x.com/");
  await expect(tool("connect_account", { platform: "tiktok" })).rejects.toThrow("can't offer that sign-in yet");
  // The page after the sign-in asks the person to confirm whose BuddySocials this is.
  expect(await t.run(async (ctx) => (await ctx.db.query("connectAttempts").take(2)).map((attempt) => [attempt.ownerLabel, attempt.client]))).toEqual([["me•••@test.dev", "desktop"]]);
  await tool("disconnect_account", { account_id: linkedin });
  expect((await tool("list_accounts")).map((account: { platform: string }) => account.platform)).toEqual(["tiktok"]);
});

test("the content library can be planned and edited by an agent", async () => {
  const { tool, upload, as } = await setUp();
  const receiptOf = async (type: string) => ((await (await fetch((await tool("create_media_upload")).upload_url, { method: "POST", headers: { "content-type": type }, body: PIXEL })).json()) as { storageId: string }).storageId;
  const piece = {
    slug: "launch", title: "Launch", kind: "carousel", series: "Month one", notes: "See ![](/content/media/launch-sketch.png)", post_x: "Hello",
    files: [
      { name: "launch-1.png", role: "slide", media_id: await receiptOf("image/png"), text: "One" },
      { name: "launch-sketch.png", role: "note", media_id: await receiptOf("image/png") },
      { name: "launch.pdf", role: "download", media_id: await receiptOf("application/octet-stream"), mime_type: "application/pdf", text: "The plan" },
    ],
  };
  await tool("add_library_piece", piece);
  await expect(tool("add_library_piece", piece)).rejects.toThrow("already exists");
  await expect(tool("add_library_piece", { ...piece, slug: "other", files: [{ name: "x.png", role: "note", media_id: await upload() }] })).rejects.toThrow("The notes don't link to");
  expect(await tool("list_library", { stage: "draft" })).toMatchObject([{ slug: "launch", stage: "draft" }]);
  expect(await tool("list_library", { stage: "ready" })).toEqual([]);
  expect(await tool("get_library_file", { name: "launch.pdf" })).toMatchObject({ mimeType: "application/pdf" });

  await expect(tool("edit_library_piece", { slug: "launch", changes: { stage: "ready" }, base: {} })).rejects.toThrow("base needs stage");
  expect(await tool("edit_library_piece", { slug: "launch", changes: { stage: "ready", hook: "Look", series: "Month two" }, base: { stage: "draft", hook: "", series: "Month one" } })).toMatchObject({ stage: "ready", hook: "Look", series: "Month two", post_x: "Hello" });
  await expect(tool("edit_library_piece", { slug: "launch", changes: { stage: "released" }, base: { stage: "draft" } })).rejects.toThrow("Someone changed this");
  await expect(tool("edit_library_piece", { slug: "launch", changes: { slug: "x" }, base: {} })).rejects.toThrow("changes takes title");
  // It waits in Drafts for no account, so nothing can go out by itself.
  const [draft] = await tool("list_drafts");
  expect(draft).toMatchObject({ title: "Launch", status: "draft", targets: [], library_stage: "ready" });
  expect(draft.piece).toBeUndefined();
  const change = { draft_id: draft._id, text: "", account_ids: [], title: "Lift-off" };
  await expect(tool("save_draft", change)).rejects.toThrow("Pass base");
  await expect(tool("save_draft", { ...change, title: null, base: {} })).rejects.toThrow("Pass base");
  // The files a piece came with can be kept or taken off, as in the apps.
  const [slide] = (await tool("get_draft", { draft_id: draft._id })).media;
  const { title: _title, ...same } = change;
  await tool("save_draft", { ...same, media_ids: [slide.storageId] });
  expect((await tool("get_draft", { draft_id: draft._id })).media).toHaveLength(1);
  await tool("save_draft", { ...change, base: { title: "Launch", platform_text: { x: "Hello" } } });
  // An old copy can't undo that.
  await expect(tool("save_draft", { ...change, title: "Launch day", base: { title: "Launch", platform_text: { x: "Hello" } } })).rejects.toThrow();
  expect(await tool("get_library_piece", { slug: "launch" })).toMatchObject({ title: "Lift-off", post_x: "Hello" });
  await expect(tool("delete_draft", { draft_id: draft._id })).rejects.toThrow("Nothing was deleted.");
  const stranger = as("stranger").tool;
  expect(await stranger("list_library")).toEqual([]);
  await expect(stranger("get_library_file", { name: "launch.pdf" })).rejects.toThrow("no file");
  await expect(stranger("edit_library_piece", { slug: "launch", changes: { stage: "draft" }, base: { stage: "ready" } })).rejects.toThrow("no piece");
  await tool("delete_draft", { draft_id: draft._id, with_library_piece: true });
  expect(await tool("list_library")).toEqual([]);
});

test("a library file is never swapped for another with the same name", async () => {
  const { tool } = await setUp();
  const receiptOf = async (type: string) => ((await (await fetch((await tool("create_media_upload")).upload_url, { method: "POST", headers: { "content-type": type }, body: PIXEL })).json()) as { storageId: string }).storageId;
  await tool("add_library_piece", { slug: "launch", title: "Launch", kind: "carousel", series: "Month one", files: [{ name: "launch-1.png", role: "slide", media_id: await receiptOf("image/png"), text: "One" }] });
  // A new file is never swapped for an older one with its name, and sharing one is said on purpose.
  const twin = { slug: "twin", title: "Twin", kind: "carousel", series: "Month one" };
  await expect(tool("add_library_piece", { ...twin, files: [{ name: "launch-1.png", role: "slide", media_id: await receiptOf("image/png"), text: "Mine" }] })).rejects.toThrow("already has a file named launch-1.png");
  await tool("add_library_piece", { ...twin, files: [{ name: "launch-1.png", role: "slide", text: "Shared" }] });
  await expect(tool("add_library_file", { slug: "twin", name: "launch-1.png", media_id: await receiptOf("image/png") })).rejects.toThrow("Rename yours");
});

test("a date that can't be counted never reaches the goals", async () => {
  const { tool } = await setUp();
  const save = (start_day: string, end_day: string) => tool("save_goal", { metric: "views", target: 10, period: "range", start_day, end_day });
  await expect(save("2026-13-45", "2026-13-50")).rejects.toThrow("Pick a valid period.");
  await expect(save("2027-02-28", "2027-02-30")).rejects.toThrow("Pick a valid period.");
  await expect(save("2027-01-01", "9999-12-31")).rejects.toThrow("up to three years");
  await save("2027-01-01", "2027-12-31");
  expect((await tool("list_goals")).goals).toHaveLength(1);
});

test("a goal that stops repeating keeps its current week", async () => {
  const { t, tool } = await setUp();
  const { goal_id } = await tool("save_goal", { metric: "views", target: 10 });
  const now = (await tool("list_goals")).goals[0].window;
  await t.run((ctx) => ctx.db.patch("goals", goal_id, { startDay: "2026-11-02", endDay: "2026-11-08" }));
  await tool("save_goal", { goal_id, repeat: false });
  expect((await tool("list_goals")).goals[0]).toMatchObject({ repeat: false, window: now });
});

test("the best posts include the newest ones", async () => {
  const { t, tool, linkedin } = await setUp();
  await t.run(async (ctx) => {
    for (let n = 0; n < 450; n++) await ctx.db.insert("posts", { owner: "me", accountId: linkedin, platform: "linkedin", kind: "text", native: {}, lastSyncedAt: 0, platformPostId: `${n}`, publishedAt: Date.now() - (450 - n) * 1000, counters: { views: n } });
  });
  expect((await tool("top_posts", { limit: 1 }))[0].views).toBe(449);
});

test("a connect link always names whose dashboard it is for, and fits the account", async () => {
  const { t, tool, as } = await setUp();
  // Signed in, but never recorded under an email.
  await expect(as("nameless").tool("connect_account", { platform: "x" })).rejects.toThrow("sign in once with your email");
  await expect(t.withIdentity({ tokenIdentifier: "blank", subject: "blank", issuer: "test" }).action(api.connect.begin, { platform: "x" })).rejects.toThrow("sign in once with your email");
  expect(await t.run((ctx) => ctx.db.query("connectAttempts").take(5))).toEqual([]);
  Object.assign(process.env, { LINKEDIN_CLIENT_ID: "x", LINKEDIN_CLIENT_SECRET: "x", LINKEDIN_DMA_CLIENT_ID: "x", LINKEDIN_DMA_CLIENT_SECRET: "x" });
  const pageId = await t.run((ctx) => ctx.db.insert("accounts", { owner: "me", platform: "linkedin", source: "direct", app: "linkedinPages", platformAccountId: "urn:li:organization:1", handle: "co", displayName: "Co", status: "connected" }));
  await expect(tool("connect_account", { platform: "linkedin", access: "linkedin_posts", account_id: pageId })).rejects.toThrow("not a Page");
  for (const name of ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET", "LINKEDIN_DMA_CLIENT_ID", "LINKEDIN_DMA_CLIENT_SECRET"]) delete process.env[name];
});

test("nobody can read or change what belongs to someone else", async () => {
  const { t, me, tool, as, linkedin } = await setUp();
  const { product_id } = await tool("save_product", { url: "tidepool.app", ...TIDEPOOL });
  const { goal_id } = await tool("save_goal", { metric: "views", target: 1000 });
  const requestId = await me.mutation(api.agent.make, { productId: product_id, kind: "text" });
  const comment = await t.run(async (ctx) => {
    const postId = await ctx.db.insert("posts", { owner: "me", accountId: linkedin, platform: "linkedin", kind: "text", native: {}, lastSyncedAt: 0, platformPostId: "1", publishedAt: 1, counters: {} });
    return { postId, id: await ctx.db.insert("comments", { owner: "me", accountId: linkedin, platform: "linkedin", postId, platformCommentId: "c", authorName: "Ana", text: "Hi", publishedAt: 1, state: "open" }) };
  });
  const before = await t.run(async (ctx) => JSON.stringify([await ctx.db.query("products").take(9), await ctx.db.query("agentPosts").take(9), await ctx.db.query("goals").take(9), await ctx.db.query("comments").take(9), await ctx.db.query("accounts").take(9)]));
  const stranger = as("stranger").tool;
  const refused: [string, Record<string, unknown>][] = [
    ["save_product", { product_id, ...TIDEPOOL }],
    ["save_trends", { product_id, trends: [TREND] }],
    ["save_idea_post", { request_id: requestId, text: "Mine now" }],
    ["save_idea_post", { product_id, kind: "text", text: "Mine now" }],
    ["decline_request", { request_id: requestId, reason: "No" }],
    ["remove_product", { product_id }],
    ["save_goal", { goal_id, target: 1 }],
    ["get_post", { post_id: comment.postId }],
    ["reply_to_comment", { comment_id: comment.id, text: "Hi" }],
    ["set_comment_done", { comment_id: comment.id }],
    ["sync_accounts", { account_id: linkedin }],
    ["disconnect_account", { account_id: linkedin }],
    ["delete_all_my_data", { confirm_email: "me@test.dev" }],
    ["remove_request", { request_id: requestId }],
    ["delete_goal", { goal_id }],
  ];
  for (const [name, args] of refused) expect(await stranger(name, args).then(() => `${name} worked`, () => "refused")).toBe("refused");
  expect(await stranger("get_ideas")).toEqual({ requests: [], products: [], posts: [] });
  expect(await t.run(async (ctx) => JSON.stringify([await ctx.db.query("products").take(9), await ctx.db.query("agentPosts").take(9), await ctx.db.query("goals").take(9), await ctx.db.query("comments").take(9), await ctx.db.query("accounts").take(9)]))).toBe(before);
  await expect(t.action(api.mcp.call, { name: "list_accounts", args: {} })).rejects.toThrow("Sign in to continue.");
  // An ID of another kind gets a plain answer.
  await expect(tool("get_draft", { draft_id: goal_id })).rejects.toThrow(/isn't valid. Use an ID exactly as another tool returned it./);
});

test("deleting an account needs its own email and leaves nothing an agent can add to", async () => {
  const { t, me, tool } = await setUp();
  const { product_id } = await tool("save_product", { url: "tidepool.app", ...TIDEPOOL });
  const requestId = await me.mutation(api.agent.make, { productId: product_id, kind: "text" });
  await expect(tool("delete_all_my_data", { confirm_email: "someone@test.dev" })).rejects.toThrow("Nothing was deleted.");
  await tool("delete_all_my_data", { confirm_email: "Me@test.dev" });
  for (let step = 0; step < 9; step++) {
    for (let pass = 0; pass < 3; pass++) await t.mutation(internal.compliance.purgeOwner, { owner: "me", step });
    if (step === 0) expect(tool("save_idea_post", { request_id: requestId, text: "Late" })).rejects.toThrow("Request not found.");
  }
  expect(await t.run(async (ctx) => [await ctx.db.query("drafts").take(5), await ctx.db.query("products").take(5), await ctx.db.query("agentPosts").take(5), await ctx.db.query("accounts").take(5)])).toEqual([[], [], [], []]);
});
