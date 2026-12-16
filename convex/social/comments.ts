"use node";

import { SocialError, type JsonObject, type MetricValue } from "@opencoredev/social-sdk";
import type { Doc } from "../_generated/dataModel";
import type { PostCounters } from "../../shared/metrics";
import { countersFrom, extractPost, type ExtractedPost } from "./extract";
import { LINKEDIN_API_VERSION } from "./oauth";

const DAY = 86_400_000;
const INSTAGRAM = "https://graph.instagram.com/v25.0";
const YOUTUBE = "https://www.googleapis.com/youtube/v3";
const X_API = "https://api.x.com/2";
const LINKEDIN = "https://api.linkedin.com";

export type SyncedComment = {
  platformPostId: string;
  platformCommentId: string;
  parentId?: string;
  authorName: string;
  authorHandle?: string;
  text: string;
  publishedAt: number;
  likeCount?: number;
  existingReply?: { text: string; at: number };
};

export type ExtraPost = ExtractedPost & {
  counters: PostCounters;
  native: Record<string, number>;
};

export type SyncCommentsResult = {
  items: SyncedComment[];
  extraPosts?: ExtraPost[];
  limited?: boolean;
};

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function obj(value: unknown): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

function arr(value: unknown): JsonObject[] {
  return Array.isArray(value) ? (value.filter((item) => item !== null && typeof item === "object" && !Array.isArray(item)) as JsonObject[]) : [];
}

