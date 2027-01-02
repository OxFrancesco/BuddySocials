import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, internalQuery, type MutationCtx } from "./_generated/server";
import { optionalOwner, requireOwner } from "./lib/owner";
import { setSyncTimes } from "./lib/syncState";
import { connectAppValidator, credentialPurposeValidator, platformValidator } from "./validators";
import { PLATFORMS, type Platform } from "../shared/platforms";

const ATTEMPT_TTL = 10 * 60_000;

const APP_ENV: Record<Platform, [string, string]> = {
  youtube: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"],
  instagram: ["INSTAGRAM_CLIENT_ID", "INSTAGRAM_CLIENT_SECRET"],
  tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"],
  x: ["X_CLIENT_ID", "X_CLIENT_SECRET"],
  linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
  facebook: ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"],
};

const set = (name: string) => Boolean(process.env[name]?.trim());
const appsSetUp = () => Object.fromEntries(PLATFORMS.map((platform) => [platform, APP_ENV[platform].every(set)])) as Record<Platform, boolean>;
const pagesSetUp = () => set("LINKEDIN_PAGES_ENABLED") && set("LINKEDIN_PAGES_CLIENT_ID") && set("LINKEDIN_PAGES_CLIENT_SECRET");
const dmaSetUp = () => set("LINKEDIN_DMA_CLIENT_ID") && set("LINKEDIN_DMA_CLIENT_SECRET");
const tiktokBusinessSetUp = () => set("TIKTOK_BUSINESS_ENABLED") && set("TIKTOK_BUSINESS_APP_ID") && set("TIKTOK_BUSINESS_APP_SECRET");

/** Which platforms have a developer app configured on the server, so Connect can be offered. */
export const availability = query({
  args: {},
  handler: async (ctx) => ((await optionalOwner(ctx)) === null ? null : appsSetUp()),
});

/**
 * Whether "Add a LinkedIn Page" can be offered. Besides its keys, the Pages app needs LinkedIn to
 * approve the Community Management API; until then LinkedIn refuses the sign-in, so the button
 * stays hidden until LINKEDIN_PAGES_ENABLED is set.
 */
export const pagesAvailable = query({
  args: {},
  handler: async (ctx) => (await optionalOwner(ctx)) !== null && pagesSetUp(),
});

/** Whether LinkedIn EU DMA personal post access can be offered alongside a personal LinkedIn profile. */
export const dmaAvailable = query({
  args: {},
  handler: async (ctx) => (await optionalOwner(ctx)) !== null && dmaSetUp(),
});

/**
 * Whether TikTok comments and insights can be offered. TikTok has to approve the business app first
 * and refuses the sign-in until then, so it stays hidden until TIKTOK_BUSINESS_ENABLED is set.
 */
export const tiktokBusinessAvailable = query({
  args: {},
  handler: async (ctx) => (await optionalOwner(ctx)) !== null && tiktokBusinessSetUp(),
});

/** Every sign-in this server can offer, for the MCP server. */
export const optionsInternal = internalQuery({
  args: {},
  handler: async () => ({ platforms: appsSetUp(), linkedin_page: pagesSetUp(), linkedin_posts: dmaSetUp(), tiktok_insights: tiktokBusinessSetUp() }),
});

/** The main platform token; the other rows add access from a second developer app. */
export function isPrimary(row: Pick<Doc<"credentials">, "purpose">): boolean {
  return row.purpose === undefined || row.purpose === "primary";
}

export const saveAttempt = internalMutation({
  args: {
    owner: v.string(),
    platform: platformValidator,
    state: v.string(),
    codeVerifier: v.string(),
    providerState: v.optional(v.string()),
    redirectUri: v.string(),
    client: v.optional(v.literal("desktop")),
    ownerLabel: v.optional(v.string()),
    app: v.optional(connectAppValidator),
    accountId: v.optional(v.id("accounts")),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("connectAttempts", { ...args, createdAt: Date.now() });
  },
});

