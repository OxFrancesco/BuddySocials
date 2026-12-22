import type { PostCounters } from "../../shared/metrics";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How often a post's growth curve gets a point: posts that still move (every second hourly sync), then the rest. */
const SNAPSHOT_GAP_RECENT = 110 * 60_000;
const SNAPSHOT_GAP_OLD = DAY;
const RECENT = 14 * DAY;
/** Signed cover links last about a day on TikTok and four on Instagram, so half a day keeps both alive. */
export const THUMB_REFRESH_GAP = 12 * HOUR;
/** Posts a platform stopped listing are never sent again, so their entries go. */
const FORGET_AFTER = 7 * DAY;

export type DigestInput = {
  platformPostId: string;
  kind: string;
  title?: string;
  text?: string;
  permalink?: string;
  thumbnailUrl?: string;
  publishedAt: number;
  counters: PostCounters;
  native: Record<string, number>;
};

/** What a sync last stored for one post: enough to tell that nothing moved without reading the post. */
export type DigestEntry = { id: string; hash: number; at: number };

export function snapshotGap(publishedAt: number, now: number): number {
  return now - publishedAt < RECENT ? SNAPSHOT_GAP_RECENT : SNAPSHOT_GAP_OLD;
}

/** 53-bit string hash (cyrb53). Not for security: it only spots changes. */
function hash53(text: string): number {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

/** Everything about a post except its cover link, which platforms sign afresh on every request. */
export function postHash(post: DigestInput): number {
  const sorted = (record: Record<string, unknown>) =>
    Object.entries(record)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
  return hash53(
    JSON.stringify([post.kind, post.title, post.text, post.permalink, post.publishedAt, sorted(post.counters), sorted(post.native)]),
  );
}

/**
 * True when a post has to be stored: it is new, something moved, its curve is due a point, or its
 * cover link is getting old. The time limits also repair a digest that ever disagrees with the post.
 */
export function needsStoring(post: DigestInput, entry: DigestEntry | undefined, now: number): boolean {
  if (entry === undefined || entry.hash !== postHash(post)) return true;
  return now - entry.at >= Math.min(snapshotGap(post.publishedAt, now), THUMB_REFRESH_GAP);
}

/** The digest after storing `posts` at `now`. */
export function updateDigest(entries: readonly DigestEntry[], posts: readonly DigestInput[], now: number): DigestEntry[] {
  const stored = new Map(posts.map((post) => [post.platformPostId, { id: post.platformPostId, hash: postHash(post), at: now }]));
  return [...entries.filter((entry) => !stored.has(entry.id) && now - entry.at < FORGET_AFTER), ...stored.values()];
}
