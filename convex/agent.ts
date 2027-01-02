import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { saveFor } from "./drafts";
import { optionalOwner, requireOwner } from "./lib/owner";
import { enforceRateLimit } from "./lib/rateLimits";
import { uploadFor } from "./media";
import { agentKindValidator, formatValidator, trendPostValidator } from "./validators";
import { accountsFor, isPostLink, isTrendPlatform, MAX_NOTE, MAX_PRODUCTS, MAX_TREND_POSTS, MAX_TRENDS, productUrl, type AgentKind, type Format } from "../shared/agent";

/**
 * Ideas: products, trends and the posts made from them. Nothing here calls an AI model. The app leaves requests
 * ("reading", "searchingSince", "making"), and the person's own agent answers them through the MCP server or the CLI.
 * A finished post is an ordinary draft: approving it means publishing or scheduling that draft, and nothing here does either.
 */

const MAX_POSTS = 60;
/** What the app's buttons can ask for. An agent may also save a video it made. */
const ASKABLE: readonly AgentKind[] = ["images", "text"];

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

/** Tidies text an agent sent and refuses it when it is empty or too long to show. */
function words(value: string, label: string, max: number): string {
  const text = value.trim();
  if (!text) throw new Error(`${label} is empty.`);
  if (text.length > max) throw new Error(`${label} can be up to ${max} characters.`);
  return text;
}

// ------------------------------------------------------------------ what a person asks for in the app

/** The product at this address, or a new row for it. */
async function productAt(ctx: MutationCtx, owner: string, input: string): Promise<{ product: Doc<"products">; added: boolean }> {
  const url = productUrl(input);
  if (url === null) throw new Error("Enter a public website or app link.");
  const products = await productsOf(ctx, owner);
  const same = products.find((product) => product.url === url);
  if (same) return { product: same, added: false };
  if (products.length >= MAX_PRODUCTS) throw new Error(`You can add up to ${MAX_PRODUCTS} products. Remove one first.`);
  await enforceRateLimit(ctx, "agent", owner);
  const id = await ctx.db.insert("products", { owner, url, status: "reading", facts: [], searches: [], images: [], createdAt: Date.now() });
  return { product: (await ctx.db.get("products", id))!, added: true };
}

export const addProduct = mutation({
  args: { url: v.string() },
  handler: async (ctx, args): Promise<Id<"products">> => {
    const { product } = await productAt(ctx, await requireOwner(ctx), args.url);
    if (product.status === "failed") await ctx.db.patch("products", product._id, { status: "reading", error: undefined, createdAt: Date.now() });
    return product._id;
  },
});

export const findTrends = mutation({
  args: { productId: v.id("products") },
  handler: async (ctx, args) => {
    const owner = await requireOwner(ctx);
    const product = await ownProduct(ctx, owner, args.productId);
    if (product.status !== "ready") throw new Error("Your agent hasn't read this page yet.");
    if (product.searchingSince !== undefined) return null;
    await enforceRateLimit(ctx, "agent", owner);
    await ctx.db.patch("products", product._id, { searchingSince: Date.now(), trendsError: undefined });
    return null;
  },
});

async function trendOf(ctx: QueryCtx, productId: Id<"products">, trendId: Id<"trends">): Promise<Doc<"trends">> {
  const trend = await ctx.db.get("trends", trendId);
  if (trend === null || trend.productId !== productId) throw new Error("That idea is no longer available. Pick another.");
  return trend;
}

