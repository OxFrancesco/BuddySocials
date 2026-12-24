import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { backgroundWait } from "./accounts";
import { loadGoals } from "./goals";
import schema from "./schema";

// Claiming a sync schedules it, which would call the platforms. With fake timers it never starts.
beforeAll(() => void jest.useFakeTimers());
afterAll(() => void jest.useRealTimers());

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const modules = {
  "./_generated/api.js": () => import("./_generated/api"),
  "./accounts.ts": () => import("./accounts"),
  "./compliance.ts": () => import("./compliance"),
  "./ingest.ts": () => import("./ingest"),
};
const account = {
  owner: "me", platform: "tiktok" as const, source: "direct" as const, platformAccountId: "1", handle: "me", displayName: "Me", status: "connected" as const,
};

test("storing posts leaves a digest the next sync can compare with, and deleting the account removes it", async () => {
  const t = convexTest(schema, modules);
  const accountId = await t.run((ctx) => ctx.db.insert("accounts", account));
  const post = { platformPostId: "_p", kind: "video", publishedAt: 0, counters: { views: 5, comments: 1 }, native: {} };
  await t.mutation(internal.ingest.posts, { accountId, takenAt: 1000, deltaDaily: true, posts: [post, { ...post, platformPostId: "q" }] });
  await t.mutation(internal.ingest.posts, { accountId, takenAt: 2000, deltaDaily: true, posts: [{ ...post, counters: { views: 9, comments: 1 } }] });
  const digest = await t.query(internal.ingest.digest, { accountId });
  expect(digest.map(({ id, at }) => [id, at])).toEqual([["q", 1000], ["_p", 2000]]);

  await t.mutation(internal.accounts.purgeAccountData, { accountId });
  await t.mutation(internal.accounts.purgeAccountData, { accountId });
  expect(await t.query(internal.ingest.digest, { accountId })).toEqual([]);
});

test("accounts sync hourly in use and daily after a week away", () => {
  const now = Date.now();
  const wait = ({ openedAt, ...fields }: Partial<Doc<"accounts">>) =>
    backgroundWait({ ...account, _id: "a", _creationTime: now - 30 * DAY, ...fields } as Doc<"accounts">, openedAt, now) / MINUTE;
  expect(wait({ openedAt: now - DAY })).toBe(55);
  expect(wait({ openedAt: now - DAY, platform: "x" })).toBe(120);
  expect(wait({ openedAt: now - DAY, status: "error", consecutiveErrors: 3 })).toBe(180);
  expect(wait({ openedAt: now - 8 * DAY })).toBe(24 * 60 - 5);
  expect(wait({})).toBe(24 * 60 - 5);
  expect(wait({ status: "error", consecutiveErrors: 1 })).toBe(24 * 60 - 5);
  expect(wait({ _creationTime: now - HOUR })).toBe(55);
});

test("the background job only claims accounts that are due", async () => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const add = (fields: Partial<Doc<"accounts">>) => t.run((ctx) => ctx.db.insert("accounts", { ...account, ...fields }));
  const ids = [
    await add({ openedAt: now, lastSyncedAt: now - 30 * MINUTE }),
    await add({ openedAt: now, lastSyncedAt: now - 60 * MINUTE }),
    await add({ openedAt: now - 8 * DAY, lastSyncedAt: now - 20 * HOUR }),
  ];
  await t.mutation(internal.accounts.syncDue, {});
  expect(await t.run(async (ctx) => (await ctx.db.query("syncStates").collect()).map((state) => state.accountId))).toEqual([ids[1]!]);
});

