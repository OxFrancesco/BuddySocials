"use node";

import { createHash, randomBytes } from "node:crypto";
import type { OAuthTokenSet } from "@opencoredev/social-sdk/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { action, internalAction, type ActionCtx } from "./_generated/server";
import { administeredPages, authorizationUrl as pagesAuthorizationUrl, exchangeCode } from "./social/linkedinPages";
import * as linkedinDma from "./social/linkedinDma";
import * as facebook from "./social/facebook";
import * as tiktokBusiness from "./social/tiktokBusiness";
import { requireOwner } from "./lib/owner";
import { enforceRateLimit } from "./lib/rateLimits";
import { openCredential, sealCredential } from "./social/client";
import { providerFor, toCredential } from "./social/oauth";
import { platformValidator } from "./validators";
import { friendlyConnectError } from "./lib/connectErrors";
import type { Platform } from "../shared/platforms";

function base64url(bytes: Buffer): string {
  return bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Instagram Login hands back an app-scoped ID, but the SDK's account checks
 * compare against the professional account's `user_id`. Store that one.
 */
async function instagramUserId(accessToken: string, fallback: string): Promise<string> {
  const response = await fetch("https://graph.instagram.com/v25.0/me?fields=user_id", {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) return fallback;
  const data = (await response.json()) as { user_id?: unknown };
  return typeof data.user_id === "string" || typeof data.user_id === "number" ? String(data.user_id) : fallback;
}

function callbackUri(): string {
  const site = process.env.CONVEX_SITE_URL;
  if (!site) throw new Error("CONVEX_SITE_URL is missing.");
  return `${site}/oauth/callback`;
}

/**
 * Asks the platform to show its login or account picker instead of reusing the
 * account the browser is already signed in to. X, TikTok and LinkedIn have no
 * such switch; they sign in whoever the browser has. Facebook asks in its own URL.
 */
function askForAccount(platform: Platform, authorizationUrl: string): string {
  const url = new URL(authorizationUrl);
  if (platform === "youtube") url.searchParams.set("prompt", "select_account consent");
  if (platform === "instagram") url.searchParams.set("force_reauth", "true");
  return url.toString();
}

/** Starts the platform's OAuth consent flow and returns the URL the phone opens. */
export const begin = action({
  args: {
    platform: platformValidator,
    another: v.optional(v.boolean()),
    client: v.optional(v.literal("desktop")),
    /** LinkedIn only: connect the company Pages you administer instead of your profile. */
    pages: v.optional(v.boolean()),
    /** LinkedIn only: link EU DMA read access to sync personal LinkedIn posts. */
    dma: v.optional(v.boolean()),
    /** TikTok only: link comments, saves, watch time and retention to an account already connected. */
    business: v.optional(v.boolean()),
    accountId: v.optional(v.id("accounts")),
  },
  handler: async (ctx, args): Promise<string> => {
    const owner = await requireOwner(ctx);
    await enforceRateLimit(ctx, "oauthBegin", owner);
    const identity = await ctx.auth.getUserIdentity();
    return await startFor(ctx, owner, { ...args, ownerLabel: ownerLabel(identity?.email ?? identity?.name) });
  },
});

/** "francesco@example.com" → "fr•••@example.com": enough for someone to recognise their own account. */
function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at < 0) return email.length > 2 ? `${email.slice(0, 2)}•••` : email;
  return `${email.slice(0, Math.min(2, at))}•••${email.slice(at)}`;
}

/** Whose dashboard the account goes into, for the page that asks to confirm it. Without one, somebody could be tricked into linking theirs to a stranger's. */
function ownerLabel(name: string | null | undefined): string {
  const label = maskEmail(name?.trim() ?? "");
  if (!label) throw new Error("Open the BuddySocials app and sign in once with your email, then try again.");
  return label;
}

/** The same as `begin`, for the MCP server and the owner's own scripts, where the caller is already known. It ends on a web page. */
export const beginInternal = internalAction({
  args: {
    owner: v.string(),
    platform: platformValidator,
    another: v.optional(v.boolean()),
    pages: v.optional(v.boolean()),
    dma: v.optional(v.boolean()),
    business: v.optional(v.boolean()),
    accountId: v.optional(v.id("accounts")),
  },
  handler: async (ctx, { owner, ...args }): Promise<string> => {
    await enforceRateLimit(ctx, "oauthBegin", owner);
    const email: string | null = await ctx.runQuery(internal.profiles.emailOf, { owner });
    return await startFor(ctx, owner, { ...args, client: "desktop", ownerLabel: ownerLabel(email) });
  },
});

