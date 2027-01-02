import { createRemoteJWKSet, jwtVerify } from "jose";
import { v } from "convex/values";
import { AGENT_KINDS, FORMATS, isTrendPlatform, openRequests, WRITING_GUIDE } from "../shared/agent";
import { CLEANUP_DAYS, YOUTUBE_VISIBILITIES, type YoutubeVisibility } from "../shared/drafts";
import { GOAL_METRICS, monthOf, weekOf } from "../shared/goals";
import { FILE_PATH, FILE_ROLES, PIECE_KINDS, STAGES, type CatalogPiece } from "../shared/library";
import { isPlatform, PLATFORMS, type Platform } from "../shared/platforms";
import { isWidgetType, MAX_WIDGETS, newWidget, WIDGETS, type WidgetConfig, type WidgetInstance } from "../shared/widgets";
import { internal } from "./_generated/api";
import type { Id, TableNames } from "./_generated/dataModel";
import { action, httpAction, query, type ActionCtx } from "./_generated/server";
import { CONNECT_ACCESS, POST_METRICS, TOOLS } from "./lib/mcpTools";
import { emailMayUseApp, requireOwner } from "./lib/owner";
import { enforceRateLimit } from "./lib/rateLimits";

/**
 * A stateless MCP server over HTTP: every request carries a WorkOS AuthKit access
 * token and gets one JSON answer, so there are no sessions to keep. Its tools, listed in
 * lib/mcpTools, do everything the apps do. The CLI in cli/ is a client of this server.
 *
 * Set WORKOS_AUTHKIT_DOMAIN on the deployment (for example `your-app.authkit.app`).
 * The token's verified email decides whose data is used: it must belong to someone
 * who has signed in to the app, and pass OWNER_EMAILS like every other sign-in.
 * Every tool runs as that user and only touches their rows; tool calls are rate limited per user.
 */

/** JSON-RPC batches larger than this are refused, so one request can't fan out into many tool calls. */
const MAX_BATCH = 10;

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

function authkitIssuer(): string | null {
  const domain = process.env.WORKOS_AUTHKIT_DOMAIN?.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return domain ? `https://${domain}` : null;
}

type AuthorizationServer = { keys: ReturnType<typeof createRemoteJWKSet>; userinfo: string | null };
let known: { issuer: string; server: AuthorizationServer } | null = null;

/** Reads where the sign-in service publishes its keys and user details, once per running instance. */
async function authorizationServer(issuer: string): Promise<AuthorizationServer> {
  if (known?.issuer === issuer) return known.server;
  let metadata: { jwks_uri?: unknown; userinfo_endpoint?: unknown } = {};
  for (const path of ["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server"]) {
    const response = await fetch(`${issuer}${path}`);
    if (response.ok) metadata = { ...((await response.json()) as typeof metadata), ...metadata };
  }
  const jwks = typeof metadata.jwks_uri === "string" ? metadata.jwks_uri : `${issuer}/oauth2/jwks`;
  const server = {
    keys: createRemoteJWKSet(new URL(jwks)),
    userinfo: typeof metadata.userinfo_endpoint === "string" ? metadata.userinfo_endpoint : `${issuer}/oauth2/userinfo`,
  };
  known = { issuer, server };
  return server;
}

function resourceUrl(): string {
  return `${process.env.CONVEX_SITE_URL}/mcp`;
}

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-expose-headers": "www-authenticate",
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...cors, ...headers } });
}

/** Tells an MCP client where to sign in (RFC 9728). */
export const protectedResource = httpAction(async () => {
  const issuer = authkitIssuer();
  if (issuer === null) return json({ error: "The MCP server is not set up yet." }, 503);
  return json({ resource: resourceUrl(), authorization_servers: [issuer], bearer_methods_supported: ["header"], scopes_supported: ["openid", "profile", "email"] });
});

export const preflight = httpAction(async () => new Response(null, { status: 204, headers: cors }));

function unauthorized(description: string): Response {
  const metadata = `${process.env.CONVEX_SITE_URL}/.well-known/oauth-protected-resource/mcp`;
  return json({ error: "invalid_token", error_description: description }, 401, {
    "www-authenticate": `Bearer error="invalid_token", error_description="${description}", resource_metadata="${metadata}"`,
  });
}