test("an ordinary sync leaves the account row alone, and the app still sees it start and end", async () => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const id = await t.run((ctx) => ctx.db.insert("accounts", { ...account, followers: 7, consecutiveErrors: 0, lastSyncedAt: now - HOUR, openedAt: now }));
  const read = async () => ({
    row: await t.run((ctx) => ctx.db.get("accounts", id)),
    seen: (await t.withIdentity({ tokenIdentifier: "me" }).query(api.accounts.list, {}))[0]!,
  });
  const before = await read();
  expect(before.seen).toMatchObject({ status: "connected", syncStartedAt: null, lastSyncedAt: now - HOUR });
  await t.mutation(internal.accounts.syncDue, {});
  const { seen } = await read();
  expect([seen.status, seen.lastSyncedAt]).toEqual(["syncing", now - HOUR]);
  await t.mutation(internal.accounts.finishSync, { accountId: id, syncStartedAt: seen.syncStartedAt!, followers: 7 });
  const after = await read();
  expect(after.seen).toMatchObject({ status: "connected", syncStartedAt: null });
  expect(after.seen.lastSyncedAt).toBeGreaterThanOrEqual(now);
  expect(after.row).toEqual(before.row);
  await t.mutation(internal.accounts.finishSync, { accountId: id, followers: 9 });
  expect((await read()).seen.followers).toBe(9);
});

test("a sync that dies doesn't hide that an account needs a new sign-in", async () => {
  const t = convexTest(schema, modules);
  const id = await t.run((ctx) => ctx.db.insert("accounts", { ...account, status: "reconnect" }));
  await t.run((ctx) => ctx.db.insert("syncStates", { owner: "me", accountId: id, startedAt: Date.now() - 3 * MINUTE }));
  const me = t.withIdentity({ tokenIdentifier: "me" });
  await t.mutation(internal.accounts.syncDue, {});
  expect((await me.query(api.accounts.list, {}))[0]).toMatchObject({ status: "reconnect", syncStartedAt: null });
});

test.each(["metaDeauthorize", "metaDeletion"] as const)("a sync still running after %s can't reconnect the account", async (callback) => {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const id = await t.run((ctx) => ctx.db.insert("accounts", { ...account, platform: "instagram", platformAccountId: "ig", openedAt: now, lastSyncedAt: now - HOUR }));
  await t.mutation(internal.accounts.syncDue, {});
  const claim = (await t.run((ctx) => ctx.db.query("syncStates").first()))!.startedAt!;
  await t.mutation(internal.compliance[callback], { source: "instagram", userId: "ig" });
  await t.mutation(internal.accounts.finishSync, { accountId: id, syncStartedAt: claim });
  expect((await t.run((ctx) => ctx.db.get("accounts", id)))?.status).toBe("reconnect");
});

test("goals that share days get the same totals from one read as they did from their own", async () => {
  const t = convexTest(schema, modules);
  const goals = await t.run(async (ctx) => {
    const accountId = await ctx.db.insert("accounts", account);
    for (const [day, views, platform] of [["2026-11-30", 50, "tiktok"], ["2026-12-08", 100, "tiktok"], ["2026-12-16", 7, "tiktok"], ["2026-12-16", 20, "youtube"], ["2026-12-25", 999, "tiktok"]] as const) {
      await ctx.db.insert("dailyStats", { owner: "me", accountId, platform, day, views, likes: 1, comments: 0, shares: 0, saves: 0, followers: 0, fromReport: false });
    }
    const base = { owner: "me", target: 100, repeat: false, createdAt: Date.parse("2026-12-01"), startDay: "2026-12-14", endDay: "2026-12-20" };
    await ctx.db.insert("goals", { ...base, metric: "views", platform: "all", period: "week", repeat: true });
    await ctx.db.insert("goals", { ...base, metric: "views", platform: "tiktok", period: "range", startDay: "2026-12-10", endDay: "2026-12-31" });
    await ctx.db.insert("goals", { ...base, metric: "likes", platform: "all", period: "range", startDay: "2026-11-01", endDay: "2026-11-30" });
    await ctx.db.insert("goals", { ...base, metric: "views", platform: "all", period: "range", startDay: "2027-01-01", endDay: "2027-01-31" });
    return (await loadGoals(ctx, "me", "2026-12-18")).goals;
  });
  const value = (start: string) => goals.filter((goal) => goal.window.start === start).map((goal) => [goal.value, goal.streak]);
  expect(value("2026-12-14")).toEqual([[27, 1]]);
  expect(value("2026-12-10")).toEqual([[7, 0]]);
  expect(value("2026-11-01")).toEqual([[1, 0]]);
  expect(value("2027-01-01")).toEqual([[0, 0]]);
});
