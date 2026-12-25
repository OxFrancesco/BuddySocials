import { Effect, Schedule, Schema } from "effect";
import { productUrl, type TrendPlatform } from "../../shared/agent";
import { agentKey } from "./agentKeys";

/** Reading product pages and finding public posts, through Context.dev and Exa. */

/** `message` is worded for the person using the app. */
export class AgentError extends Schema.TaggedError<AgentError>()("AgentError", {
  message: Schema.String,
  retryable: Schema.Boolean,
}) {}

const fail = (message: string, retryable = false) => new AgentError({ message, retryable });
const UNAVAILABLE = "Ideas are temporarily unavailable. Try again later.";
const BUSY = "Couldn't finish that right now. Try again in a few minutes.";

/** `service` is only for our own logs. */
type JsonRequest = { url: string; service: string; headers: Record<string, string>; body: unknown; timeoutMs: number; retry: boolean };

/** Posts JSON and returns the decoded answer. Only requests that are safe to repeat set `retry`. */
export const postJson = <S extends Schema.Constraint>(schema: S, request: JsonRequest) => {
  const once = Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(request.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...request.headers },
        body: JSON.stringify(request.body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(request.timeoutMs)]),
      });
      const text = await response.text();
      if (response.ok) return JSON.parse(text) as unknown;
      console.error(request.service, response.status, text.slice(0, 500));
      if ([401, 402, 403].includes(response.status)) throw fail(UNAVAILABLE);
      throw fail(BUSY, response.status === 429 || response.status >= 500);
    },
    // A request that timed out may still have run and been charged for, so it isn't sent again.
    catch: (error) => (error instanceof AgentError ? error : fail(BUSY, !(error instanceof Error && /^(Timeout|Abort)Error$/.test(error.name)))),
  });
  const sent = request.retry
    ? once.pipe(Effect.retry({ times: 2, while: (error) => error.retryable, schedule: Schedule.exponential("1 second").pipe(Schedule.jittered) }))
    : once;
  return sent.pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(schema)(value).pipe(
        Effect.mapError((error) => {
          console.error(request.service, "unexpected answer", String(error).slice(0, 500));
          return fail("Got an unexpected response. Try again.");
        }),
      ),
    ),
  );
};

const scrape = <S extends Schema.Constraint>(schema: S, body: Record<string, unknown>) =>
  Effect.suspend(() => {
    const key = agentKey("CONTEXT_DEV_API_KEY");
    if (key === null) return Effect.fail(fail("Ideas aren't available yet."));
    return postJson(schema, {
      url: "https://api.context.dev/v1/web/scrape",
      service: "Page reading",
      headers: { authorization: `Bearer ${key}` },
      body,
      timeoutMs: 60_000,
      retry: true,
    });
  });

const Text = Schema.NullOr(Schema.String);
const Count = Schema.NullOr(Schema.Number);

// ------------------------------------------------------------------ product pages

const Page = Schema.Struct({
  markdown: Schema.Struct({ data: Text }),
  images: Schema.Struct({ data: Schema.NullOr(Schema.Array(Schema.Struct({ url: Schema.String }))) }),
  metadata: Schema.NullOr(Schema.Struct({ title: Schema.optionalKey(Text), description: Schema.optionalKey(Text), image: Schema.optionalKey(Text) })),
});

const AppStorePage = Schema.Struct({
  parsed: Schema.Struct({
    data: Schema.NullOr(
      Schema.Struct({ name: Text, description: Text, screenshot_urls: Schema.Array(Schema.String), rating: Count, price: Schema.Unknown }),
    ),
  }),
});

export type ProductPage = { text: string; images: string[] };

const MAX_PAGE_TEXT = 24_000;
/** Image models take JPEG, PNG and WebP. Logos, badges and icons say nothing about the product. */
const usableImage = (url: string) =>
  /^https:\/\//.test(url) && productUrl(url) !== null && !/\.(svg|gif|ico)(\?|$)/i.test(url) && !/logo|badge|icon|avatar|favicon|sprite/i.test(url);

/** Apple's links end in the size to send, so a larger one is asked for by name. */
const largeAppleImage = (url: string) => url.replace(/\/\d+x\d+bb\.(jpg|png|webp)$/, "/1290x2796bb.jpg");