/** The app owner behind a bearer token, or a response to send back. */
async function ownerFor(ctx: ActionCtx, request: Request): Promise<string | Response> {
  const issuer = authkitIssuer();
  if (issuer === null) return json({ error: "The MCP server is not set up yet." }, 503);
  const header = request.headers.get("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token) return unauthorized("Sign in to use BuddySocials.");
  let email: unknown;
  try {
    const server = await authorizationServer(issuer);
    // The token must have been issued for this server, not for another app in the same WorkOS environment.
    const { payload } = await jwtVerify(token, server.keys, { issuer, audience: resourceUrl() });
    email = payload["email"];
    // The email picks whose data is used, so an address the sign-in service hasn't verified is refused.
    if (typeof email === "string" && payload["email_verified"] === false) return unauthorized("Verify your email address first.");
    if (typeof email !== "string" && server.userinfo) {
      // AuthKit access tokens carry the user ID; the email comes from the userinfo endpoint.
      const info = await fetch(server.userinfo, { headers: { authorization: `Bearer ${token}` } });
      const profile = info.ok ? ((await info.json()) as { email?: unknown; email_verified?: unknown }) : null;
      if (profile?.email_verified === false) return unauthorized("Verify your email address first.");
      email = profile?.email;
    }
  } catch {
    return unauthorized("The sign-in has expired. Sign in again.");
  }
  if (typeof email !== "string" || !email) return unauthorized("This sign-in has no email address.");
  if (!emailMayUseApp(email, true)) return json({ error: "This account cannot open BuddySocials." }, 403);
  const owner: string | null = await ctx.runQuery(internal.profiles.ownerByEmail, { email });
  if (owner === null) return json({ error: "Open the BuddySocials app and sign in once with this email, then try again." }, 403);
  return owner;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("text must be a string.");
  return value;
}

function optionalTitle(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new Error("title must be a string or null.");
  return value;
}

function optionalPlatformText(value: unknown): Record<string, string> | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("platform_text must be an object mapping platform names to text.");
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!isPlatform(key)) throw new Error(`Unknown platform in platform_text: ${key}.`);
    if (typeof entry !== "string") throw new Error(`platform_text.${key} must be a string.`);
    result[key] = entry;
  }
  return result;
}

function optionalYoutubeVisibility(value: unknown): YoutubeVisibility | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string" || !(YOUTUBE_VISIBILITIES as readonly string[]).includes(value)) {
    throw new Error("youtube_visibility must be public, unlisted, or private.");
  }
  return value as YoutubeVisibility;
}

function optionalPlatform(value: unknown): Platform | undefined {
  if (value === undefined) return undefined;
  if (!isPlatform(value)) throw new Error("platform must be youtube, instagram, tiktok, x, linkedin, or facebook.");
  return value;
}

function parseTimestamp(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed)) throw new Error("scheduled_for must be a valid ISO-8601 timestamp or Unix milliseconds.");
    return parsed;
  }
  throw new Error("scheduled_for must be an ISO-8601 timestamp, Unix milliseconds, or null.");
}

const DAY_MS = 86_400_000;
const todayKey = () => new Date().toISOString().slice(0, 10);

/** One of a fixed set of words. */
function oneOf<T extends string>(value: unknown, name: string, options: readonly T[]): T {
  if (!(options as readonly unknown[]).includes(value)) throw new Error(`${name} must be one of ${options.join(", ")}.`);
  return value as T;
}

/** A row's ID. An ID of the wrong kind is refused by the function that takes it. */
function id<T extends TableNames>(args: Record<string, unknown>, name: string): Id<T> {
  const value = args[name];
  if (typeof value !== "string" || !value) throw new Error(`${name} is required.`);
  return value as Id<T>;
}
const optionalId = <T extends TableNames>(args: Record<string, unknown>, name: string): Id<T> | undefined => (args[name] === undefined ? undefined : id<T>(args, name));

function field(args: Record<string, unknown>, name: string): string {
  if (typeof args[name] !== "string") throw new Error(`${name} must be a string.`);
  return args[name];
}

function list<T>(value: unknown, name: string, read: (entry: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be a list.`);
  return value.map(read);
}

function object(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${name} must be an object.`);
  return value as Record<string, unknown>;
}

const stringIn = (name: string) => (value: unknown) => {
  if (typeof value !== "string") throw new Error(`${name} must be a list of strings.`);
  return value;
};

function moment(args: Record<string, unknown>, name: string): number | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  const at = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(at)) throw new Error(`${name} must be an ISO-8601 time or Unix milliseconds.`);
  return at;
}

/** A widget as an agent writes it: anything left out gets that widget's default. */
function widget(value: unknown, index: number): WidgetInstance {
  const entry = object(value, "Each widget");
  if (!isWidgetType(entry["type"])) throw new Error(`type must be one of ${Object.keys(WIDGETS).join(", ")}.`);
  const made = newWidget(entry["type"], typeof entry["id"] === "string" && entry["id"] ? entry["id"] : `${entry["type"]}-${Date.now().toString(36)}-${index}`);
  return {
    ...made,
    ...(entry["size"] !== undefined ? { size: oneOf(entry["size"], `${made.type} size`, WIDGETS[made.type].sizes) } : {}),
    config: { ...made.config, ...(entry["config"] !== undefined ? (object(entry["config"], "config") as Partial<WidgetConfig>) : {}) },
  };
}

function ids(value: unknown): Id<"accounts">[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) throw new Error("account_ids must be a list of account IDs.");
  return value as Id<"accounts">[];
}

/** Registers each named upload for this owner and returns the IDs, or undefined when none were given. `held` are files the draft already has. */
async function media(ctx: ActionCtx, owner: string, value: unknown, held: readonly string[] = []): Promise<string[] | undefined> {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) throw new Error("media_ids must be a list of media IDs.");
  const ids: string[] = [];
  for (const storageId of value as string[]) {
    if (held.includes(storageId)) {
      ids.push(storageId);
      continue;
    }
    try {
      const file = await ctx.runMutation(internal.media.attachInternal, { owner, storageId });
      ids.push(file.storageId);
    } catch (error) {
      // An ID that was never an upload fails before it reaches the server's own wording.
      throw new Error(String(error).includes("Uncaught Error: ") ? readable(error) : `${storageId} is not a media ID from add_media_from_url or create_media_upload.`);
    }
  }
  return ids;
}

