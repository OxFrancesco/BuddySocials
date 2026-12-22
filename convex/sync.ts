"use node";

import {
  SocialError,
  connectedAccountRef,
  platformPostRef,
  type JsonObject,
  type MetricValue,
} from "@opencoredev/social-sdk";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { metricsFor, postsWithMetrics } from "./social/batch";
import { adapterFor, openCredential, sealCredential, socialFor, supports, type PlatformCredential } from "./social/client";
import {
  replyInstagram,
  replyX,
  replyYouTube,
  syncInstagramComments,
  syncLinkedInComments,
  syncXComments,
  syncYouTubeComments,
  type SyncedComment,
} from "./social/comments";
import type { DemoNative } from "./social/demo";
import { countersFrom, extractComment, extractPost, followersFrom, type ExtractedPost } from "./social/extract";
import { fetchWithRetry } from "./social/fetch";
import { refreshPagesToken } from "./social/linkedinPages";
import * as linkedinDma from "./social/linkedinDma";
import {
  businessDays,
  businessVideos,
  refreshBusinessToken,
  replyTikTok,
  syncTikTokComments,
  type BusinessCredential,
  type BusinessVideo,
} from "./social/tiktokBusiness";
import { refreshIfNeeded } from "./social/oauth";
import { needsStoring } from "./lib/postDigest";
import { addDays, dayKey } from "../shared/format";
import type { Platform } from "../shared/platforms";

const DAY = 86_400_000;
const POST_LIMIT = 50;
const COMMENT_WINDOW = 30 * DAY;
const COMMENTS_PER_POST = 50;
/** Largest page each platform accepts for its post list. */
const PAGE_SIZE: Partial<Record<Platform, number>> = { tiktok: 20, youtube: 50 };
const POST_CHUNK = 50;
const DAY_CHUNK = 180;
/** TikTok recounts insights about once a day, so reading them on every sync would only repeat them. */
const INSIGHTS_EVERY_MS = 6 * 3_600_000;
/** Hard wall-clock deadline so a hung upstream always releases the sync claim cleanly. */
const SYNC_DEADLINE_MS = 85_000;

/** Report metric names per source. YouTube Analytics uses its own names; demo uses ours. */
const REPORT_METRICS: Partial<Record<string, Record<string, keyof DayRow>>> = {
  youtube: { views: "views", likes: "likes", comments: "comments", shares: "shares", subscribersGained: "followers" },
  demo: { views: "views", likes: "likes", comments: "comments", shares: "shares", saves: "saves", followers: "followers" },
};

type DayRow = { day: string; views: number; likes: number; comments: number; shares: number; saves: number; followers: number };

/** Page tokens come from the LinkedIn Pages app, so they refresh with its keys. */
async function refreshPagesIfNeeded(credential: PlatformCredential): Promise<PlatformCredential | null> {
  if (credential.expiresAt === undefined || credential.expiresAt - Date.now() > 5 * 60_000) return null;
  try {
    return await refreshPagesToken(credential);
  } catch (error) {
    const stillValid = credential.expiresAt - Date.now() > 60_000;
    const isAuthError = error instanceof SocialError && (error.code === "reconnect_required" || error.code === "unauthorized");
    if (stillValid && !isAuthError) {
      console.warn("oauth refresh linkedinPages transient failure while token still valid", error instanceof Error ? error.message : String(error));
      return null;
    }
    throw error;
  }
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The stored sign-in is missing or can't be read, so only signing in again helps. */
class ReconnectError extends Error {}

function isFatalAuthOrBilling(error: unknown): boolean {
  if (error instanceof ReconnectError) return true;
  if (!(error instanceof SocialError)) return false;
  return (
    error.code === "reconnect_required" ||
    error.code === "unauthorized" ||
    error.code === "billing_required" ||
    /HTTP 402/.test(error.message)
  );
}

export function errorMessage(error: unknown): { message: string; reconnect: boolean; retryable: boolean } {
  if (error instanceof ReconnectError) {
    return { message: "Sign in to this account again.", reconnect: true, retryable: false };
  }
  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { message: "The platform took too long to answer. Trying again soon.", reconnect: false, retryable: true };
  }
  if (error instanceof SocialError) {
    const reconnect = error.code === "reconnect_required" || error.code === "unauthorized";
    const friendly: Record<string, string> = {
      reconnect_required: "Sign in to this account again.",
      unauthorized: "Sign in to this account again.",
      missing_permission: "The account did not grant a permission BuddySocials needs.",
      rate_limited: "The platform asked us to slow down. Trying again later.",
      timeout: "The platform took too long to answer. Trying again soon.",
      unsupported_capability: "This platform does not offer that data.",
    };
    if (error.code === "billing_required" || /HTTP 402/.test(error.message)) {
      return { message: "The developer account is out of API credits.", reconnect: false, retryable: false };
    }
    const retryable =
      error.code === "timeout" ||
      error.code === "rate_limited" ||
      error.code === "upstream_failure";
    return { message: friendly[error.code] ?? error.message, reconnect, retryable };
  }
  return { message: error instanceof Error ? error.message : "Sync failed.", reconnect: false, retryable: true };
}

