import { expect, test } from "bun:test";
import { needsStoring, postHash, updateDigest, type DigestInput } from "./postDigest";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = 100 * DAY;
const old: DigestInput = {
  platformPostId: "_a", kind: "video", title: "Hi", thumbnailUrl: "https://cdn/x?sig=1", publishedAt: now - 60 * DAY,
  counters: { views: 10, likes: 2 }, native: { play_count: 10, digg_count: 2 },
};
const entry = (post: DigestInput, age: number) => updateDigest([], [post], now - age)[0]!;

test("a fresh cover link or a different key order is not a change, a moved counter is", () => {
  expect(postHash({ ...old, thumbnailUrl: "https://cdn/x?sig=2", native: { digg_count: 2, play_count: 10 } })).toBe(postHash(old));
  expect(postHash({ ...old, counters: { views: 11, likes: 2 } })).not.toBe(postHash(old));
  expect(postHash({ ...old, title: undefined })).not.toBe(postHash(old));
});

test("an unchanged old post waits half a day, a recent one waits for its next curve point", () => {
  expect(needsStoring(old, undefined, now)).toBe(true);
  expect(needsStoring(old, entry(old, 11 * HOUR), now)).toBe(false);
  expect(needsStoring(old, entry(old, 12 * HOUR), now)).toBe(true);
  const recent = { ...old, publishedAt: now - 2 * DAY };
  expect(needsStoring(recent, entry(recent, HOUR), now)).toBe(false);
  expect(needsStoring(recent, entry(recent, 2 * HOUR), now)).toBe(true);
});

test("the digest replaces stored posts, keeps the others and forgets the ones no longer listed", () => {
  const gone = { ...old, platformPostId: "gone" };
  const kept = { ...old, platformPostId: "kept" };
  const entries = updateDigest([entry(gone, 8 * DAY), entry(kept, DAY), entry(old, DAY)], [{ ...old, counters: { views: 20 } }], now);
  expect(entries.map(({ id, at }) => [id, now - at])).toEqual([["kept", DAY], ["_a", 0]]);
});