/** Registers the cover upload for this owner. Undefined leaves a draft's cover alone; null takes it off. */
async function cover(ctx: ActionCtx, owner: string, value: unknown): Promise<{ cover?: string | null }> {
  if (value === undefined) return {};
  if (value === null) return { cover: null };
  const [storageId] = (await media(ctx, owner, [value])) ?? [];
  return storageId ? { cover: storageId } : {};
}

function draftId(value: unknown): Id<"drafts"> {
  if (typeof value !== "string" || !value) throw new Error("draft_id is required.");
  return value as Id<"drafts">;
}

/** A piece's fields as the tools name them, and as the library does. */
const PIECE_TEXTS = { title: "title", series: "series", kind: "kind", topic: "topic", stage: "stage", notes: "notes", hook: "prompt", post_x: "postX", post_linkedin: "postLinkedin" } as const;

function pieceFields(value: unknown, name: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(object(value, name)).map(([key, text]) => {
      if (!Object.hasOwn(PIECE_TEXTS, key) || typeof text !== "string") throw new Error(`${name} takes ${Object.keys(PIECE_TEXTS).join(", ")}, each as text.`);
      return [PIECE_TEXTS[key as keyof typeof PIECE_TEXTS], text];
    }),
  );
}

const pieceView = ({ prompt, postX, postLinkedin, ...piece }: CatalogPiece) => ({ ...piece, hook: prompt, post_x: postX, post_linkedin: postLinkedin });

/** The library shares a file by its name, so a new one must never stand in for an older one that happens to have the same. */
async function refuseTaken(ctx: ActionCtx, owner: string, names: readonly string[]): Promise<void> {
  for (const name of names) {
    if ((await ctx.runQuery(internal.library.file, { owner, name })) !== null) throw new Error(`The library already has a file named ${name}. Rename yours.`);
  }
}

/** A new piece from what an agent sent, with the receipt of each file by name. */
function newPiece(args: Record<string, unknown>) {
  const optional = (name: string) => (args[name] === undefined ? "" : field(args, name));
  const files = list(args["files"] ?? [], "files", (value) => {
    const file = object(value, "Each file");
    return { name: field(file, "name"), role: oneOf(file["role"], "role", FILE_ROLES), receipt: file["media_id"] === undefined ? null : field(file, "media_id"), text: file["text"] === undefined ? "" : field(file, "text"), mimeType: file["mime_type"] === undefined ? null : field(file, "mime_type") };
  });
  const single = (role: "poster" | "wide" | "tall" | "captions") => {
    const found = files.filter((file) => file.role === role);
    if (found.length > 1) throw new Error(`A piece has one ${role} file.`);
    return found[0] ? { [role]: FILE_PATH + found[0].name } : {};
  };
  const notes = optional("notes");
  for (const file of files) if (file.role === "note" && !notes.includes(FILE_PATH + file.name)) throw new Error(`The notes don't link to ${FILE_PATH}${file.name}.`);
  return {
    piece: {
      slug: field(args, "slug"),
      title: field(args, "title"),
      kind: oneOf(args["kind"], "kind", PIECE_KINDS),
      series: field(args, "series"),
      topic: optional("topic"),
      stage: args["stage"] === undefined ? ("draft" as const) : oneOf(args["stage"], "stage", STAGES),
      prompt: optional("hook"),
      notes,
      postX: optional("post_x"),
      postLinkedin: optional("post_linkedin"),
      ...single("poster"),
      ...single("wide"),
      ...single("tall"),
      ...single("captions"),
      slides: files.filter((file) => file.role === "slide").map((file) => ({ src: FILE_PATH + file.name, headline: file.text })),
      downloads: files.filter((file) => file.role === "download").map((file) => ({ src: FILE_PATH + file.name, label: file.text })),
      releases: list(args["releases"] ?? [], "releases", (value) => {
        const release = object(value, "Each release");
        return { where: field(release, "where"), date: field(release, "date"), url: field(release, "url") };
      }),
    },
    receipts: Object.fromEntries(files.flatMap((file) => (file.receipt ? [[file.name, file.receipt]] : []))),
    mimeTypes: Object.fromEntries(files.flatMap((file) => (file.mimeType ? [[file.name, file.mimeType]] : []))),
  };
}