async function startFor(
  ctx: ActionCtx,
  owner: string,
  args: {
    platform: Platform;
    another?: boolean;
    client?: "desktop";
    pages?: boolean;
    dma?: boolean;
    business?: boolean;
    accountId?: Doc<"accounts">["_id"];
    ownerLabel: string;
  },
): Promise<string> {
  const label = { ownerLabel: args.ownerLabel };
  {
    const redirectUri = callbackUri();
    const state = base64url(randomBytes(24));
    const codeVerifier = base64url(randomBytes(48));
    if (args.dma) {
      if (args.platform !== "linkedin") throw new Error("Only LinkedIn uses DMA post access.");
      const url = linkedinDma.authorizationUrl(state, redirectUri);
      await ctx.runMutation(internal.connectStore.saveAttempt, {
        owner,
        platform: "linkedin",
        state,
        codeVerifier,
        redirectUri,
        app: "linkedinDma",
        ...(args.accountId ? { accountId: args.accountId } : {}),
        ...(args.client ? { client: args.client } : {}),
        ...label,
      });
      return url;
    }
    if (args.business) {
      if (args.platform !== "tiktok") throw new Error("Only TikTok has business access.");
      // TikTok for Business only accepts redirect addresses that end in a slash.
      const slashed = `${redirectUri}/`;
      const url = tiktokBusiness.authorizationUrl(state, slashed);
      await ctx.runMutation(internal.connectStore.saveAttempt, {
        owner,
        platform: "tiktok",
        state,
        codeVerifier,
        redirectUri: slashed,
        app: "tiktokBusiness",
        ...(args.accountId ? { accountId: args.accountId } : {}),
        ...(args.client ? { client: args.client } : {}),
        ...label,
      });
      return url;
    }
    if (args.pages) {
      if (args.platform !== "linkedin") throw new Error("Only LinkedIn has company Pages.");
      const url = pagesAuthorizationUrl(state, redirectUri);
      await ctx.runMutation(internal.connectStore.saveAttempt, {
        owner,
        platform: "linkedin",
        state,
        codeVerifier,
        redirectUri,
        app: "linkedinPages",
        ...(args.client ? { client: args.client } : {}),
        ...label,
      });
      return url;
    }
    // Facebook Pages: Facebook Login, then one account per Page (social/facebook.ts).
    if (args.platform === "facebook") {
      const url = facebook.authorizationUrl(state, redirectUri, { another: args.another === true });
      await ctx.runMutation(internal.connectStore.saveAttempt, {
        owner,
        platform: "facebook",
        state,
        codeVerifier,
        redirectUri,
        ...(args.client ? { client: args.client } : {}),
        ...label,
      });
      return url;
    }
    const codeChallenge = base64url(createHash("sha256").update(codeVerifier).digest());
    const provider = providerFor(args.platform, redirectUri, () => {});
    const started = await provider.start({
      platforms: [args.platform],
      capabilities: [],
      redirectUri,
      state,
      codeChallenge,
    });
    await ctx.runMutation(internal.connectStore.saveAttempt, {
      owner,
      platform: args.platform,
      state,
      codeVerifier,
      redirectUri,
      ...(started.providerState ? { providerState: started.providerState } : {}),
      ...(args.client ? { client: args.client } : {}),
      ...label,
    });
    return args.another ? askForAccount(args.platform, started.authorizationUrl) : started.authorizationUrl;
  }
}

/** Stores one account per LinkedIn Page the member may post as, all sharing the member's token. */
async function completePages(
  ctx: ActionCtx,
  attempt: Doc<"connectAttempts">,
  callbackUrl: string,
  desktop: boolean,
): Promise<{ platform: string; handle: string; existing: boolean; desktop: boolean } | { error: string; desktop: boolean }> {
  try {
    const credential = await exchangeCode(callbackUrl, attempt.redirectUri);
    const pages = await administeredPages(credential.accessToken);
    if (pages.length === 0) {
      return { error: "This LinkedIn account isn't an admin of any Page. Ask a Page admin to give you the Admin or Content admin role.", desktop };
    }
    let existing = true;
    for (const page of pages) {
      const stored = await ctx.runMutation(internal.connectStore.storeConnection, {
        owner: attempt.owner,
        platform: "linkedin",
        platformAccountId: page.urn,
        displayName: page.name,
        handle: page.handle,
        sealed: sealCredential(credential),
        app: "linkedinPages",
        ...(credential.expiresAt ? { expiresAt: credential.expiresAt } : {}),
        ...(credential.scopes ? { scopes: credential.scopes } : {}),
      });
      existing &&= stored.existing;
    }
    return { platform: "linkedin", handle: pages.map((page) => page.name).join(", "), existing, desktop };
  } catch (error) {
    console.error("LinkedIn Pages sign-in failed", error);
    return { error: "LinkedIn did not accept the sign-in. Try again.", desktop };
  }
}

