"use node";

import { SocialError, type JsonObject, type MetricValue, type SocialErrorCode } from "@opencoredev/social-sdk";
import { addDays, dayKey } from "../../shared/format";
import type { PlatformCredential } from "./client";
import type { SyncedComment } from "./comments";
import type { ExtractedPost } from "./extract";
import { fetchWithRetry } from "./fetch";

/**
 * TikTok's Accounts API (TikTok API for Business), linked next to the normal TikTok sign-in.
 *
 * It adds what Login Kit doesn't share: comments, saves, watch time, retention and traffic sources.
 * Its counters run 24 to 48 hours behind, so live views, likes and posting stay on the normal
 * sign-in and this one only adds to them. It is a separate developer app
 * (TIKTOK_BUSINESS_APP_ID / _SECRET) with its own ID for the same TikTok account.
 */

const API = "https://business-api.tiktok.com/open_api/v1.3";
const SOURCE = "tiktok-business:v1.3";

/** Only what the app uses: TikTok reviews each one. */
const SCOPES = [
  "user.info.basic",
  "user.info.username",
  "user.insights",
  "video.list",
  "video.insights",
  "comment.list",
  "comment.list.manage",
];

/** A TikTok sign-in for this app, with the app's own ID for the account. */
export type BusinessCredential = PlatformCredential & { businessId: string };

function requireApp(): { appId: string; secret: string } {
  const appId = process.env.TIKTOK_BUSINESS_APP_ID?.trim();
  const secret = process.env.TIKTOK_BUSINESS_APP_SECRET?.trim();
  if (!appId || !secret) throw new Error("TikTok comments and insights are not set up on the server yet.");
  return { appId, secret };
}

export function authorizationUrl(state: string, redirectUri: string): string {
  const url = new URL("https://www.tiktok.com/v2/auth/authorize");
  url.searchParams.set("client_key", requireApp().appId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES.join(","));
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  // Without this TikTok skips its consent page for someone who approved before, whichever account is signed in.
  url.searchParams.set("disable_auto_auth", "1");
  return url.toString();
}

/** https://business-api.tiktok.com/portal/docs/return-codes/v1.3 */
function socialCode(status: number, code: number | undefined): SocialErrorCode {
  if (code === 40102 || code === 40104 || code === 40105 || code === 40110 || status === 401) return "reconnect_required";
  if (code === 40001 || status === 403) return "missing_permission";
  if (code === 40007) return "not_found";
  if (code === 40100 || code === 40133 || status === 429) return "rate_limited";
  if (code === 40002) return "invalid_input";
  return "upstream_failure";
}

/** Every answer is HTTP 200 with its own `code`; anything but 0 is an error. */
async function call(url: URL, operation: string, init: RequestInit, signal?: AbortSignal): Promise<JsonObject> {
  let response: Response;
  try {
    response = await fetchWithRetry(url, init, { signal });
  } catch (error) {
    const timeout = error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new SocialError({
      code: timeout ? "timeout" : "upstream_failure",
      operation,
      message: timeout ? "TikTok did not answer in time." : "TikTok request failed.",
      cause: error,
    });
  }
  const body = (await response.json().catch(() => ({}))) as { code?: unknown; message?: unknown; data?: unknown };
  const code = typeof body.code === "number" ? body.code : undefined;
  if (response.ok && code === 0) return (body.data ?? {}) as JsonObject;
  throw new SocialError({
    code: socialCode(response.status, code),
    operation,
    message: `TikTok: ${typeof body.message === "string" && body.message ? body.message : `HTTP ${response.status}`}`,
    upstreamStatus: response.status,
    ...(code !== undefined ? { upstreamCode: String(code) } : {}),
  });
}

async function get(path: string, operation: string, credential: BusinessCredential, params: Record<string, unknown>, signal?: AbortSignal) {
  const url = new URL(`${API}${path}`);
  url.searchParams.set("business_id", credential.businessId);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  return await call(url, operation, { headers: { "access-token": credential.accessToken } }, signal);
}