/** What the confirm page shows before the code is exchanged; null when the link is unknown or stale. */
export const peekAttempt = internalQuery({
  args: { state: v.string(), now: v.number() },
  handler: async (ctx, args) => {
    const attempt = await ctx.db
      .query("connectAttempts")
      .withIndex("by_state", (q) => q.eq("state", args.state))
      .unique();
    if (attempt === null || args.now - attempt.createdAt > ATTEMPT_TTL) return null;
    return { platform: attempt.platform, ownerLabel: attempt.ownerLabel ?? null, desktop: attempt.client === "desktop" };
  },
});

/** Returns and deletes the attempt so a callback can only be used once. */
export const takeAttempt = internalMutation({
  args: { state: v.string() },
  handler: async (ctx, args) => {
    const attempt = await ctx.db
      .query("connectAttempts")
      .withIndex("by_state", (q) => q.eq("state", args.state))
      .unique();
    if (attempt === null) return null;
    await ctx.db.delete("connectAttempts", attempt._id);
    if (Date.now() - attempt.createdAt > ATTEMPT_TTL) return null;
    return attempt;
  },
});

export const storeConnection = internalMutation({
  args: {
    owner: v.string(),
    platform: platformValidator,
    platformAccountId: v.string(),
    displayName: v.string(),
    handle: v.string(),
    sealed: v.object({ keyId: v.string(), iv: v.string(), ciphertext: v.string() }),
    expiresAt: v.optional(v.number()),
    scopes: v.optional(v.array(v.string())),
    app: v.optional(v.literal("linkedinPages")),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("accounts")
      .withIndex("by_owner_and_platform", (q) => q.eq("owner", args.owner).eq("platform", args.platform))
      .take(20);
    const match = existing.find(
      (account) => account.source === "direct" && account.platformAccountId === args.platformAccountId,
    );
    let accountId = match?._id;
    // A real account replaces the made-up one an older version added for the same platform.
    for (const account of existing) {
      if (account.source !== "demo") continue;
      await ctx.db.delete("accounts", account._id);
      await ctx.scheduler.runAfter(0, internal.accounts.purgeAccountData, { accountId: account._id });
    }
    const syncStartedAt = Date.now();
    if (accountId === undefined) {
      accountId = await ctx.db.insert("accounts", {
        owner: args.owner,
        platform: args.platform,
        source: "direct",
        platformAccountId: args.platformAccountId,
        handle: args.handle,
        displayName: args.displayName,
        status: "syncing",
        ...(args.scopes ? { scopes: args.scopes } : {}),
        ...(args.app ? { app: args.app } : {}),
      });
    } else {
      await ctx.db.patch("accounts", accountId, {
        status: "syncing",
        lastError: undefined,
        consecutiveErrors: 0,
        displayName: args.displayName,
        ...(args.scopes ? { scopes: args.scopes } : {}),
      });
    }
    const credentials = await ctx.db
      .query("credentials")
      .withIndex("by_account", (q) => q.eq("accountId", accountId))
      .take(5);
    const credential = credentials.find(isPrimary) ?? null;
    const fields = { purpose: "primary" as const, ...args.sealed, updatedAt: Date.now(), ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}) };
    if (credential === null) await ctx.db.insert("credentials", { accountId, ...fields });
    else await ctx.db.replace("credentials", credential._id, { accountId, ...fields });
    await setSyncTimes(ctx, (await ctx.db.get("accounts", accountId))!, { startedAt: syncStartedAt });
    await ctx.scheduler.runAfter(0, internal.sync.syncAccount, { accountId, backfill: true, syncStartedAt });
    if (args.platform === "instagram") await ctx.scheduler.runAfter(0, internal.complianceNode.linkInstagramAccounts, {});
    return { accountId, existing: match !== undefined };
  },
});

