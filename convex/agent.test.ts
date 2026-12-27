import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { receipt } from "../shared/files";
import { isGooglePage, productUrl, settleOverview } from "../shared/agent";

const modules = {
  "./_generated/api.js": () => import("./_generated/api"),
  "./agent.ts": () => import("./agent"),
  "./agentWork.ts": () => import("./agentWork"),
  "./drafts.ts": () => import("./drafts"),
  "./media.ts": () => import("./media"),
  "./compliance.ts": () => import("./compliance"),
};

// Its types need Vite, which this project doesn't have, so the name is kept from the type checker.
const RATE_LIMITER_TEST: string = "@convex-dev/rate-limiter/test";
const { register: registerRateLimiter } = (await import(RATE_LIMITER_TEST)) as { register: (t: unknown) => void };

// Each request schedules its work, which the tests run by hand. With fake timers the scheduled copy never starts.
beforeAll(() => void jest.useFakeTimers());
afterAll(() => void jest.useRealTimers());

const realFetch = globalThis.fetch;
const SECRET = "test-secret";
let modelCalls = 0;
/** Every request that reached an AI model. */
let asked: any[] = [];
let webCalls = 0;
/** Runs while the writer is working, to change things under it. */
let meanwhile: (() => Promise<unknown>) | null = null;

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const ANSWERS: Record<string, unknown> = {
  product: { name: "Tidepool", summary: "Tracks habits over a month.", audience: "Busy people", problem: "Streaks reset", facts: ["Shows the whole month"], searches: ["habit tracker"] },
  // 99 isn't on the list, so the writer made it up.
  trends: { trends: [{ title: "Missed days", why: "Everyone has them.", angle: "Show the month.", format: "relatable", posts: [0, 99] }] },
  posts: { title: "Missed a day", x: "One missed day isn't failure. #habits", linkedin: "One missed day isn't failure.", facebook: "Which habit is hardest to restart?" },
  image_set: {
    title: "Missed a day", person: "A woman of 30 with short hair.", instagram: "You missed yesterday.", facebook: "You missed yesterday.", linkedin: "You missed yesterday.",
    slides: [{ text: "You missed yesterday", scene: "A kitchen.", showsProduct: false }, { text: "One off day", scene: "A desk.", showsProduct: true }],
  },
};

/** Stands in for the paid services and the file Worker. */
async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
  if (url.includes("cdn.jsdelivr.net")) return realFetch(input, init);
  if (url.includes("context.dev")) {
    webCalls++;
    if (body.parseParams?.parser === "tiktok-feed") {
      const video = { url: "https://www.tiktok.com/@a/video/1", caption: "I missed a day", posted_at: new Date().toISOString(), view_count: 9000, like_count: 10, author: { username: "a" }, is_ad: false };
      return Response.json({ parsed: { data: { videos: [video, { ...video, url: "https://www.tiktok.com/@old/video/2", posted_at: "2024-01-01T00:00:00Z", view_count: 9e6 }] } } });
    }
    if (body.parseParams) return new Response("down", { status: 404 });
    return Response.json({ markdown: { data: "Tidepool shows your habits over the whole month. ".repeat(5) }, images: { data: [{ url: "https://tidepool.app/screen.png" }] }, metadata: { title: "Tidepool" } });
  }
  if (url.includes("/chat/completions")) {
    modelCalls++;
    expect(JSON.stringify(body.response_format)).not.toContain('"additionalProperties":true');
    asked.push(body);
    await meanwhile?.();
    return Response.json({ choices: [{ message: { content: JSON.stringify(ANSWERS[body.response_format.json_schema.name]) } }], usage: { cost: 0.01 } });
  }
  if (url.includes("openrouter.ai/api/v1/images")) asked.push(body);
  if (url.includes("openrouter.ai/api/v1/images")) return Response.json({ data: [{ b64_json: PIXEL, media_type: "image/png" }], usage: { cost: 0.04 } });
  if (url.startsWith("https://files.test/upload/")) {
    const bytes = new Uint8Array(init?.body as ArrayBuffer);
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
    return Response.json({ storageId: await receipt(SECRET, { key: new URL(url).pathname.split("/").pop()!, byteSize: bytes.byteLength, mimeType: "image/jpeg", sha256: null }) });
  }
  throw new Error(`Unexpected request to ${url}`);
}

beforeEach(() => {
  asked = [];
  modelCalls = 0;
  webCalls = 0;
  meanwhile = null;
  globalThis.fetch = fakeFetch as typeof fetch;
  Object.assign(process.env, { OPENROUTER_API_KEY: "k", CONTEXT_DEV_API_KEY: "k", MEDIA_URL: "https://files.test", MEDIA_SECRET: SECRET });
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of ["OPENROUTER_API_KEY", "CONTEXT_DEV_API_KEY", "MEDIA_URL", "MEDIA_SECRET", "AGENT_DAILY_USD"]) delete process.env[name];
});

