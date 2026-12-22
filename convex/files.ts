import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { askWorker, dropFile, mediaSecret } from "./lib/fileStore";
import { FILE_PREFIX, fileKey, sign } from "../shared/files";

const MINUTE = 60_000;
/** Waits between tries when Cloudflare doesn't answer. */
const RETRIES = [MINUTE, 10 * MINUTE, 60 * MINUTE, 12 * 60 * MINUTE];
/** How long a moved file's old copy stays, for a post or a screen that already has its old link. */
const OLD_COPY_MS = 60 * MINUTE;

/** Deletes a file from R2. A file that is already gone counts as deleted. */
export const remove = internalAction({
  args: { key: v.string(), attempt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const response = await askWorker(args.key, { method: "DELETE" }).catch(() => null);
    if (response?.ok) return null;
    const attempt = args.attempt ?? 0;
    const wait = RETRIES[attempt];
    if (wait === undefined) throw new Error(`Couldn't delete ${args.key} from R2.`);
    await ctx.scheduler.runAfter(wait, internal.files.remove, { key: args.key, attempt: attempt + 1 });
    return null;
  },
});

type Old = { storageId: Id<"_storage">; url: string; byteSize: number; mimeType: string; sha256: string };

/** Files still in Convex storage that something uses. */
export const inConvex = internalQuery({
  args: {},
  handler: async (ctx): Promise<Old[]> => {
    const ids = new Set<string>();
    for (const upload of await ctx.db.query("uploads").take(2000)) ids.add(upload.storageId);
    for (const release of await ctx.db.query("desktopReleases").take(100)) ids.add(release.storageId);
    for (const draft of await ctx.db.query("drafts").take(1000)) {
      for (const item of draft.media) ids.add(item.storageId);
      if (draft.cover) ids.add(draft.cover.storageId);
    }
    const found: Old[] = [];
    for (const id of ids) {
      if (fileKey(id) !== null) continue;
      const storageId = id as Id<"_storage">;
      const [file, url] = [await ctx.db.system.get("_storage", storageId), await ctx.storage.getUrl(storageId)];
      if (file !== null && url !== null) {
        found.push({ storageId, url, byteSize: file.size, mimeType: file.contentType ?? "application/octet-stream", sha256: file.sha256 });
      }
    }
    return found;
  },
});

/** Points everything that used a file at its new copy. The old copy goes an hour later. */
export const moved = internalMutation({
  args: { from: v.id("_storage"), to: v.string() },
  handler: async (ctx, { from, to }) => {
    for (const upload of await ctx.db.query("uploads").withIndex("by_storageId", (q) => q.eq("storageId", from)).take(5)) {
      await ctx.db.patch("uploads", upload._id, { storageId: to });
    }
    for (const release of await ctx.db.query("desktopReleases").take(100)) {
      if (release.storageId === from) await ctx.db.patch("desktopReleases", release._id, { storageId: to });
    }
    for (const draft of await ctx.db.query("drafts").take(1000)) {
      if (!draft.media.some((item) => item.storageId === from) && draft.cover?.storageId !== from) continue;
      await ctx.db.patch("drafts", draft._id, {
        media: draft.media.map((item) => (item.storageId === from ? { ...item, storageId: to } : item)),
        ...(draft.cover ? { cover: draft.cover.storageId === from ? { ...draft.cover, storageId: to } : draft.cover } : {}),
      });
    }
    await ctx.scheduler.runAfter(OLD_COPY_MS, internal.files.dropOldCopy, { storageId: from });
    return null;
  },
});

export const dropOldCopy = internalMutation({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, args) => {
    await dropFile(ctx, args.storageId);
    return null;
  },
});

/**
 * Moves files from Convex storage to R2, a few at a time. R2 checks every byte against Convex's checksum
 * before anything points at the copy. Run it again until `left` is 0; repeating it is safe.
 *   npx convex run files:moveToR2
 */
export const moveToR2 = internalAction({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ moved: number; bytes: number; left: number; failed: string[] }> => {
    const waiting: Old[] = await ctx.runQuery(internal.files.inConvex, {});
    const batch = waiting.slice(0, args.limit ?? 20);
    const failed: string[] = [];
    let bytes = 0;
    const next = batch.values();
    const work = async () => {
      for (const file of next) {
        // The same file always gets the same key, so a repeated move overwrites instead of leaving a second copy.
        const key = (await sign(mediaSecret(), "move", file.storageId)).slice(0, 48);
        const sha256 = [...atob(file.sha256)].map((char) => char.charCodeAt(0).toString(16).padStart(2, "0")).join("");
        const response = await askWorker("internal/copy", {
          method: "POST",
          body: { url: file.url, key, mimeType: file.mimeType, byteSize: file.byteSize, sha256 },
        }).catch(() => null);
        const stored = response?.ok ? ((await response.json()) as { byteSize: number }).byteSize : null;
        if (stored !== file.byteSize) {
          failed.push(`${file.storageId}: ${response === null ? "no answer" : `HTTP ${response.status}`}`);
          continue;
        }
        await ctx.runMutation(internal.files.moved, { from: file.storageId, to: `${FILE_PREFIX}${key}` });
        bytes += file.byteSize;
      }
    };
    await Promise.all([work(), work(), work()]);
    return { moved: batch.length - failed.length, bytes, left: waiting.length - batch.length + failed.length, failed };
  },
});