function parseTime(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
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

function cleanHandle(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim().replace(/^@+/, "");
  return trimmed ? trimmed : undefined;
}

// ---------------------------------------------------------------- YouTube

type GoogleErrorBody = {
  error?: {
    message?: string;
    errors?: { reason?: string; message?: string }[];
  };
};

function youtubeError(status: number, body: GoogleErrorBody | null, operation: string): SocialError {
  const reason = body?.error?.errors?.[0]?.reason;
  const detail = body?.error?.message;
  if (status === 401) {
    return new SocialError({ code: "reconnect_required", operation, message: detail ?? "HTTP 401", upstreamStatus: status });
  }
  if (status === 429 || reason === "quotaExceeded" || reason === "rateLimitExceeded") {
    return new SocialError({ code: "rate_limited", operation, message: detail ?? `HTTP ${status}`, upstreamStatus: status });
  }
  if (status === 403) {
    return new SocialError({ code: "missing_permission", operation, message: detail ?? "HTTP 403", upstreamStatus: status });
  }
  if (status === 404) {
    return new SocialError({ code: "not_found", operation, message: detail ?? "HTTP 404", upstreamStatus: status });
  }
  return new SocialError({
    code: status === 400 ? "invalid_input" : "upstream_failure",
    operation,
    message: detail ?? `HTTP ${status}`,
    upstreamStatus: status,
  });
}

function youtubeMetric(name: string, raw: unknown): MetricValue[] {
  const value = typeof raw === "string" ? Number(raw) : typeof raw === "number" ? raw : Number.NaN;
  return Number.isFinite(value)
    ? [{ name, value, unit: "count", period: "lifetime", fetchedAt: new Date().toISOString(), freshness: "unknown", source: "youtube-data-v3" } as MetricValue]
    : [];
}

/**
 * Fetches recent comments across the whole YouTube channel in one API call (`allThreadsRelatedToChannelId`),
 * detects comments the channel already replied to, and hydrates any older videos not yet in `posts`.
 */
export async function syncYouTubeComments(
  account: Doc<"accounts">,
  accessToken: string,
  knownPostIds: ReadonlySet<string>,
  now: number,
): Promise<SyncCommentsResult> {
  const url = new URL(`${YOUTUBE}/commentThreads`);
  url.searchParams.set("part", "snippet,replies");
  url.searchParams.set("allThreadsRelatedToChannelId", account.platformAccountId);
  url.searchParams.set("order", "time");
  url.searchParams.set("textFormat", "plainText");
  url.searchParams.set("maxResults", "100");

  const response = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
  const body = (await response.json().catch(() => null)) as (JsonObject & GoogleErrorBody) | null;
  if (!response.ok) {
    const reason = body?.error?.errors?.[0]?.reason;
    if (response.status === 403 && reason === "commentsDisabled") return { items: [] };
    if (response.status === 403 && reason !== "quotaExceeded" && reason !== "rateLimitExceeded") {
      return { items: [], limited: true };
    }
    throw youtubeError(response.status, body, "comments.read");
  }

  const items: SyncedComment[] = [];
  const missingVideoIds = new Set<string>();
  const ownChannelId = account.platformAccountId;
  const ownHandle = account.handle.replace(/^@/, "").toLowerCase();
  const ownName = account.displayName.toLowerCase();

  const isOwn = (snippet: JsonObject): boolean => {
    const authorChannelId = str(obj(snippet["authorChannelId"])["value"]);
    if (authorChannelId) return authorChannelId === ownChannelId;
    const display = str(snippet["authorDisplayName"])?.replace(/^@/, "").toLowerCase();
    return display !== undefined && (display === ownHandle || display === ownName);
  };

  for (const thread of arr(body?.["items"])) {
    const threadSnippet = obj(thread["snippet"]);
    const top = obj(threadSnippet["topLevelComment"]);
    const topId = str(top["id"]);
    const topSnippet = obj(top["snippet"]);
    const videoId = str(threadSnippet["videoId"]) ?? str(topSnippet["videoId"]);
    const topText = str(topSnippet["textOriginal"]) ?? str(topSnippet["textDisplay"]);
    if (!topId || !videoId || !topText) continue;

    const replies = arr(obj(thread["replies"])["comments"]).sort(
      (a, b) => parseTime(obj(a["snippet"])["publishedAt"], 0) - parseTime(obj(b["snippet"])["publishedAt"], 0),
    );
    let latestOwnerReply: { text: string; at: number } | undefined;
    for (const reply of replies) {
      const replySnippet = obj(reply["snippet"]);
      if (!isOwn(replySnippet)) continue;
      const replyText = str(replySnippet["textOriginal"]) ?? str(replySnippet["textDisplay"]);
      if (!replyText) continue;
      latestOwnerReply = { text: replyText, at: parseTime(replySnippet["publishedAt"], now) };
    }

    if (!isOwn(topSnippet)) {
      const rawAuthor = str(topSnippet["authorDisplayName"]);
      const handle = rawAuthor?.startsWith("@") ? cleanHandle(rawAuthor) : undefined;
      const likeCount = num(topSnippet["likeCount"]);
      items.push({
        platformPostId: videoId,
        platformCommentId: topId,
        authorName: handle ?? rawAuthor ?? "Someone",
        ...(handle ? { authorHandle: handle } : {}),
        text: topText,
        publishedAt: parseTime(topSnippet["publishedAt"], now),
        ...(likeCount !== undefined ? { likeCount } : {}),
        ...(latestOwnerReply ? { existingReply: latestOwnerReply } : {}),
      });
      if (!knownPostIds.has(videoId)) missingVideoIds.add(videoId);
    }

    // Include audience replies in the thread; attach the creator's reply when it answered them.
    for (const reply of replies) {
      const replyId = str(reply["id"]);
      const replySnippet = obj(reply["snippet"]);
      if (!replyId || isOwn(replySnippet)) continue;
      const replyAt = parseTime(replySnippet["publishedAt"], now);
      const answeredBy = latestOwnerReply && latestOwnerReply.at >= replyAt ? latestOwnerReply : undefined;
      const replyText = str(replySnippet["textOriginal"]) ?? str(replySnippet["textDisplay"]);
      if (!replyText) continue;
      const rawAuthor = str(replySnippet["authorDisplayName"]);
      const handle = rawAuthor?.startsWith("@") ? cleanHandle(rawAuthor) : undefined;
      const likeCount = num(replySnippet["likeCount"]);
      items.push({
        platformPostId: videoId,
        platformCommentId: replyId,
        parentId: topId,
        authorName: handle ?? rawAuthor ?? "Someone",
        ...(handle ? { authorHandle: handle } : {}),
        text: replyText,
        publishedAt: replyAt,
        ...(likeCount !== undefined ? { likeCount } : {}),
        ...(answeredBy ? { existingReply: answeredBy } : {}),
      });
      if (!knownPostIds.has(videoId)) missingVideoIds.add(videoId);
    }
  }

  let extraPosts: ExtraPost[] | undefined;
  if (missingVideoIds.size > 0) {
    const ids = [...missingVideoIds].slice(0, 50);
    const videosUrl = `${YOUTUBE}/videos?part=snippet,statistics&maxResults=50&id=${ids.map(encodeURIComponent).join(",")}`;
    const videosRes = await fetch(videosUrl, { headers: { authorization: `Bearer ${accessToken}` } });
    if (videosRes.ok) {
      const videosJson = (await videosRes.json().catch(() => null)) as JsonObject | null;
      const hydrated: ExtraPost[] = [];
      for (const row of arr(videosJson?.["items"])) {
        const extracted = extractPost("youtube", row);
        if (extracted === null) continue;
        const stats = obj(row["statistics"]);
        const metrics: MetricValue[] = [
          ...youtubeMetric("viewCount", stats["viewCount"]),
          ...youtubeMetric("likeCount", stats["likeCount"]),
          ...youtubeMetric("commentCount", stats["commentCount"]),
        ];
        const { counters, native } = countersFrom(metrics);
        hydrated.push({ ...extracted, counters, native });
      }
      if (hydrated.length > 0) extraPosts = hydrated;
    }
  }

  return { items, ...(extraPosts ? { extraPosts } : {}) };
}

/**
 * Replies directly through YouTube Data API v3.
 * The Social SDK's reply helper checks `snippet.videoId` on `GET /youtube/v3/comments?id=...`,
 * which YouTube omits on that endpoint, causing every YouTube reply to fail with `unauthorized`.
 */
export async function replyYouTube(accessToken: string, parentCommentId: string, text: string): Promise<void> {
  const response = await fetch(`${YOUTUBE}/comments?part=snippet`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ snippet: { parentId: parentCommentId, textOriginal: text } }),
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as GoogleErrorBody | null;
  throw youtubeError(response.status, body, "comments.write");
}

