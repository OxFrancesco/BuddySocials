import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * When an account's syncs start and end. It changes several times an hour, so it lives beside the account:
 * the dashboard and the draft list read accounts, and would load again on every sync if it were on them.
 * Accounts from before this table have no row until their next sync, and use the times on the account.
 */

/** An action can die without reporting back (timeout, redeploy). After this long its claim is void. */
export const SYNC_STALE_MS = 2 * 60_000;

type Account = Doc<"accounts">;
export type SyncTimes = { startedAt?: number; syncedAt?: number; attemptAt?: number; openedAt?: number };

async function row(ctx: QueryCtx, accountId: Id<"accounts">): Promise<Doc<"syncStates"> | null> {
  return await ctx.db
    .query("syncStates")
    .withIndex("by_account", (q) => q.eq("accountId", accountId))
    .unique();
}

function timesFrom(account: Account, state: Doc<"syncStates"> | null): SyncTimes {
  if (state !== null) return state;
  return { startedAt: account.syncStartedAt, syncedAt: account.lastSyncedAt, attemptAt: account.lastAttemptAt, openedAt: account.openedAt };
}

export async function syncTimes(ctx: QueryCtx, account: Account): Promise<SyncTimes> {
  return timesFrom(account, await row(ctx, account._id));
}

/** The same for all of an owner's accounts, in the order given. */
export async function ownerSyncTimes(ctx: QueryCtx, owner: string, accounts: Account[]): Promise<SyncTimes[]> {
  const rows = await ctx.db
    .query("syncStates")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .take(50);
  return accounts.map((account) => timesFrom(account, rows.find((state) => state.accountId === account._id) ?? null));
}

export async function setSyncTimes(ctx: MutationCtx, account: Account, change: SyncTimes): Promise<void> {
  const state = await row(ctx, account._id);
  if (state !== null) await ctx.db.patch("syncStates", state._id, change);
  else {
    const { startedAt, syncedAt, attemptAt, openedAt } = { ...timesFrom(account, null), ...change };
    await ctx.db.insert("syncStates", { owner: account.owner, accountId: account._id, startedAt, syncedAt, attemptAt, openedAt });
  }
}

export function isRunning(times: SyncTimes, now: number): boolean {
  return times.startedAt !== undefined && now - times.startedAt < SYNC_STALE_MS;
}

/**
 * Clears the claim of a sync that died without reporting back. Until then the apps show the account as
 * syncing, which would hide "Sign in again" or an error, because no sync retries those soon.
 */
export async function clearDeadClaim(ctx: MutationCtx, account: Account, times: SyncTimes, now: number): Promise<void> {
  if (times.startedAt !== undefined && !isRunning(times, now)) await setSyncTimes(ctx, account, { startedAt: undefined });
}

/** When the last sync ended, whether it worked or not. */
export function lastAttempt(times: SyncTimes): number {
  return Math.max(times.attemptAt ?? 0, times.syncedAt ?? 0);
}

export async function dropSyncTimes(ctx: MutationCtx, accountId: Id<"accounts">): Promise<void> {
  const state = await row(ctx, accountId);
  if (state !== null) await ctx.db.delete("syncStates", state._id);
}