export async function load(ctx: ActionCtx, accountId: Id<"accounts">) {
  const loaded: {
    account: Doc<"accounts">;
    sealed: { iv: string; ciphertext: string } | null;
    dmaSealed: { iv: string; ciphertext: string } | null;
    businessSealed: { iv: string; ciphertext: string } | null;
  } | null = await ctx.runQuery(internal.accounts.getInternal, { accountId });
  if (loaded === null) return null;
  let credential = loaded.sealed === null ? null : openCredential(loaded.sealed);
  if (credential === null && loaded.account.source === "direct") throw new ReconnectError();
  if (credential !== null) {
    const refreshed =
      loaded.account.app === "linkedinPages"
        ? await refreshPagesIfNeeded(credential)
        : await refreshIfNeeded(loaded.account.platform, credential);
    if (refreshed !== null) {
      credential = refreshed;
      await ctx.runMutation(internal.connectStore.replaceCredential, {
        accountId,
        purpose: "primary",
        sealed: sealCredential(refreshed),
        ...(refreshed.expiresAt ? { expiresAt: refreshed.expiresAt } : {}),
      });
    }
  }
  let dmaCredential = loaded.dmaSealed === null ? null : openCredential(loaded.dmaSealed);
  if (dmaCredential !== null) {
    try {
      const refreshedDma = await linkedinDma.refreshDmaToken(dmaCredential);
      if (refreshedDma !== null) {
        dmaCredential = refreshedDma;
        await ctx.runMutation(internal.connectStore.replaceCredential, {
          accountId,
          purpose: "dma",
          sealed: sealCredential(refreshedDma),
          ...(refreshedDma.expiresAt ? { expiresAt: refreshedDma.expiresAt } : {}),
        });
      }
    } catch (error) {
      console.warn("linkedinDma refresh failed", error instanceof Error ? error.message : String(error));
    }
  }
  const businessCredential =
    loaded.businessSealed === null ? null : await loadBusiness(ctx, accountId, openCredential(loaded.businessSealed) as BusinessCredential);
  const adapter = adapterFor(loaded.account, credential);
  return { account: loaded.account, adapter, social: socialFor(adapter), credential, dmaCredential, businessCredential };
}

/**
 * TikTok's business access is an extra: when it can't be refreshed the account still syncs without
 * it. One TikTok has revoked is forgotten, which brings back the button to link it again.
 */
async function loadBusiness(ctx: ActionCtx, accountId: Id<"accounts">, credential: BusinessCredential): Promise<BusinessCredential | null> {
  try {
    const refreshed = await refreshBusinessToken(credential);
    if (refreshed === null) return credential;
    await ctx.runMutation(internal.connectStore.replaceCredential, {
      accountId,
      purpose: "tiktokBusiness",
      sealed: sealCredential(refreshed),
      ...(refreshed.expiresAt ? { expiresAt: refreshed.expiresAt } : {}),
    });
    return refreshed;
  } catch (error) {
    await businessFailed(ctx, accountId, "refresh", error);
    return null;
  }
}

