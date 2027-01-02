import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { isPrimary } from "./connectStore";
import { optionalOwner, requireOwner } from "./lib/owner";
import { enforceRateLimit, tryRateLimit } from "./lib/rateLimits";
import { clearDeadClaim, dropSyncTimes, isRunning, lastAttempt, ownerSyncTimes, setSyncTimes, syncTimes } from "./lib/syncState";
import { PLATFORMS } from "../shared/platforms";

const MINUTE = 60_000;
/** Cooldowns for automatic sync when the user opens or returns to the app. The app asks every 3 minutes. */
const OPEN_SYNC_COOLDOWN_MS = 5 * MINUTE;
const OPEN_SYNC_X_COOLDOWN_MS = 10 * MINUTE;
const OPEN_SYNC_ERROR_COOLDOWN_MS = 2 * MINUTE;

/** Background sync: hourly while the owner uses the app, once a day after a week away. Opening it syncs at once. */
const BACKGROUND_SYNC_MS = 55 * MINUTE;
const BACKGROUND_SYNC_X_MS = 120 * MINUTE;
const AWAY_AFTER_MS = 7 * 24 * 60 * MINUTE;
const AWAY_SYNC_MS = 24 * 60 * MINUTE - 5 * MINUTE;

/** Transient errors auto-retry after 45s, then 3m, before falling back to the periodic schedule. */
const RETRY_DELAYS_MS = [45_000, 3 * MINUTE] as const;

/**
 * Marks the account as syncing and starts the sync, unless one is already running.
 * Every sync starts here, so two never run for the same account and race on token refresh.
 */
async function claimSync(
  ctx: MutationCtx,
  account: Doc<"accounts">,
  backfill: boolean,
  options: { dmaRetry?: number; refreshComments?: boolean; opened?: boolean } = {},
): Promise<boolean> {
  const now = Date.now();
  if (isRunning(await syncTimes(ctx, account), now)) return false;
  await setSyncTimes(ctx, account, { startedAt: now, ...(options.opened ? { openedAt: now } : {}) });
  await ctx.scheduler.runAfter(0, internal.sync.syncAccount, {
    accountId: account._id,
    backfill,
    syncStartedAt: now,
    ...(options.dmaRetry !== undefined ? { dmaRetry: options.dmaRetry } : {}),
    ...(options.refreshComments ? { refreshComments: true } : {}),
  });
  return true;
}

async function listFor(ctx: QueryCtx, owner: string) {
  const accounts = await ctx.db
    .query("accounts")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .take(20);
  const times = await ownerSyncTimes(ctx, owner, accounts);
  return accounts.map((account, index) => {
    const { startedAt, syncedAt } = times[index]!;
    const clean = (value: string) => value.replace(/\s+/g, " ").trim();
    const publishOnly =
      account.platform === "linkedin" &&
      account.platformAccountId.startsWith("urn:li:person:") &&
      account.dmaConnected !== true &&
      account.scopes !== undefined &&
      account.scopes.length > 0 &&
      !account.scopes.includes("r_member_social") &&
      !account.scopes.includes("r_dma_portability_self_serve") &&
      !account.scopes.includes("r_dma_portability_3rd_party");
    return {
      _id: account._id,
      platform: account.platform,
      source: account.source,
      handle: clean(account.handle),
      displayName: clean(account.displayName),
      status: startedAt !== undefined ? ("syncing" as const) : account.status,
      syncStartedAt: startedAt ?? null,
      followers: account.followers ?? null,
      lastSyncedAt: syncedAt ?? null,
      lastError: account.lastError ?? null,
      limited: account.limited ?? null,
      publishOnly,
      dmaConnected: account.dmaConnected === true,
      tiktokBusinessConnected: account.tiktokBusinessConnected === true,
      /** "page" for LinkedIn company Pages, so a reconnect goes through the Pages sign-in. */
      kind: account.app === "linkedinPages" ? ("page" as const) : ("profile" as const),
    };
  });
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const owner = await optionalOwner(ctx);
    return owner === null ? [] : await listFor(ctx, owner);
  },
});

