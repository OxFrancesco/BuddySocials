"use node";

import { SocialError, type JsonObject, type MetricValue } from "@opencoredev/social-sdk";
import type { Platform } from "../../shared/platforms";
import { facebookPosts } from "./facebook";
import { fetchWithRetry } from "./fetch";
import { LINKEDIN_API_VERSION } from "./oauth";

/**
 * The SDK reads post counters one post at a time. These calls get the posts and their
 * counters for a whole page at once, which matters on X (billed per read), Instagram
 * (rate limited per hour), YouTube (saves a channel lookup and keeps thumbnails), and
 * LinkedIn (skips redundant per-post reads).
 */

export type PostPage = { records: JsonObject[]; metrics: Map<string, MetricValue[]> };

function metric(name: string, value: unknown, source: string): MetricValue[] {
  return typeof value === "number" && Number.isFinite(value)
    ? [{ name, value, unit: "count", period: "lifetime", fetchedAt: new Date().toISOString(), freshness: "unknown", source } as MetricValue]
    : [];
}

async function getJson(
  url: string,
  accessToken: string,
  operation: string,
  extraHeaders?: Record<string, string>,
  signal?: AbortSignal,
): Promise<JsonObject> {
  let response: Response;
  try {
    response = await fetchWithRetry(
      url,
      { headers: { authorization: `Bearer ${accessToken}`, ...extraHeaders } },
      { signal },
    );
  } catch (error) {
    if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new SocialError({ code: "timeout", operation, message: "Upstream request timed out.", cause: error });
    }
    throw new SocialError({ code: "upstream_failure", operation, message: error instanceof Error ? error.message : "Network request failed.", cause: error });
  }
  if (response.ok) return (await response.json()) as JsonObject;
  const status = response.status;
  // Meta answers a dead token with HTTP 400 and its own error code 190, not 401.
  const meta =
    status === 400 || status === 403
      ? ((await response.json().catch(() => null)) as { error?: { code?: unknown } } | null)
      : null;
  const code =
    status === 401 || meta?.error?.code === 190
      ? "reconnect_required"
      : status === 402
        ? "billing_required"
        : status === 403
          ? "missing_permission"
          : status === 404
            ? "not_found"
            : status === 429
              ? "rate_limited"
              : "upstream_failure";
  throw new SocialError({ code, operation, message: `HTTP ${status}`, upstreamStatus: status });
}

/** X: one call to your own timeline, with the counters, billed at the owned-read rate. */
async function xPosts(userId: string, accessToken: string, limit: number, signal?: AbortSignal): Promise<PostPage> {
  const url = new URL(`https://api.x.com/2/users/${encodeURIComponent(userId)}/tweets`);
  url.searchParams.set("tweet.fields", "id,text,author_id,created_at,conversation_id,public_metrics");
  url.searchParams.set("max_results", String(Math.min(100, Math.max(5, limit))));
  const result = await getJson(url.toString(), accessToken, "posts.list", undefined, signal);
  const rows = Array.isArray(result["data"]) ? (result["data"] as JsonObject[]) : [];
  const records = rows.filter((row) => row["author_id"] === userId);
  const metrics = new Map<string, MetricValue[]>();
  for (const row of records) {
    const counts = (row["public_metrics"] ?? {}) as JsonObject;
    metrics.set(String(row["id"]), [
      ...metric("likes", counts["like_count"], "X API v2"),
      ...metric("reposts", counts["retweet_count"], "X API v2"),
      ...metric("replies", counts["reply_count"], "X API v2"),
      ...metric("quotes", counts["quote_count"], "X API v2"),
      ...metric("impressions", counts["impression_count"], "X API v2"),
      ...metric("bookmarks", counts["bookmark_count"], "X API v2"),
    ]);
  }
  return { records, metrics };
}

const INSTAGRAM = "https://graph.instagram.com/v25.0";
const INSTAGRAM_INSIGHTS = ["views", "likes", "comments", "saved", "shares", "reach"];
const INSTAGRAM_BASE_FIELDS = "id,caption,media_type,media_product_type,permalink,timestamp,thumbnail_url,media_url,like_count,comments_count";