/** Attaches a LinkedIn EU DMA read-only credential onto an existing personal LinkedIn account. */
export const storeDmaCredential = internalMutation({
  args: {
    owner: v.string(),
    accountId: v.optional(v.id("accounts")),
    sealed: v.object({ keyId: v.string(), iv: v.string(), ciphertext: v.string() }),
    expiresAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    let account = args.accountId ? await ctx.db.get("accounts", args.accountId) : null;
    if (account !== null && (account.owner !== args.owner || account.platform !== "linkedin")) {
      account = null;
    }
    if (account === null) {
      const candidates = await ctx.db
        .query("accounts")
        .withIndex("by_owner_and_platform", (q) => q.eq("owner", args.owner).eq("platform", "linkedin"))
        .take(20);
      account =
        candidates.find((row) => row.source === "direct" && row.platformAccountId.startsWith("urn:li:person:")) ?? null;
    }
    if (account === null) return null;
    const credentials = await ctx.db
      .query("credentials")
      .withIndex("by_account", (q) => q.eq("accountId", account._id))
      .take(5);
    const existing = credentials.find((row) => row.purpose === "dma") ?? null;
    const fields = {
      accountId: account._id,
      purpose: "dma" as const,
      ...args.sealed,
      updatedAt: Date.now(),
      ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}),
    };
    if (existing === null) await ctx.db.insert("credentials", fields);
    else await ctx.db.replace("credentials", existing._id, fields);

    const syncStartedAt = Date.now();
    await ctx.db.patch("accounts", account._id, {
      dmaConnected: true,
      status: "syncing",
      lastError: undefined,
      limited: undefined,
      consecutiveErrors: 0,
    });
    await setSyncTimes(ctx, account, { startedAt: syncStartedAt });
    await ctx.scheduler.runAfter(0, internal.sync.syncAccount, { accountId: account._id, backfill: true, syncStartedAt });
    return { accountId: account._id, handle: account.handle };
  },
});

/** Clears an expired LinkedIn DMA credential so the account falls back to "Sync posts" without breaking publishing. */
export const clearDmaCredential = internalMutation({
  args: { accountId: v.id("accounts") },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return;
    const credentials = await ctx.db
      .query("credentials")
      .withIndex("by_account", (q) => q.eq("accountId", args.accountId))
      .take(5);
    for (const row of credentials) {
      if (row.purpose === "dma") await ctx.db.delete("credentials", row._id);
    }
    await ctx.db.patch("accounts", args.accountId, { dmaConnected: false });
  },
});

/**
 * Links TikTok's business access to the account it belongs to. The two TikTok apps know the same
 * person by different IDs, so the account is recognised by the videos both can see. A brand-new
 * account without videos is matched by name.
 */
export const storeTikTokBusiness = internalMutation({
  args: {
    owner: v.string(),
    accountId: v.optional(v.id("accounts")),
    name: v.string(),
    videoIds: v.array(v.string()),
    sealed: v.object({ keyId: v.string(), iv: v.string(), ciphertext: v.string() }),
    expiresAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const accounts = await ctx.db
      .query("accounts")
      .withIndex("by_owner_and_platform", (q) => q.eq("owner", args.owner).eq("platform", "tiktok"))
      .take(20);
    let account: Doc<"accounts"> | null = null;
    for (const candidate of accounts) {
      if (candidate.source !== "direct" || (args.accountId !== undefined && candidate._id !== args.accountId)) continue;
      if (await sameTikTok(ctx, candidate, args)) {
        account = candidate;
        break;
      }
    }
    if (account === null) return null;
    const credentials = await ctx.db
      .query("credentials")
      .withIndex("by_account", (q) => q.eq("accountId", account._id))
      .take(5);
    const existing = credentials.find((row) => row.purpose === "tiktokBusiness") ?? null;
    const fields = {
      accountId: account._id,
      purpose: "tiktokBusiness" as const,
      ...args.sealed,
      updatedAt: Date.now(),
      ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}),
    };
    if (existing === null) await ctx.db.insert("credentials", fields);
    else await ctx.db.replace("credentials", existing._id, fields);
    const syncStartedAt = Date.now();
    await ctx.db.patch("accounts", account._id, {
      tiktokBusinessConnected: true,
      insightsSyncedAt: undefined,
      status: "syncing",
      lastError: undefined,
      limited: undefined,
      consecutiveErrors: 0,
    });
    await setSyncTimes(ctx, account, { startedAt: syncStartedAt });
    await ctx.scheduler.runAfter(0, internal.sync.syncAccount, { accountId: account._id, backfill: true, syncStartedAt });
    return { handle: account.handle };
  },
});