// The MCP server has already verified who is calling, so these take the owner directly.

export const listInternal = internalQuery({
  args: { owner: v.string() },
  handler: async (ctx, args) => listFor(ctx, args.owner),
});

/**
 * Takes away the made-up accounts that older versions could add, with everything synced for them.
 * Run it once on each deployment: `bunx convex run accounts:purgeDemo`. After that, "demo" can leave the schema.
 */
export const purgeDemo = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("accounts").paginate({ numItems: 200, cursor: args.cursor ?? null });
    let removed = 0;
    for (const account of page.page) {
      if (account.source !== "demo") continue;
      await ctx.db.delete("accounts", account._id);
      await ctx.scheduler.runAfter(0, internal.accounts.purgeAccountData, { accountId: account._id });
      removed += 1;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.accounts.purgeDemo, { cursor: page.continueCursor });
    return { removed, done: page.isDone };
  },
});

/** Brings a post that just went out into Published. A sync already running may have read the list before, so this tries once more after it. */
export const syncAfterPost = internalMutation({
  args: { accountId: v.id("accounts"), last: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null || account.status === "reconnect") return;
    const started = await claimSync(ctx, account, false);
    if (!started && !args.last) await ctx.scheduler.runAfter(90_000, internal.accounts.syncAfterPost, { accountId: account._id, last: true });
  },
});

async function syncNowFor(ctx: MutationCtx, owner: string, accountId: Id<"accounts"> | undefined) {
  const now = Date.now();
  const accounts = await ctx.db
    .query("accounts")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .take(20);
  const targets = accounts.filter((account) => {
    if (accountId !== undefined && account._id !== accountId) return false;
    // A dead sign-in can't sync; only an explicit request for that account retries it.
    if (account.status === "reconnect" && accountId === undefined) return false;
    return true;
  });
  const times = await ownerSyncTimes(ctx, owner, targets);
  const claimable = targets.filter((_, index) => !isRunning(times[index]!, now));
  const alreadySyncing = targets.length - claimable.length;
  if (claimable.length === 0) return { started: 0, alreadySyncing };
  await enforceRateLimit(ctx, "sync", owner);
  let started = 0;
  for (const account of claimable) {
    if (await claimSync(ctx, account, false, { refreshComments: true, opened: true })) started += 1;
  }
  return { started, alreadySyncing };
}

export const syncNow = mutation({
  args: { accountId: v.optional(v.id("accounts")) },
  handler: async (ctx, args) => syncNowFor(ctx, await requireOwner(ctx), args.accountId),
});

export const syncNowInternal = internalMutation({
  args: { owner: v.string(), accountId: v.optional(v.id("accounts")) },
  handler: async (ctx, args) => {
    if (args.accountId !== undefined && (await ctx.db.get("accounts", args.accountId))?.owner !== args.owner) throw new Error("Account not found.");
    return await syncNowFor(ctx, args.owner, args.accountId);
  },
});

/**
 * Triggered automatically when the app opens, resumes from background, or stays active.
 * Syncs any connected account older than a short freshness cooldown without spending
 * rate-limit quota when everything is already fresh or syncing.
 */
export const syncOnOpen = mutation({
  args: {},
  handler: async (ctx) => {
    const owner = await requireOwner(ctx);
    const now = Date.now();
    const accounts = await ctx.db
      .query("accounts")
      .withIndex("by_owner", (q) => q.eq("owner", owner))
      .take(20);
    let alreadySyncing = 0;
    const due: Doc<"accounts">[] = [];
    const times = await ownerSyncTimes(ctx, owner, accounts);
    for (const [index, account] of accounts.entries()) {
      await clearDeadClaim(ctx, account, times[index]!, now);
      if (account.status === "reconnect") continue;
      if (isRunning(times[index]!, now)) {
        alreadySyncing += 1;
        continue;
      }
      const last = lastAttempt(times[index]!);
      const cooldown =
        account.platform === "x" && account.source === "direct"
          ? OPEN_SYNC_X_COOLDOWN_MS
          : account.status === "error"
            ? OPEN_SYNC_ERROR_COOLDOWN_MS
            : OPEN_SYNC_COOLDOWN_MS;
      if (now - last >= cooldown) due.push(account);
    }
    if (due.length === 0) return { started: 0, alreadySyncing };
    if (!(await tryRateLimit(ctx, "syncOnOpen", owner))) return { started: 0, alreadySyncing };
    let started = 0;
    for (const account of due) {
      if (await claimSync(ctx, account, false, { opened: true })) started += 1;
    }
    return { started, alreadySyncing };
  },
});