async function facebookUserId(userToken: string): Promise<string | null> {
  try {
    const response = await fetch(`https://graph.facebook.com/${facebook.GRAPH_VERSION}/me?fields=id`, {
      headers: { authorization: `Bearer ${userToken}` },
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { id?: unknown };
    return typeof data.id === "string" ? data.id : null;
  } catch {
    return null;
  }
}

/** Stores one account per Facebook Page the person may post to, each with its own Page token. */
async function completeFacebook(
  ctx: ActionCtx,
  attempt: Doc<"connectAttempts">,
  callbackUrl: string,
  desktop: boolean,
): Promise<{ platform: string; handle: string; existing: boolean; desktop: boolean } | { error: string; desktop: boolean }> {
  try {
    const userToken = await facebook.exchangeCode(callbackUrl, attempt.redirectUri);
    const pages = await facebook.administeredPages(userToken);
    const metaUserId = await facebookUserId(userToken);
    if (pages.length === 0) {
      return {
        error: "This Facebook account can't post to any Page. Choose your Pages when Facebook asks, or ask a Page admin for full control or content access.",
        desktop,
      };
    }
    let existing = true;
    for (const page of pages) {
      const stored = await ctx.runMutation(internal.connectStore.storeConnection, {
        owner: attempt.owner,
        platform: "facebook",
        platformAccountId: page.id,
        displayName: page.name,
        handle: page.handle,
        sealed: sealCredential(page.credential),
        ...(page.credential.scopes ? { scopes: page.credential.scopes } : {}),
      });
      existing &&= stored.existing;
      // Meta's data-deletion and deauthorize callbacks name the person, not the Page.
      if (metaUserId) {
        await ctx.runMutation(internal.compliance.linkMetaUser, { accountId: stored.accountId, source: "facebook", metaUserId });
      }
    }
    return { platform: "facebook", handle: pages.map((page) => page.name).join(", "), existing, desktop };
  } catch (error) {
    console.error("Facebook sign-in failed", error instanceof Error ? error.message : String(error));
    return { error: "Facebook did not accept the sign-in. Try again.", desktop };
  }
}

/** Attaches LinkedIn EU DMA personal post-reading access to the owner's LinkedIn profile account. */
async function completeDma(
  ctx: ActionCtx,
  attempt: Doc<"connectAttempts">,
  callbackUrl: string,
  desktop: boolean,
): Promise<{ platform: string; handle: string; existing: boolean; desktop: boolean } | { error: string; desktop: boolean }> {
  try {
    const credential = await linkedinDma.exchangeCode(callbackUrl, attempt.redirectUri);
    const stored = await ctx.runMutation(internal.connectStore.storeDmaCredential, {
      owner: attempt.owner,
      ...(attempt.accountId ? { accountId: attempt.accountId } : {}),
      sealed: sealCredential(credential),
      ...(credential.expiresAt ? { expiresAt: credential.expiresAt } : {}),
    });
    if (stored === null) {
      return { error: "Connect your LinkedIn profile first, then enable post access.", desktop };
    }
    return { platform: "linkedin", handle: "LinkedIn posts", existing: false, desktop };
  } catch (error) {
    console.error("LinkedIn DMA sign-in failed", error);
    return { error: "LinkedIn did not grant post access. Make sure your LinkedIn account is in the EU/EEA and try again.", desktop };
  }
}

/** Links TikTok's business access to the TikTok account it belongs to. */
async function completeTikTokBusiness(
  ctx: ActionCtx,
  attempt: Doc<"connectAttempts">,
  callbackUrl: string,
  desktop: boolean,
): Promise<{ platform: string; handle: string; existing: boolean; desktop: boolean } | { error: string; desktop: boolean }> {
  try {
    const credential = await tiktokBusiness.exchangeCode(callbackUrl, attempt.redirectUri);
    const { name, videoIds } = await tiktokBusiness.businessIdentity(credential);
    const stored = await ctx.runMutation(internal.connectStore.storeTikTokBusiness, {
      owner: attempt.owner,
      ...(attempt.accountId ? { accountId: attempt.accountId } : {}),
      name,
      videoIds,
      sealed: sealCredential(credential),
      ...(credential.expiresAt ? { expiresAt: credential.expiresAt } : {}),
    });
    if (stored === null) {
      return {
        error: `You signed in to TikTok as ${name}, which isn't the account you picked. Switch accounts in TikTok or your browser, then try again.`,
        desktop,
      };
    }
    return { platform: "tiktok", handle: `Comments and insights for ${stored.handle}`, existing: false, desktop };
  } catch (error) {
    console.error("TikTok business sign-in failed", error instanceof Error ? error.message : String(error));
    return { error: friendlyConnectError("tiktok", error), desktop };
  }
}

/** Runs from the HTTP callback: exchanges the code, seals the token, creates the account. */
export const complete = internalAction({
  args: { state: v.string(), callbackUrl: v.string() },
  handler: async (ctx, args): Promise<
    { platform: string; handle: string; existing: boolean; desktop: boolean } | { error: string; desktop: boolean }
  > => {
    const attempt = await ctx.runMutation(internal.connectStore.takeAttempt, { state: args.state });
    if (attempt === null) return { error: "That sign-in link expired. Try connecting again.", desktop: false };
    const desktop = attempt.client === "desktop";
    if (attempt.app === "linkedinPages") return await completePages(ctx, attempt, args.callbackUrl, desktop);
    if (attempt.app === "linkedinDma") return await completeDma(ctx, attempt, args.callbackUrl, desktop);
    if (attempt.app === "tiktokBusiness") return await completeTikTokBusiness(ctx, attempt, args.callbackUrl, desktop);
    if (attempt.platform === "facebook") return await completeFacebook(ctx, attempt, args.callbackUrl, desktop);
    const tokens: { accountId: string; displayName: string; token: OAuthTokenSet }[] = [];
    try {
      const provider = providerFor(attempt.platform, attempt.redirectUri, (accountId, displayName, token) => {
        tokens.push({ accountId, displayName, token });
      });
      const now = new Date();
      const accounts = await provider.complete({
        callbackUrl: args.callbackUrl,
        attempt: {
          id: attempt._id,
          backend: "default",
          tenantId: attempt.owner,
          principalId: attempt.owner,
          platforms: [attempt.platform],
          capabilities: [],
          redirectUri: attempt.redirectUri,
          state: attempt.state,
          codeVerifier: attempt.codeVerifier,
          ...(attempt.providerState ? { providerState: attempt.providerState } : {}),
          createdAt: new Date(attempt.createdAt).toISOString(),
          expiresAt: new Date(now.getTime() + 60_000).toISOString(),
        },
      });
      if (tokens.length === 0 || accounts.length === 0) return { error: "No account came back from the platform.", desktop };
      let handle = "";
      let existing = true;
      for (const entry of tokens) {
        const credential = toCredential(entry.token);
        const platformAccountId =
          attempt.platform === "instagram" ? await instagramUserId(credential.accessToken, entry.accountId) : entry.accountId;
        const cleanName = entry.displayName.replace(/\s+/g, " ").trim();
        const stored = await ctx.runMutation(internal.connectStore.storeConnection, {
          owner: attempt.owner,
          platform: attempt.platform,
          platformAccountId,
          displayName: cleanName,
          handle: cleanName,
          sealed: sealCredential(credential),
          ...(credential.expiresAt ? { expiresAt: credential.expiresAt } : {}),
          ...(credential.scopes ? { scopes: credential.scopes } : {}),
        });
        handle = cleanName;
        existing &&= stored.existing;
      }
      return { platform: attempt.platform, handle, existing, desktop };
    } catch (error) {
      console.error("OAuth completion failed", attempt.platform, error);
      return { error: friendlyConnectError(attempt.platform, error), desktop };
    }
  },
});

/** Moves an Instagram account saved under its app-scoped ID to its professional ID, then syncs it. */
export const repairInstagramId = internalAction({
  args: { accountId: v.id("accounts") },
  handler: async (ctx, args): Promise<string | null> => {
    const loaded: { account: Doc<"accounts">; sealed: { iv: string; ciphertext: string } | null } | null =
      await ctx.runQuery(internal.accounts.getInternal, { accountId: args.accountId });
    if (loaded === null || loaded.sealed === null || loaded.account.platform !== "instagram") return null;
    const credential = openCredential(loaded.sealed);
    const userId = await instagramUserId(credential.accessToken, loaded.account.platformAccountId);
    if (userId !== loaded.account.platformAccountId) {
      await ctx.runMutation(internal.connectStore.setPlatformAccountId, { accountId: args.accountId, platformAccountId: userId });
    }
    await ctx.scheduler.runAfter(0, internal.sync.syncAccount, { accountId: args.accountId, backfill: true });
    return userId === loaded.account.platformAccountId ? "unchanged" : "updated";
  },
});

