import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { saveFor } from "./drafts";
import { agentIsSetUp } from "./lib/agentKeys";
import { optionalOwner, requireOwner } from "./lib/owner";
import { enforceRateLimit } from "./lib/rateLimits";
import { agentKindValidator, formatValidator, trendPostValidator } from "./validators";
import { accountsFor, DEFAULT_DAILY_USD, GOOGLE_PAGE_ERROR, isGooglePage, MAX_NOTE, MAX_PRODUCTS, productUrl, STALLED_MS, type AgentKind, type Format } from "../shared/agent";
import { dayKey } from "../shared/format";
import { postViews } from "../shared/metrics";
import type { Platform } from "../shared/platforms";

/**
 * The marketing agent's products, trends and posts. The slow work runs in agentWork. A finished post is
 * an ordinary draft: approving it means publishing or scheduling that draft, and nothing here does either.
 */

const MAX_POSTS = 60;
const KINDS_READY: readonly AgentKind[] = ["images", "text"];

function dailyLimit(): number {
  const limit = Number(process.env.AGENT_DAILY_USD);
  return Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_DAILY_USD;
}

function requireSetUp() {
  if (!agentIsSetUp()) throw new Error("Ideas aren't available yet.");
}

async function ownProduct(ctx: QueryCtx, owner: string, productId: Id<"products">): Promise<Doc<"products">> {
  const product = await ctx.db.get("products", productId);
  if (product === null || product.owner !== owner) throw new Error("Product not found.");
  return product;
}

const productsOf = (ctx: QueryCtx, owner: string) =>
  ctx.db
    .query("products")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .order("desc")
    .take(MAX_PRODUCTS);

// ------------------------------------------------------------------ what a person asks for

async function addFor(ctx: MutationCtx, owner: string, input: string): Promise<Id<"products">> {
  requireSetUp();
  const url = productUrl(input);
  if (url === null) throw new Error("Enter a public website or App Store link.");
  if (isGooglePage(url)) throw new Error(GOOGLE_PAGE_ERROR);
  const products = await productsOf(ctx, owner);
  const same = products.find((product) => product.url === url);
  const stalled = same?.status === "reading" && Date.now() - same.createdAt > STALLED_MS;
  if (same && same.status !== "failed" && !stalled) return same._id;
  if (!same && products.length >= MAX_PRODUCTS) throw new Error(`You can add up to ${MAX_PRODUCTS} products. Remove one first.`);
  await enforceRateLimit(ctx, "agent", owner);
  const now = Date.now();
  let productId = same?._id;
  if (productId) await ctx.db.patch("products", productId, { status: "reading", error: undefined, createdAt: now });
  else productId = await ctx.db.insert("products", { owner, url, status: "reading", facts: [], searches: [], images: [], createdAt: now });
  await ctx.scheduler.runAfter(0, internal.agentWork.read, { productId });
  return productId;
}

async function searchFor(ctx: MutationCtx, owner: string, productId: Id<"products">): Promise<null> {
  requireSetUp();
  const product = await ownProduct(ctx, owner, productId);
  if (product.status !== "ready") throw new Error("Wait for the page to finish loading.");
  const now = Date.now();
  if (product.searchingSince !== undefined && now - product.searchingSince < STALLED_MS) return null;
  await enforceRateLimit(ctx, "agent", owner);
  await ctx.db.patch("products", productId, { searchingSince: now, trendsError: undefined });
  await ctx.scheduler.runAfter(0, internal.agentWork.findTrends, { productId });
  return null;
}

type MakeArgs = { productId: Id<"products">; kind: AgentKind; trendId?: Id<"trends">; format?: Format; note?: string };

