import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { optionalOwner, requireOwner } from "./lib/owner";
import { enforceRateLimit } from "./lib/rateLimits";
import { platformValidator } from "./validators";

async function withPosts(ctx: QueryCtx, comments: Doc<"comments">[]) {
  const titles = new Map<string, { title: string | null; kind: string }>();
  for (const comment of comments) {
    if (titles.has(comment.postId)) continue;
    const post = await ctx.db.get("posts", comment.postId);
    titles.set(comment.postId, { title: post?.title ?? post?.text ?? null, kind: post?.kind ?? "post" });
  }
  return comments.map((comment) => ({
    _id: comment._id,
    postId: comment.postId,
    accountId: comment.accountId,
    platform: comment.platform,
    authorName: comment.authorName,
    authorHandle: comment.authorHandle ?? null,
    text: comment.text,
    publishedAt: comment.publishedAt,
    likeCount: comment.likeCount ?? null,
    state: comment.state,
    reply: comment.reply ?? null,
    postTitle: titles.get(comment.postId)?.title ?? null,
  }));
}

export const list = query({
  args: {
    open: v.boolean(),
    platform: v.optional(platformValidator),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const owner = await optionalOwner(ctx);
    if (owner === null) return { page: [], isDone: true, continueCursor: "" };
    const { platform } = args;
    const base =
      platform !== undefined
        ? args.open
          ? ctx.db
              .query("comments")
              .withIndex("by_owner_and_platform_and_state_and_publishedAt", (q) =>
                q.eq("owner", owner).eq("platform", platform).eq("state", "open"),
              )
          : ctx.db
              .query("comments")
              .withIndex("by_owner_and_platform_and_publishedAt", (q) => q.eq("owner", owner).eq("platform", platform))
        : args.open
          ? ctx.db
              .query("comments")
              .withIndex("by_owner_and_state_and_publishedAt", (q) => q.eq("owner", owner).eq("state", "open"))
          : ctx.db.query("comments").withIndex("by_owner_and_publishedAt", (q) => q.eq("owner", owner));
    const result = await base.order("desc").paginate(args.paginationOpts);
    return { ...result, page: await withPosts(ctx, result.page) };
  },
});

/** Open comments, capped at 100 so the badge can say "99+". */
export const openSummary = query({
  args: { platform: v.optional(platformValidator) },
  handler: async (ctx, args) => {
    const owner = await optionalOwner(ctx);
    if (owner === null) return { count: 0, latest: [] };
    const { platform } = args;
    const query =
      platform !== undefined
        ? ctx.db
            .query("comments")
            .withIndex("by_owner_and_platform_and_state_and_publishedAt", (q) =>
              q.eq("owner", owner).eq("platform", platform).eq("state", "open"),
            )
        : ctx.db
            .query("comments")
            .withIndex("by_owner_and_state_and_publishedAt", (q) => q.eq("owner", owner).eq("state", "open"));
    const open = await query.order("desc").take(100);
    return { count: open.length, latest: await withPosts(ctx, open.slice(0, 4)) };
  },
});

export const forPost = query({
  args: { postId: v.id("posts") },
  handler: async (ctx, args) => {
    const owner = await optionalOwner(ctx);
    return owner === null ? [] : await forPostFor(ctx, owner, args.postId);
  },
});

async function forPostFor(ctx: QueryCtx, owner: string, postId: Id<"posts">) {
  const post = await ctx.db.get("posts", postId);
  if (post === null || post.owner !== owner) return [];
  const comments = await ctx.db
    .query("comments")
    .withIndex("by_post_and_publishedAt", (q) => q.eq("postId", postId))
    .order("desc")
    .take(100);
  return await withPosts(ctx, comments);
}

