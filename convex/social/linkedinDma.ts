"use node";

import { SocialError, type JsonObject, type MetricValue } from "@opencoredev/social-sdk";
import type { PlatformCredential } from "./client";
import { fetchWithRetry } from "./fetch";

/**
 * LinkedIn Member Data Portability API (Member) — EU/EEA Digital Markets Act self-serve product.
 * LinkedIn requires this product to live in its own standalone app attached to LinkedIn's
 * "Member Data Portability (Member) Default Company" page, separate from Share on LinkedIn.
 */
const LINKEDIN_DMA_API_VERSION = "202312";
const SCOPES = ["r_dma_portability_self_serve"];

const MONTHS: Record<string, number> = {
  january: 0,
  february: 1,
  march: 2,
  april: 3,
  may: 4,
  june: 5,
  july: 6,
  august: 7,
  september: 8,
  october: 9,
  november: 10,
  december: 11,
};

export function dmaApp(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.LINKEDIN_DMA_CLIENT_ID?.trim();
  const clientSecret = process.env.LINKEDIN_DMA_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

function requireApp() {
  const app = dmaApp();
  if (app === null) throw new Error("LinkedIn posts access is not set up on the server yet.");
  return app;
}

export function authorizationUrl(state: string, redirectUri: string): string {
  const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", requireApp().clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("scope", SCOPES.join(" "));
  return url.toString();
}

async function tokenRequest(body: Record<string, string>): Promise<PlatformCredential> {
  const app = requireApp();
  const response = await fetchWithRetry("https://www.linkedin.com/oauth/v2/accessToken", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...body, client_id: app.clientId, client_secret: app.clientSecret }),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || typeof data.access_token !== "string") {
    const detail = String(data.error_description ?? data.error ?? response.status);
    if (response.status === 401 || (response.status === 400 && data.error === "invalid_grant")) {
      throw new SocialError({ code: "reconnect_required", operation: "oauth.linkedinDma", message: `LinkedIn token expired: ${detail}` });
    }
    throw new SocialError({
      code: response.status === 429 ? "rate_limited" : "upstream_failure",
      operation: "oauth.linkedinDma",
      message: `LinkedIn did not issue a token: ${detail}`,
      upstreamStatus: response.status,
    });
  }
  const expiresIn = typeof data.expires_in === "number" ? data.expires_in : undefined;
  return {
    accessToken: data.access_token,
    ...(typeof data.refresh_token === "string" ? { refreshToken: data.refresh_token } : {}),
    ...(expiresIn !== undefined ? { expiresAt: Date.now() + expiresIn * 1000 } : {}),
    ...(typeof data.scope === "string" ? { scopes: data.scope.split(/[\s,]+/).filter(Boolean) } : { scopes: SCOPES }),
  };
}

export async function exchangeCode(callbackUrl: string, redirectUri: string): Promise<PlatformCredential> {
  const params = new URL(callbackUrl).searchParams;
  const error = params.get("error");
  if (error) throw new Error(params.get("error_description") ?? error);
  const code = params.get("code");
  if (!code) throw new Error("LinkedIn sent no authorization code.");
  return await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
}

export async function refreshDmaToken(credential: PlatformCredential): Promise<PlatformCredential | null> {
  if (credential.expiresAt === undefined || credential.expiresAt - Date.now() > 5 * 60_000) return null;
  if (!credential.refreshToken) return null;
  try {
    const next = await tokenRequest({ grant_type: "refresh_token", refresh_token: credential.refreshToken });
    return { ...next, refreshToken: next.refreshToken ?? credential.refreshToken };
  } catch (error) {
    const stillValid = credential.expiresAt - Date.now() > 60_000;
    const isAuthError = error instanceof SocialError && (error.code === "reconnect_required" || error.code === "unauthorized");
    if (stillValid && !isAuthError) return null;
    throw error;
  }
}

