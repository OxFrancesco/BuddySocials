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

/** How long after publishing a counter can show up late and still be new growth. */
const LATE_COUNTER_MS = 3 * 86_400_000;

/**
 * What a post gained between two reads. A drop counts as no growth. A counter an older post has
 * never had before (saves, once TikTok insights are linked) is a lifetime total to start from, not
 * something it gained today.
 */
export function dayGrowth(before: PostCounters, after: PostCounters, ageMs: number): DayCounters {
  const gained = (was: number | undefined, now: number | undefined) =>
    was === undefined && ageMs > LATE_COUNTER_MS ? 0 : Math.max(0, (now ?? 0) - (was ?? 0));
  return {
    views: gained(postViews(before), postViews(after)),
    likes: gained(before.likes, after.likes),
    comments: gained(before.comments, after.comments),
    shares: gained(before.shares, after.shares),
    saves: gained(before.saves, after.saves),
    followers: 0,
  };
}
