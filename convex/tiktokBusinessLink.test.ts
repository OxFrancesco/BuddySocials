import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { convexTest } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

// Linking schedules a sync, which would call TikTok. With fake timers it never starts.
beforeAll(() => void jest.useFakeTimers());
afterAll(() => void jest.useRealTimers());

const modules = {
  "./_generated/api.js": () => import("./_generated/api"),
  "./accounts.ts": () => import("./accounts"),
  "./connectStore.ts": () => import("./connectStore"),
  "./ingest.ts": () => import("./ingest"),
};
const sealed = (name: string) => ({ keyId: "k", iv: name, ciphertext: name });

/** Two TikTok accounts for one owner, each with a main token and one video. */
async function setup() {
  const t = convexTest(schema, modules);
  const add = (owner: string, name: string, videoId: string | null) =>
    t.run(async (ctx) => {
      const accountId = await ctx.db.insert("accounts", {
        owner, platform: "tiktok", source: "direct", platformAccountId: `login-${name}`, handle: name, displayName: name, status: "connected",
      });
      await ctx.db.insert("credentials", { accountId, purpose: "primary", ...sealed(`main-${name}`), updatedAt: 0 });
      if (videoId !== null) {
        await ctx.db.insert("posts", {
          owner, accountId, platform: "tiktok", platformPostId: videoId, kind: "video", publishedAt: 0, counters: { views: 5 }, native: {}, lastSyncedAt: 0,
        });
      }
      return accountId;
    });
  return { t, add, a: await add("me", "Same Name", "v-a"), b: await add("me", "Same Name", "v-b") };
}

test("the account is recognised by its videos, even when two share a name", async () => {
  const { t, a, b } = await setup();
  await t.mutation(internal.connectStore.storeTikTokBusiness, { owner: "me", name: "Same Name", videoIds: ["v-b"], sealed: sealed("biz") });
  const [first, second] = await t.run((ctx) => Promise.all([ctx.db.get("accounts", a), ctx.db.get("accounts", b)]));
  expect([first?.tiktokBusinessConnected, second?.tiktokBusinessConnected]).toEqual([undefined, true]);
});

test("signing in with a different account than the one picked links nothing", async () => {
  const { t, a } = await setup();
  const link = (accountId: Id<"accounts">, owner = "me") =>
    t.mutation(internal.connectStore.storeTikTokBusiness, { owner, accountId, name: "Same Name", videoIds: ["v-b"], sealed: sealed("biz") });
  expect(await link(a)).toBeNull();
  expect(await link(a, "someone-else")).toBeNull();
  expect(await t.run((ctx) => ctx.db.query("credentials").collect())).toHaveLength(2);
});

test("a new account without videos is matched by name", async () => {
  const { t, add } = await setup();
  const fresh = await add("you", "Fresh", null);
  const result = await t.mutation(internal.connectStore.storeTikTokBusiness, { owner: "you", accountId: fresh, name: "fresh", videoIds: [], sealed: sealed("biz") });
  expect(result).toEqual({ handle: "Fresh" });
});

test("the main token and the business token never replace each other", async () => {
  const { t, a } = await setup();
  const link = { owner: "me", accountId: a, name: "Same Name", videoIds: ["v-a"] };
  await t.mutation(internal.connectStore.storeTikTokBusiness, { ...link, sealed: sealed("biz-1") });
  await t.mutation(internal.connectStore.replaceCredential, { accountId: a, purpose: "tiktokBusiness", sealed: sealed("biz-2") });
  await t.mutation(internal.connectStore.replaceCredential, { accountId: a, sealed: sealed("main-2") });
  const loaded = await t.query(internal.accounts.getInternal, { accountId: a });
  expect([loaded?.sealed?.iv, loaded?.businessSealed?.iv, loaded?.dmaSealed]).toEqual(["main-2", "biz-2", null]);
  await t.mutation(internal.connectStore.clearTikTokBusiness, { accountId: a });
  const cleared = await t.query(internal.accounts.getInternal, { accountId: a });
  expect([cleared?.sealed?.iv, cleared?.businessSealed, cleared?.account.tiktokBusinessConnected]).toEqual(["main-2", null, false]);
});

test("empty insights keep the last ones, and disconnecting deletes them", async () => {
  const { t, a } = await setup();
  const store = (retention: { second: number; share: number }[]) =>
    t.mutation(internal.ingest.insights, { accountId: a, takenAt: 1, rows: [{ platformPostId: "v-a", retention, sources: [{ name: "For You", share: 1 }] }] });
  await store([{ second: 0, share: 1 }]);
  await store([]);
  expect((await t.run((ctx) => ctx.db.query("postInsights").collect())).map((row) => row.retention)).toEqual([[{ second: 0, share: 1 }]]);
  await t.mutation(internal.accounts.purgeAccountData, { accountId: a });
  expect(await t.run((ctx) => ctx.db.query("postInsights").collect())).toEqual([]);
});

test("settled days replace views but keep followers and saves", async () => {
  const { t, a } = await setup();
  await t.run((ctx) =>
    ctx.db.insert("dailyStats", { owner: "me", accountId: a, platform: "tiktok", day: "2026-12-01", views: 4339, likes: 97, comments: 1, shares: 9, saves: 3, followers: 2, fromReport: false }),
  );
  await t.mutation(internal.ingest.settledDays, { accountId: a, rows: [{ day: "2026-12-01", views: 168, likes: 4, comments: 1, shares: 0 }] });
  const [day] = await t.run((ctx) => ctx.db.query("dailyStats").collect());
  expect(day).toMatchObject({ views: 168, likes: 4, shares: 0, saves: 3, followers: 2, fromReport: true });
});