async function businessFailed(ctx: ActionCtx, accountId: Id<"accounts">, step: string, error: unknown) {
  console.warn("tiktok business", step, error instanceof SocialError ? `${error.code} ${error.message}` : String(error));
  if (error instanceof SocialError && error.code === "reconnect_required") {
    await ctx.runMutation(internal.connectStore.clearTikTokBusiness, { accountId });
  }
}

/** Never rejects: a failed read leaves the normal sync as it was, and the next one tries again. */
async function readBusiness(
  ctx: ActionCtx,
  accountId: Id<"accounts">,
  credential: BusinessCredential,
  backfill: boolean,
  signal: AbortSignal,
): Promise<Map<string, BusinessVideo> | null> {
  try {
    const [videos, rows] = await Promise.all([
      businessVideos(credential, POST_LIMIT, signal),
      businessDays(credential, backfill ? 59 : 10, signal),
    ]);
    await ctx.runMutation(internal.ingest.settledDays, { accountId, rows });
    return videos;
  } catch (error) {
    await businessFailed(ctx, accountId, "insights", error).catch(() => undefined);
    return null;
  }
}

/** The SDK's Instagram post insights skip `views`, the metric Instagram's own dashboard leads with. */
async function instagramViews(postId: string, accessToken: string, signal?: AbortSignal): Promise<MetricValue[]> {
  try {
    const response = await fetchWithRetry(
      `https://graph.instagram.com/v25.0/${encodeURIComponent(postId)}/insights?metric=views`,
      { headers: { authorization: `Bearer ${accessToken}` } },
      { signal, maxAttempts: 2 },
    );
    if (!response.ok) return [];
    const data = (await response.json()) as { data?: { name?: string; values?: { value?: unknown }[] }[] };
    const value = data.data?.find((row) => row.name === "views")?.values?.[0]?.value;
    if (typeof value !== "number") return [];
    return [
      { name: "views", value, unit: "count", period: "lifetime", fetchedAt: new Date().toISOString(), freshness: "unknown", source: "instagram:v25.0" } as MetricValue,
    ];
  } catch {
    return [];
  }
}