async function callTool(ctx: ActionCtx, owner: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case "list_accounts": {
      const [posting, accounts] = await Promise.all([ctx.runQuery(internal.drafts.accountsInternal, { owner }), ctx.runQuery(internal.accounts.listInternal, { owner })]);
      return posting.map((entry) => {
        const account = accounts.find((candidate) => candidate._id === entry.accountId);
        return { ...entry, ...(account ? { status: account.status, followers: account.followers, lastSyncedAt: account.lastSyncedAt, lastError: account.lastError, kind: account.kind, limited: account.limited, publishOnly: account.publishOnly, dmaConnected: account.dmaConnected, tiktokBusinessConnected: account.tiktokBusinessConnected } : {}) };
      });
    }
    case "list_drafts":
      // A piece's notes can be long, so only get_draft and get_library_piece carry them.
      return (await ctx.runQuery(internal.drafts.listInternal, { owner })).map(({ piece, ...draft }) => ({ ...draft, library_stage: piece?.stage ?? null }));
    case "get_draft": {
      const found = await ctx.runQuery(internal.drafts.getInternal, { owner, draftId: draftId(args["draft_id"]) });
      if (found === null) throw new Error("Draft not found.");
      return found;
    }
    case "save_draft": {
      const title = optionalTitle(args["title"]);
      const platformText = optionalPlatformText(args["platform_text"]);
      const youtubeVisibility = optionalYoutubeVisibility(args["youtube_visibility"]);
      const scheduledFor = parseTimestamp(args["scheduled_for"]);
      const base = args["base"] === undefined ? undefined : object(args["base"], "base");
      const current = args["draft_id"] === undefined ? null : await ctx.runQuery(internal.drafts.getInternal, { owner, draftId: draftId(args["draft_id"]) });
      // Its page edits it too, and an old copy must not undo that.
      if (current?.piece && ((title !== undefined && base?.["title"] === undefined) || (platformText !== undefined && base?.["platform_text"] === undefined))) {
        throw new Error("This draft is in the content library. Pass base with the title and platform_text you read from get_draft.");
      }
      const attached = await media(ctx, owner, args["media_ids"], current?.media.map((item) => item.storageId));
      const id = await ctx.runMutation(internal.drafts.saveInternal, {
        owner,
        ...(title !== undefined ? { title } : {}),
        text: text(args["text"]),
        ...(platformText !== undefined ? { platformText } : {}),
        ...(youtubeVisibility !== undefined ? { youtubeVisibility } : {}),
        accountIds: ids(args["account_ids"]),
        ...(attached ? { mediaIds: attached } : {}),
        ...(await cover(ctx, owner, args["cover_id"])),
        ...(args["draft_id"] !== undefined ? { draftId: draftId(args["draft_id"]) } : {}),
        ...(base ? { base: { title: optionalTitle(base["title"]) ?? null, platformText: optionalPlatformText(base["platform_text"]) ?? {} } } : {}),
      });
      if (scheduledFor === null) {
        await ctx.runMutation(internal.drafts.cancelScheduleInternal, { owner, draftId: id });
      } else if (scheduledFor !== undefined) {
        await ctx.runMutation(internal.drafts.scheduleInternal, { owner, draftId: id, at: scheduledFor });
      }
      return { draft_id: id, ...(scheduledFor !== undefined ? { scheduled_for: scheduledFor } : {}) };
    }
    case "delete_draft": {
      const id = draftId(args["draft_id"]);
      const withPiece = args["with_library_piece"] === true;
      if (!withPiece && (await ctx.runQuery(internal.drafts.getInternal, { owner, draftId: id }))?.piece) {
        throw new Error("Nothing was deleted. This draft is in the content library, and its notes and files would go too. If the person wants that, pass with_library_piece true.");
      }
      if (!(await ctx.runMutation(internal.drafts.removeInternal, { owner, draftId: id, ...(withPiece ? { withPiece } : {}) }))) throw new Error("Draft not found.");
      return { deleted: true };
    }
    case "schedule_draft": {
      const id = draftId(args["draft_id"]);
      const at = parseTimestamp(args["scheduled_for"]);
      if (at === undefined) throw new Error("scheduled_for is required (ISO-8601 timestamp, Unix ms, or null to cancel).");
      if (at === null) {
        await ctx.runMutation(internal.drafts.cancelScheduleInternal, { owner, draftId: id });
        return { draft_id: id, scheduled_for: null };
      }
      await ctx.runMutation(internal.drafts.scheduleInternal, { owner, draftId: id, at });
      return { draft_id: id, scheduled_for: at, scheduled_iso: new Date(at).toISOString() };
    }
    case "publish_draft": {
      const only = args["account_ids"] !== undefined ? ids(args["account_ids"]) : undefined;
      const queued = await ctx.runMutation(internal.drafts.publishInternal, {
        owner,
        draftId: draftId(args["draft_id"]),
        ...(only ? { accountIds: only } : {}),
      });
      if (queued === 0) throw new Error("Nothing was sent: this draft is already out, or on its way, on every account you named.");
      return { queued, note: "Publishing runs in the background. Call list_drafts or get_draft to see the result on each platform." };
    }
    case "publish_post": {
      const attached = await media(ctx, owner, args["media_ids"]);
      const title = optionalTitle(args["title"]);
      const platformText = optionalPlatformText(args["platform_text"]);
      const youtubeVisibility = optionalYoutubeVisibility(args["youtube_visibility"]);
      const id = await ctx.runMutation(internal.drafts.saveInternal, {
        owner,
        ...(title !== undefined ? { title } : {}),
        text: text(args["text"]),
        ...(platformText !== undefined ? { platformText } : {}),
        ...(youtubeVisibility !== undefined ? { youtubeVisibility } : {}),
        accountIds: ids(args["account_ids"]),
        ...(attached ? { mediaIds: attached } : {}),
        ...(await cover(ctx, owner, args["cover_id"])),
      });
      const queued = await ctx.runMutation(internal.drafts.publishInternal, { owner, draftId: id });
      return { draft_id: id, queued, note: "Publishing runs in the background. Call list_drafts or get_draft to see the result on each platform." };
    }
    case "update_youtube_video": {
      if (typeof args["account_id"] !== "string" || !args["account_id"]) throw new Error("account_id is required.");
      if (typeof args["video_id"] !== "string" || !args["video_id"]) throw new Error("video_id is required.");
      const accounts = await ctx.runQuery(internal.drafts.accountsInternal, { owner });
      const owned = accounts.find((entry) => entry.accountId === args["account_id"] && entry.platform === "youtube");
      if (!owned) throw new Error("YouTube account not found.");
      const visibility = optionalYoutubeVisibility(args["visibility"]);
      const error = await ctx.runAction(internal.publish.updateYouTube, {
        accountId: args["account_id"] as Id<"accounts">,
        videoId: args["video_id"],
        ...(visibility ? { visibility } : {}),
        ...(typeof args["title"] === "string" ? { title: args["title"] } : {}),
        ...(typeof args["description"] === "string" ? { description: args["description"] } : {}),
      });
      if (error !== null) throw new Error(error);
      return { updated: true, video_id: args["video_id"] };
    }
    case "list_posts": {
      const platform = optionalPlatform(args["platform"]);
      const limit = typeof args["limit"] === "number" ? args["limit"] : 20;
      return await ctx.runQuery(internal.dashboard.recentPostsInternal, {
        owner,
        ...(platform ? { platform } : {}),
        limit,
        before: moment(args, "before"),
      });
    }
    case "top_posts": {
      const platform = optionalPlatform(args["platform"]);
      const days = typeof args["days"] === "number" ? Math.min(Math.max(Math.round(args["days"]), 1), 3650) : 28;
      return await ctx.runQuery(internal.dashboard.topPostsInternal, {
        owner,
        since: Date.now() - days * DAY_MS,
        metric: args["metric"] === undefined ? "views" : oneOf(args["metric"], "metric", POST_METRICS),
        ...(platform ? { platform } : {}),
        limit: typeof args["limit"] === "number" ? Math.max(Math.round(args["limit"]), 1) : 10,
      });
    }
    case "get_post": {
      const postId = id<"posts">(args, "post_id");
      const [post, comments] = await Promise.all([ctx.runQuery(internal.dashboard.postInternal, { owner, postId }), ctx.runQuery(internal.comments.forPostInternal, { owner, postId })]);
      if (post === null) throw new Error("Post not found.");
      return { ...post, comments_list: comments };
    }
    case "list_comments": {
      const platform = optionalPlatform(args["platform"]);
      const open = args["open_only"] === undefined ? true : Boolean(args["open_only"]);
      const limit = typeof args["limit"] === "number" ? args["limit"] : 25;
      return await ctx.runQuery(internal.comments.listInternal, {
        owner,
        open,
        ...(platform ? { platform } : {}),
        limit,
        before: moment(args, "before"),
      });
    }
    case "reply_to_comment":
      if (!(await ctx.runMutation(internal.comments.replyInternal, { owner, commentId: id<"comments">(args, "comment_id"), text: field(args, "text") }))) {
        throw new Error("Another reply to this comment is still being sent, so this one wasn't. Try again in a moment.");
      }
      return { sending: true, note: "Call list_comments with open_only false to see whether it went out." };
    case "set_comment_done": {
      const done = args["done"] !== false;
      if (!(await ctx.runMutation(internal.comments.setDoneInternal, { owner, commentId: id<"comments">(args, "comment_id"), done }))) throw new Error("This comment already has a reply, so it stays as it is.");
      return { done };
    }
    case "get_overview": {
      const days = typeof args["days"] === "number" ? args["days"] : 7;
      return await ctx.runQuery(internal.dashboard.overviewInternal, { owner, today: todayKey(), days });
    }
    case "list_goals":
      return await ctx.runQuery(internal.goals.listInternal, { owner, today: todayKey() });
    case "save_goal": {
      const goalId = optionalId<"goals">(args, "goal_id");
      const current = goalId === undefined ? undefined : (await ctx.runQuery(internal.goals.listInternal, { owner, today: todayKey() })).goals.find((goal) => goal._id === goalId);
      if (goalId !== undefined && current === undefined) throw new Error("Goal not found.");
      const period = args["period"] === undefined ? (current?.period ?? "week") : oneOf(args["period"], "period", ["week", "month", "range"]);
      const target = args["target"] ?? current?.target;
      if (typeof target !== "number") throw new Error("target is required and must be a number.");
      // A repeating goal is in its current week or month, however long ago it was made.
      const kept = current !== undefined && current.period === period ? (current.repeat ? current.window : { start: current.startDay, end: current.endDay }) : undefined;
      const days = kept ?? (period === "month" ? monthOf(todayKey()) : period === "week" ? weekOf(todayKey()) : undefined);
      const startDay = args["start_day"] === undefined ? days?.start : field(args, "start_day");
      const endDay = args["end_day"] === undefined ? days?.end : field(args, "end_day");
      if (startDay === undefined || endDay === undefined) throw new Error("A range needs start_day and end_day.");
      return {
        goal_id: await ctx.runMutation(internal.goals.saveInternal, {
          owner,
          ...(goalId !== undefined ? { goalId } : {}),
          metric: oneOf(args["metric"] ?? current?.metric, "metric", GOAL_METRICS),
          platform: oneOf(args["platform"] ?? current?.platform ?? "all", "platform", ["all", ...PLATFORMS]),
          target,
          period,
          repeat: period !== "range" && (typeof args["repeat"] === "boolean" ? args["repeat"] : (current?.repeat ?? true)),
          startDay,
          endDay,
        }),
      };
    }
    case "delete_goal":
      if (!(await ctx.runMutation(internal.goals.removeInternal, { owner, goalId: id<"goals">(args, "goal_id") }))) throw new Error("Goal not found.");
      return { deleted: true };
    case "sync_accounts":
      return await ctx.runMutation(internal.accounts.syncNowInternal, { owner, accountId: optionalId<"accounts">(args, "account_id") });
    case "list_connections":
      return await ctx.runQuery(internal.connectStore.optionsInternal, {});
    case "connect_account": {
      const platform = optionalPlatform(args["platform"]);
      if (platform === undefined) throw new Error("platform is required.");
      const access = args["access"] === undefined ? "account" : oneOf(args["access"], "access", CONNECT_ACCESS);
      const accountId = optionalId<"accounts">(args, "account_id");
      const options = await ctx.runQuery(internal.connectStore.optionsInternal, {});
      if (access === "account" ? !options.platforms[platform] : !options[access]) throw new Error("This server can't offer that sign-in yet. list_connections shows what it can.");
      if (access !== "account" && platform !== (access === "tiktok_insights" ? "tiktok" : "linkedin")) throw new Error(`${access} is for ${access === "tiktok_insights" ? "tiktok" : "linkedin"}.`);
      if (accountId !== undefined) {
        const account = (await ctx.runQuery(internal.accounts.listInternal, { owner })).find((entry) => entry._id === accountId);
        if (account?.platform !== platform) throw new Error("Account not found.");
        if (access === "linkedin_posts" && account.kind === "page") throw new Error("linkedin_posts is for a personal LinkedIn profile, not a Page.");
      }
      const url = await ctx.runAction(internal.connect.beginInternal, {
        owner,
        platform,
        ...(args["another"] === true ? { another: true } : {}),
        ...(access === "linkedin_page" ? { pages: true } : access === "linkedin_posts" ? { dma: true } : access === "tiktok_insights" ? { business: true } : {}),
        ...(accountId !== undefined ? { accountId } : {}),
      });
      return { sign_in_url: url, note: "Give this link to the person. Only they can sign in and approve it. It works for 10 minutes." };
    }
    case "disconnect_account":
      await ctx.runMutation(internal.connectStore.disconnectInternal, { owner, accountId: id<"accounts">(args, "account_id") });
      return { disconnected: true };
    case "get_home_layout":
      return {
        widgets: await ctx.runQuery(internal.layouts.getInternal, { owner }),
        kinds: Object.fromEntries(Object.entries(WIDGETS).map(([type, { description, sizes, settings, defaults }]) => [type, { description, sizes, settings, defaults }])),
      };
    case "save_home_layout": {
      const widgets = list(args["widgets"], "widgets", (entry) => entry).map(widget);
      if (widgets.length > MAX_WIDGETS) throw new Error(`The home screen holds up to ${MAX_WIDGETS} widgets.`);
      await ctx.runMutation(internal.layouts.saveInternal, { owner, widgets });
      return { widgets: await ctx.runQuery(internal.layouts.getInternal, { owner }) };
    }
    case "get_ideas": {
      const view = await ctx.runQuery(internal.agent.overviewInternal, { owner });
      return {
        requests: openRequests(view),
        products: view.products.map(({ _id, trends, readingSince: _asked, ...product }) => ({
          product_id: _id,
          ...product,
          trends: trends.map(({ _id: trendId, ...trend }) => ({ trend_id: trendId, ...trend })),
        })),
        posts: view.posts.map(({ _id, productId, trendId, draftId: madeDraft, ...post }) => ({ request_id: _id, product_id: productId, trend_id: trendId, draft_id: madeDraft, ...post })),
      };
    }
    case "get_writing_guide":
      return WRITING_GUIDE;
    case "save_product":
      return {
        product_id: await ctx.runMutation(internal.agent.saveProduct, {
          owner,
          ...(args["product_id"] !== undefined ? { productId: id<"products">(args, "product_id") } : { url: field(args, "url") }),
          name: field(args, "name"),
          summary: field(args, "summary"),
          audience: field(args, "audience"),
          problem: field(args, "problem"),
          facts: list(args["facts"], "facts", stringIn("facts")),
          ...(args["image_urls"] !== undefined ? { images: list(args["image_urls"], "image_urls", stringIn("image_urls")) } : {}),
        }),
      };
    case "save_trends": {
      const trends = list(args["trends"], "trends", (value) => {
        const trend = object(value, "Each trend");
        return {
          title: field(trend, "title"),
          why: field(trend, "why"),
          angle: field(trend, "angle"),
          format: oneOf(trend["format"], "format", FORMATS),
          posts: list(trend["posts"], "posts", (entry) => {
            const post = object(entry, "Each example post");
            if (!isTrendPlatform(post["platform"])) throw new Error("An example post's platform must be tiktok, instagram, linkedin, x or facebook.");
            const postedAt = moment(post, "posted_at");
            return {
              platform: post["platform"],
              url: field(post, "url"),
              text: field(post, "text"),
              ...(typeof post["author"] === "string" && post["author"].trim() ? { author: post["author"] } : {}),
              ...(typeof post["views"] === "number" ? { views: post["views"] } : {}),
              ...(typeof post["likes"] === "number" ? { likes: post["likes"] } : {}),
              ...(postedAt !== undefined ? { postedAt } : {}),
            };
          }),
        };
      });
      return { trend_ids: await ctx.runMutation(internal.agent.saveTrends, { owner, productId: id<"products">(args, "product_id"), trends }) };
    }
    case "save_idea_post": {
      const title = optionalTitle(args["title"]);
      const platformText = optionalPlatformText(args["platform_text"]);
      const attached = (await media(ctx, owner, args["media_ids"])) ?? [];
      const saved = await ctx.runMutation(internal.agent.savePost, {
        owner,
        requestId: optionalId<"agentPosts">(args, "request_id"),
        productId: optionalId<"products">(args, "product_id"),
        kind: args["kind"] === undefined ? undefined : oneOf(args["kind"], "kind", AGENT_KINDS),
        trendId: optionalId<"trends">(args, "trend_id"),
        format: args["format"] === undefined ? undefined : oneOf(args["format"], "format", FORMATS),
        ...(title ? { title } : {}),
        text: field(args, "text"),
        ...(platformText ? { platformText } : {}),
        ...(args["account_ids"] !== undefined ? { accountIds: ids(args["account_ids"]) } : {}),
        mediaIds: attached,
      });
      const draft = await ctx.runQuery(internal.drafts.getInternal, { owner, draftId: saved.draftId });
      return { request_id: saved.postId, draft_id: saved.draftId, targets: draft?.targets.map(({ platform, handle, issues }) => ({ platform, handle, issues })) ?? [] };
    }
    case "decline_request":
      await ctx.runMutation(internal.agent.decline, {
        owner,
        requestId: optionalId<"agentPosts">(args, "request_id"),
        productId: optionalId<"products">(args, "product_id"),
        reason: field(args, "reason"),
      });
      return { declined: true };
    case "remove_product":
      await ctx.runMutation(internal.agent.removeProductInternal, { owner, productId: id<"products">(args, "product_id") });
      return { removed: true };
    case "remove_request":
      if (!(await ctx.runMutation(internal.agent.dismissInternal, { owner, agentPostId: id<"agentPosts">(args, "request_id") }))) {
        throw new Error("There is no open request with that ID. Delete a finished post with delete_draft.");
      }
      return { removed: true };
    case "make_slide": {
      const slide = await ctx.runAction(internal.slides.draw, { owner, mediaId: field(args, "media_id"), text: field(args, "text") });
      return { media_id: slide.storageId, mime_type: "image/jpeg", bytes: slide.byteSize };
    }
    case "add_media_from_url": {
      if (typeof args["url"] !== "string") throw new Error("url is required.");
      const stored = await ctx.runAction(internal.mediaImport.fromUrl, {
        owner,
        url: args["url"],
        ...(typeof args["filename"] === "string" ? { filename: args["filename"] } : {}),
      });
      return { media_id: stored.storageId, kind: stored.kind, mime_type: stored.mimeType, bytes: stored.byteSize };
    }
    case "create_media_upload":
      return {
        upload_url: await ctx.runMutation(internal.media.uploadUrlInternal, { owner }),
        how: "POST the file's raw bytes to upload_url with its Content-Type header. The JSON answer has storageId; pass it in media_ids.",
      };
    case "list_library": {
      const stage = args["stage"] === undefined ? undefined : oneOf(args["stage"], "stage", STAGES);
      const pieces = await ctx.runQuery(internal.library.list, { owner });
      return pieces
        .filter((piece) => stage === undefined || piece.stage === stage)
        .map(({ slug, title, kind, series, topic, stage: now, releases }) => ({ slug, title, kind, series, topic, stage: now, releases }));
    }
    case "get_library_piece": {
      const piece = (await ctx.runQuery(internal.library.list, { owner })).find((entry) => entry.slug === args["slug"]);
      if (piece === undefined) throw new Error("There is no piece with that slug.");
      return pieceView(piece);
    }
    case "edit_library_piece": {
      const next = pieceFields(args["changes"], "changes");
      const base = pieceFields(args["base"], "base");
      const unread = Object.entries(PIECE_TEXTS).filter(([, inside]) => inside in next && !(inside in base));
      if (unread.length > 0) throw new Error(`base needs ${unread.map(([name]) => name).join(", ")}, as get_library_piece returned it.`);
      const result = await ctx.runMutation(internal.library.edit, { owner, slug: field(args, "slug"), base, next });
      if (result.status === "missing") throw new Error("There is no piece with that slug.");
      if (result.status === "conflict") throw new Error("Someone changed this since you read it, so nothing was saved. Read it again with get_library_piece.");
      if (result.status !== "saved") throw new Error("This piece is scheduled or being sent, so its title and texts can't change now.");
      return pieceView(result.piece);
    }
    case "add_library_piece": {
      const made = newPiece(args);
      const taken = (await ctx.runQuery(internal.library.list, { owner })).some((entry) => entry.slug === made.piece.slug);
      if (!taken) await refuseTaken(ctx, owner, Object.keys(made.receipts));
      const { added } = await ctx.runMutation(internal.library.add, { owner, ...made });
      if (!added) throw new Error("A piece with that slug already exists, so nothing was added.");
      return { slug: made.piece.slug };
    }
    case "add_library_file":
      await refuseTaken(ctx, owner, [field(args, "name")]);
      await ctx.runMutation(internal.library.addNoteFile, { owner, slug: field(args, "slug"), name: field(args, "name"), receipt: field(args, "media_id") });
      return { link: FILE_PATH + field(args, "name") };
    case "get_library_file": {
      const file = await ctx.runQuery(internal.library.file, { owner, name: field(args, "name") });
      if (file === null) throw new Error("There is no file with that name.");
      return file;
    }
    case "get_media_cleanup":
      return await ctx.runQuery(internal.media.cleanupInternal, { owner });
    case "set_media_cleanup": {
      const days = args["after_days"];
      if (days !== null && !(typeof days === "number" && CLEANUP_DAYS.includes(days))) throw new Error("after_days must be 1, 7, 30 or null.");
      await ctx.runMutation(internal.media.setCleanupInternal, { owner, afterDays: days });
      return { after_days: days };
    }
    case "clean_up_media":
      return await ctx.runMutation(internal.media.cleanupNowInternal, { owner });
    case "delete_all_my_data":
      await ctx.runMutation(internal.compliance.deleteAccountInternal, { owner, email: field(args, "confirm_email") });
      return { deleting: true, note: "It runs in the background and usually finishes within minutes." };
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/** Convex prefixes thrown errors with where they came from; only the sentence is useful to a caller. */
function readable(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // An ID of the wrong kind never reaches a function, and the server's own words for it mean nothing outside it.
  if (/ArgumentValidationError|Validator error/.test(message)) {
    const name = /Path: \.(\w+)/.exec(message)?.[1]?.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    return `${name ?? "An ID"} isn't valid. Use an ID exactly as another tool returned it.`;
  }
  const line = message.split("\n").find((entry) => entry.includes("Uncaught Error: ")) ?? message.split("\n")[0] ?? "";
  return line.replace(/^.*Uncaught Error: /, "").trim() || "Something went wrong.";
}

const INSTRUCTIONS =
  "BuddySocials shows a person's stats, posts and comments on YouTube, Instagram, TikTok, X, LinkedIn and Facebook, and publishes for them. " +
  "It has no AI of its own: you do the thinking, writing and pictures. Call get_ideas to see what the person asked for in the app. " +
  "Publishing, replying and deleting reach other people or can't be undone, so show the person exactly what will happen and wait for their yes.";

type RpcRequest = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

async function answer(ctx: ActionCtx, owner: string, message: RpcRequest): Promise<unknown | null> {
  const id = message.id;
  const fail = (code: number, text: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message: text } });
  if (message.jsonrpc !== "2.0" || typeof message.method !== "string") return fail(-32600, "Invalid request.");
  // Notifications have no id and get no answer.
  if (id === undefined) return null;
  const params = (message.params ?? {}) as Record<string, unknown>;
  switch (message.method) {
    case "initialize": {
      const asked = typeof params["protocolVersion"] === "string" ? params["protocolVersion"] : "";
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "buddysocials", version: "2.0.0" },
          instructions: INSTRUCTIONS,
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    case "tools/call": {
      const name = typeof params["name"] === "string" ? params["name"] : "";
      try {
        await enforceRateLimit(ctx, "mcp", owner);
        const result = await callTool(ctx, owner, name, (params["arguments"] ?? {}) as Record<string, unknown>);
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: false } };
      } catch (error) {
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: readable(error) }], isError: true } };
      }
    }
    default:
      return fail(-32601, "Method not found.");
  }
}