async function setUp() {
  const t = convexTest(schema, modules);
  registerRateLimiter(t);
  const me = t.withIdentity({ tokenIdentifier: "me", subject: "me", issuer: "test" });
  const productId = await me.mutation(api.agent.addProduct, { url: "tidepool.app" });
  await t.action(internal.agentWork.read, { productId });
  await t.action(internal.agentWork.findTrends, { productId });
  const account = { owner: "me", source: "direct" as const, handle: "me", displayName: "Me", status: "connected" as const };
  await t.run(async (ctx) => {
    await ctx.db.insert("accounts", { ...account, platform: "linkedin", platformAccountId: "1" });
    await ctx.db.insert("accounts", { ...account, platform: "tiktok", platformAccountId: "2" });
  });
  return { t, me, productId };
}

test("a link becomes trends backed by real posts, then an image set that waits as a draft", async () => {
  const { t, me, productId } = await setUp();
  let view = (await me.query(api.agent.overview, {}))!;
  expect(view.products[0]).toMatchObject({ name: "Tidepool", url: "https://tidepool.app/", status: "ready", searchingSince: null, trendsError: null });
  // One source was down, the 2024 post is too old, and the invented number is dropped.
  expect(view.products[0]!.trends[0]!.posts.map((post) => post.url)).toEqual(["https://www.tiktok.com/@a/video/1"]);

  const agentPostId = await me.mutation(api.agent.make, { productId, kind: "images", trendId: view.products[0]!.trends[0]!._id });
  await t.action(internal.agentWork.make, { agentPostId });
  view = (await me.query(api.agent.overview, {}))!;
  expect(view.posts[0]).toMatchObject({ state: "ready", kind: "images", error: null });
  const [draft] = await me.query(api.drafts.list, {});
  expect(draft).toMatchObject({ _id: view.posts[0]!.draftId!, status: "draft", scheduledFor: null });
  expect(draft!.media.map((item) => item.mimeType)).toEqual(["image/jpeg", "image/jpeg"]);
  // Images go to LinkedIn and never to TikTok, which only takes video.
  expect(draft!.targets.map((target) => [target.platform, target.issues])).toEqual([["linkedin", []]]);
  expect(await t.run((ctx) => ctx.db.query("draftDeliveries").take(1))).toEqual([]);

  await me.mutation(api.drafts.remove, { draftId: draft!._id });
  expect((await me.query(api.agent.overview, {}))!.posts).toEqual([]);
});

test("written posts lose hashtags, and spending stops at the daily limit", async () => {
  const { t, me, productId } = await setUp();
  const first = await me.mutation(api.agent.make, { productId, kind: "text", format: "question" });
  await t.action(internal.agentWork.make, { agentPostId: first });
  const [draft] = await me.query(api.drafts.list, {});
  expect(draft!.platformText.x).toBe("One missed day isn't failure.");
  // Three cents of writing, one page and two lookups: the estimates were replaced with the real cost.
  expect((await t.run((ctx) => ctx.db.query("agentSpend").take(5))).map((row) => row.usd.toFixed(3))).toEqual(["0.039"]);

  process.env.AGENT_DAILY_USD = "0.05";
  const calls = modelCalls;
  const second = await me.mutation(api.agent.make, { productId, kind: "text" });
  await t.action(internal.agentWork.make, { agentPostId: second });
  const view = (await me.query(api.agent.overview, {}))!;
  expect(view.posts.find((post) => post._id === second)).toMatchObject({ state: "failed", error: "You've reached today's limit. Try again tomorrow." });
  expect(modelCalls).toBe(calls);

  // Looking for trends costs money too, so it stops before the first lookup.
  const lookups = webCalls;
  await t.action(internal.agentWork.findTrends, { productId });
  expect(webCalls).toBe(lookups);
});