// ---------------------------------------------------------------- Instagram

type MetaErrorBody = { error?: { message?: string; code?: number; error_subcode?: number } };

function metaError(status: number, body: MetaErrorBody | null, operation: string): SocialError {
  const code = body?.error?.code;
  const subcode = body?.error?.error_subcode;
  const detail = body?.error?.message;
  if (status === 401 || code === 190 || code === 102) {
    return new SocialError({ code: "reconnect_required", operation, message: detail ?? `HTTP ${status}`, upstreamStatus: status });
  }
  if (status === 403 || code === 10 || (code !== undefined && code >= 200 && code < 300)) {
    return new SocialError({ code: "missing_permission", operation, message: detail ?? `HTTP ${status}`, upstreamStatus: status });
  }
  if (status === 429 || code === 4 || code === 17 || code === 32 || code === 613) {
    return new SocialError({ code: "rate_limited", operation, message: detail ?? `HTTP ${status}`, upstreamStatus: status });
  }
  if (status === 404 || (code === 100 && subcode === 33)) {
    return new SocialError({ code: "not_found", operation, message: detail ?? `HTTP ${status}`, upstreamStatus: status });
  }
  return new SocialError({
    code: code === 100 ? "invalid_input" : "upstream_failure",
    operation,
    message: detail ?? `HTTP ${status}`,
    upstreamStatus: status,
  });
}

async function fetchInstagramCommentPage(postId: string, accessToken: string): Promise<JsonObject> {
  const richFields = "id,text,timestamp,username,like_count,replies{id,text,timestamp,username,like_count}";
  const basicFields = "id,text,timestamp,username";
  const request = async (fields: string) => {
    const url = `${INSTAGRAM}/${encodeURIComponent(postId)}/comments?fields=${encodeURIComponent(fields)}&limit=50`;
    const response = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
    const body = (await response.json().catch(() => null)) as (JsonObject & MetaErrorBody) | null;
    if (response.ok && body?.error === undefined) return body ?? {};
    throw metaError(response.status, body, "comments.read");
  };
  try {
    return await request(richFields);
  } catch (error) {
    if (error instanceof SocialError && error.code === "invalid_input") {
      return await request(basicFields);
    }
    throw error;
  }
}