export const readProductPage = Effect.fn("Agent.readProductPage")(function* (url: string) {
  if (/^https:\/\/apps\.apple\.com\//.test(url)) {
    const { parsed } = yield* scrape(AppStorePage, { url, formats: { parse: true }, parseParams: { type: "prebuilt", parser: "app-store" } });
    if (parsed.data === null) return yield* fail("Couldn't read that App Store page. Check the link.");
    const { name, description, screenshot_urls } = parsed.data;
    return { text: `${name ?? ""}\n\n${description ?? ""}`.slice(0, MAX_PAGE_TEXT), images: screenshot_urls.filter(usableImage).map(largeAppleImage).slice(0, 8) } satisfies ProductPage;
  }
  const page = yield* scrape(Page, { url, formats: { markdown: true, images: true } });
  const text = [page.metadata?.title, page.metadata?.description, page.markdown.data].filter(Boolean).join("\n\n").slice(0, MAX_PAGE_TEXT);
  if (text.trim().length < 80) return yield* fail("That page has too little text. Try another page.");
  const images = [page.metadata?.image, ...(page.images.data ?? []).map((image) => image.url)].filter((image): image is string => typeof image === "string" && usableImage(image));
  return { text, images: [...new Set(images)].slice(0, 8) } satisfies ProductPage;
});

// ------------------------------------------------------------------ trends

export type FoundPost = {
  platform: TrendPlatform;
  url: string;
  author?: string;
  text: string;
  views?: number;
  likes?: number;
  postedAt?: number;
};

const TikTokFeed = Schema.Struct({
  parsed: Schema.Struct({
    data: Schema.NullOr(
      Schema.Struct({
        videos: Schema.Array(
          Schema.Struct({
            url: Schema.String,
            caption: Text,
            posted_at: Text,
            view_count: Count,
            like_count: Count,
            author: Schema.Struct({ username: Schema.String }),
            is_ad: Schema.Boolean,
          }),
        ),
      }),
    ),
  }),
});

const InstagramFeed = Schema.Struct({
  parsed: Schema.Struct({
    data: Schema.NullOr(
      Schema.Struct({
        posts: Schema.Array(
          Schema.Struct({
            url: Schema.String,
            caption: Text,
            posted_at: Text,
            view_count: Count,
            like_count: Count,
            owner: Schema.NullOr(Schema.Struct({ username: Text })),
          }),
        ),
      }),
    ),
  }),
});

const SearchPage = Schema.Struct({ markdown: Schema.Struct({ data: Text }) });

const ExaResults = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      url: Schema.String,
      text: Schema.optionalKey(Text),
      author: Schema.optionalKey(Text),
      publishedDate: Schema.optionalKey(Text),
    }),
  ),
});

const HOSTS: Record<TrendPlatform, RegExp> = {
  tiktok: /(^|\.)tiktok\.com$/,
  instagram: /(^|\.)instagram\.com$/,
  youtube: /(^|\.)youtube\.com$/,
  linkedin: /(^|\.)linkedin\.com$/,
};

/** People open these links, so each has to be a secure one on the network it claims to be from. */
function onNetwork(post: FoundPost): boolean {
  try {
    const { protocol, hostname } = new URL(post.url);
    return protocol === "https:" && HOSTS[post.platform].test(hostname);
  } catch {
    return false;
  }
}

const caption = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 400);

/** Leaves out what a source didn't say, because Convex has no undefined and a guess would be shown as fact. */
function found(platform: TrendPlatform, url: string, text: string, rest: { author?: string | null; views?: number | null; likes?: number | null; at?: string | null }): FoundPost {
  const postedAt = rest.at ? Date.parse(rest.at) : NaN;
  return {
    platform,
    url,
    text: caption(text),
    ...(rest.author ? { author: rest.author } : {}),
    ...(typeof rest.views === "number" ? { views: rest.views } : {}),
    ...(typeof rest.likes === "number" ? { likes: rest.likes } : {}),
    ...(Number.isFinite(postedAt) ? { postedAt } : {}),
  };
}

const tiktok = Effect.fn("Agent.tiktok")(function* (search: string) {
  const tag = search.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const { parsed } = yield* scrape(TikTokFeed, {
    url: `https://www.tiktok.com/tag/${encodeURIComponent(tag)}`,
    formats: { parse: true },
    parseParams: { type: "prebuilt", parser: "tiktok-feed" },
  });
  return (parsed.data?.videos ?? [])
    .filter((video) => !video.is_ad && video.caption)
    .map((video) => found("tiktok", video.url, video.caption ?? "", { author: video.author.username, views: video.view_count, likes: video.like_count, at: video.posted_at }));
});