export const make = mutation({
  args: {
    productId: v.id("products"),
    kind: agentKindValidator,
    trendId: v.optional(v.id("trends")),
    /** Used when there is no trend to follow. */
    format: v.optional(formatValidator),
    note: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<Id<"agentPosts">> => {
    const owner = await requireOwner(ctx);
    const product = await ownProduct(ctx, owner, args.productId);
    if (product.status !== "ready") throw new Error("Your agent hasn't read this page yet.");
    if (!ASKABLE.includes(args.kind)) throw new Error("Pick images or text.");
    const note = args.note?.trim() || undefined;
    if (note && note.length > MAX_NOTE) throw new Error(`Notes can be up to ${MAX_NOTE} characters.`);
    const format = args.trendId ? (await trendOf(ctx, product._id, args.trendId)).format : args.format;
    // Asking twice before the first one is done, such as with a double press, is the same request.
    const recent = await ctx.db
      .query("agentPosts")
      .withIndex("by_product", (q) => q.eq("productId", product._id))
      .order("desc")
      .take(20);
    const same = recent.find((post) => post.state === "making" && post.kind === args.kind && post.trendId === args.trendId && post.note === note);
    if (same) return same._id;
    await enforceRateLimit(ctx, "agent", owner);
    const now = Date.now();
    return await ctx.db.insert("agentPosts", {
      owner,
      productId: product._id,
      ...(args.trendId ? { trendId: args.trendId } : {}),
      format: format ?? "relatable",
      kind: args.kind,
      ...(note ? { note } : {}),
      state: "making",
      createdAt: now,
      updatedAt: now,
    });
  },
});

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

export const removeProduct = mutation({
  args: { productId: v.id("products") },
  handler: async (ctx, args) => {
    await removeProductFor(ctx, await requireOwner(ctx), args.productId);
    return null;
  },
});

/** Takes back a request nobody has answered, or clears one that couldn't be done. A finished post is a draft, and is deleted there. */
async function dismissFor(ctx: MutationCtx, owner: string, agentPostId: Id<"agentPosts">): Promise<boolean> {
  const post = await ctx.db.get("agentPosts", agentPostId);
  if (post === null || post.owner !== owner || post.state === "ready") return false;
  await ctx.db.delete("agentPosts", post._id);
  return true;
}

export const dismiss = mutation({
  args: { agentPostId: v.id("agentPosts") },
  handler: async (ctx, args) => dismissFor(ctx, await requireOwner(ctx), args.agentPostId),
});

// ------------------------------------------------------------------ what the app and agents read

async function overviewFor(ctx: QueryCtx, owner: string) {
  const products = await productsOf(ctx, owner);
  const posts = await ctx.db
    .query("agentPosts")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .order("desc")
    .take(MAX_POSTS);
  return {
    // Apps from before agents did the work ask this first, and keep Ideas hidden: their wording promises work that no longer runs here.
    available: false,
    products: await Promise.all(
      products.map(async (product) => {
        const trends = await ctx.db
          .query("trends")
          .withIndex("by_product", (q) => q.eq("productId", product._id))
          .take(MAX_TRENDS);
        return {
          _id: product._id,
          url: product.url,
          status: product.status,
          error: product.error ?? null,
          readingSince: product.createdAt,
          name: product.name ?? null,
          summary: product.summary ?? null,
          audience: product.audience ?? null,
          problem: product.problem ?? null,
          facts: product.facts,
          images: product.images,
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
      note: post.note ?? null,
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

/** For older apps; see `available` above. */
export const available = query({ args: {}, handler: async () => false });

// ------------------------------------------------------------------ what an agent saves
// The MCP server has already verified who is calling, so these take the owner directly.

export const overviewInternal = internalQuery({
  args: { owner: v.string() },
  handler: async (ctx, args) => overviewFor(ctx, args.owner),
});

export const removeProductInternal = internalMutation({
  args: { owner: v.string(), productId: v.id("products") },
  handler: async (ctx, args) => {
    await removeProductFor(ctx, args.owner, args.productId);
    return null;
  },
});

export const dismissInternal = internalMutation({
  args: { owner: v.string(), agentPostId: v.id("agentPosts") },
  handler: async (ctx, args) => dismissFor(ctx, args.owner, args.agentPostId),
});

export const saveProduct = internalMutation({
  args: {
    owner: v.string(),
    /** The product to fill in, or the address of a new or existing one. */
    productId: v.optional(v.id("products")),
    url: v.optional(v.string()),
    name: v.string(),
    summary: v.string(),
    audience: v.string(),
    problem: v.string(),
    facts: v.array(v.string()),
    images: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { owner, productId, url, ...learned }): Promise<Id<"products">> => {
    if (productId === undefined && url === undefined) throw new Error("Pass product_id or url.");
    if (learned.facts.length > 20) throw new Error("Save up to 20 facts.");
    const images = learned.images?.map((image) => {
      const link = productUrl(image);
      if (link === null) throw new Error("Each image has to be a public link.");
      return link;
    });
    if (images && images.length > 10) throw new Error("Save up to 10 image links.");
    const fields = {
      name: words(learned.name, "name", 80),
      summary: words(learned.summary, "summary", 300),
      audience: words(learned.audience, "audience", 200),
      problem: words(learned.problem, "problem", 300),
      facts: learned.facts.map((fact) => words(fact, "A fact", 300)),
      ...(images ? { images } : {}),
    };
    const { product, added } = productId !== undefined ? { product: await ownProduct(ctx, owner, productId), added: false } : await productAt(ctx, owner, url!);
    // Someone who added a product in the app is waiting to see what works in its niche, so that is asked for next.
    const asked = !added && product.status !== "ready";
    await ctx.db.patch("products", product._id, {
      ...fields,
      status: "ready",
      error: undefined,
      ...(asked ? { searchingSince: Date.now(), trendsError: undefined } : {}),
    });
    return product._id;
  },
});

const trendValidator = v.object({ title: v.string(), why: v.string(), angle: v.string(), format: formatValidator, posts: v.array(trendPostValidator) });

export const saveTrends = internalMutation({
  args: { owner: v.string(), productId: v.id("products"), trends: v.array(trendValidator) },
  handler: async (ctx, { owner, productId, trends }): Promise<Id<"trends">[]> => {
    const product = await ownProduct(ctx, owner, productId);
    if (product.status !== "ready") throw new Error("Save the product with save_product first.");
    if (trends.length === 0 || trends.length > MAX_TRENDS) throw new Error(`Save 1 to ${MAX_TRENDS} trends.`);
    const now = Date.now();
    const checked = trends.map((trend) => {
      if (trend.posts.length === 0 || trend.posts.length > MAX_TREND_POSTS) throw new Error(`Each trend needs 1 to ${MAX_TREND_POSTS} example posts.`);
      return {
        title: words(trend.title, "A trend's title", 120),
        why: words(trend.why, "why", 400),
        angle: words(trend.angle, "angle", 400),
        format: trend.format,
        posts: trend.posts.map((post): Infer<typeof trendPostValidator> => {
          if (!isTrendPlatform(post.platform) || !isPostLink(post.platform, post.url)) throw new Error(`${post.url} is not a link to a public ${post.platform} post.`);
          const url = new URL(post.url).href;
          if (url.length > 2000) throw new Error("A post's link can be up to 2000 characters.");
          for (const count of [post.views, post.likes]) if (count !== undefined && !(count >= 0 && count <= 1e12)) throw new Error("views and likes have to be real counts, from zero up.");
          return { ...post, url, text: words(post.text, "An example post's text", 2000).slice(0, 500), ...(post.author ? { author: post.author.trim().slice(0, 100) } : {}) };
        }),
      };
    });
    await dropTrends(ctx, productId);
    const ids: Id<"trends">[] = [];
    for (const trend of checked) ids.push(await ctx.db.insert("trends", { ...trend, owner, productId, createdAt: now }));
    await ctx.db.patch("products", productId, { searchingSince: undefined, trendsError: undefined, trendsAt: now });
    return ids;
  },
});

/** Saves a post an agent made as a draft. It answers a request from the app, or starts from the agent's own conversation. */
export const savePost = internalMutation({
  args: {
    owner: v.string(),
    requestId: v.optional(v.id("agentPosts")),
    productId: v.optional(v.id("products")),
    kind: v.optional(agentKindValidator),
    trendId: v.optional(v.id("trends")),
    format: v.optional(formatValidator),
    title: v.optional(v.string()),
    text: v.string(),
    platformText: v.optional(v.record(v.string(), v.string())),
    accountIds: v.optional(v.array(v.id("accounts"))),
    mediaIds: v.array(v.string()),
  },
  handler: async (ctx, { owner, ...args }): Promise<{ postId: Id<"agentPosts">; draftId: Id<"drafts"> }> => {
    const request = args.requestId === undefined ? null : await ctx.db.get("agentPosts", args.requestId);
    if (args.requestId !== undefined && (request === null || request.owner !== owner)) throw new Error("Request not found. It may have been taken back.");
    if (request?.state === "ready") throw new Error("This request already has a draft.");
    const productId = request?.productId ?? args.productId;
    const kind = request?.kind ?? args.kind;
    if (productId === undefined || kind === undefined) throw new Error("Pass request_id, or product_id and kind.");
    const product = await ownProduct(ctx, owner, productId);
    const trendId = request === null ? args.trendId : request.trendId;
    const format: Format = request?.format ?? (trendId ? (await trendOf(ctx, product._id, trendId)).format : (args.format ?? "relatable"));

    const kinds = await Promise.all(args.mediaIds.map(async (id) => (await uploadFor(ctx, id))?.kind));
    if (kind === "images" && (kinds.length === 0 || kinds.some((found) => found !== "image"))) throw new Error("An image set needs 1 to 4 images in media_ids.");
    if (kind === "text" && kinds.length > 0) throw new Error("A written post takes no media. Use kind images or video.");
    if (kind === "video" && (kinds.length !== 1 || kinds[0] !== "video")) throw new Error("A video post needs one video in media_ids.");

    const accounts = await ctx.db
      .query("accounts")
      .withIndex("by_owner", (q) => q.eq("owner", owner))
      .take(20);
    const draftId = await saveFor(ctx, owner, {
      ...(args.title ? { title: args.title } : {}),
      text: words(args.text, "text", 1e6),
      ...(args.platformText ? { platformText: args.platformText } : {}),
      accountIds: args.accountIds ?? accountsFor(kind, accounts).map((account) => account._id),
      // saveFor replaces these with the server's own record of each upload.
      media: args.mediaIds.map((storageId) => ({ storageId, kind: "image" as const, mimeType: "", byteSize: 0 })),
    });
    const now = Date.now();
    if (request !== null) {
      await ctx.db.patch("agentPosts", request._id, { state: "ready", draftId, error: undefined, updatedAt: now });
      return { postId: request._id, draftId };
    }
    const postId = await ctx.db.insert("agentPosts", {
      owner,
      productId: product._id,
      ...(trendId ? { trendId } : {}),
      format,
      kind,
      state: "ready",
      draftId,
      createdAt: now,
      updatedAt: now,
    });
    return { postId, draftId };
  },
});

/** Tells the person why a request can't be done. They can ask again in the app. */
export const decline = internalMutation({
  args: { owner: v.string(), requestId: v.optional(v.id("agentPosts")), productId: v.optional(v.id("products")), reason: v.string() },
  handler: async (ctx, { owner, requestId, productId, reason }) => {
    const error = words(reason, "reason", 200);
    if (requestId !== undefined) {
      const post = await ctx.db.get("agentPosts", requestId);
      if (post === null || post.owner !== owner || post.state !== "making") throw new Error("There is no open request with that ID.");
      await ctx.db.patch("agentPosts", requestId, { state: "failed", error, updatedAt: Date.now() });
      return null;
    }
    if (productId === undefined) throw new Error("Pass request_id or product_id.");
    const product = await ownProduct(ctx, owner, productId);
    if (product.status === "reading") await ctx.db.patch("products", productId, { status: "failed", error });
    else if (product.searchingSince !== undefined) await ctx.db.patch("products", productId, { searchingSince: undefined, trendsError: error });
    else throw new Error("This product has no open request.");
    return null;
  },
});