export async function syncInstagramComments(
  account: Doc<"accounts">,
  accessToken: string,
  candidates: readonly ExtractedPost[],
  counted: ReadonlyMap<string, number | undefined>,
  now: number,
): Promise<SyncCommentsResult> {
  const toCheck = candidates.filter((post) => {
    const count = counted.get(post.platformPostId);
    return count === undefined || count > 0;
  });
  if (toCheck.length === 0) return { items: [] };

  const ownHandle = account.handle.replace(/^@/, "").toLowerCase();
  const ownName = account.displayName.toLowerCase();
  const isOwn = (username: string | undefined) => {
    const clean = username?.replace(/^@/, "").toLowerCase();
    return clean !== undefined && (clean === ownHandle || clean === ownName);
  };

  let refused = 0;
  let expectedWithComments = 0;
  let redactedWithComments = 0;
  let rawReturned = 0;

  const lists = await mapLimit(toCheck, 4, async (post): Promise<SyncedComment[]> => {
    const expected = counted.get(post.platformPostId) ?? 0;
    if (expected > 0) expectedWithComments += 1;

    let page: JsonObject;
    try {
      page = await fetchInstagramCommentPage(post.platformPostId, accessToken);
    } catch (error) {
      if (error instanceof SocialError && error.code === "not_found") return [];
      if (error instanceof SocialError && error.code === "missing_permission") {
        refused += 1;
        return [];
      }
      throw error;
    }

    const rows = arr(page["data"]);
    rawReturned += rows.length;
    if (expected > 0 && rows.length === 0) {
      redactedWithComments += 1;
      return [];
    }

    const out: SyncedComment[] = [];
    for (const row of rows) {
      const id = str(row["id"]);
      const text = str(row["text"]);
      if (!id || !text) continue;
      const username = cleanHandle(str(row["username"]));
      const publishedAt = parseTime(row["timestamp"], now);
      const likeCount = num(row["like_count"]);

      const replies = arr(obj(row["replies"])["data"]).sort(
        (a, b) => parseTime(a["timestamp"], 0) - parseTime(b["timestamp"], 0),
      );
      let latestOwnerReply: { text: string; at: number } | undefined;
      for (const reply of replies) {
        const replyUsername = cleanHandle(str(reply["username"]));
        if (!isOwn(replyUsername)) continue;
        const replyText = str(reply["text"]);
        if (!replyText) continue;
        latestOwnerReply = { text: replyText, at: parseTime(reply["timestamp"], now) };
      }

      if (!isOwn(username)) {
        out.push({
          platformPostId: post.platformPostId,
          platformCommentId: id,
          authorName: username ?? "Someone",
          ...(username ? { authorHandle: username } : {}),
          text,
          publishedAt,
          ...(likeCount !== undefined ? { likeCount } : {}),
          ...(latestOwnerReply ? { existingReply: latestOwnerReply } : {}),
        });
      }

      for (const reply of replies) {
        const replyId = str(reply["id"]);
        const replyText = str(reply["text"]);
        const replyUsername = cleanHandle(str(reply["username"]));
        if (!replyId || !replyText || isOwn(replyUsername)) continue;
        const replyAt = parseTime(reply["timestamp"], now);
        const answeredBy = latestOwnerReply && latestOwnerReply.at >= replyAt ? latestOwnerReply : undefined;
        const replyLikes = num(reply["like_count"]);
        out.push({
          platformPostId: post.platformPostId,
          platformCommentId: replyId,
          parentId: id,
          authorName: replyUsername ?? "Someone",
          ...(replyUsername ? { authorHandle: replyUsername } : {}),
          text: replyText,
          publishedAt: replyAt,
          ...(replyLikes !== undefined ? { likeCount: replyLikes } : {}),
          ...(answeredBy ? { existingReply: answeredBy } : {}),
        });
      }
    }
    return out;
  });

  if (refused === toCheck.length) return { items: [], limited: true };
  // Instagram Login returns HTTP 200 `{ data: [], paging: { cursors } }` when comments are redacted
  // (e.g. Meta app in Development Mode or missing comment access). Surface that instead of an empty inbox.
  if (expectedWithComments > 0 && rawReturned === 0 && redactedWithComments === expectedWithComments) {
    console.warn(
      "sync instagram",
      `comments returned empty for all ${expectedWithComments} posts with comments_count > 0 on ${account.handle}`,
    );
    return { items: [], limited: true };
  }
  return { items: lists.flat() };
}

export async function replyInstagram(accessToken: string, commentId: string, text: string): Promise<void> {
  const response = await fetch(`${INSTAGRAM}/${encodeURIComponent(commentId)}/replies`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ message: text }),
  });
  const body = (await response.json().catch(() => null)) as MetaErrorBody | null;
  if (response.ok && body?.error === undefined) return;
  throw metaError(response.status, body, "comments.write");
}

// ---------------------------------------------------------------- X

function xError(status: number, body: JsonObject | null, operation: string): SocialError {
  const detail = str(body?.["detail"]) ?? str(body?.["title"]) ?? `HTTP ${status}`;
  const code =
    status === 401
      ? "reconnect_required"
      : status === 402
        ? "billing_required"
        : status === 403
          ? "missing_permission"
          : status === 404
            ? "not_found"
            : status === 429
              ? "rate_limited"
              : status === 400
                ? "invalid_input"
                : "upstream_failure";
  return new SocialError({ code, operation, message: detail, upstreamStatus: status });
}