function parseDmaDate(raw: unknown): number | undefined {
  if (typeof raw === "number") return raw < 1e12 ? raw * 1000 : raw;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const richMatch = trimmed.match(/\bon\s+([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\s+at\s+(\d{1,2}):(\d{2})\s*(AM|PM)\b/i);
  if (richMatch) {
    const month = MONTHS[richMatch[1]!.toLowerCase()];
    if (month !== undefined) {
      let hour = Number(richMatch[4]) % 12;
      if (richMatch[6]!.toUpperCase() === "PM") hour += 12;
      return Date.UTC(Number(richMatch[3]), month, Number(richMatch[2]), hour, Number(richMatch[5]), 0);
    }
  }
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}${trimmed.length === 16 ? ":00" : ""}Z`
    : trimmed;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function stringField(row: JsonObject, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = row[key];
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
  }
  return undefined;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

function isImageUrl(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  return /\.(jpe?g|png|webp|gif)(\?|$)/i.test(url) || /media\.licdn\.com\/dms\/image/i.test(url);
}

function nextHrefFrom(data: JsonObject): string | null {
  const paging = (data["paging"] as JsonObject | undefined) ?? {};
  const links = Array.isArray(paging["links"]) ? (paging["links"] as JsonObject[]) : [];
  const nextLink = links.find((link) => link["rel"] === "next" && typeof link["href"] === "string");
  if (!nextLink) return null;
  const href = String(nextLink["href"]);
  return /^https?:\/\//i.test(href) ? href : new URL(href, "https://api.linkedin.com").toString();
}

async function fetchDma(
  url: string,
  accessToken: string,
  signal?: AbortSignal,
): Promise<{ status: number; data: JsonObject }> {
  const response = await fetchWithRetry(
    url,
    {
      headers: {
        authorization: `Bearer ${accessToken}`,
        "LinkedIn-Version": LINKEDIN_DMA_API_VERSION,
        "X-Restli-Protocol-Version": "2.0.0",
      },
    },
    { signal },
  );
  const data = (await response.json().catch(() => ({}))) as JsonObject;
  if (response.status === 401) {
    throw new SocialError({ code: "reconnect_required", operation: "linkedinDma", message: "LinkedIn posts access expired.", upstreamStatus: 401 });
  }
  if (response.status === 403) {
    throw new SocialError({ code: "missing_permission", operation: "linkedinDma", message: "LinkedIn denied snapshot access.", upstreamStatus: 403 });
  }
  if (response.status === 429) {
    throw new SocialError({ code: "rate_limited", operation: "linkedinDma", message: "LinkedIn rate limited snapshot read.", upstreamStatus: 429 });
  }
  return { status: response.status, data };
}

type ParsedPost = {
  id: string;
  publishedAt: number;
  kind: string;
  commentary: string;
  permalink?: string;
  thumbnailUrl?: string;
  /** Higher priority wins when two DMA sources report the same post. */
  priority: number;
};

/** Reads `MEMBER_SHARE_INFO` (text + link shares) when LinkedIn provides it for the member. */
async function readShareInfo(accessToken: string, signal?: AbortSignal): Promise<{ posts: ParsedPost[]; missing: boolean }> {
  const posts: ParsedPost[] = [];
  let nextUrl: string | null =
    "https://api.linkedin.com/rest/memberSnapshotData?q=criteria&domain=MEMBER_SHARE_INFO&start=0";
  let missing = false;

  for (let page = 0; page < 10 && nextUrl !== null; page++) {
    const { status, data } = await fetchDma(nextUrl, accessToken, signal);
    if (status === 404) {
      if (page === 0) missing = true;
      break;
    }
    if (status >= 400) {
      const msg = typeof data["message"] === "string" ? data["message"] : `HTTP ${status}`;
      if (page === 0 && /no snapshot|not ready|processing|no data/i.test(msg)) {
        missing = true;
        break;
      }
      throw new SocialError({ code: "upstream_failure", operation: "linkedinDma.shareInfo", message: msg, upstreamStatus: status });
    }
    const elements = Array.isArray(data["elements"]) ? (data["elements"] as JsonObject[]) : [];
    let added = 0;
    for (const element of elements) {
      const rows = Array.isArray(element["snapshotData"]) ? (element["snapshotData"] as JsonObject[]) : [];
      for (const row of rows) {
        const publishedAt = parseDmaDate(
          row["Date"] ?? row["Date/Time"] ?? row["CreatedDate"] ?? row["ShareDate"] ?? row["Timestamp"],
        );
        if (publishedAt === undefined) continue;
        const commentary = stringField(row, ["ShareCommentary", "Commentary", "ShareText", "Text"]) ?? "";
        const permalink = stringField(row, ["ShareLink", "ShareUrl", "ShareURL", "Url", "URL", "Link"]);
        const mediaUrl = stringField(row, ["MediaUrl", "MediaURL", "SharedUrl", "SharedURL"]);
        const thumbnailUrl = mediaUrl && isImageUrl(mediaUrl) ? mediaUrl : undefined;
        const decoded = permalink ? safeDecode(permalink) : undefined;
        const urnMatch = decoded?.match(/urn:li:(?:activity|ugcPost|share):\d+/);
        const id = urnMatch ? urnMatch[0] : `dma:share:${publishedAt}:${commentary.slice(0, 24)}`;
        added += 1;
        posts.push({
          id,
          publishedAt,
          kind: "post",
          commentary: commentary || (permalink ? "Shared post" : ""),
          ...(permalink ? { permalink } : {}),
          ...(thumbnailUrl ? { thumbnailUrl } : {}),
          priority: 3,
        });
      }
    }
    nextUrl = added > 0 ? nextHrefFrom(data) : null;
  }
  return { posts, missing };
}

/**
 * Reads `RICH_MEDIA`, which LinkedIn populates immediately with feed photo posts (including full
 * commentary and CDN thumbnail URLs) and feed video posts. Skips profile photo and bare non-feed uploads.
 */
async function readRichMedia(accessToken: string, signal?: AbortSignal): Promise<ParsedPost[]> {
  const posts: ParsedPost[] = [];
  let nextUrl: string | null =
    "https://api.linkedin.com/rest/memberSnapshotData?q=criteria&domain=RICH_MEDIA&start=0";

  for (let page = 0; page < 5 && nextUrl !== null; page++) {
    const { status, data } = await fetchDma(nextUrl, accessToken, signal);
    if (status === 404 || status >= 400) break;
    const elements = Array.isArray(data["elements"]) ? (data["elements"] as JsonObject[]) : [];
    let added = 0;
    for (const element of elements) {
      const rows = Array.isArray(element["snapshotData"]) ? (element["snapshotData"] as JsonObject[]) : [];
      for (const row of rows) {
        const dt = stringField(row, ["Date/Time", "Date"]);
        if (!dt) continue;
        const lower = dt.toLowerCase();
        // Skip profile avatars and non-feed photos unless they carry a real post caption.
        if (lower.includes("profile photo") || lower.includes("background photo") || lower.includes("cover photo")) continue;
        const isFeedPhoto = lower.includes("feed photo");
        const isVideo = lower.includes("video");
        const rawDesc = stringField(row, ["Media Description", "Description", "ShareCommentary"]);
        const desc = rawDesc && rawDesc !== "-" ? rawDesc : "";
        if (!isFeedPhoto && !isVideo && !desc) continue;
        const publishedAt = parseDmaDate(dt);
        if (publishedAt === undefined) continue;
        const mediaLink = stringField(row, ["Media Link", "MediaUrl", "MediaURL"]);
        const thumbnailUrl = mediaLink && isImageUrl(mediaLink) ? mediaLink : undefined;
        const kind = isVideo ? "video" : "photo";
        added += 1;
        posts.push({
          id: `dma:media:${publishedAt}:${kind}`,
          publishedAt,
          kind,
          commentary: desc || (isVideo ? "LinkedIn video" : "LinkedIn photo"),
          ...(thumbnailUrl ? { thumbnailUrl } : {}),
          priority: 1,
        });
      }
    }
    nextUrl = added > 0 ? nextHrefFrom(data) : null;
  }
  return posts;
}

/** Reads published LinkedIn Pulse `ARTICLES` from the DMA snapshot HTML payloads. */
async function readArticles(accessToken: string, signal?: AbortSignal): Promise<ParsedPost[]> {
  const posts: ParsedPost[] = [];
  let nextUrl: string | null =
    "https://api.linkedin.com/rest/memberSnapshotData?q=criteria&domain=ARTICLES&start=0";

  for (let page = 0; page < 10 && nextUrl !== null; page++) {
    const { status, data } = await fetchDma(nextUrl, accessToken, signal);
    if (status === 404 || status >= 400) break;
    const elements = Array.isArray(data["elements"]) ? (data["elements"] as JsonObject[]) : [];
    for (const element of elements) {
      const rows = Array.isArray(element["snapshotData"]) ? (element["snapshotData"] as JsonObject[]) : [];
      if (rows.length === 0) continue;
      const html = rows.map((row) => Object.values(row).join("")).join("\n");
      const linkMatch = html.match(/href="(https:\/\/www\.linkedin\.com\/pulse\/[^"]+)"/i);
      const permalink = linkMatch?.[1];
      const slug = permalink?.split("/pulse/")[1]?.replace(/\/$/, "");
      const pubMatch =
        html.match(/class="published"[^>]*>Published on\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/i) ??
        html.match(/class="created"[^>]*>Created on\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})/i);
      const publishedAt = pubMatch ? parseDmaDate(pubMatch[1]) : undefined;
      if (!publishedAt) continue;
      const titleMatch =
        html.match(/<title>([^<\n]+)/i) ?? html.match(/<h1>\s*<a[^>]*>([^<\n]+)/i);
      const title = titleMatch?.[1]
        ? decodeEntities(titleMatch[1])
        : slug
          ? slug.replace(/-[a-z0-9]{5}$/i, "").replace(/-/g, " ")
          : "LinkedIn article";
      posts.push({
        id: slug ? `dma:article:${slug}` : `dma:article:${publishedAt}`,
        publishedAt,
        kind: "article",
        commentary: title,
        ...(permalink ? { permalink } : {}),
        priority: 2,
      });
    }
    nextUrl = nextHrefFrom(data);
  }
  return posts;
}

/**
 * Reads `memberChangeLogs` for near-real-time posts created after DMA consent (rolling 28-day window),
 * covering text-only posts that don't appear in `RICH_MEDIA`.
 */
async function readChangeLogs(accessToken: string, signal?: AbortSignal): Promise<ParsedPost[]> {
  const posts: ParsedPost[] = [];
  let nextUrl: string | null =
    "https://api.linkedin.com/rest/memberChangeLogs?q=memberAndApplication&count=50";

  for (let page = 0; page < 3 && nextUrl !== null; page++) {
    const { status, data } = await fetchDma(nextUrl, accessToken, signal);
    if (status === 404 || status >= 400) break;
    const elements = Array.isArray(data["elements"]) ? (data["elements"] as JsonObject[]) : [];
    for (const item of elements) {
      const resource = typeof item["resourceName"] === "string" ? item["resourceName"] : "";
      const method = typeof item["method"] === "string" ? item["method"] : "";
      if (method !== "CREATE" && method !== "UPDATE") continue;
      if (!/^(ugcPosts|posts|shares)$/i.test(resource)) continue;
      const resourceId = typeof item["resourceId"] === "string" ? item["resourceId"] : undefined;
      if (!resourceId) continue;
      const entity = (item["entity"] as JsonObject | undefined) ?? {};
      const ugc = (entity["com.linkedin.ugc.UgcPost"] as JsonObject | undefined) ?? entity;
      const specific = (ugc["specificContent"] as JsonObject | undefined) ?? {};
      const shareContent = (specific["com.linkedin.ugc.ShareContent"] as JsonObject | undefined) ?? {};
      const shareCommentary = (shareContent["shareCommentary"] as JsonObject | undefined) ?? {};
      const text =
        (typeof ugc["commentary"] === "string" ? ugc["commentary"] : undefined) ??
        (typeof shareCommentary["text"] === "string" ? shareCommentary["text"] : undefined) ??
        "";
      const created = (ugc["created"] as JsonObject | undefined) ?? {};
      const publishedAt =
        parseDmaDate(created["time"] ?? ugc["publishedAt"] ?? ugc["createdAt"] ?? item["processedAt"] ?? item["capturedAt"]);
      if (publishedAt === undefined) continue;
      const decodedId = safeDecode(resourceId);
      const permalink = decodedId.startsWith("urn:li:")
        ? `https://www.linkedin.com/feed/update/${encodeURIComponent(decodedId)}/`
        : undefined;
      posts.push({
        id: decodedId,
        publishedAt,
        kind: "post",
        commentary: text.trim() || "LinkedIn post",
        ...(permalink ? { permalink } : {}),
        priority: 4,
      });
    }
    nextUrl = elements.length > 0 ? nextHrefFrom(data) : null;
  }
  return posts;
}

