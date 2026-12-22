import { expect, test } from "bun:test";
import { EMPTY_DAY, type PostCounters } from "../../shared/metrics";
import { dayGrowth, mergeReading } from "./postCounters";

const DAY = 86_400_000;
const OLD = 30 * DAY;
const reading = (counters: PostCounters, native: Record<string, number> = {}) => ({ counters, native });

/** Feeds reads through in order, the way successive syncs do, and adds up the growth. */
function viewsGained(first: PostCounters, ...reads: PostCounters[]) {
  let stored = reading(first);
  let views = 0;
  for (const read of reads) {
    const next = mergeReading(stored, reading(read));
    views += dayGrowth(stored.counters, next.counters, OLD).views;
    stored = next;
  }
  return views;
}

test("a read of all zeros does not turn the recovery into growth", () => {
  const real = { views: 770, likes: 4, comments: 1, shares: 2 };
  const zeros = { views: 0, likes: 0, shares: 0 };
  expect(viewsGained(real, zeros, real)).toBe(0);
  expect(viewsGained(real, zeros, zeros, { ...real, views: 775 })).toBe(5);
});

test("a zero read keeps every stored counter, including the provider's own", () => {
  const stored = reading({ views: 566, likes: 10, shares: 1 }, { view_count: 566, like_count: 10 });
  expect(mergeReading(stored, reading({ views: 0, likes: 0, shares: 0 }, { view_count: 0, like_count: 0 }))).toEqual(stored);
});

test("impressions are protected the same way as views", () => {
  expect(viewsGained({ impressions: 900 }, { impressions: 0 }, { impressions: 910 })).toBe(10);
});

test("a missing counter keeps its stored value", () => {
  expect(viewsGained({ views: 300, likes: 9 }, { likes: 9 }, { views: 301, likes: 9 })).toBe(1);
});

test("a new post at zero views still grows normally", () => {
  expect(viewsGained({ views: 0 }, { views: 0 }, { views: 12 })).toBe(12);
});

test("likes can drop, and a drop is no growth", () => {
  const next = mergeReading(reading({ views: 100, likes: 5 }), reading({ views: 100, likes: 4 }));
  expect(next.counters.likes).toBe(4);
  expect(dayGrowth({ views: 100, likes: 5 }, next.counters, OLD)).toEqual(EMPTY_DAY);
});

test("a counter that first appears on an old post is a starting point, not growth", () => {
  const before = { views: 700, likes: 9 };
  const after = { views: 702, likes: 9, saves: 40 };
  expect(dayGrowth(before, after, OLD)).toEqual({ ...EMPTY_DAY, views: 2 });
  // TikTok works out saves a day or two after publishing, so on a new post they are growth.
  expect(dayGrowth(before, after, DAY)).toEqual({ ...EMPTY_DAY, views: 2, saves: 40 });
});