/**
 * Fetches replies for recent X posts (within X's 7-day recent search window) using batched
 * `conversation_id:` queries with `expansions=author_id` so commenters show real handles instead of "Someone".
 */
export async function syncXComments(
  account: Doc<"accounts">,
  accessToken: string,
  candidates: readonly ExtractedPost[],
  counted: ReadonlyMap<string, number | undefined>,
  now: number,
): Promise<SyncCommentsResult> {
  const sevenDaysAgo = now - 7 * DAY;
  const toCheck = candidates.filter((post) => {
    if (post.publishedAt < sevenDaysAgo) return false;
    if (!/^[0-9]{1,19}$/.test(post.platformPostId)) return false;
    const count = counted.get(post.platformPostId);
    return count === undefined || count > 0;
  });
  if (toCheck.length === 0) return { items: [] };

  // Pack conversation_id clauses under X's 512-character query limit.
  const queries: string[] = [];
  let current = "";
  for (const post of toCheck) {
    const clause = `conversation_id:${post.platformPostId}`;
    if (current.length === 0) {
      current = clause;
    } else if (current.length + 4 + clause.length <= 480) {
      current = `${current} OR ${clause}`;
    } else {
      queries.push(current);
      current = clause;
    }
  }
  if (current.length > 0) queries.push(current);

  const postIds = new Set(toCheck.map((post) => post.platformPostId));
  const ownId = account.platformAccountId;
  const tweets: JsonObject[] = [];
  const users = new Map<string, { name?: string; username?: string }>();
  let refused = 0;

  for (const query of queries) {
    const url = new URL(`${X_API}/tweets/search/recent`);
    url.searchParams.set("query", query);
    url.searchParams.set("tweet.fields", "id,text,author_id,created_at,conversation_id,referenced_tweets,public_metrics");
    url.searchParams.set("expansions", "author_id");
    url.searchParams.set("user.fields", "name,username");
    url.searchParams.set("max_results", "100");
    const response = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
    const body = (await response.json().catch(() => null)) as JsonObject | null;
    if (!response.ok) {
      if (response.status === 403) {
        refused += 1;
        continue;
      }
      throw xError(response.status, body, "comments.read");
    }
    for (const user of arr(obj(body?.["includes"])["users"])) {
      const id = str(user["id"]);
      if (id) users.set(id, { name: str(user["name"]), username: cleanHandle(str(user["username"])) });
    }
    tweets.push(...arr(body?.["data"]));
  }

  if (refused === queries.length) return { items: [], limited: true };

  // Index the account owner's own replies by the tweet they replied to.
  const ownerReplyTo = new Map<string, { text: string; at: number }>();
  for (const tweet of tweets) {
    if (str(tweet["author_id"]) !== ownId) continue;
    const text = str(tweet["text"]);
    if (!text) continue;
    const repliedTo = arr(tweet["referenced_tweets"]).find((ref) => str(ref["type"]) === "replied_to");
    const targetId = str(repliedTo?.["id"]);
    if (!targetId) continue;
    const at = parseTime(tweet["created_at"], now);
    const prev = ownerReplyTo.get(targetId);
    if (!prev || at > prev.at) ownerReplyTo.set(targetId, { text, at });
  }

  const items: SyncedComment[] = [];
  for (const tweet of tweets) {
    const id = str(tweet["id"]);
    const conversationId = str(tweet["conversation_id"]);
    const authorId = str(tweet["author_id"]);
    const text = str(tweet["text"]);
    if (!id || !conversationId || !text || !postIds.has(conversationId)) continue;
    if (id === conversationId || authorId === ownId) continue;
    const author = authorId ? users.get(authorId) : undefined;
    const repliedTo = arr(tweet["referenced_tweets"]).find((ref) => str(ref["type"]) === "replied_to");
    const parentId = str(repliedTo?.["id"]);
    const likeCount = num(obj(tweet["public_metrics"])["like_count"]);
    const existingReply = ownerReplyTo.get(id);
    items.push({
      platformPostId: conversationId,
      platformCommentId: id,
      ...(parentId && parentId !== conversationId ? { parentId } : {}),
      authorName: author?.name ?? author?.username ?? "Someone",
      ...(author?.username ? { authorHandle: author.username } : {}),
      text,
      publishedAt: parseTime(tweet["created_at"], now),
      ...(likeCount !== undefined ? { likeCount } : {}),
      ...(existingReply ? { existingReply } : {}),
    });
  }

  return { items };
}

