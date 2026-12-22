import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { platformValidator, postCountersValidator } from "./validators";
import { asDayCounters, dayGrowth, mergeReading } from "./lib/postCounters";
import { snapshotGap, THUMB_REFRESH_GAP, updateDigest, type DigestEntry } from "./lib/postDigest";
import { postViews, type PostCounters } from "../shared/metrics";
import { addDays, dayKey } from "../shared/format";

type Counters = { views: number; likes: number; comments: number; shares: number; saves: number; followers: number };

const ZERO_COUNTERS: Counters = { views: 0, likes: 0, comments: 0, shares: 0, saves: 0, followers: 0 };

function hasDelta(delta: Counters): boolean {
  return (
    delta.views > 0 ||
    delta.likes > 0 ||
    delta.comments > 0 ||
    delta.shares > 0 ||
    delta.saves > 0 ||
    delta.followers > 0
  );
}

function addCounters(a: Counters, b: Counters): Counters {
  return {
    views: a.views + b.views,
    likes: a.likes + b.likes,
    comments: a.comments + b.comments,
    shares: a.shares + b.shares,
    saves: a.saves + b.saves,
    followers: a.followers + b.followers,
  };
}

async function dayRow(
  ctx: MutationCtx,
  account: Doc<"accounts">,
  day: string,
): Promise<Doc<"dailyStats"> | null> {
  return await ctx.db
    .query("dailyStats")
    .withIndex("by_account_and_day", (q) => q.eq("accountId", account._id).eq("day", day))
    .unique();
}

async function addToDay(ctx: MutationCtx, account: Doc<"accounts">, day: string, delta: Counters) {
  if (!hasDelta(delta)) return;
  const row = await dayRow(ctx, account, day);
  if (row === null) {
    await ctx.db.insert("dailyStats", {
      owner: account.owner,
      accountId: account._id,
      platform: account.platform,
      day,
      ...delta,
      fromReport: false,
    });
    return;
  }
  if (row.fromReport) return;
  await ctx.db.patch("dailyStats", row._id, {
    views: row.views + delta.views,
    likes: row.likes + delta.likes,
    comments: row.comments + delta.comments,
    shares: row.shares + delta.shares,
    saves: row.saves + delta.saves,
    followers: row.followers + delta.followers,
  });
}

