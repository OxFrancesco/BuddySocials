import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { addDays } from "../../shared/format";

// YouTube Analytics groups views by Pacific day, including across daylight saving changes.
const pacific = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Estimate only the gap after the latest channel report. The next report supersedes these values. */
export async function pendingYouTubeViews(
  ctx: QueryCtx,
  accounts: Doc<"accounts">[],
  rows: Doc<"dailyStats">[],
  days: string[],
) {
  const views = new Map<string, number>();
  const pending = new Map<Id<"accounts">, string[]>();
  for (const account of accounts) {
    if (account.platform !== "youtube" || account.source !== "direct") continue;
    const history = rows.filter((row) => row.accountId === account._id);
    const reportedThrough = history.findLast((row) => row.fromReport)?.day ?? "";
    const missing = days.slice(-7).filter(
      (day) => day > reportedThrough && !history.some((row) => row.day === day && row.views > 0),
    );
    if (missing.length === 0) continue;
    pending.set(account._id, missing);
    for (const day of missing) views.set(day, 0);
  }
  if (pending.size === 0) return views;

  // Only videos stored since the gap began can have gained views in it. Read an extra day for the opening counter.
  const changed = await Promise.all(
    [...pending].map(([accountId, missing]) =>
      ctx.db
        .query("posts")
        .withIndex("by_account_and_lastSyncedAt", (q) => q.eq("accountId", accountId).gte("lastSyncedAt", Date.parse(missing[0]!)))
        .order("desc")
        .take(100),
    ),
  );
  const posts = changed.flat();
  await Promise.all(
    posts.map(async (post) => {
      const missing = pending.get(post.accountId);
      const start = missing?.[0];
      if (!missing || !start || !post.counters.views) return;
      const snapshots = await ctx.db
        .query("postSnapshots")
        .withIndex("by_post_and_takenAt", (q) => q.eq("postId", post._id).gte("takenAt", Date.parse(addDays(start, -1))))
        .order("desc")
        .take(9 * 12); // At most one snapshot every two hours, plus room for the UTC offset.
      const points = snapshots.reverse().map(({ takenAt, views }) => ({ takenAt, views }));
      if (post.lastSyncedAt > (points.at(-1)?.takenAt ?? 0)) {
        points.push({ takenAt: post.lastSyncedAt, views: post.counters.views });
      }

      // An older video's first observation is a baseline, never a day's worth of views.
      let previous = pacific.format(post.publishedAt) >= start ? 0 : undefined;
      for (const point of points) {
        if (point.views === undefined) continue;
        if (previous !== undefined && point.views > previous) {
          const day = pacific.format(point.takenAt);
          if (missing.includes(day)) views.set(day, (views.get(day) ?? 0) + point.views - previous);
        }
        previous = Math.max(previous ?? 0, point.views);
      }
    }),
  );
  return views;
}