/** How long after its last attempt an account is due for a background sync. */
export function backgroundWait(account: Doc<"accounts">, openedAt: number | undefined, now: number): number {
  const away = now - (openedAt ?? account._creationTime) >= AWAY_AFTER_MS;
  const wait = away
    ? AWAY_SYNC_MS
    : account.platform === "x" && account.source === "direct"
      ? BACKGROUND_SYNC_X_MS
      : BACKGROUND_SYNC_MS;
  // A failing account retries sooner than its next sync, unless nobody is looking at it.
  return account.status === "error" && !away ? errorBackoffMinutes(account.consecutiveErrors) * MINUTE : wait;
}

function errorBackoffMinutes(consecutiveErrors: number | undefined): number {
  const count = consecutiveErrors ?? 1;
  if (count <= 1) return 15;
  if (count === 2) return 45;
  return 180;
}

/**
 * Runs every 30 minutes and syncs what is due: hourly while the owner uses the app, daily once they
 * have been away for a week. X is billed per read so it waits two hours, and failing accounts back
 * off (next run -> 45m -> 3h).
 */
export const syncDue = internalMutation({
  // Walks every user's accounts a page at a time, so no account is skipped however many there are.
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args) => {
    const now = Date.now();
    const result = await ctx.db.query("accounts").paginate({ numItems: 200, cursor: args.cursor ?? null });
    if (!result.isDone) await ctx.scheduler.runAfter(0, internal.accounts.syncDue, { cursor: result.continueCursor });
    for (const account of result.page) {
      const times = await syncTimes(ctx, account);
      await clearDeadClaim(ctx, account, times, now);
      if (account.status === "reconnect") continue;
      if (now - lastAttempt(times) < backgroundWait(account, times.openedAt, now)) continue;
      await claimSync(ctx, account, false);
    }
  },
});

/** Scheduled automatic retry after a transient failure or pending LinkedIn DMA snapshot. */
export const retryAccount = internalMutation({
  args: { accountId: v.id("accounts"), allowConnected: v.optional(v.boolean()), dmaRetry: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return;
    if (account.status !== "error" && !(args.allowConnected && account.status === "connected")) return;
    await claimSync(ctx, account, false, { dmaRetry: args.dmaRetry });
  },
});

async function deleteBatch(ctx: MutationCtx, accountId: Id<"accounts">): Promise<boolean> {
  const BATCH = 200;
  const comments = await ctx.db
    .query("comments")
    .withIndex("by_account_and_platformCommentId", (q) => q.eq("accountId", accountId))
    .take(BATCH);
  for (const comment of comments) await ctx.db.delete("comments", comment._id);
  if (comments.length === BATCH) return true;

  const days = await ctx.db
    .query("dailyStats")
    .withIndex("by_account_and_day", (q) => q.eq("accountId", accountId))
    .take(BATCH);
  for (const day of days) await ctx.db.delete("dailyStats", day._id);
  if (days.length === BATCH) return true;

  const posts = await ctx.db
    .query("posts")
    .withIndex("by_account_and_platformPostId", (q) => q.eq("accountId", accountId))
    .take(20);
  for (const post of posts) {
    const snapshots = await ctx.db
      .query("postSnapshots")
      .withIndex("by_post_and_takenAt", (q) => q.eq("postId", post._id))
      .take(100);
    for (const snapshot of snapshots) await ctx.db.delete("postSnapshots", snapshot._id);
    const insights = await ctx.db
      .query("postInsights")
      .withIndex("by_post", (q) => q.eq("postId", post._id))
      .take(5);
    for (const row of insights) await ctx.db.delete("postInsights", row._id);
    if (snapshots.length < 100) await ctx.db.delete("posts", post._id);
  }
  if (posts.length > 0) return true;

  const digests = await ctx.db
    .query("postDigests")
    .withIndex("by_account", (q) => q.eq("accountId", accountId))
    .take(5);
  for (const row of digests) await ctx.db.delete("postDigests", row._id);
  await dropSyncTimes(ctx, accountId);

  const credentials = await ctx.db
    .query("credentials")
    .withIndex("by_account", (q) => q.eq("accountId", accountId))
    .take(10);
  for (const credential of credentials) await ctx.db.delete("credentials", credential._id);
  return false;
}