export async function replyX(accessToken: string, commentId: string, text: string): Promise<void> {
  const response = await fetch(`${X_API}/tweets`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ text, reply: { in_reply_to_tweet_id: commentId } }),
  });
  const body = (await response.json().catch(() => null)) as JsonObject | null;
  if (response.ok) return;
  throw xError(response.status, body, "comments.write");
}

// ---------------------------------------------------------------- LinkedIn

function hasLinkedInCommentScope(account: Doc<"accounts">, scopes: readonly string[] | undefined): boolean {
  if (!scopes || scopes.length === 0) return true;
  if (account.platformAccountId.startsWith("urn:li:organization:")) {
    return scopes.includes("r_organization_social");
  }
  return scopes.includes("r_member_social");
}

/**
 * Reads LinkedIn post comments directly so timestamps (`created.time`), like counts, and
 * composite `commentUrn` IDs (required for replies) are preserved.
 */
export async function syncLinkedInComments(
  account: Doc<"accounts">,
  accessToken: string,
  scopes: readonly string[] | undefined,
  candidates: readonly ExtractedPost[],
  counted: ReadonlyMap<string, number | undefined>,
  now: number,
): Promise<SyncCommentsResult> {
  if (!hasLinkedInCommentScope(account, scopes)) return { items: [], limited: true };
  const toCheck = candidates.filter((post) => {
    const count = counted.get(post.platformPostId);
    return count === undefined || count > 0;
  });
  if (toCheck.length === 0) return { items: [] };

  let refused = 0;
  const lists = await mapLimit(toCheck, 4, async (post): Promise<SyncedComment[]> => {
    const url = `${LINKEDIN}/rest/socialActions/${encodeURIComponent(post.platformPostId)}/comments?start=0&count=50`;
    const response = await fetch(url, {
      headers: {
        authorization: `Bearer ${accessToken}`,
        "LinkedIn-Version": LINKEDIN_API_VERSION,
        "X-Restli-Protocol-Version": "2.0.0",
      },
    });
    if (response.status === 404 || response.status === 410) return [];
    if (response.status === 403) {
      refused += 1;
      return [];
    }
    if (response.status === 401) {
      throw new SocialError({ code: "reconnect_required", operation: "comments.read", message: "HTTP 401", upstreamStatus: 401 });
    }
    if (response.status === 429) {
      throw new SocialError({ code: "rate_limited", operation: "comments.read", message: "HTTP 429", upstreamStatus: 429 });
    }
    if (!response.ok) {
      console.warn("sync linkedin", `comments skipped for ${post.platformPostId}`, `HTTP ${response.status}`);
      return [];
    }
    const body = (await response.json().catch(() => null)) as JsonObject | null;
    const elements = arr(body?.["elements"]);

    const ownerReplyTo = new Map<string, { text: string; at: number }>();
    for (const row of elements) {
      if (str(row["actor"]) !== account.platformAccountId) continue;
      const parent = str(row["parentComment"]);
      const text = str(obj(row["message"])["text"]);
      if (!parent || !text) continue;
      const at = parseTime(obj(row["created"])["time"], now);
      const prev = ownerReplyTo.get(parent);
      if (!prev || at > prev.at) ownerReplyTo.set(parent, { text, at });
    }

    const out: SyncedComment[] = [];
    for (const row of elements) {
      if (str(row["actor"]) === account.platformAccountId) continue;
      const id = str(row["commentUrn"]) ?? str(row["id"]);
      const text = str(obj(row["message"])["text"]);
      if (!id || !text) continue;
      const parent = str(row["parentComment"]);
      const likeCount = num(obj(row["likesSummary"])["totalLikes"]);
      const existingReply = ownerReplyTo.get(id);
      out.push({
        platformPostId: post.platformPostId,
        platformCommentId: id,
        ...(parent ? { parentId: parent } : {}),
        authorName: "LinkedIn member",
        text,
        publishedAt: parseTime(obj(row["created"])["time"], now),
        ...(likeCount !== undefined ? { likeCount } : {}),
        ...(existingReply ? { existingReply } : {}),
      });
    }
    return out;
  });

  if (refused === toCheck.length) return { items: [], limited: true };
  return { items: lists.flat() };
}
