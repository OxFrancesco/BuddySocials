import { postViews, type DayCounters, type PostCounters } from "../../shared/metrics";

type Reading = { counters: PostCounters; native: Record<string, number> };

/**
 * Combines a new platform read with the stored one.
 *
 * Lifetime views never go back to zero, but TikTok sometimes lists a page of videos with every
 * counter at 0 and corrects itself on the next read. Storing that zero would make the next read
 * count the whole lifetime total as today's growth, so such a read is ignored.
 */
export function mergeReading(stored: Reading, incoming: Reading): Reading {
  if ((postViews(stored.counters) ?? 0) > 0 && postViews(incoming.counters) === 0) {
    return { counters: stored.counters, native: stored.native };
  }
  // A platform sometimes leaves a counter out of one read; the stored value stays for the same reason.
  return {
    counters: { ...stored.counters, ...incoming.counters },
    native: { ...stored.native, ...incoming.native },
  };
}

export function asDayCounters(counters: PostCounters): DayCounters {
  return {
    views: postViews(counters) ?? 0,
    likes: counters.likes ?? 0,
    comments: counters.comments ?? 0,
    shares: counters.shares ?? 0,
    saves: counters.saves ?? 0,
    followers: 0,
  };
}

/** What a post gained between two reads. A drop counts as no growth. */
export function dayGrowth(before: PostCounters, after: PostCounters): DayCounters {
  const a = asDayCounters(after);
  const b = asDayCounters(before);
  return {
    views: Math.max(0, a.views - b.views),
    likes: Math.max(0, a.likes - b.likes),
    comments: Math.max(0, a.comments - b.comments),
    shares: Math.max(0, a.shares - b.shares),
    saves: Math.max(0, a.saves - b.saves),
    followers: 0,
  };
}