test("AI models get a person's own posts from four networks, without stats, and may not train on them", async () => {
  const { t, me, productId } = await setUp();
  await t.run(async (ctx) => {
    const accounts = await ctx.db.query("accounts").take(5);
    for (const [index, platform] of (["linkedin", "x", "youtube", "tiktok"] as const).entries()) {
      await ctx.db.insert("posts", {
        owner: "me", accountId: accounts[0]!._id, platform, platformPostId: `p${index}`, kind: "text", text: `My own ${platform} words`,
        publishedAt: Date.now() - index, counters: { views: 98765 + index }, native: {}, lastSyncedAt: Date.now(),
      });
    }
  });
  for (const kind of ["text", "images"] as const) {
    asked = [];
    const agentPostId = await me.mutation(api.agent.make, { productId, kind });
    await t.action(internal.agentWork.make, { agentPostId });
    const sent = JSON.stringify(asked);
    expect(["linkedin", "x", "youtube", "tiktok"].filter((platform) => sent.includes(`My own ${platform} words`))).toEqual(["linkedin", "x"]);
    expect(sent).not.toContain("9876");
    expect(asked.map((body) => body.provider.data_collection)).toEqual(kind === "text" ? ["deny"] : ["deny", "deny", "deny"]);
  }
});

test("nobody can use someone else's product, and only public pages are read", async () => {
  const { t, productId } = await setUp();
  const other = t.withIdentity({ tokenIdentifier: "other", subject: "other", issuer: "test" });
  expect(other.mutation(api.agent.make, { productId, kind: "text" })).rejects.toThrow("Product not found.");
  expect(other.mutation(api.agent.removeProduct, { productId })).rejects.toThrow("Product not found.");
  expect((await other.query(api.agent.overview, {}))!.products).toEqual([]);
  expect(["http://localhost:3000", "https://127.0.0.1/", "https://10.0.0.1", "file:///etc/passwd", "https://a:b@x.com", "printer.local", "hello"].map(productUrl)).toEqual(Array(7).fill(null));
  expect(productUrl(" Example.com/app#top ")).toBe("https://example.com/app");
  const google = ["https://play.google.com/store/apps/details?id=a", "https://www.youtube.com/@a", "https://youtu.be/a", "https://sites.google.com/view/a", "https://www.google.co.uk/a"];
  expect(google.filter((url) => !isGooglePage(url))).toEqual([]);
  expect(["https://tidepool.app/", "https://notgoogle.com/", "https://google.tidepool.app/", "https://apps.apple.com/app/id1"].filter(isGooglePage)).toEqual([]);
  expect(t.withIdentity({ tokenIdentifier: "me", subject: "me", issuer: "test" }).mutation(api.agent.addProduct, { url: google[0]! })).rejects.toThrow("Ideas can't read Google Play");
});

test("deleting the account while a post is being made leaves nothing behind", async () => {
  const { t, me, productId } = await setUp();
  const agentPostId = await me.mutation(api.agent.make, { productId, kind: "images" });
  meanwhile = async () => {
    for (let step = 0; step < 9; step++) for (let pass = 0; pass < 3; pass++) await t.mutation(internal.compliance.purgeOwner, { owner: "me", step });
  };
  await t.action(internal.agentWork.make, { agentPostId });
  const left = await t.run(async (ctx) => ({
    drafts: await ctx.db.query("drafts").take(5),
    uploads: await ctx.db.query("uploads").take(5),
    products: await ctx.db.query("products").take(5),
    posts: await ctx.db.query("agentPosts").take(5),
    spend: await ctx.db.query("agentSpend").take(5),
  }));
  expect(left).toEqual({ drafts: [], uploads: [], products: [], posts: [], spend: [] });
});

test("a post that finishes in the middle of an account deletion goes with it", async () => {
  // The draft is saved after each step of the deletion in turn, so no gap between two steps is left untried.
  for (let gap = 0; gap < 9; gap++) {
    const { t, me, productId } = await setUp();
    const agentPostId = await me.mutation(api.agent.make, { productId, kind: "text" });
    // A double press asks for the same post.
    expect(await me.mutation(api.agent.make, { productId, kind: "text" })).toBe(agentPostId);
    for (let step = 0; step < 9; step++) {
      for (let pass = 0; pass < 3; pass++) await t.mutation(internal.compliance.purgeOwner, { owner: "me", step });
      if (step === gap) await t.mutation(internal.agent.finishPost, { agentPostId, title: "Late", text: "Late", platformText: {}, mediaIds: [] });
    }
    expect(await t.run((ctx) => ctx.db.query("drafts").take(5))).toEqual([]);
  }
});

test("a page that stopped loading shows as failed and can be tried again", async () => {
  const { t, me, productId } = await setUp();
  const old = Date.now() - 20 * 60_000;
  await t.run((ctx) => ctx.db.patch("products", productId, { status: "reading", createdAt: old }));
  const view = settleOverview((await me.query(api.agent.overview, {}))!, Date.now());
  expect(view.products[0]).toMatchObject({ status: "failed", error: "Stopped before finishing. Try again." });
  await me.mutation(api.agent.addProduct, { url: "tidepool.app" });
  expect((await t.run((ctx) => ctx.db.get("products", productId)))!.createdAt).toBeGreaterThan(old);
});