function normalizeCaption(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 48);
}

export type DmaPostsResult = {
  records: JsonObject[];
  metrics: Map<string, MetricValue[]>;
  /** True only when all snapshot sources came back empty right after initial OAuth consent. */
  pending: boolean;
};

/**
 * Reads personal LinkedIn posts from the EU DMA Member Data Portability API across
 * `MEMBER_SHARE_INFO`, `RICH_MEDIA`, `ARTICLES`, and `memberChangeLogs`, then merges and sorts newest-first.
 */
export async function dmaPosts(
  accessToken: string,
  limit: number,
  signal?: AbortSignal,
): Promise<DmaPostsResult> {
  const [shareResult, richMedia, articles, changeLogs] = await Promise.all([
    readShareInfo(accessToken, signal),
    readRichMedia(accessToken, signal),
    readArticles(accessToken, signal),
    readChangeLogs(accessToken, signal),
  ]);

  const combined = [...changeLogs, ...shareResult.posts, ...articles, ...richMedia].sort(
    (a, b) => b.priority - a.priority || b.publishedAt - a.publishedAt,
  );

  // Deduplicate across sources: keep higher-priority ID/permalink while inheriting thumbnailUrl from RICH_MEDIA.
  const merged: ParsedPost[] = [];
  const byId = new Set<string>();
  for (const item of combined) {
    if (byId.has(item.id)) continue;
    const cap = normalizeCaption(item.commentary);
    const duplicate = merged.find(
      (existing) =>
        Math.abs(existing.publishedAt - item.publishedAt) <= 10 * 60_000 &&
        ((cap.length >= 16 && normalizeCaption(existing.commentary) === cap) ||
          Math.abs(existing.publishedAt - item.publishedAt) <= 60_000),
    );
    if (duplicate) {
      if (!duplicate.thumbnailUrl && item.thumbnailUrl) duplicate.thumbnailUrl = item.thumbnailUrl;
      if ((!duplicate.commentary || duplicate.commentary === "LinkedIn video" || duplicate.commentary === "LinkedIn photo") && item.commentary) {
        duplicate.commentary = item.commentary;
      }
      continue;
    }
    byId.add(item.id);
    merged.push({ ...item });
  }

  merged.sort((a, b) => b.publishedAt - a.publishedAt);
  console.info(
    `linkedinDma sync shares=${shareResult.posts.length} richMedia=${richMedia.length} articles=${articles.length} changeLogs=${changeLogs.length} merged=${merged.length}`,
  );

  const top = merged.slice(0, limit).map(
    (item): JsonObject => ({
      id: item.id,
      kind: item.kind,
      commentary: item.commentary,
      publishedAt: item.publishedAt,
      ...(item.permalink ? { permalink: item.permalink } : {}),
      ...(item.thumbnailUrl ? { thumbnailUrl: item.thumbnailUrl } : {}),
    }),
  );
  const metrics = new Map<string, MetricValue[]>();
  for (const record of top) metrics.set(String(record["id"]), []);
  return { records: top, metrics, pending: merged.length === 0 && shareResult.missing };
}