export const syncAccount = internalAction({
  args: {
    accountId: v.id("accounts"),
    backfill: v.boolean(),
    syncStartedAt: v.optional(v.number()),
    dmaRetry: v.optional(v.number()),
    refreshComments: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const finishToken = args.syncStartedAt !== undefined ? { syncStartedAt: args.syncStartedAt } : {};
    // Loading refreshes the token, which fails when the sign-in was revoked or expired.
    // That has to end the sync like any other failure, or the account stays "syncing".
    let loaded: Awaited<ReturnType<typeof load>>;
    try {
      loaded = await load(ctx, args.accountId);
    } catch (error) {
      const { message, reconnect, retryable } = errorMessage(error);
      console.error("sync load", error instanceof SocialError ? `${error.code} ${error.operation ?? ""} ${error.message}` : String(error));
      await ctx.runMutation(internal.accounts.finishSync, {
        accountId: args.accountId,
        error: message,
        reconnect,
        retryable,
        ...finishToken,
      });
      return null;
    }
    if (loaded === null) return null;
    const { account, adapter, social, credential, dmaCredential, businessCredential } = loaded;
    const platform = account.platform;
    const manifest = adapter.capabilities;
    const ref = connectedAccountRef({ backend: "default", platform, accountId: account.platformAccountId });
    const now = Date.now();

    const deadline = new AbortController();
    const deadlineTimer = setTimeout(() => deadline.abort(new DOMException("Sync timed out", "TimeoutError")), SYNC_DEADLINE_MS);
    const readOpts = { retryBudget: { maxAttempts: 3, maxElapsedMs: 20_000 }, signal: deadline.signal };

    // A part the platform won't share (missing permission, not offered) is skipped, not fatal.
    const limited: string[] = [];
    async function part<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
      try {
        return await run();
      } catch (error) {
        if (error instanceof SocialError && (error.code === "missing_permission" || error.code === "unsupported_capability")) {
          limited.push(name);
          return undefined;
        }
        throw error;
      }
    }

    try {
      // 1. Kick off all three independent reads (daily report, followers, posts) in parallel.
      const hasReport = supports(manifest, "analytics.report.read", platform);
      const reportNames = hasReport ? (REPORT_METRICS[adapter.id === "demo" ? "demo" : platform] ?? {}) : null;
      const reportRead =
        hasReport && reportNames !== null
          ? part("daily stats", () => {
              const today = dayKey(now);
              return social.analytics.getReport(
                ref,
                {
                  from: addDays(today, args.backfill ? -179 : -6),
                  to: today,
                  metrics: Object.keys(reportNames),
                  dimensions: ["day"],
                },
                readOpts,
              );
            }).then(
              (report) => ({ report }),
              (error: unknown) => ({ error }),
            )
          : null;

      const followersRead = supports(manifest, "analytics.account.read", platform)
        ? part("followers", () => social.analytics.getAccountMetrics(ref, readOpts)).then(
            (metrics) => ({ metrics }),
            (error: unknown) => ({ error }),
          )
        : null;

      // TikTok's slow numbers: saves, watch time, retention, and daily totals it has finished counting.
      const insightsDue = businessCredential !== null && (args.backfill || now - (account.insightsSyncedAt ?? 0) >= INSIGHTS_EVERY_MS);
      const businessRead = insightsDue ? readBusiness(ctx, account._id, businessCredential, args.backfill, deadline.signal) : Promise.resolve(null);

      // 2. Recent posts and their counters, in as few calls as each platform allows.
      const direct = adapter.id !== "demo" && credential ? credential.accessToken : null;
      const scopes = credential?.scopes ?? account.scopes;
      // LinkedIn's self-serve personal profile product (w_member_social) is write-only unless DMA read access is linked.
      const linkedinWriteOnlyMember =
        platform === "linkedin" &&
        account.platformAccountId.startsWith("urn:li:person:") &&
        dmaCredential === null &&
        scopes !== undefined &&
        scopes.length > 0 &&
        !scopes.includes("r_member_social") &&
        !scopes.includes("r_dma_portability_self_serve") &&
        !scopes.includes("r_dma_portability_3rd_party");
      let records: JsonObject[] = [];
      let known: Map<string, MetricValue[]> | null = null;
      let dmaPending = false;
      // A batched call the platform rejects falls back to the SDK's post-by-post reads; sign-in and billing problems don't.
      const fallback = (error: unknown) => {
        if (!(error instanceof SocialError) || error.code !== "upstream_failure") throw error;
        console.warn(`sync ${platform}`, "batched read failed, reading post by post", error.message);
        return null;
      };
      let listed = linkedinWriteOnlyMember;
      if (platform === "linkedin" && dmaCredential !== null) {
        try {
          const dma = await part("posts", () => linkedinDma.dmaPosts(dmaCredential.accessToken, POST_LIMIT, deadline.signal));
          if (dma) {
            records = dma.records;
            known = dma.metrics;
            dmaPending = dma.pending;
          }
        } catch (error) {
          if (error instanceof SocialError && (error.code === "reconnect_required" || error.code === "unauthorized")) {
            // DMA tokens expire every ~60 days without refresh tokens. Clear only the DMA token so
            // publishing stays connected and the "Sync posts" OAuth button reappears cleanly.
            console.warn("sync linkedin", "DMA token expired; clearing DMA link");
            await ctx.runMutation(internal.connectStore.clearDmaCredential, { accountId: account._id });
          } else {
            throw error;
          }
        }
        listed = true;
      } else if (direct && !listed) {
        const page = await part("posts", () =>
          postsWithMetrics(platform, account.platformAccountId, direct, POST_LIMIT, deadline.signal, scopes).catch(fallback),
        );
        if (page) ({ records, metrics: known } = page);
        listed = page !== null;
      }
      if (!listed) {
        await part("posts", async () => {
          let cursor: string | undefined;
          while (records.length < POST_LIMIT) {
            const page = await social.posts.list(ref, {
              limit: PAGE_SIZE[platform] ?? 25,
              ...(cursor ? { cursor } : {}),
              ...readOpts,
            });
            records.push(...page.items);
            if (!page.nextCursor || page.items.length === 0) break;
            cursor = page.nextCursor;
          }
        });
        if (direct && records.length > 0) {
          known = await metricsFor(platform, records.slice(0, POST_LIMIT), direct, deadline.signal).catch(fallback);
        }
      }
      const posts = records
        .map((record) => extractPost(platform, record))
        .filter((post): post is ExtractedPost => post !== null)
        // A post published between two page reads can be listed twice; a repeat would hide its comment count change.
        .filter((post, index, all) => all.findIndex((other) => other.platformPostId === post.platformPostId) === index)
        .slice(0, POST_LIMIT);

      const businessPosts = await businessRead;
      const withMetrics = await mapLimit(posts, 8, async (post) => {
        let metrics: readonly MetricValue[] = known?.get(post.platformPostId) ?? [];
        if (known === null) {
          try {
            metrics = await social.analytics.getPostMetrics(
              platformPostRef({ ...ref, postId: post.platformPostId }),
              readOpts,
            );
          } catch (error) {
            if (isFatalAuthOrBilling(error)) throw error;
          }
          if (platform === "instagram" && direct) {
            metrics = [...metrics, ...(await instagramViews(post.platformPostId, direct, deadline.signal))];
          }
        }
        const { counters, native } = countersFrom([...metrics, ...(businessPosts?.get(post.platformPostId)?.metrics ?? [])]);
        let history: { at: number; views: number }[] | undefined;
        if (args.backfill && adapter.id === "demo" && now - post.publishedAt < COMMENT_WINDOW) {
          const points: number[] = [];
          for (let at = post.publishedAt + 3 * 3_600_000; at < now - 3_600_000; at += Math.max(6 * 3_600_000, (now - post.publishedAt) / 16)) {
            points.push(at);
          }
          const views = (adapter.native as DemoNative).history(platform as Platform, post.platformPostId, points);
          history = points.map((at, index) => ({ at, views: views[index] ?? 0 }));
        }
        return { ...post, counters, native, ...(history ? { history } : {}) };
      });

      // Resolve report & followers alongside post ingestion.
      const [reportResult, followersResult] = await Promise.all([
        reportRead ?? Promise.resolve(null),
        followersRead ?? Promise.resolve(null),
      ]);

      // Commit daily report if it succeeded; propagate fatal errors or retryable YouTube report errors after saving posts.
      let deferredError: unknown = null;
      if (reportResult !== null) {
        if ("error" in reportResult) {
          if (isFatalAuthOrBilling(reportResult.error)) throw reportResult.error;
          deferredError = reportResult.error;
          console.warn(`sync ${platform}`, "daily report failed", reportResult.error instanceof Error ? reportResult.error.message : String(reportResult.error));
        } else if (reportResult.report && reportNames !== null) {
          const rows: DayRow[] = (reportResult.report.rows ?? []).flatMap((row) => {
            const day = row.dimensions["day"];
            if (typeof day !== "string") return [];
            const out: DayRow = { day, views: 0, likes: 0, comments: 0, shares: 0, saves: 0, followers: 0 };
            for (const [name, key] of Object.entries(reportNames)) {
              const value = row.metrics[name];
              if (typeof value === "number" && key !== "day") out[key] = value;
            }
            return [out];
          });
          for (const batch of chunks(rows, DAY_CHUNK)) {
            await ctx.runMutation(internal.ingest.days, { accountId: account._id, rows: batch });
          }
        }
      }

      // Comment counts before this sync, read by the same mutation that stores the posts.
      const previousComments = new Map<string, number>();
      const existingPostIds = new Set<string>();
      const digest = new Map((await ctx.runQuery(internal.ingest.digest, { accountId: account._id })).map((entry) => [entry.id, entry]));
      const toStore = withMetrics.filter((post) => needsStoring(post, digest.get(post.platformPostId), now));
      const storing = new Set(toStore);
      for (const post of withMetrics) {
        if (storing.has(post)) continue;
        // Stored exactly like this already, so the count before this sync is the count now.
        existingPostIds.add(post.platformPostId);
        if (post.counters.comments !== undefined) previousComments.set(post.platformPostId, post.counters.comments);
      }
      for (const batch of chunks(toStore, POST_CHUNK)) {
        const previous = await ctx.runMutation(internal.ingest.posts, {
          accountId: account._id,
          takenAt: now,
          deltaDaily: !hasReport,
          posts: batch,
        });
        for (const row of previous) {
          existingPostIds.add(row.id);
          if (row.comments !== undefined) previousComments.set(row.id, row.comments);
        }
      }

      if (businessPosts !== null) {
        await ctx.runMutation(internal.ingest.insights, {
          accountId: account._id,
          takenAt: now,
          rows: [...businessPosts.values()].map((video) => video.insights),
        });
      }

      // 3. Followers. A transient follower blip doesn't discard already-synced posts.
      let followers: number | undefined;
      if (followersResult !== null) {
        if ("error" in followersResult) {
          if (isFatalAuthOrBilling(followersResult.error)) throw followersResult.error;
          if (posts.length === 0) throw followersResult.error;
          console.warn(`sync ${platform}`, "followers read failed transiently", followersResult.error instanceof Error ? followersResult.error.message : String(followersResult.error));
        } else {
          const metrics = followersResult.metrics;
          followers = metrics ? followersFrom(metrics) : undefined;
          if (followers !== undefined) {
            await ctx.runMutation(internal.ingest.followers, { accountId: account._id, total: followers, takenAt: now });
          }
        }
      }

      // 4. Comments.
      if (supports(manifest, "comments.read", platform) || businessCredential !== null) {
        const doneBefore = args.backfill ? now - (adapter.id === "demo" ? 1 : 30) * DAY : undefined;
        let syncedComments: SyncedComment[] = [];

        if (direct && platform === "youtube") {
          const result = await syncYouTubeComments(account, direct, new Set(posts.map((post) => post.platformPostId)), now);
          if (result.limited) limited.push("comments");
          if (result.extraPosts && result.extraPosts.length > 0) {
            for (const batch of chunks(result.extraPosts, POST_CHUNK)) {
              await ctx.runMutation(internal.ingest.posts, {
                accountId: account._id,
                takenAt: now,
                deltaDaily: false,
                posts: batch,
              });
            }
          }
          syncedComments = result.items;
        } else {
          const counted = new Map(withMetrics.map((post) => [post.platformPostId, post.counters.comments]));
          const byNewest = [...posts].sort((a, b) => b.publishedAt - a.publishedAt);
          const withComments = byNewest.filter((post) => (counted.get(post.platformPostId) ?? 0) > 0).slice(0, 25);
          const windowMs = platform === "x" ? 7 * DAY : COMMENT_WINDOW;
          const unknownCount = byNewest.filter((post) => counted.get(post.platformPostId) === undefined);
          const fallbackPool = [
            ...unknownCount.filter((post) => now - post.publishedAt < windowMs),
            ...(platform === "x" ? [] : unknownCount.slice(0, 10)),
          ];
          const candidates = [
            ...new Map([...withComments, ...fallbackPool].map((post) => [post.platformPostId, post])).values(),
          ];
          const sweep =
            args.backfill ||
            args.refreshComments === true ||
            (platform !== "x" && (account.lastSyncedAt === undefined || dayKey(account.lastSyncedAt) !== dayKey(now)));
          const recent = sweep
            ? candidates
            : candidates.filter((post) => {
                const count = counted.get(post.platformPostId);
                const prev = previousComments.get(post.platformPostId);
                if (count === undefined) return !existingPostIds.has(post.platformPostId);
                if (count === 0 && (prev ?? 0) === 0) return false;
                return count !== prev;
              });

          if (direct && platform === "instagram") {
            if (recent.length === 0) {
              limited.push(...(account.limited ?? []).filter((name) => name === "comments"));
            } else {
              const result = await syncInstagramComments(account, direct, recent, counted, now);
              if (result.limited) limited.push("comments");
              syncedComments = result.items;
            }
          } else if (direct && platform === "x") {
            if (recent.length === 0) {
              limited.push(...(account.limited ?? []).filter((name) => name === "comments"));
            } else {
              const result = await syncXComments(account, direct, recent, counted, now);
              if (result.limited) limited.push("comments");
              syncedComments = result.items;
            }
          } else if (businessCredential !== null) {
            try {
              syncedComments = await syncTikTokComments(businessCredential, recent, now, deadline.signal);
            } catch (error) {
              await businessFailed(ctx, account._id, "comments", error);
              limited.push("comments");
            }
          } else if (direct && platform === "linkedin") {
            const result = await syncLinkedInComments(account, direct, scopes, recent, counted, now);
            if (result.limited) limited.push("comments");
            else if (recent.length === 0) limited.push(...(account.limited ?? []).filter((name) => name === "comments"));
            syncedComments = result.items;
          } else {
            const ownHandle = account.handle.replace(/^@/, "").toLowerCase();
            // Some posts have comments turned off; only flag comments when every post refuses them.
            let refused = 0;
            const lists = await mapLimit(recent, 8, async (post): Promise<SyncedComment[]> => {
              const page = await part("comments", () =>
                social.comments
                  .list(platformPostRef({ ...ref, postId: post.platformPostId }), { limit: COMMENTS_PER_POST, ...readOpts })
                  .catch((error: unknown) => {
                    // A deleted post has no comments; auth/billing fails the sync; a transient single-post error shouldn't abort the rest.
                    if (error instanceof SocialError && (error.code === "not_found" || error.code === "gone")) return { items: [] };
                    if (isFatalAuthOrBilling(error)) throw error;
                    if (error instanceof SocialError && (error.code === "missing_permission" || error.code === "unsupported_capability")) throw error;
                    console.warn(`sync ${platform}`, `comments skipped for ${post.platformPostId}`, error instanceof Error ? error.message : String(error));
                    return { items: [] };
                  }),
              );
              if (page === undefined) refused += 1;
              const extracted = (page?.items ?? []).flatMap((item) => {
                const comment = extractComment(item, now);
                return comment === null ? [] : [comment];
              });
              const isOwn = (comment: (typeof extracted)[number]) =>
                comment.authorId === account.platformAccountId ||
                comment.authorHandle?.replace(/^@/, "").toLowerCase() === ownHandle ||
                comment.authorName?.toLowerCase() === account.displayName.toLowerCase();
              const ownerReplyTo = new Map<string, { text: string; at: number }>();
              for (const comment of extracted) {
                if (!isOwn(comment) || !comment.parentId) continue;
                const prev = ownerReplyTo.get(comment.parentId);
                if (!prev || comment.publishedAt > prev.at) {
                  ownerReplyTo.set(comment.parentId, { text: comment.text, at: comment.publishedAt });
                }
              }
              return extracted.flatMap((comment): SyncedComment[] => {
                if (isOwn(comment)) return [];
                const existingReply = ownerReplyTo.get(comment.id);
                return [
                  {
                    platformPostId: post.platformPostId,
                    platformCommentId: comment.id,
                    ...(comment.parentId ? { parentId: comment.parentId } : {}),
                    authorName: comment.authorName ?? comment.authorHandle ?? "Someone",
                    ...(comment.authorHandle ? { authorHandle: comment.authorHandle } : {}),
                    text: comment.text,
                    publishedAt: comment.publishedAt,
                    ...(comment.likeCount !== undefined ? { likeCount: comment.likeCount } : {}),
                    ...(existingReply ? { existingReply } : {}),
                  },
                ];
              });
            });
            if (recent.length === 0) limited.push(...(account.limited ?? []).filter((name) => name === "comments"));
            else if (refused < recent.length) limited.splice(0, limited.length, ...limited.filter((name) => name !== "comments"));
            syncedComments = lists.flat();
          }
        }

        for (const batch of chunks(syncedComments, 100)) {
          await ctx.runMutation(internal.ingest.comments, {
            accountId: account._id,
            platform,
            items: batch,
            ...(doneBefore !== undefined ? { doneBefore } : {}),
          });
        }
      }

      if (deferredError !== null) throw deferredError;

      await ctx.runMutation(internal.accounts.finishSync, {
        accountId: account._id,
        limited: [...new Set(limited)],
        ...(followers !== undefined ? { followers } : {}),
        ...finishToken,
      });
      // Right after initial LinkedIn DMA consent, LinkedIn may need ~1-2 minutes to build the first snapshot.
      const nextDmaRetry = args.backfill ? 1 : args.dmaRetry !== undefined ? args.dmaRetry + 1 : 99;
      if (dmaPending && nextDmaRetry <= 2) {
        const delayMs = nextDmaRetry === 1 ? 45_000 : 90_000;
        await ctx.scheduler.runAfter(delayMs, internal.accounts.retryAccount, {
          accountId: account._id,
          allowConnected: true,
          dmaRetry: nextDmaRetry,
        });
      }
    } catch (error) {
      const { message, reconnect, retryable } = errorMessage(error);
      // The friendly message hides the cause; keep the platform's own error in the logs (no tokens in it).
      console.error(`sync ${platform}`, error instanceof SocialError ? `${error.code} ${error.operation ?? ""} ${error.message}` : String(error));
      await ctx.runMutation(internal.accounts.finishSync, {
        accountId: account._id,
        error: message,
        reconnect,
        retryable,
        ...finishToken,
      });
    } finally {
      clearTimeout(deadlineTimer);
    }
    return null;
  },
});