async function post(path: string, operation: string, body: JsonObject, accessToken?: string) {
  return await call(new URL(`${API}${path}`), operation, {
    method: "POST",
    headers: { "content-type": "application/json", ...(accessToken ? { "access-token": accessToken } : {}) },
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------- sign-in

function toCredential(data: JsonObject, previous?: BusinessCredential): BusinessCredential {
  const accessToken = data["access_token"];
  const businessId = data["open_id"] ?? previous?.businessId;
  const refreshToken = data["refresh_token"] ?? previous?.refreshToken;
  if (typeof accessToken !== "string" || typeof businessId !== "string") throw new Error("TikTok did not issue a token.");
  return {
    accessToken,
    businessId,
    ...(typeof refreshToken === "string" ? { refreshToken } : {}),
    ...(typeof data["expires_in"] === "number" ? { expiresAt: Date.now() + data["expires_in"] * 1000 } : {}),
    ...(typeof data["scope"] === "string" ? { scopes: data["scope"].split(/[\s,]+/).filter(Boolean) } : {}),
  };
}

export async function exchangeCode(callbackUrl: string, redirectUri: string): Promise<BusinessCredential> {
  const params = new URL(callbackUrl).searchParams;
  const error = params.get("error");
  if (error) throw new Error(params.get("error_description") ?? error);
  const authCode = params.get("code") ?? params.get("auth_code");
  if (!authCode) throw new Error("TikTok sent no authorization code.");
  const app = requireApp();
  return toCredential(
    await post("/tt_user/oauth2/token/", "oauth.complete", {
      client_id: app.appId,
      client_secret: app.secret,
      grant_type: "authorization_code",
      auth_code: authCode,
      redirect_uri: redirectUri,
    }),
  );
}

/** Access tokens last a day and refresh tokens a year. Returns null while the current one is still good. */
export async function refreshBusinessToken(credential: BusinessCredential): Promise<BusinessCredential | null> {
  if (credential.expiresAt === undefined || credential.expiresAt - Date.now() > 5 * 60_000) return null;
  if (!credential.refreshToken) {
    throw new SocialError({ code: "reconnect_required", operation: "oauth.refresh", message: "TikTok sign-in expired." });
  }
  const app = requireApp();
  const data = await post("/tt_user/oauth2/refresh_token/", "oauth.refresh", {
    client_id: app.appId,
    client_secret: app.secret,
    grant_type: "refresh_token",
    refresh_token: credential.refreshToken,
  });
  return toCredential(data, credential);
}

// ---------------------------------------------------------------- reading

const rows = (value: unknown): JsonObject[] =>
  Array.isArray(value) ? value.filter((row): row is JsonObject => row !== null && typeof row === "object" && !Array.isArray(row)) : [];

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

/** TikTok documents some numbers as strings and mixes both. */
function number(value: unknown): number | undefined {
  const parsed = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : undefined;
}

export type PostInsights = {
  platformPostId: string;
  /** Share of viewers still watching at each second, 0 to 1. */
  retention: { second: number; share: number }[];
  /** Where the views came from, largest first, 0 to 1. */
  sources: { name: string; share: number }[];
};

export type BusinessVideo = { insights: PostInsights; metrics: MetricValue[] };

/**
 * The numbers Login Kit doesn't have. Zero means "not worked out yet" for the first day or two and
 * again once a video has been quiet for a week, so zeros are left out and the stored value stays.
 */
const VIDEO_METRICS: Record<string, { name: string; unit: string }> = {
  favorites: { name: "saves", unit: "count" },
  reach: { name: "reach", unit: "count" },
  new_followers: { name: "new_followers", unit: "count" },
  average_time_watched: { name: "average_time_watched", unit: "seconds" },
  full_video_watched_rate: { name: "full_video_watched_rate", unit: "ratio" },
};

const MAX_RETENTION_POINTS = 60;

/** Keeps the first and last second and spreads the rest evenly. */
function thin<T>(points: T[]): T[] {
  if (points.length <= MAX_RETENTION_POINTS) return points;
  const step = (points.length - 1) / (MAX_RETENTION_POINTS - 1);
  return Array.from({ length: MAX_RETENTION_POINTS }, (_, index) => points[Math.round(index * step)]!);
}

export function readVideo(row: JsonObject): BusinessVideo | null {
  const id = text(row["item_id"]);
  if (!id) return null;
  const fetchedAt = new Date().toISOString();
  const metrics = Object.entries(VIDEO_METRICS).flatMap(([field, { name, unit }]) => {
    const value = number(row[field]);
    return value !== undefined && value > 0
      ? [{ name, value, unit, period: "lifetime", fetchedAt, freshness: "unknown", source: SOURCE } as MetricValue]
      : [];
  });
  const retention = rows(row["video_view_retention"])
    .flatMap((point) => {
      const second = number(point["second"]);
      const share = number(point["percentage"]);
      return second !== undefined && share !== undefined ? [{ second, share }] : [];
    })
    .sort((a, b) => a.second - b.second);
  const sources = rows(row["impression_sources"])
    .flatMap((source) => {
      const name = text(source["impression_source"]);
      const share = number(source["percentage"]);
      return name && share !== undefined && share > 0 ? [{ name, share }] : [];
    })
    .sort((a, b) => b.share - a.share);
  return {
    metrics,
    insights: { platformPostId: id, retention: retention.some((point) => point.share > 0) ? thin(retention) : [], sources },
  };
}

async function videoPages(credential: BusinessCredential, fields: string[], limit: number, signal?: AbortSignal): Promise<JsonObject[]> {
  const out: JsonObject[] = [];
  let cursor: unknown;
  // TikTok may return short pages, so the page count is bounded as well as the total.
  for (let page = 0; page < 10 && out.length < limit; page++) {
    const data = await get("/business/video/list/", "analytics.post.read", credential, { fields, max_count: 20, cursor }, signal);
    out.push(...rows(data["videos"]));
    if (data["has_more"] !== true || data["cursor"] === undefined || data["cursor"] === cursor) break;
    cursor = data["cursor"];
  }
  return out.slice(0, limit);
}

/** Saves, reach, watch time, retention and traffic sources for the newest videos. */
export async function businessVideos(credential: BusinessCredential, limit: number, signal?: AbortSignal): Promise<Map<string, BusinessVideo>> {
  const fields = ["item_id", ...Object.keys(VIDEO_METRICS), "video_view_retention", "impression_sources"];
  const videos = new Map<string, BusinessVideo>();
  for (const row of await videoPages(credential, fields, limit, signal)) {
    const video = readVideo(row);
    if (video !== null) videos.set(video.insights.platformPostId, video);
  }
  return videos;
}

/** Who signed in, with recent video IDs. Those are the same in both TikTok apps, unlike the account ID. */
export async function businessIdentity(credential: BusinessCredential): Promise<{ name: string; videoIds: string[] }> {
  const [profile, videos] = await Promise.all([
    get("/business/get/", "accounts.read", credential, { fields: ["username", "display_name"] }),
    videoPages(credential, ["item_id"], 40),
  ]);
  return {
    name: text(profile["display_name"]) ?? text(profile["username"]) ?? "This TikTok account",
    videoIds: videos.flatMap((row) => text(row["item_id"]) ?? []),
  };
}

export type SettledDay = { day: string; views: number; likes: number; comments: number; shares: number };

/** Days newer than this can still change. */
const SETTLED_AFTER_DAYS = 3;

/**
 * TikTok's own daily totals, for days it has finished counting. They cover every video on the
 * account, where adding up counter changes only sees the newest ones.
 */
export async function businessDays(credential: BusinessCredential, back: number, signal?: AbortSignal): Promise<SettledDay[]> {
  const today = dayKey(Date.now());
  const last = addDays(today, -SETTLED_AFTER_DAYS);
  const data = await get(
    "/business/get/",
    "analytics.report.read",
    credential,
    { fields: ["video_views", "likes", "comments", "shares"], start_date: addDays(today, -Math.min(back, 59)), end_date: last },
    signal,
  );
  return rows(data["metrics"]).flatMap((row) => {
    const day = text(row["date"]);
    const views = number(row["video_views"]);
    // A zero here can be a gap rather than a quiet day, and the counted total is already right for those.
    if (!day || day > last || views === undefined || views <= 0) return [];
    return [{ day, views, likes: number(row["likes"]) ?? 0, comments: number(row["comments"]) ?? 0, shares: number(row["shares"]) ?? 0 }];
  });
}

// ---------------------------------------------------------------- comments

const COMMENT_PAGES = 2;

/** Turns one video's comments into inbox rows, pairing each with the owner's newest reply. */
export function readComments(platformPostId: string, list: JsonObject[], now: number): SyncedComment[] {
  const at = (row: JsonObject) => (number(row["create_time"]) ?? now / 1000) * 1000;
  const seen = new Set<string>();
  const out: SyncedComment[] = [];
  for (const top of list) {
    const topId = String(top["comment_id"] ?? "");
    const replies = rows(top["reply_list"]).sort((a, b) => at(a) - at(b));
    const own = replies.findLast((reply) => reply["owner"] === true && text(reply["text"]));
    const ownReply = own ? { text: text(own["text"])!, at: at(own) } : undefined;
    for (const row of [top, ...replies]) {
      const id = String(row["comment_id"] ?? "");
      const body = text(row["text"]);
      if (!id || !body || row["owner"] === true || seen.has(id)) continue;
      seen.add(id);
      const handle = text(row["username"]);
      const likes = number(row["likes"]);
      const parentId = row === top ? text(row["parent_comment_id"]) : topId;
      const publishedAt = at(row);
      out.push({
        platformPostId,
        platformCommentId: id,
        ...(parentId ? { parentId } : {}),
        authorName: text(row["display_name"]) ?? handle ?? "Someone",
        ...(handle ? { authorHandle: handle } : {}),
        text: body,
        publishedAt,
        ...(likes !== undefined ? { likeCount: likes } : {}),
        ...(ownReply && ownReply.at >= publishedAt ? { existingReply: ownReply } : {}),
      });
    }
  }
  return out;
}

export async function syncTikTokComments(
  credential: BusinessCredential,
  posts: readonly ExtractedPost[],
  now: number,
  signal?: AbortSignal,
): Promise<SyncedComment[]> {
  const out: SyncedComment[] = [];
  for (const item of posts) {
    const list: JsonObject[] = [];
    let cursor: unknown;
    try {
      for (let page = 0; page < COMMENT_PAGES; page++) {
        const data = await get(
          "/business/comment/list/",
          "comments.read",
          credential,
          { video_id: item.platformPostId, include_replies: true, sort_field: "create_time", sort_order: "desc", max_count: 30, cursor },
          signal,
        );
        list.push(...rows(data["comments"]));
        if (data["has_more"] !== true || data["cursor"] === undefined) break;
        cursor = data["cursor"];
      }
    } catch (error) {
      // One video TikTok won't open, such as a deleted one, shouldn't hide the comments on the others.
      if (!(error instanceof SocialError) || !["not_found", "invalid_input", "upstream_failure"].includes(error.code)) throw error;
      console.warn("sync tiktok", `comments skipped for ${item.platformPostId}`, error.message);
    }
    out.push(...readComments(item.platformPostId, list, now));
  }
  return out;
}

const REPLY_MAX_BYTES = 1200;

/** TikTok has one level of replies, so an answer to a reply goes under the comment that started it. */
export async function replyTikTok(credential: BusinessCredential, videoId: string, commentId: string, reply: string): Promise<void> {
  if (Buffer.byteLength(reply, "utf8") > REPLY_MAX_BYTES) throw new Error("TikTok replies can be up to 1,200 characters. Shorten it and send again.");
  await post(
    "/business/comment/reply/create/",
    "comments.write",
    { business_id: credential.businessId, video_id: videoId, comment_id: commentId, text: reply },
    credential.accessToken,
  );
}
