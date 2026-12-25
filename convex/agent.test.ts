import { afterEach, beforeEach, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { receipt } from "../shared/files";
import { productUrl } from "../shared/agent";

const modules = {
  "./_generated/api.js": () => import("./_generated/api"),
  "./agent.ts": () => import("./agent"),
  "./agentWork.ts": () => import("./agentWork"),
  "./drafts.ts": () => import("./drafts"),
  "./media.ts": () => import("./media"),
};

// Its types need Vite, which this project doesn't have, so the name is kept from the type checker.
const RATE_LIMITER_TEST: string = "@convex-dev/rate-limiter/test";
const { register: registerRateLimiter } = (await import(RATE_LIMITER_TEST)) as { register: (t: unknown) => void };

const realFetch = globalThis.fetch;
const SECRET = "test-secret";
let modelCalls = 0;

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
    if (body.parseParams?.parser === "tiktok-feed") {
      const video = { url: "https://www.tiktok.com/@a/video/1", caption: "I missed a day", posted_at: new Date().toISOString(), view_count: 9000, like_count: 10, author: { username: "a" }, is_ad: false };
      return Response.json({ parsed: { data: { videos: [video, { ...video, url: "https://www.tiktok.com/@old/video/2", posted_at: "2024-01-01T00:00:00Z", view_count: 9e6 }] } } });
    }
    if (body.parseParams) return new Response("down", { status: 404 });
    return Response.json({ markdown: { data: "Tidepool shows your habits over the whole month. ".repeat(5) }, images: { data: [{ url: "https://tidepool.app/screen.png" }] }, metadata: { title: "Tidepool" } });
  }
  if (url.includes("/chat/completions")) {
    modelCalls++;
    return Response.json({ choices: [{ message: { content: JSON.stringify(ANSWERS[body.response_format.json_schema.name]) } }], usage: { cost: 0.01 } });
  }
  if (url.includes("openrouter.ai/api/v1/images")) return Response.json({ data: [{ b64_json: PIXEL, media_type: "image/png" }], usage: { cost: 0.04 } });
  if (url.startsWith("https://files.test/upload/")) {
    const bytes = new Uint8Array(init?.body as ArrayBuffer);
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
    return Response.json({ storageId: await receipt(SECRET, { key: new URL(url).pathname.split("/").pop()!, byteSize: bytes.byteLength, mimeType: "image/jpeg", sha256: null }) });
  }
  throw new Error(`Unexpected request to ${url}`);
}

beforeEach(() => {
  modelCalls = 0;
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
  let view = (await me.query(api.agent.overview, { now: Date.now() }))!;
  expect(view.products[0]).toMatchObject({ name: "Tidepool", url: "https://tidepool.app/", status: "ready", searching: false, trendsError: null });
  // Two sources were down, the 2024 post is too old, and the invented number is dropped.
  expect(view.products[0]!.trends[0]!.posts.map((post) => post.url)).toEqual(["https://www.tiktok.com/@a/video/1"]);

  const agentPostId = await me.mutation(api.agent.make, { productId, kind: "images", trendId: view.products[0]!.trends[0]!._id });
  await t.action(internal.agentWork.make, { agentPostId });
  view = (await me.query(api.agent.overview, { now: Date.now() }))!;
  expect(view.posts[0]).toMatchObject({ state: "ready", kind: "images", error: null });
  const [draft] = await me.query(api.drafts.list, {});
  expect(draft).toMatchObject({ _id: view.posts[0]!.draftId!, status: "draft", scheduledFor: null });
  expect(draft!.media.map((item) => item.mimeType)).toEqual(["image/jpeg", "image/jpeg"]);
  // Images go to LinkedIn and never to TikTok, which only takes video.
  expect(draft!.targets.map((target) => [target.platform, target.issues])).toEqual([["linkedin", []]]);
  expect(await t.run((ctx) => ctx.db.query("draftDeliveries").take(1))).toEqual([]);

  await me.mutation(api.drafts.remove, { draftId: draft!._id });
  expect((await me.query(api.agent.overview, { now: Date.now() }))!.posts).toEqual([]);
});

test("written posts lose hashtags, and spending stops at the daily limit", async () => {
  const { t, me, productId } = await setUp();
  const first = await me.mutation(api.agent.make, { productId, kind: "text", format: "question" });
  await t.action(internal.agentWork.make, { agentPostId: first });
  const [draft] = await me.query(api.drafts.list, {});
  expect(draft!.platformText.x).toBe("One missed day isn't failure.");
  // Page, trends and one post at a cent each: the estimates were replaced with the real cost.
  expect((await t.run((ctx) => ctx.db.query("agentSpend").take(5))).map((row) => row.usd.toFixed(2))).toEqual(["0.03"]);

  process.env.AGENT_DAILY_USD = "0.05";
  const calls = modelCalls;
  const second = await me.mutation(api.agent.make, { productId, kind: "text" });
  await t.action(internal.agentWork.make, { agentPostId: second });
  const view = (await me.query(api.agent.overview, { now: Date.now() }))!;
  expect(view.posts.find((post) => post._id === second)).toMatchObject({ state: "failed", error: "The agent has done all it can for today. It starts again tomorrow." });
  expect(modelCalls).toBe(calls);
});

test("nobody can use someone else's product, and only public pages are read", async () => {
  const { t, productId } = await setUp();
  const other = t.withIdentity({ tokenIdentifier: "other", subject: "other", issuer: "test" });
  expect(other.mutation(api.agent.make, { productId, kind: "text" })).rejects.toThrow("Product not found.");
  expect(other.mutation(api.agent.removeProduct, { productId })).rejects.toThrow("Product not found.");
  expect((await other.query(api.agent.overview, { now: Date.now() }))!.products).toEqual([]);
  expect(["http://localhost:3000", "https://127.0.0.1/", "https://10.0.0.1", "file:///etc/passwd", "https://a:b@x.com", "printer.local", "hello"].map(productUrl)).toEqual(Array(7).fill(null));
  expect(productUrl(" Example.com/app#top ")).toBe("https://example.com/app");
});