async function makeFor(ctx: MutationCtx, owner: string, args: MakeArgs): Promise<Id<"agentPosts">> {
  requireSetUp();
  const product = await ownProduct(ctx, owner, args.productId);
  if (product.status !== "ready") throw new Error("Wait for the page to finish loading.");
  if (!KINDS_READY.includes(args.kind)) throw new Error("Video posts aren't available yet. Pick images or text.");
  const note = args.note?.trim();
  if (note && note.length > MAX_NOTE) throw new Error(`Notes can be up to ${MAX_NOTE} characters.`);
  let format = args.format;
  if (args.trendId) {
    const trend = await ctx.db.get("trends", args.trendId);
    if (trend === null || trend.productId !== args.productId) throw new Error("That idea is no longer available. Pick another.");
    format = trend.format;
  }
  const now = Date.now();
  // Asking twice before the first one shows, such as with a double press, is the same request.
  const recent = await ctx.db
    .query("agentPosts")
    .withIndex("by_product", (q) => q.eq("productId", args.productId))
    .order("desc")
    .take(20);
  const same = recent.find((post) => post.state === "making" && now - post.updatedAt < STALLED_MS && post.kind === args.kind && post.trendId === args.trendId && post.note === (note || undefined));
  if (same) return same._id;
  await enforceRateLimit(ctx, "agent", owner);
  const agentPostId = await ctx.db.insert("agentPosts", {
    owner,
    productId: args.productId,
    ...(args.trendId ? { trendId: args.trendId } : {}),
    format: format ?? "relatable",
    kind: args.kind,
    ...(note ? { note } : {}),
    state: "making",
    createdAt: now,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.agentWork.make, { agentPostId });
  return agentPostId;
}

/** Removes a product and its trends. Posts already made stay in Drafts. */
async function removeProductFor(ctx: MutationCtx, owner: string, productId: Id<"products">) {
  await ownProduct(ctx, owner, productId);
  await dropTrends(ctx, productId);
  const posts = await ctx.db
    .query("agentPosts")
    .withIndex("by_product", (q) => q.eq("productId", productId))
    .take(500);
  for (const post of posts) await ctx.db.delete("agentPosts", post._id);
  await ctx.db.delete("products", productId);
}

async function dropTrends(ctx: MutationCtx, productId: Id<"products">) {
  const trends = await ctx.db
    .query("trends")
    .withIndex("by_product", (q) => q.eq("productId", productId))
    .take(50);
  for (const trend of trends) await ctx.db.delete("trends", trend._id);
}

/** Says when each job started. `settleOverview` turns that into what was cut off, where the clock is. */
async function overviewFor(ctx: QueryCtx, owner: string) {
  const products = await productsOf(ctx, owner);
  const posts = await ctx.db
    .query("agentPosts")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .order("desc")
    .take(MAX_POSTS);
  return {
    available: agentIsSetUp(),
    products: await Promise.all(
      products.map(async (product) => {
        const trends = await ctx.db
          .query("trends")
          .withIndex("by_product", (q) => q.eq("productId", product._id))
          .take(6);
        return {
          _id: product._id,
          url: product.url,
          status: product.status,
          error: product.error ?? null,
          readingSince: product.createdAt,
          name: product.name ?? null,
          summary: product.summary ?? null,
          audience: product.audience ?? null,
          searchingSince: product.searchingSince ?? null,
          trendsAt: product.trendsAt ?? null,
          trendsError: product.trendsError ?? null,
          trends: trends.map(({ _id, title, why, angle, format, posts: found }) => ({ _id, title, why, angle, format, posts: found })),
        };
      }),
    ),
    posts: posts.map((post) => ({
      _id: post._id,
      productId: post.productId,
      trendId: post.trendId ?? null,
      format: post.format,
      kind: post.kind,
      state: post.state,
      error: post.error ?? null,
      draftId: post.draftId ?? null,
      updatedAt: post.updatedAt,
    })),
  };
}

export const overview = query({
  args: {},
  handler: async (ctx) => {
    const owner = await optionalOwner(ctx);
    return owner === null ? null : await overviewFor(ctx, owner);
  },
});

/** Whether to show Ideas at all. */
export const available = query({ args: {}, handler: async () => agentIsSetUp() });

export const addProduct = mutation({
  args: { url: v.string() },
  handler: async (ctx, args) => addFor(ctx, await requireOwner(ctx), args.url),
});

export const removeProduct = mutation({
  args: { productId: v.id("products") },
  handler: async (ctx, args) => {
    await removeProductFor(ctx, await requireOwner(ctx), args.productId);
    return null;
  },
});

export const findTrends = mutation({
  args: { productId: v.id("products") },
  handler: async (ctx, args) => searchFor(ctx, await requireOwner(ctx), args.productId),
});

const makeArgs = {
  productId: v.id("products"),
  kind: agentKindValidator,
  trendId: v.optional(v.id("trends")),
  /** Used when there is no trend to follow. */
  format: v.optional(formatValidator),
  note: v.optional(v.string()),
};

export const make = mutation({
  args: makeArgs,
  handler: async (ctx, args) => makeFor(ctx, await requireOwner(ctx), args),
});

/** Clears a post that couldn't be made. */
export const dismiss = mutation({
  args: { agentPostId: v.id("agentPosts") },
  handler: async (ctx, args) => {
    const owner = await requireOwner(ctx);
    const post = await ctx.db.get("agentPosts", args.agentPostId);
    if (post !== null && post.owner === owner && post.state !== "ready") await ctx.db.delete("agentPosts", post._id);
    return null;
  },
});

// The MCP server has already verified who is calling, so these take the owner directly.

export const overviewInternal = internalQuery({
  args: { owner: v.string() },
  handler: async (ctx, args) => overviewFor(ctx, args.owner),
});

export const addProductInternal = internalMutation({
  args: { owner: v.string(), url: v.string() },
  handler: async (ctx, args) => addFor(ctx, args.owner, args.url),
});

export const findTrendsInternal = internalMutation({
  args: { owner: v.string(), productId: v.id("products") },
  handler: async (ctx, args) => searchFor(ctx, args.owner, args.productId),
});

export const makeInternal = internalMutation({
  args: { owner: v.string(), ...makeArgs },
  handler: async (ctx, { owner, ...args }) => makeFor(ctx, owner, args),
});

// ------------------------------------------------------------------ what the background work reads and writes

/** Whose posts may reach an AI model. Never YouTube or TikTok: the privacy policy promises that. */
const SHARED_WITH_WRITER = ["instagram", "facebook", "linkedin", "x"] as const satisfies readonly Platform[];

/** The person's best recent posts, without their stats, so new ones build on what already worked for them. */
async function whatWorked(ctx: QueryCtx, owner: string) {
  const recent = await Promise.all(
    SHARED_WITH_WRITER.map((platform) =>
      ctx.db
        .query("posts")
        .withIndex("by_owner_and_platform_and_publishedAt", (q) => q.eq("owner", owner).eq("platform", platform))
        .order("desc")
        .take(15),
    ),
  );
  return recent
    .flat()
    .map((post) => ({ platform: post.platform, text: (post.text ?? post.title ?? "").slice(0, 300), views: postViews(post.counters) ?? 0 }))
    .filter((post) => post.text && post.views > 0)
    .sort((a, b) => b.views - a.views)
    .slice(0, 6)
    .map(({ platform, text }) => ({ platform, text }));
}

export const productForWork = internalQuery({
  args: { productId: v.id("products") },
  handler: async (ctx, args) => {
    const product = await ctx.db.get("products", args.productId);
    return product === null ? null : { product, worked: await whatWorked(ctx, product.owner) };
  },
});

export const postForWork = internalQuery({
  args: { agentPostId: v.id("agentPosts") },
  handler: async (ctx, args) => {
    const post = await ctx.db.get("agentPosts", args.agentPostId);
    if (post === null || post.state !== "making") return null;
    const product = await ctx.db.get("products", post.productId);
    if (product === null) return null;
    return {
      post,
      product,
      trend: post.trendId ? await ctx.db.get("trends", post.trendId) : null,
      worked: await whatWorked(ctx, post.owner),
    };
  },
});

/** Sets money aside before work starts, so jobs running side by side can't pass the daily limit together. A product that is gone, perhaps with its
 * whole account, starts nothing. */
export const reserve = internalMutation({
  args: { productId: v.id("products"), usd: v.number() },
  handler: async (ctx, args): Promise<{ day: string } | { refused: "limit" | "gone" }> => {
    const owner = (await ctx.db.get("products", args.productId))?.owner;
    if (owner === undefined) return { refused: "gone" };
    const day = dayKey(Date.now());
    const row = await ctx.db
      .query("agentSpend")
      .withIndex("by_owner_and_day", (q) => q.eq("owner", owner).eq("day", day))
      .unique();
    if ((row?.usd ?? 0) + args.usd > dailyLimit()) return { refused: "limit" };
    if (row === null) await ctx.db.insert("agentSpend", { owner, day, usd: args.usd });
    else await ctx.db.patch("agentSpend", row._id, { usd: row.usd + args.usd });
    return { day };
  },
});

/** Replaces the amount set aside with what the work really cost. */
export const settle = internalMutation({
  args: { owner: v.string(), day: v.string(), reserved: v.number(), usd: v.number() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("agentSpend")
      .withIndex("by_owner_and_day", (q) => q.eq("owner", args.owner).eq("day", args.day))
      .unique();
    if (row !== null) await ctx.db.patch("agentSpend", row._id, { usd: Math.max(0, row.usd - args.reserved + args.usd) });
    return null;
  },
});

export const saveProduct = internalMutation({
  args: {
    productId: v.id("products"),
    learned: v.union(
      v.object({ error: v.string() }),
      v.object({
        name: v.string(),
        summary: v.string(),
        audience: v.string(),
        problem: v.string(),
        facts: v.array(v.string()),
        searches: v.array(v.string()),
        images: v.array(v.string()),
      }),
    ),
  },
  handler: async (ctx, { productId, learned }) => {
    const product = await ctx.db.get("products", productId);
    if (product === null) return null;
    if ("error" in learned) {
      await ctx.db.patch("products", productId, { status: "failed", error: learned.error });
      return null;
    }
    await ctx.db.patch("products", productId, { ...learned, status: "ready", error: undefined, searchingSince: Date.now(), trendsError: undefined });
    // Someone who has just added a product wants to see what's working in its niche next.
    await ctx.scheduler.runAfter(0, internal.agentWork.findTrends, { productId });
    return null;
  },
});

export const saveTrends = internalMutation({
  args: {
    productId: v.id("products"),
    result: v.union(
      v.object({ error: v.string() }),
      v.object({
        trends: v.array(v.object({ title: v.string(), why: v.string(), angle: v.string(), format: formatValidator, posts: v.array(trendPostValidator) })),
      }),
    ),
  },
  handler: async (ctx, { productId, result }) => {
    const product = await ctx.db.get("products", productId);
    if (product === null) return null;
    if ("error" in result) {
      await ctx.db.patch("products", productId, { searchingSince: undefined, trendsError: result.error });
      return null;
    }
    await dropTrends(ctx, productId);
    const now = Date.now();
    for (const trend of result.trends) await ctx.db.insert("trends", { ...trend, owner: product.owner, productId, createdAt: now });
    await ctx.db.patch("products", productId, { searchingSince: undefined, trendsError: undefined, trendsAt: now });
    return null;
  },
});

export const failPost = internalMutation({
  args: { agentPostId: v.id("agentPosts"), error: v.string() },
  handler: async (ctx, { agentPostId, error }) => {
    const post = await ctx.db.get("agentPosts", agentPostId);
    if (post?.state === "making") await ctx.db.patch("agentPosts", agentPostId, { state: "failed", error, updatedAt: Date.now() });
    return null;
  },
});

/**
 * Saves a finished post as a draft. Making one takes minutes, so what it belongs to is checked again here, in the
 * same step that creates the draft. Returns false when the post, its product or the whole account is gone.
 */
export const finishPost = internalMutation({
  args: {
    agentPostId: v.id("agentPosts"),
    title: v.string(),
    text: v.string(),
    platformText: v.record(v.string(), v.string()),
    mediaIds: v.array(v.string()),
  },
  handler: async (ctx, args): Promise<boolean> => {
    const post = await ctx.db.get("agentPosts", args.agentPostId);
    if (post === null || post.state !== "making" || (await ctx.db.get("products", post.productId)) === null) return false;
    const accounts = await ctx.db
      .query("accounts")
      .withIndex("by_owner", (q) => q.eq("owner", post.owner))
      .take(20);
    const draftId = await saveFor(ctx, post.owner, {
      title: args.title,
      text: args.text,
      platformText: args.platformText,
      accountIds: accountsFor(post.kind, accounts).map((account) => account._id),
      // saveFor replaces these with the server's own record of each upload.
      media: args.mediaIds.map((storageId) => ({ storageId, kind: "image" as const, mimeType: "", byteSize: 0 })),
    });
    await ctx.db.patch("agentPosts", post._id, { state: "ready", draftId, error: undefined, updatedAt: Date.now() });
    return true;
  },
});