/** Returns false when an earlier reply is still on its way, and then this one is not sent. */
async function replyFor(ctx: MutationCtx, owner: string, args: { commentId: Id<"comments">; text: string }): Promise<boolean> {
  const text = args.text.trim();
  if (text.length === 0) throw new Error("Write a reply first.");
  if (text.length > 2000) throw new Error("That reply is too long.");
  const comment = await ctx.db.get("comments", args.commentId);
  if (comment === null || comment.owner !== owner) throw new Error("Comment not found.");
  if (comment.reply?.status === "sending") return false;
  await enforceRateLimit(ctx, "commentReply", owner);
  await ctx.db.patch("comments", comment._id, {
    state: "replied",
    reply: { text, at: Date.now(), status: "sending" },
  });
  await ctx.scheduler.runAfter(0, internal.sync.sendReply, { commentId: comment._id });
  return true;
}

/** Returns false for a comment that was replied to, which stays replied. */
async function setDoneFor(ctx: MutationCtx, owner: string, args: { commentId: Id<"comments">; done: boolean }): Promise<boolean> {
  const comment = await ctx.db.get("comments", args.commentId);
  if (comment === null || comment.owner !== owner) throw new Error("Comment not found.");
  if (comment.reply !== undefined && comment.reply.status !== "failed") return false;
  await ctx.db.patch("comments", comment._id, { state: args.done ? "done" : "open" });
  return true;
}

export const reply = mutation({
  args: { commentId: v.id("comments"), text: v.string() },
  handler: async (ctx, args) => replyFor(ctx, await requireOwner(ctx), args),
});

export const setDone = mutation({
  args: { commentId: v.id("comments"), done: v.boolean() },
  handler: async (ctx, args) => setDoneFor(ctx, await requireOwner(ctx), args),
});

// The MCP server has already verified who is calling, so these take the owner directly.

export const forPostInternal = internalQuery({
  args: { owner: v.string(), postId: v.id("posts") },
  handler: async (ctx, args) => forPostFor(ctx, args.owner, args.postId),
});

export const replyInternal = internalMutation({
  args: { owner: v.string(), commentId: v.id("comments"), text: v.string() },
  handler: async (ctx, { owner, ...args }) => replyFor(ctx, owner, args),
});

export const setDoneInternal = internalMutation({
  args: { owner: v.string(), commentId: v.id("comments"), done: v.boolean() },
  handler: async (ctx, { owner, ...args }) => setDoneFor(ctx, owner, args),
});

export const replyTarget = internalQuery({
  args: { commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get("comments", args.commentId);
    if (comment === null) return null;
    const post = await ctx.db.get("posts", comment.postId);
    if (post === null) return null;
    return { comment, post };
  },
});

export const replyResult = internalMutation({
  args: { commentId: v.id("comments"), error: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get("comments", args.commentId);
    if (comment === null || comment.reply === undefined) return;
    await ctx.db.patch("comments", comment._id, {
      state: args.error === undefined ? "replied" : "open",
      reply: {
        ...comment.reply,
        status: args.error === undefined ? "sent" : "failed",
        ...(args.error !== undefined ? { error: args.error } : {}),
      },
    });
  },
});

export const listInternal = internalQuery({
  args: { owner: v.string(), open: v.boolean(), platform: v.optional(platformValidator), limit: v.optional(v.number()), before: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(Math.round(args.limit ?? 25), 1), 50);
    const before = args.before ?? Number.MAX_SAFE_INTEGER;
    const { platform } = args;
    const base =
      platform !== undefined
        ? args.open
          ? ctx.db
              .query("comments")
              .withIndex("by_owner_and_platform_and_state_and_publishedAt", (q) =>
                q.eq("owner", args.owner).eq("platform", platform).eq("state", "open").lt("publishedAt", before),
              )
          : ctx.db
              .query("comments")
              .withIndex("by_owner_and_platform_and_publishedAt", (q) => q.eq("owner", args.owner).eq("platform", platform).lt("publishedAt", before))
        : args.open
          ? ctx.db
              .query("comments")
              .withIndex("by_owner_and_state_and_publishedAt", (q) => q.eq("owner", args.owner).eq("state", "open").lt("publishedAt", before))
          : ctx.db.query("comments").withIndex("by_owner_and_publishedAt", (q) => q.eq("owner", args.owner).lt("publishedAt", before));
    const rows = await base.order("desc").take(limit);
    return await withPosts(ctx, rows);
  },
});