export const sendReply = internalAction({
  args: { commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const target: { comment: Doc<"comments">; post: Doc<"posts"> } | null = await ctx.runQuery(
      internal.comments.replyTarget,
      { commentId: args.commentId },
    );
    if (target === null || target.comment.reply === undefined) return null;
    try {
      // Inside the try: a failed token refresh has to mark the reply failed, not leave it "sending".
      const loaded = await load(ctx, target.comment.accountId);
      if (loaded === null) return null;
      const { account, social, credential, businessCredential } = loaded;
      const replyText = target.comment.reply.text;
      if (account.source === "direct" && credential !== null) {
        if (account.platform === "youtube") {
          await replyYouTube(credential.accessToken, target.comment.parentId ?? target.comment.platformCommentId, replyText);
        } else if (account.platform === "instagram") {
          await replyInstagram(credential.accessToken, target.comment.platformCommentId, replyText);
        } else if (account.platform === "x") {
          await replyX(credential.accessToken, target.comment.platformCommentId, replyText);
        } else if (account.platform === "tiktok") {
          if (businessCredential === null) throw new Error("Add TikTok comments and insights again on the Accounts screen, then reply.");
          await replyTikTok(
            businessCredential,
            target.post.platformPostId,
            target.comment.parentId ?? target.comment.platformCommentId,
            replyText,
          );
        } else {
          await social.comments.reply(
            {
              ...platformPostRef({
                ...connectedAccountRef({ backend: "default", platform: account.platform, accountId: account.platformAccountId }),
                postId: target.post.platformPostId,
              }),
              kind: "comment",
              commentId: target.comment.platformCommentId,
            },
            { text: replyText },
          );
        }
      } else {
        await social.comments.reply(
          {
            ...platformPostRef({
              ...connectedAccountRef({ backend: "default", platform: account.platform, accountId: account.platformAccountId }),
              postId: target.post.platformPostId,
            }),
            kind: "comment",
            commentId: target.comment.platformCommentId,
          },
          { text: replyText },
        );
      }
      await ctx.runMutation(internal.comments.replyResult, { commentId: args.commentId });
    } catch (error) {
      console.error(
        `reply ${target.comment.platform}`,
        error instanceof SocialError ? `${error.code} ${error.operation ?? ""} ${error.message}` : String(error),
      );
      await ctx.runMutation(internal.comments.replyResult, {
        commentId: args.commentId,
        error: errorMessage(error).message,
      });
    }
    return null;
  },
});