const instagram = Effect.fn("Agent.instagram")(function* (search: string) {
  const slug = search.toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, "-");
  const { parsed } = yield* scrape(InstagramFeed, {
    url: `https://www.instagram.com/popular/${encodeURIComponent(slug)}/`,
    formats: { parse: true },
    parseParams: { type: "prebuilt", parser: "instagram-feed" },
  });
  return (parsed.data?.posts ?? [])
    .filter((post) => post.caption)
    .map((post) => found("instagram", post.url, post.caption ?? "", { author: post.owner?.username ?? null, views: post.view_count, likes: post.like_count, at: post.posted_at }));
});

/** "254K", "1.2M" or "184,192" as a number. */
export function readCount(text: string): number | null {
  const match = /^([\d.,]+)\s*([KMB])?$/i.exec(text.trim());
  if (!match) return null;
  const unit = { k: 1e3, m: 1e6, b: 1e9 }[match[2]?.toLowerCase() ?? ""];
  const value = Number(unit ? match[1]!.replace(",", ".") : match[1]!.replace(/[.,]/g, ""));
  return Number.isFinite(value) ? Math.round(value * (unit ?? 1)) : null;
}

/** Pulls each video's link, title, views and channel out of YouTube's search page. */
export function readYouTubeSearch(markdown: string): FoundPost[] {
  return markdown.split(/\n(?=### \[)/).flatMap((block) => {
    const link = /^### \[(.+?)\]\(https:\/\/www\.youtube\.com\/(?:watch\?v=|shorts\/)([\w-]{11})/.exec(block);
    if (!link) return [];
    const views = /\n([\d.,]+[KMB]?)(?: views)?\s+(?:\d+\s?\w+ ago|Streamed)/i.exec(block);
    const channel = /\]\(https:\/\/www\.youtube\.com\/@([\w.-]+)\)/.exec(block);
    return [found("youtube", `https://www.youtube.com/watch?v=${link[2]}`, link[1]!, { author: channel?.[1] ?? null, views: views ? readCount(views[1]!) : null })];
  });
}

/** YouTube's own filter for this month's videos, most viewed first. */
const YOUTUBE_THIS_MONTH_BY_VIEWS = "CAMSBAgEEAE%3D";

const youtube = Effect.fn("Agent.youtube")(function* (search: string) {
  const page = yield* scrape(SearchPage, {
    url: `https://www.youtube.com/results?search_query=${encodeURIComponent(search)}&sp=${YOUTUBE_THIS_MONTH_BY_VIEWS}`,
    formats: { markdown: true },
  });
  return readYouTubeSearch(page.markdown.data ?? "");
});

const linkedin = Effect.fn("Agent.linkedin")(function* (search: string, now: number, key: string) {
  const { results } = yield* postJson(ExaResults, {
    url: "https://api.exa.ai/search",
    service: "Post search",
    headers: { "x-api-key": key },
    body: {
      query: `LinkedIn post about ${search}`,
      numResults: 10,
      includeDomains: ["linkedin.com"],
      startPublishedDate: new Date(now - 45 * 86_400_000).toISOString(),
      contents: { text: { maxCharacters: 700 } },
    },
    timeoutMs: 30_000,
    retry: true,
  });
  return results
    .filter((post) => /linkedin\.com\/posts\//.test(post.url) && post.text)
    // Exa puts the author and date above a rule, and the post below it.
    .map((post) => found("linkedin", post.url, (post.text ?? "").split("\n---\n").pop() ?? "", { author: post.author ?? null, at: post.publishedDate ?? null }));
});

const PER_SOURCE = 12;
/** Older posts with a known date are left out: a hit from last year isn't a trend. */
const RECENT_MS = 180 * 86_400_000;

/**
 * Posts from every source for each search, best viewed first. One source being down doesn't stop the others;
 * all of them being down does.
 */
export const findPosts = Effect.fn("Agent.findPosts")(function* (searches: readonly string[], now: number) {
  const exa = agentKey("EXA_API_KEY");
  const jobs = searches.flatMap((search) => [tiktok(search), instagram(search), youtube(search), ...(exa === null ? [] : [linkedin(search, now, exa)])]);
  const [lists, failures] = yield* Effect.partition(jobs, (job) => job, { concurrency: 4 });
  if (lists.length === 0) return yield* failures[0] ?? fail("No posts found. Try again later.");
  const recent = lists.flat().filter(onNetwork).filter((post) => post.postedAt === undefined || now - post.postedAt < RECENT_MS);
  if (recent.length === 0) return yield* fail("No recent posts found for this topic. Try again later.");
  const byUrl = new Map(recent.map((post) => [post.url, post]));
  const counts = new Map<string, number>();
  return [...byUrl.values()]
    .sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
    .filter((post) => {
      const count = (counts.get(post.platform) ?? 0) + 1;
      counts.set(post.platform, count);
      return count <= PER_SOURCE;
    });
});