export const purgeAccountData = internalMutation({
  args: { accountId: v.id("accounts") },
  handler: async (ctx, args) => {
    const more = await deleteBatch(ctx, args.accountId);
    if (more) await ctx.scheduler.runAfter(0, internal.accounts.purgeAccountData, args);
  },
});

export const getInternal = internalQuery({
  args: { accountId: v.id("accounts") },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return null;
    const credentials = await ctx.db
      .query("credentials")
      .withIndex("by_account", (q) => q.eq("accountId", args.accountId))
      .take(5);
    const primary = credentials.find(isPrimary) ?? null;
    const dma = credentials.find((row) => row.purpose === "dma") ?? null;
    const business = credentials.find((row) => row.purpose === "tiktokBusiness") ?? null;
    const { syncedAt } = await syncTimes(ctx, account);
    return {
      account: { ...account, lastSyncedAt: syncedAt },
      sealed: primary === null ? null : { iv: primary.iv, ciphertext: primary.ciphertext },
      dmaSealed: dma === null ? null : { iv: dma.iv, ciphertext: dma.ciphertext },
      businessSealed: business === null ? null : { iv: business.iv, ciphertext: business.ciphertext },
    };
  },
});

export const finishSync = internalMutation({
  args: {
    accountId: v.id("accounts"),
    syncStartedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    reconnect: v.optional(v.boolean()),
    retryable: v.optional(v.boolean()),
    followers: v.optional(v.number()),
    limited: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return;
    // Ignore a stale completion from an abandoned action if the claim was cleared or replaced.
    const { startedAt } = await syncTimes(ctx, account);
    if (args.syncStartedAt !== undefined && startedAt !== args.syncStartedAt) return;
    const now = Date.now();
    if (args.error !== undefined) {
      const consecutiveErrors = (account.consecutiveErrors ?? 0) + 1;
      await setSyncTimes(ctx, account, { startedAt: undefined, attemptAt: now });
      await ctx.db.patch("accounts", args.accountId, { status: args.reconnect ? "reconnect" : "error", lastError: args.error, consecutiveErrors });
      const retryDelay = !args.reconnect && args.retryable ? RETRY_DELAYS_MS[consecutiveErrors - 1] : undefined;
      if (retryDelay !== undefined) {
        await ctx.scheduler.runAfter(retryDelay, internal.accounts.retryAccount, { accountId: args.accountId });
      }
      return;
    }
    await setSyncTimes(ctx, account, { startedAt: undefined, syncedAt: now, attemptAt: now });
    // The account itself is only written when something about it changed, so an ordinary sync reloads no screen.
    const limited = args.limited !== undefined && args.limited.length > 0 ? args.limited : undefined;
    const followers = args.followers ?? account.followers;
    if (
      account.status !== "connected" ||
      account.lastError !== undefined ||
      (account.consecutiveErrors ?? 0) !== 0 ||
      account.followers !== followers ||
      [...(account.limited ?? [])].sort().join() !== [...(limited ?? [])].sort().join()
    ) {
      await ctx.db.patch("accounts", args.accountId, { status: "connected", lastError: undefined, consecutiveErrors: 0, limited, followers });
    }
  },
});