function safeNextHost(next: unknown, hostname: string): string | undefined {
  if (typeof next !== "string") return undefined;
  try {
    const url = new URL(next);
    url.searchParams.delete("access_token");
    return url.protocol === "https:" && url.hostname === hostname ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Instagram: media and their insights in one request per page of 50, falling back to basic fields if insights fail. */
async function instagramPosts(accessToken: string, limit: number, signal?: AbortSignal): Promise<PostPage> {
  async function read(fields: string): Promise<PostPage> {
    const records: JsonObject[] = [];
    const metrics = new Map<string, MetricValue[]>();
    let next: string | undefined = `${INSTAGRAM}/me/media?fields=${encodeURIComponent(fields)}&limit=${Math.min(limit, 50)}`;
    while (next && records.length < limit) {
      const page = await getJson(next, accessToken, "posts.list", undefined, signal);
      for (const row of Array.isArray(page["data"]) ? (page["data"] as JsonObject[]) : []) {
        const { insights, like_count, comments_count, ...record } = row;
        records.push(record);
        const values: MetricValue[] = [];
        const data = (insights as JsonObject | undefined)?.["data"];
        for (const entry of Array.isArray(data) ? (data as JsonObject[]) : []) {
          const first = Array.isArray(entry["values"]) ? (entry["values"] as JsonObject[])[0] : undefined;
          const total = entry["total_value"] as JsonObject | undefined;
          values.push(...metric(String(entry["name"]), first?.["value"] ?? total?.["value"], "instagram:v25.0"));
        }
        // Insights can be missing on old posts; the media counts still are not.
        if (!values.some((value) => value.name === "likes")) values.push(...metric("likes", like_count, "instagram:v25.0"));
        if (!values.some((value) => value.name === "comments")) values.push(...metric("comments", comments_count, "instagram:v25.0"));
        metrics.set(String(record["id"]), values);
      }
      const paging = page["paging"] as JsonObject | undefined;
      next = safeNextHost(paging?.["next"], "graph.instagram.com");
    }
    return { records: records.slice(0, limit), metrics };
  }
  try {
    return await read(`${INSTAGRAM_BASE_FIELDS},insights.metric(${INSTAGRAM_INSIGHTS.join(",")})`);
  } catch (error) {
    // Only fall back to non-insights media read when Meta rejects the nested insights expansion.
    if (!(error instanceof SocialError) || error.code !== "upstream_failure") throw error;
    return await read(INSTAGRAM_BASE_FIELDS);
  }
}

const YOUTUBE = "https://www.googleapis.com/youtube/v3";

/**
 * YouTube: reads uploads playlist items (keeping snippet.thumbnails) and batches all video
 * statistics in one call. For standard UC... channel IDs, derives the UU... uploads playlist
 * directly to skip an extra round-trip to channels.list, falling back on 404.
 */
async function youtubePosts(channelId: string, accessToken: string, limit: number, signal?: AbortSignal): Promise<PostPage> {
  async function readPlaylist(playlistId: string): Promise<JsonObject[]> {
    const items: JsonObject[] = [];
    let pageToken: string | undefined;
    while (items.length < limit) {
      const url = new URL(`${YOUTUBE}/playlistItems`);
      url.searchParams.set("playlistId", playlistId);
      url.searchParams.set("part", "snippet,contentDetails");
      url.searchParams.set("maxResults", String(Math.min(50, limit - items.length)));
      if (pageToken) url.searchParams.set("pageToken", pageToken);
      const page = await getJson(url.toString(), accessToken, "posts.list", undefined, signal);
      const rows = Array.isArray(page["items"]) ? (page["items"] as JsonObject[]) : [];
      for (const row of rows) {
        const snippet = (row["snippet"] ?? {}) as JsonObject;
        const content = (row["contentDetails"] ?? {}) as JsonObject;
        const videoId = typeof content["videoId"] === "string" ? content["videoId"] : undefined;
        if (!videoId) continue;
        // Skip playlist items that do not belong to this channel.
        if (snippet["channelId"] !== channelId) continue;
        items.push({ id: videoId, snippet, contentDetails: content });
      }
      pageToken = typeof page["nextPageToken"] === "string" ? page["nextPageToken"] : undefined;
      if (!pageToken || rows.length === 0) break;
    }
    return items.slice(0, limit);
  }

  let records: JsonObject[];
  if (channelId.startsWith("UC") && channelId.length > 2) {
    try {
      records = await readPlaylist(`UU${channelId.slice(2)}`);
    } catch (error) {
      if (!(error instanceof SocialError) || error.code !== "not_found") throw error;
      const channel = await getJson(
        `${YOUTUBE}/channels?id=${encodeURIComponent(channelId)}&part=contentDetails`,
        accessToken,
        "posts.list",
        undefined,
        signal,
      );
      const row = (Array.isArray(channel["items"]) ? (channel["items"] as JsonObject[]) : []).find((c) => c["id"] === channelId);
      const uploads = ((row?.["contentDetails"] as JsonObject | undefined)?.["relatedPlaylists"] as JsonObject | undefined)?.["uploads"];
      if (typeof uploads !== "string") return { records: [], metrics: new Map() };
      records = await readPlaylist(uploads);
    }
  } else {
    const channel = await getJson(
      `${YOUTUBE}/channels?id=${encodeURIComponent(channelId)}&part=contentDetails`,
      accessToken,
      "posts.list",
      undefined,
      signal,
    );
    const row = (Array.isArray(channel["items"]) ? (channel["items"] as JsonObject[]) : []).find((c) => c["id"] === channelId);
    const uploads = ((row?.["contentDetails"] as JsonObject | undefined)?.["relatedPlaylists"] as JsonObject | undefined)?.["uploads"];
    if (typeof uploads !== "string") return { records: [], metrics: new Map() };
    records = await readPlaylist(uploads);
  }

  const metrics = await youtubeMetrics(records, accessToken, signal);
  return { records, metrics };
}

async function youtubeMetrics(
  records: readonly JsonObject[],
  accessToken: string,
  signal?: AbortSignal,
): Promise<Map<string, MetricValue[]>> {
  const ids = records
    .map((row) => String(row["id"] ?? (row["contentDetails"] as JsonObject | undefined)?.["videoId"] ?? ""))
    .filter(Boolean);
  const metrics = new Map<string, MetricValue[]>();
  for (let i = 0; i < ids.length; i += 50) {
    const url = `${YOUTUBE}/videos?part=statistics&maxResults=50&id=${ids.slice(i, i + 50).map(encodeURIComponent).join(",")}`;
    const result = await getJson(url, accessToken, "analytics.post.read", undefined, signal);
    for (const item of Array.isArray(result["items"]) ? (result["items"] as JsonObject[]) : []) {
      const stats = (item["statistics"] ?? {}) as JsonObject;
      metrics.set(
        String(item["id"]),
        ["viewCount", "likeCount", "commentCount"].flatMap((name) => metric(name, Number(stats[name] ?? Number.NaN), "youtube-data-v3")),
      );
    }
  }
  return metrics;
}

/**
 * LinkedIn: reads socialActions directly for posts we just listed, skipping the SDK's extra
 * per-post GET /rest/posts/{id} call and halving request count.
 */
async function linkedinMetrics(
  records: readonly JsonObject[],
  accessToken: string,
  signal?: AbortSignal,
): Promise<Map<string, MetricValue[]>> {
  const ids = records.map((row) => String(row["id"] ?? "")).filter(Boolean);
  const metrics = new Map<string, MetricValue[]>();
  const headers = { "LinkedIn-Version": LINKEDIN_API_VERSION, "X-Restli-Protocol-Version": "2.0.0" };
  let next = 0;
  async function worker() {
    while (next < ids.length) {
      const id = ids[next++]!;
      try {
        const result = await getJson(
          `https://api.linkedin.com/rest/socialActions/${encodeURIComponent(id)}`,
          accessToken,
          "analytics.post.read",
          headers,
          signal,
        );
        const likes = (result["likesSummary"] as JsonObject | undefined)?.["totalLikes"];
        const comments = (result["commentsSummary"] as JsonObject | undefined)?.["totalFirstLevelComments"];
        metrics.set(id, [
          ...metric("likes", likes, `linkedin:${LINKEDIN_API_VERSION}:socialActions`),
          ...metric("comments", comments, `linkedin:${LINKEDIN_API_VERSION}:socialActions`),
        ]);
      } catch (error) {
        if (error instanceof SocialError && (error.code === "reconnect_required" || error.code === "unauthorized")) throw error;
        metrics.set(id, []);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, ids.length) }, worker));
  return metrics;
}

const LINKEDIN_DMA_API_VERSION = "202312";

/**
 * LinkedIn EU DMA Member Data Portability API (`r_dma_portability_self_serve` / `_3rd_party`).
 * Reads personal member shares from memberSnapshotData when that product is enabled.
 */
async function linkedinDmaPosts(accessToken: string, limit: number, signal?: AbortSignal): Promise<PostPage> {
  const headers = { "LinkedIn-Version": LINKEDIN_DMA_API_VERSION, "X-Restli-Protocol-Version": "2.0.0" };
  const result = await getJson(
    `https://api.linkedin.com/rest/memberSnapshotData?q=criteria&domain=MEMBER_SHARE_INFO&start=0&count=${Math.min(limit, 100)}`,
    accessToken,
    "posts.read",
    headers,
    signal,
  );
  const elements = Array.isArray(result["elements"]) ? (result["elements"] as JsonObject[]) : [];
  const records: JsonObject[] = [];
  const metrics = new Map<string, MetricValue[]>();
  for (const element of elements) {
    const rows = Array.isArray(element["snapshotData"]) ? (element["snapshotData"] as JsonObject[]) : [];
    for (const row of rows) {
      if (records.length >= limit) break;
      const rawDate = typeof row["Date/Time"] === "string" ? row["Date/Time"] : typeof row["Date"] === "string" ? row["Date"] : "";
      const normalizedDate = rawDate ? rawDate.replace(" ", "T") + (rawDate.includes("Z") || /[+-]\d{2}:?\d{2}$/.test(rawDate) ? "" : "Z") : "";
      const publishedAt = Date.parse(normalizedDate);
      if (!Number.isFinite(publishedAt)) continue;
      const commentary = typeof row["ShareCommentary"] === "string" ? row["ShareCommentary"] : "";
      const permalink = typeof row["ShareLink"] === "string" && row["ShareLink"] ? row["ShareLink"] : undefined;
      const mediaUrl = typeof row["MediaUrl"] === "string" && /^https?:\/\//i.test(row["MediaUrl"]) ? row["MediaUrl"] : undefined;
      const urnMatch = permalink?.match(/urn:li:(?:activity|ugcPost|share):\d+/);
      const id = urnMatch ? urnMatch[0] : `dma:${publishedAt}:${commentary.slice(0, 24)}`;
      records.push({
        id,
        commentary,
        publishedAt,
        ...(permalink ? { permalink } : {}),
        ...(mediaUrl ? { thumbnailUrl: mediaUrl } : {}),
      });
      metrics.set(id, []);
    }
  }
  return { records, metrics };
}

/** Posts plus counters in one pass, for platforms where the SDK would read each post separately. */
export async function postsWithMetrics(
  platform: Platform,
  accountId: string,
  accessToken: string,
  limit: number,
  signal?: AbortSignal,
  scopes?: readonly string[],
): Promise<PostPage | null> {
  if (platform === "youtube") return youtubePosts(accountId, accessToken, limit, signal);
  if (platform === "x") return xPosts(accountId, accessToken, limit, signal);
  if (platform === "instagram") return instagramPosts(accessToken, limit, signal);
  if (platform === "facebook") return facebookPosts(accountId, accessToken, limit, signal);
  if (
    platform === "linkedin" &&
    accountId.startsWith("urn:li:person:") &&
    scopes !== undefined &&
    !scopes.includes("r_member_social") &&
    (scopes.includes("r_dma_portability_self_serve") || scopes.includes("r_dma_portability_3rd_party"))
  ) {
    return linkedinDmaPosts(accessToken, limit, signal);
  }
  return null;
}

/** Counters for posts the SDK already listed: TikTok carries them, YouTube batches 50, LinkedIn reads socialActions directly. */
export async function metricsFor(
  platform: Platform,
  records: readonly JsonObject[],
  accessToken: string,
  signal?: AbortSignal,
): Promise<Map<string, MetricValue[]> | null> {
  if (platform === "tiktok") {
    return new Map(
      records.map((row) => [
        String(row["id"]),
        ["like_count", "comment_count", "share_count", "view_count"].flatMap((name) => metric(name, row[name], "tiktok:video.list")),
      ]),
    );
  }
  if (platform === "youtube") return youtubeMetrics(records, accessToken, signal);
  if (platform === "linkedin") return linkedinMetrics(records, accessToken, signal);
  return null;
}