function sameRecord(a: Record<string, unknown>, b: Record<string, unknown>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

const postInput = v.object({
  platformPostId: v.string(),
  kind: v.string(),
  title: v.optional(v.string()),
  text: v.optional(v.string()),
  permalink: v.optional(v.string()),
  thumbnailUrl: v.optional(v.string()),
  publishedAt: v.number(),
  counters: postCountersValidator,
  native: v.record(v.string(), v.number()),
  /** Lifetime views at earlier instants, only sent on the first sync of a demo account. */
  history: v.optional(v.array(v.object({ at: v.number(), views: v.number() }))),
});

async function digestRow(ctx: QueryCtx, accountId: Id<"accounts">): Promise<Doc<"postDigests"> | null> {
  return await ctx.db
    .query("postDigests")
    .withIndex("by_account", (q) => q.eq("accountId", accountId))
    .unique();
}

/** What the last syncs stored for each post, so the next one can leave out the posts that didn't move. */
export const digest = internalQuery({
  args: { accountId: v.id("accounts") },
  handler: async (ctx, args): Promise<DigestEntry[]> => (await digestRow(ctx, args.accountId))?.entries ?? [],
});

/**
 * Stores a page of posts, writing only the ones that changed and aggregating daily deltas once per day.
 * Returns every existing post's ID and previous comment count so the caller can skip unchanged threads.
 */
export const posts = internalMutation({
  args: {
    accountId: v.id("accounts"),
    takenAt: v.number(),
    /** False when the platform reports days directly (YouTube Analytics, demo). */
    deltaDaily: v.boolean(),
    posts: v.array(postInput),
  },
  handler: async (ctx, args) => {
    const previousState: { id: string; comments?: number }[] = [];
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return previousState;
    const today = dayKey(args.takenAt);
    const dayDeltas = new Map<string, Counters>();
    const accumulateDay = (day: string, delta: Counters) => {
      if (!hasDelta(delta)) return;
      dayDeltas.set(day, addCounters(dayDeltas.get(day) ?? ZERO_COUNTERS, delta));
    };

    const existingPosts = await Promise.all(
      args.posts.map((input) =>
        ctx.db
          .query("posts")
          .withIndex("by_account_and_platformPostId", (q) =>
            q.eq("accountId", account._id).eq("platformPostId", input.platformPostId),
          )
          .unique(),
      ),
    );
    const latestSnapshots = await Promise.all(
      existingPosts.map((existing) =>
        existing === null
          ? Promise.resolve(null)
          : ctx.db
              .query("postSnapshots")
              .withIndex("by_post_and_takenAt", (q) => q.eq("postId", existing._id))
              .order("desc")
              .first(),
      ),
    );

    for (let index = 0; index < args.posts.length; index++) {
      const input = args.posts[index]!;
      const existing = existingPosts[index] ?? null;
      const { history, ...fields } = input;

      let postId: Id<"posts">;
      let mergedCounters: PostCounters;
      let last = latestSnapshots[index] ?? null;
      if (existing === null) {
        mergedCounters = input.counters;
        postId = await ctx.db.insert("posts", {
          ...fields,
          owner: account.owner,
          accountId: account._id,
          platform: account.platform,
          lastSyncedAt: args.takenAt,
        });
        if (args.deltaDaily) {
          // A post seen for the first time lands on the day it was published.
          accumulateDay(dayKey(input.publishedAt), asDayCounters(input.counters));
        }
        for (const point of history ?? []) {
          await ctx.db.insert("postSnapshots", { postId, takenAt: point.at, views: point.views });
          if (last === null || point.at > last.takenAt) {
            last = { takenAt: point.at } as Doc<"postSnapshots">;
          }
        }
      } else {
        postId = existing._id;
        previousState.push({
          id: existing.platformPostId,
          ...(existing.counters.comments !== undefined ? { comments: existing.counters.comments } : {}),
        });
        const { counters, native } = mergeReading(existing, input);
        mergedCounters = counters;
        if (args.deltaDaily) accumulateDay(today, dayGrowth(existing.counters, counters, args.takenAt - input.publishedAt));
        // Instagram and TikTok rotate signed CDN thumbnail query params on every request; avoid
        // rewriting unchanged posts (and flickering mobile thumbnails) unless other fields moved
        // or the stored URL is old enough to refresh.
        const thumbNeedsRefresh =
          fields.thumbnailUrl !== existing.thumbnailUrl &&
          (existing.thumbnailUrl === undefined || args.takenAt - existing.lastSyncedAt >= THUMB_REFRESH_GAP);
        const coreChanged =
          !sameRecord(counters, existing.counters) ||
          !sameRecord(native, existing.native) ||
          (Object.keys(fields) as (keyof typeof fields)[]).some(
            (key) => key !== "counters" && key !== "native" && key !== "thumbnailUrl" && fields[key] !== existing[key],
          );
        if (coreChanged || thumbNeedsRefresh) {
          await ctx.db.patch("posts", existing._id, {
            ...fields,
            // Preserve the cached URL when only counters moved recently, or take the fresh URL when refreshing.
            thumbnailUrl: fields.thumbnailUrl ?? existing.thumbnailUrl,
            counters,
            native,
            lastSyncedAt: args.takenAt,
          });
        }
      }

      if (last === null || args.takenAt - last.takenAt >= snapshotGap(input.publishedAt, args.takenAt)) {
        await ctx.db.insert("postSnapshots", {
          postId,
          takenAt: args.takenAt,
          views: postViews(mergedCounters),
          likes: mergedCounters.likes,
          comments: mergedCounters.comments,
          shares: mergedCounters.shares,
        });
      }
    }

    for (const [day, delta] of dayDeltas) {
      await addToDay(ctx, account, day, delta);
    }
    if (args.posts.length > 0) {
      const row = await digestRow(ctx, account._id);
      const entries = updateDigest(row?.entries ?? [], args.posts, args.takenAt);
      if (row === null) await ctx.db.insert("postDigests", { accountId: account._id, entries });
      else await ctx.db.patch("postDigests", row._id, { entries });
    }
    return previousState;
  },
});

export const days = internalMutation({
  args: {
    accountId: v.id("accounts"),
    rows: v.array(
      v.object({
        day: v.string(),
        views: v.number(),
        likes: v.number(),
        comments: v.number(),
        shares: v.number(),
        saves: v.number(),
        followers: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return;
    const existingDays = await Promise.all(args.rows.map((row) => dayRow(ctx, account, row.day)));
    for (let index = 0; index < args.rows.length; index++) {
      const row = args.rows[index]!;
      const existing = existingDays[index] ?? null;
      if (existing === null) {
        await ctx.db.insert("dailyStats", {
          owner: account.owner,
          accountId: account._id,
          platform: account.platform,
          ...row,
          fromReport: true,
        });
      } else if (
        !existing.fromReport ||
        existing.views !== row.views ||
        existing.likes !== row.likes ||
        existing.comments !== row.comments ||
        existing.shares !== row.shares ||
        existing.saves !== row.saves ||
        existing.followers !== row.followers
      ) {
        await ctx.db.patch("dailyStats", existing._id, { ...row, fromReport: true });
      }
    }
  },
});

/**
 * Replaces the counted totals of days the platform has finished counting itself. Followers and
 * saves stay as they are: TikTok's daily totals don't include them for every account.
 */
export const settledDays = internalMutation({
  args: {
    accountId: v.id("accounts"),
    rows: v.array(v.object({ day: v.string(), views: v.number(), likes: v.number(), comments: v.number(), shares: v.number() })),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return;
    for (const row of args.rows) {
      const existing = await dayRow(ctx, account, row.day);
      if (existing === null) {
        await ctx.db.insert("dailyStats", {
          owner: account.owner,
          accountId: account._id,
          platform: account.platform,
          saves: 0,
          followers: 0,
          ...row,
          fromReport: true,
        });
      } else if (
        !existing.fromReport ||
        existing.views !== row.views ||
        existing.likes !== row.likes ||
        existing.comments !== row.comments ||
        existing.shares !== row.shares
      ) {
        await ctx.db.patch("dailyStats", existing._id, { ...row, fromReport: true });
      }
    }
  },
});

/** Stores watch behaviour per post. An empty list means the platform had nothing new, so the last one stays. */
export const insights = internalMutation({
  args: {
    accountId: v.id("accounts"),
    takenAt: v.number(),
    rows: v.array(
      v.object({
        platformPostId: v.string(),
        retention: v.array(v.object({ second: v.number(), share: v.number() })),
        sources: v.array(v.object({ name: v.string(), share: v.number() })),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return;
    for (const { platformPostId, retention, sources } of args.rows) {
      if (retention.length === 0 && sources.length === 0) continue;
      const post = await ctx.db
        .query("posts")
        .withIndex("by_account_and_platformPostId", (q) => q.eq("accountId", account._id).eq("platformPostId", platformPostId))
        .unique();
      if (post === null) continue;
      const existing = await ctx.db
        .query("postInsights")
        .withIndex("by_post", (q) => q.eq("postId", post._id))
        .unique();
      const fresh = {
        updatedAt: args.takenAt,
        ...(retention.length > 0 ? { retention } : {}),
        ...(sources.length > 0 ? { sources } : {}),
      };
      if (existing === null) await ctx.db.insert("postInsights", { postId: post._id, retention, sources, updatedAt: args.takenAt });
      else await ctx.db.patch("postInsights", existing._id, fresh);
    }
    await ctx.db.patch("accounts", account._id, { insightsSyncedAt: args.takenAt });
  },
});

/** Stores today's follower total; derives new followers when the platform has no daily report. */
export const followers = internalMutation({
  args: { accountId: v.id("accounts"), total: v.number(), takenAt: v.number() },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return;
    const today = dayKey(args.takenAt);
    const row = await dayRow(ctx, account, today);
    const yesterday = await dayRow(ctx, account, addDays(today, -1));
    if (row === null) {
      await ctx.db.insert("dailyStats", {
        owner: account.owner,
        accountId: account._id,
        platform: account.platform,
        day: today,
        views: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        saves: 0,
        followers:
          yesterday?.followersTotal !== undefined ? Math.max(0, args.total - yesterday.followersTotal) : 0,
        followersTotal: args.total,
        fromReport: false,
      });
      return;
    }
    const nextFollowers =
      !row.fromReport && yesterday?.followersTotal !== undefined
        ? Math.max(0, args.total - yesterday.followersTotal)
        : row.followers;
    if (row.followersTotal === args.total && row.followers === nextFollowers) return;
    const patch: Partial<Doc<"dailyStats">> = { followersTotal: args.total };
    if (nextFollowers !== row.followers) patch.followers = nextFollowers;
    await ctx.db.patch("dailyStats", row._id, patch);
  },
});

export const comments = internalMutation({
  args: {
    accountId: v.id("accounts"),
    platform: platformValidator,
    /** On the first sync, older comments arrive already handled so the inbox starts clean. */
    doneBefore: v.optional(v.number()),
    items: v.array(
      v.object({
        platformPostId: v.string(),
        platformCommentId: v.string(),
        parentId: v.optional(v.string()),
        authorName: v.string(),
        authorHandle: v.optional(v.string()),
        text: v.string(),
        publishedAt: v.number(),
        likeCount: v.optional(v.number()),
        /** Set when the account owner already replied directly on the platform. */
        existingReply: v.optional(v.object({ text: v.string(), at: v.number() })),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return;
    const postIds = new Map<string, Id<"posts"> | null>();
    for (const item of args.items) {
      if (!postIds.has(item.platformPostId)) {
        const post = await ctx.db
          .query("posts")
          .withIndex("by_account_and_platformPostId", (q) =>
            q.eq("accountId", account._id).eq("platformPostId", item.platformPostId),
          )
          .unique();
        postIds.set(item.platformPostId, post?._id ?? null);
      }
      const postId = postIds.get(item.platformPostId);
      if (!postId) continue;
      const { platformPostId: _ignored, existingReply, ...fields } = item;
      const existing = await ctx.db
        .query("comments")
        .withIndex("by_account_and_platformCommentId", (q) =>
          q.eq("accountId", account._id).eq("platformCommentId", item.platformCommentId),
        )
        .unique();
      if (existing === null) {
        await ctx.db.insert("comments", {
          ...fields,
          owner: account.owner,
          accountId: account._id,
          postId,
          platform: args.platform,
          state:
            existingReply !== undefined
              ? "replied"
              : args.doneBefore !== undefined && item.publishedAt < args.doneBefore
                ? "done"
                : "open",
          ...(existingReply !== undefined ? { reply: { text: existingReply.text, at: existingReply.at, status: "sent" } } : {}),
        });
      } else {
        const patch: Partial<Doc<"comments">> = {};
        if (existing.text !== item.text) patch.text = item.text;
        if (existing.likeCount !== item.likeCount) patch.likeCount = item.likeCount;
        if (existing.authorName === "Someone" && item.authorName !== "Someone") {
          patch.authorName = item.authorName;
          if (item.authorHandle) patch.authorHandle = item.authorHandle;
        } else if (!existing.authorHandle && item.authorHandle) {
          patch.authorHandle = item.authorHandle;
        }
        if (existing.reply === undefined && existingReply !== undefined) {
          patch.state = "replied";
          patch.reply = { text: existingReply.text, at: existingReply.at, status: "sent" };
        }
        if (Object.keys(patch).length > 0) {
          await ctx.db.patch("comments", existing._id, patch);
        }
      }
    }
  },
});

/**
 * Rebuilds a delta-based account's days from its posts, each post on the day it
 * was published. Repairs history after a metric starts arriving late (Instagram views).
 */
export const rebuildDaysFromPosts = internalMutation({
  args: { accountId: v.id("accounts") },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return 0;
    const days = await ctx.db
      .query("dailyStats")
      .withIndex("by_account_and_day", (q) => q.eq("accountId", args.accountId))
      .take(1000);
    // Keep follower changes; only the post-derived counters are rebuilt.
    for (const day of days) {
      if (!day.fromReport) await ctx.db.patch("dailyStats", day._id, { views: 0, likes: 0, comments: 0, shares: 0, saves: 0 });
    }
    const posts = await ctx.db
      .query("posts")
      .withIndex("by_account_and_platformPostId", (q) => q.eq("accountId", args.accountId))
      .take(500);
    const dayDeltas = new Map<string, Counters>();
    for (const post of posts) {
      const day = dayKey(post.publishedAt);
      const counters = asDayCounters(post.counters);
      if (hasDelta(counters)) dayDeltas.set(day, addCounters(dayDeltas.get(day) ?? ZERO_COUNTERS, counters));
    }
    for (const [day, delta] of dayDeltas) {
      await addToDay(ctx, account, day, delta);
    }
    return posts.length;
  },
});