async function sameTikTok(ctx: MutationCtx, account: Doc<"accounts">, signedIn: { name: string; videoIds: string[] }): Promise<boolean> {
  for (const platformPostId of signedIn.videoIds) {
    const post = await ctx.db
      .query("posts")
      .withIndex("by_account_and_platformPostId", (q) => q.eq("accountId", account._id).eq("platformPostId", platformPostId))
      .first();
    if (post !== null) return true;
  }
  if (signedIn.videoIds.length > 0) return false;
  const name = signedIn.name.trim().toLowerCase();
  return account.displayName.trim().toLowerCase() === name || account.handle.trim().toLowerCase() === name;
}

/** Forgets TikTok's business access once it stops working, so the app offers to link it again. */
export const clearTikTokBusiness = internalMutation({
  args: { accountId: v.id("accounts") },
  handler: async (ctx, args) => {
    const credentials = await ctx.db
      .query("credentials")
      .withIndex("by_account", (q) => q.eq("accountId", args.accountId))
      .take(5);
    for (const row of credentials) {
      if (row.purpose === "tiktokBusiness") await ctx.db.delete("credentials", row._id);
    }
    if ((await ctx.db.get("accounts", args.accountId)) !== null) {
      await ctx.db.patch("accounts", args.accountId, { tiktokBusinessConnected: false });
    }
  },
});

export const replaceCredential = internalMutation({
  args: {
    accountId: v.id("accounts"),
    purpose: v.optional(credentialPurposeValidator),
    sealed: v.object({ keyId: v.string(), iv: v.string(), ciphertext: v.string() }),
    expiresAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const purpose = args.purpose ?? "primary";
    const credentials = await ctx.db
      .query("credentials")
      .withIndex("by_account", (q) => q.eq("accountId", args.accountId))
      .take(5);
    const credential = credentials.find((row) => (purpose === "primary" ? isPrimary(row) : row.purpose === purpose)) ?? null;
    if (credential === null) return;
    await ctx.db.replace("credentials", credential._id, {
      accountId: args.accountId,
      purpose,
      ...args.sealed,
      updatedAt: Date.now(),
      ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}),
    });
  },
});

async function disconnectFor(ctx: MutationCtx, owner: string, accountId: Id<"accounts">) {
  const account = await ctx.db.get("accounts", accountId);
  if (account === null || account.owner !== owner) throw new Error("Account not found.");
  await ctx.db.delete("accounts", account._id);
  await ctx.scheduler.runAfter(0, internal.accounts.purgeAccountData, { accountId: account._id });
}

export const disconnect = mutation({
  args: { accountId: v.id("accounts") },
  handler: async (ctx, args) => disconnectFor(ctx, await requireOwner(ctx), args.accountId),
});

export const disconnectInternal = internalMutation({
  args: { owner: v.string(), accountId: v.id("accounts") },
  handler: async (ctx, args) => disconnectFor(ctx, args.owner, args.accountId),
});

export const setPlatformAccountId = internalMutation({
  args: { accountId: v.id("accounts"), platformAccountId: v.string() },
  handler: async (ctx, args) => {
    await ctx.db.patch("accounts", args.accountId, { platformAccountId: args.platformAccountId, status: "syncing", lastError: undefined });
    await setSyncTimes(ctx, (await ctx.db.get("accounts", args.accountId))!, { startedAt: Date.now() });
  },
});