export const post = httpAction(async (ctx, request) => {
  const owner = await ownerFor(ctx, request);
  if (owner instanceof Response) return owner;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } }, 400);
  }
  if (Array.isArray(body)) {
    if (body.length > MAX_BATCH) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `Send at most ${MAX_BATCH} requests at once.` } }, 400);
    const answers = (await Promise.all(body.map((message) => answer(ctx, owner, message as RpcRequest)))).filter((entry) => entry !== null);
    return answers.length > 0 ? json(answers) : new Response(null, { status: 202, headers: cors });
  }
  const single = await answer(ctx, owner, body as RpcRequest);
  return single === null ? new Response(null, { status: 202, headers: cors }) : json(single);
});

/** Stateless: there is no stream to open, which the spec lets a server say with 405. */
export const noStream = httpAction(async () => new Response(null, { status: 405, headers: { allow: "POST, OPTIONS", ...cors } }));

// ------------------------------------------------------------------ for the desktop app, whose own Claude uses the same tools

export const tools = query({ args: {}, handler: async () => TOOLS });

/** Runs one tool as the person signed in to the app. */
export const call = action({
  args: { name: v.string(), args: v.record(v.string(), v.any()) },
  handler: async (ctx, { name, args }): Promise<{ error: string } | { value: string }> => {
    const owner = await requireOwner(ctx);
    try {
      await enforceRateLimit(ctx, "mcp", owner);
      return { value: JSON.stringify(await callTool(ctx, owner, name, args)) };
    } catch (error) {
      return { error: readable(error) };
    }
  },
});
