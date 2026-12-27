import { CAN_POST, postingIssues } from "./drafts";
import type { Platform } from "./platforms";

/**
 * The marketing agent: it reads a product's page, finds posts doing well in that niche, and makes
 * posts for it. What it makes is an ordinary draft, so nothing goes out until the owner approves it.
 */

export const AGENT_KINDS = ["video", "images", "text"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];

export const KIND_LABEL: Record<AgentKind, string> = { video: "Video", images: "Image set", text: "Written post" };

/** Where each kind of post can go. One idea reaches all six networks through its three kinds. */
export const KIND_PLATFORMS: Record<AgentKind, readonly Platform[]> = {
  video: ["tiktok", "instagram", "youtube"],
  images: ["instagram", "facebook", "linkedin"],
  text: ["x", "linkedin", "facebook"],
};

export const FORMATS = ["pov", "fingers", "question", "opinion", "relatable", "steps"] as const;
export type Format = (typeof FORMATS)[number];

export const FORMAT_LABEL: Record<Format, string> = {
  pov: "POV",
  fingers: "Put a finger down",
  question: "Question",
  opinion: "Strong opinion",
  relatable: "Relatable moment",
  steps: "Step by step",
};

/** What the writer is told about each format. */
export const FORMAT_BRIEF: Record<Format, string> = {
  pov: "Put the reader inside one specific moment, written as 'POV: ...'. The product appears as what changes the moment.",
  fingers: "A counting game. Each slide or line starts from a habit people recognise in themselves, and the last one turns to the product.",
  question: "Open with one question the audience answers in their head. Answer it honestly, then show the product.",
  opinion: "Disagree with one piece of common advice, give the reason, then show how the product does it differently.",
  relatable: "Name one small feeling the audience knows well, without exaggerating. The product comes in only at the end.",
  steps: "Useful steps someone could follow today. The product is one of the steps, never all of them.",
};

/**
 * Where trends come from. X and Facebook have no source, so their posts adapt ideas from these. YouTube is no longer
 * searched (see agentWeb) and stays only for trends saved before 27 December 2026.
 */
export const TREND_PLATFORMS = ["tiktok", "instagram", "youtube", "linkedin"] as const satisfies readonly Platform[];
export type TrendPlatform = (typeof TREND_PLATFORMS)[number];

export const MAX_PRODUCTS = 5;
export const MAX_SLIDES = 4;
export const MAX_NOTE = 500;

/** Slides are 4:5, the tallest shape an Instagram image can have. A video's opening frame is 9:16. */
export const SLIDE_SIZE = { width: 1080, height: 1350 } as const;

/** What reading one page and searching LinkedIn once cost, which their answers don't say. Rounded up. */
export const PAGE_USD = 0.003;
export const POST_SEARCH_USD = 0.007;
/** What each step is assumed to cost before it runs, in US dollars. The real cost replaces it afterwards. */
export const ESTIMATED_USD = { research: 0.05, trends: 0.08, text: 0.03, images: 0.25, video: 0.4 } as const;
export const DEFAULT_DAILY_USD = 3;

/**
 * YouTube and Google pages, Google Play included. YouTube's API rules forbid us to scrape any of them, directly or
 * through a service (Developer Policies, III.E.6).
 */
export const isGooglePage = (url: string) =>
  /(^|\.)(youtube(-nocookie|kids)?\.com|youtu\.be|google(\.[a-z]{2,3}){1,2}|goo\.gl|g\.co)$/.test(new URL(url).hostname.toLowerCase());
export const GOOGLE_PAGE_ERROR = "Ideas can't read Google Play, YouTube or other Google pages. Enter your website or App Store link.";

/** A public web page address, tidied, or null when it isn't one. */
export function productUrl(input: string): string | null {
  const text = input.trim();
  if (!text || text.length > 2000 || /\s/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  // An address needs a name with a dot. Bare IP addresses and local names are never a product's page.
  if (!/^([a-z\d-]+\.)+[a-z][a-z\d-]*$/.test(host) || /\.(local|internal|localhost|test)$/.test(host)) return null;
  url.protocol = "https:";
  url.hash = "";
  return url.toString();
}

type Account = { _id: string; platform: Platform; source: "demo" | "direct"; status: string; scopes?: readonly string[] };

/** The connected accounts a post of this kind can go to right now. */
export function accountsFor<T extends Account>(kind: AgentKind, accounts: readonly T[]): T[] {
  const media = kind === "video" ? [{ kind: "video" as const }] : kind === "images" ? [{ kind: "image" as const }] : [];
  return accounts.filter(
    (account) => CAN_POST.includes(account.platform) && KIND_PLATFORMS[kind].includes(account.platform) && postingIssues(account, "ready", media).length === 0,
  );
}

/** Work that hasn't ended after this long was cut off part way. */
export const STALLED_MS = 15 * 60_000;
export const STALLED = "Stopped before finishing. Try again.";

type Overview = {
  products: { status: "reading" | "ready" | "failed"; error: string | null; readingSince: number; searchingSince: number | null }[];
  posts: { state: "making" | "ready" | "failed"; error: string | null; updatedAt: number }[];
};

/**
 * Marks work that was cut off as failed. The server sends when each job started and the caller brings the
 * clock, so the query itself never depends on the time and stays cached.
 */
export function settleOverview<T extends Overview>(
  view: T,
  now: number,
): Omit<T, "products" | "posts"> & { products: (T["products"][number] & { searching: boolean })[]; posts: T["posts"] } {
  const late = (since: number) => now - since > STALLED_MS;
  return {
    ...view,
    products: view.products.map((product) => ({
      ...product,
      ...(product.status === "reading" && late(product.readingSince) ? { status: "failed" as const, error: STALLED } : {}),
      searching: product.searchingSince !== null && !late(product.searchingSince),
    })) as (T["products"][number] & { searching: boolean })[],
    posts: view.posts.map((post) => (post.state === "making" && late(post.updatedAt) ? { ...post, state: "failed" as const, error: STALLED } : post)) as T["posts"],
  };
}

/** "1.4M", "24K", "900". */
export function shortCount(value: number): string {
  if (value >= 999_500) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1000) return `${Math.round(value / 1000)}K`;
  return String(Math.round(value));
}
