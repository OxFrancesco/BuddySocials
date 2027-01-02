import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { optionalOwner, requireOwner } from "./lib/owner";
import { enforceRateLimit } from "./lib/rateLimits";
import { dropFile, fileUrl, mediaBase, mediaSecret } from "./lib/fileStore";
import { CLEANUP_DAYS, DEFAULT_CLEANUP_DAYS, MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, mediaKindOf } from "../shared/drafts";
import { FILE_PREFIX, readReceipt, uploadUrl, type StoredFile } from "../shared/files";

/**
 * Every file uploaded for a draft has a row here. A file is "unused" while no draft
 * holds it: picked and never saved, replaced by an edited copy, or removed from a
 * draft. Unused files are deleted after the owner's chosen number of days, or only
 * when they ask.
 */

const DAY_MS = 86_400_000;
const BATCH = 100;
/** An upload link lasts an hour. A file nobody claimed by then was abandoned, and goes after a day. */
const CLAIM_WINDOW_MS = DAY_MS;

/** Days an unused file is kept, or null when the owner cleans up by hand. */
export async function cleanupDays(ctx: QueryCtx, owner: string): Promise<number | null> {
  const settings = await ctx.db
    .query("settings")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .unique();
  return settings === null ? DEFAULT_CLEANUP_DAYS : settings.cleanupAfterDays;
}

function unusedFields(now: number, days: number | null) {
  return { draftId: undefined, unusedSince: now, expiresAt: days === null ? undefined : now + days * DAY_MS };
}

export async function uploadFor(ctx: QueryCtx, storageId: string): Promise<Doc<"uploads"> | null> {
  return await ctx.db
    .query("uploads")
    .withIndex("by_storageId", (q) => q.eq("storageId", storageId))
    .unique();
}

/** Marks a file as held by a draft, so cleanup leaves it alone. */
export async function hold(ctx: MutationCtx, upload: Doc<"uploads">, draftId: Id<"drafts">) {
  await ctx.db.patch("uploads", upload._id, { draftId, unusedSince: undefined, expiresAt: undefined });
}

/** Marks a file a draft no longer holds as unused. Files from before uploads were tracked get their row here. */
export async function release(ctx: MutationCtx, owner: string, item: Doc<"drafts">["media"][number]) {
  const days = await cleanupDays(ctx, owner);
  const upload = await uploadFor(ctx, item.storageId);
  if (upload !== null) {
    await ctx.db.patch("uploads", upload._id, unusedFields(Date.now(), days));
    return;
  }
  await ctx.db.insert("uploads", {
    owner,
    storageId: item.storageId,
    kind: item.kind,
    mimeType: item.mimeType,
    byteSize: item.byteSize,
    ...(item.filename ? { filename: item.filename } : {}),
    ...unusedFields(Date.now(), days),
  });
}

/** Deletes a file and its row. */
export async function discard(ctx: MutationCtx, storageId: string) {
  const upload = await uploadFor(ctx, storageId);
  if (upload !== null) await ctx.db.delete("uploads", upload._id);
  await dropFile(ctx, storageId);
}

/** Where to send one file, for the next hour. */
export async function newUpload(ctx: MutationCtx, owner: string): Promise<string> {
  const key = Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const now = Date.now();
  await ctx.db.insert("pendingUploads", { owner, storageId: `${FILE_PREFIX}${key}`, expiresAt: now + CLAIM_WINDOW_MS });
  return await uploadUrl(mediaBase(), mediaSecret(), key, now);
}

/** What the Worker says arrived on a link this owner was given, or null. Each upload is claimed once. */
export async function claimUpload(ctx: MutationCtx, owner: string, receipt: string): Promise<StoredFile | null> {
  const file = await readReceipt(mediaSecret(), receipt);
  if (file === null) return null;
  const pending = await ctx.db
    .query("pendingUploads")
    .withIndex("by_storageId", (q) => q.eq("storageId", file.storageId))
    .unique();
  if (pending === null || pending.owner !== owner) return null;
  await ctx.db.delete("pendingUploads", pending._id);
  return file;
}

/**
 * Registers a file that was just uploaded and returns what the server knows about it.
 * Its type and size come from the Worker's signed receipt, so a draft never holds numbers a client made up.
 */
async function attachFor(ctx: MutationCtx, owner: string, args: { storageId: string; filename?: string }) {
  let upload = await uploadFor(ctx, args.storageId.split("~")[0]!);
  if (upload !== null && upload.owner !== owner) throw new Error("File not found.");
  if (upload === null) {
    const file = await claimUpload(ctx, owner, args.storageId);
    if (file === null) throw new Error("File not found.");
    const kind = mediaKindOf(file.mimeType);
    // Throwing puts the claim back, so a refused file is deleted with the other unclaimed ones.
    if (kind === null) throw new Error("Only images and videos can be attached.");
    if (kind === "image" && file.byteSize > MAX_IMAGE_BYTES) throw new Error("Images can be up to 20 MB.");
    if (file.byteSize > MAX_VIDEO_BYTES) throw new Error("Videos can be up to 200 MB. Trim it or export it smaller.");
    const filename = args.filename?.trim().slice(0, 200) || undefined;
    const uploadId = await ctx.db.insert("uploads", {
      owner,
      storageId: file.storageId,
      kind,
      mimeType: file.mimeType,
      byteSize: file.byteSize,
      ...(filename ? { filename } : {}),
      ...unusedFields(Date.now(), await cleanupDays(ctx, owner)),
    });
    upload = (await ctx.db.get("uploads", uploadId))!;
  }
  return {
    storageId: upload.storageId,
    kind: upload.kind,
    mimeType: upload.mimeType,
    byteSize: upload.byteSize,
    filename: upload.filename ?? null,
    url: await fileUrl(ctx, upload.storageId),
  };
}

export const attach = mutation({
  args: { storageId: v.string(), filename: v.optional(v.string()) },
  handler: async (ctx, args) => attachFor(ctx, await requireOwner(ctx), args),
});

// The MCP server has already verified who is calling, so these take the owner directly.

export const attachInternal = internalMutation({
  args: { owner: v.string(), storageId: v.string(), filename: v.optional(v.string()) },
  handler: async (ctx, { owner, ...args }) => attachFor(ctx, owner, args),
});

export const uploadUrlInternal = internalMutation({
  args: { owner: v.string() },
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, "uploadUrl", args.owner);
    return await newUpload(ctx, args.owner);
  },
});

async function unusedFor(ctx: QueryCtx, owner: string) {
  return await ctx.db
    .query("uploads")
    .withIndex("by_owner_and_unusedSince", (q) => q.eq("owner", owner).gt("unusedSince", 0))
    .take(BATCH + 1);
}

/** The cleanup setting and how much unused media is waiting. `more` means the count stopped at 100. */
async function cleanupFor(ctx: QueryCtx, owner: string) {
  const unused = await unusedFor(ctx, owner);
  const shown = unused.slice(0, BATCH);
  return {
    afterDays: await cleanupDays(ctx, owner),
    options: CLEANUP_DAYS,
    files: shown.length,
    bytes: shown.reduce((sum, upload) => sum + upload.byteSize, 0),
    more: unused.length > BATCH,
  };
}

export const cleanup = query({
  args: {},
  handler: async (ctx) => {
    const owner = await optionalOwner(ctx);
    return owner === null ? null : await cleanupFor(ctx, owner);
  },
});

export const cleanupInternal = internalQuery({
  args: { owner: v.string() },
  handler: async (ctx, args) => cleanupFor(ctx, args.owner),
});

/** Chooses when unused files are deleted: after 1, 7 or 30 days, or null for only by hand. */
async function setCleanupFor(ctx: MutationCtx, owner: string, afterDays: number | null) {
  if (afterDays !== null && !CLEANUP_DAYS.includes(afterDays)) throw new Error("Choose 1, 7 or 30 days.");
  const settings = await ctx.db
    .query("settings")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .unique();
  if (settings === null) await ctx.db.insert("settings", { owner, cleanupAfterDays: afterDays });
  else await ctx.db.patch("settings", settings._id, { cleanupAfterDays: afterDays });
  // Files already waiting follow the new choice, counted from when each became unused.
  const unused = await ctx.db
    .query("uploads")
    .withIndex("by_owner_and_unusedSince", (q) => q.eq("owner", owner).gt("unusedSince", 0))
    .take(1000);
  for (const upload of unused) {
    const expiresAt = afterDays === null ? undefined : (upload.unusedSince ?? Date.now()) + afterDays * DAY_MS;
    if (upload.expiresAt !== expiresAt) await ctx.db.patch("uploads", upload._id, { expiresAt });
  }
  return null;
}

export const setCleanup = mutation({
  args: { afterDays: v.union(v.null(), v.number()) },
  handler: async (ctx, args) => setCleanupFor(ctx, await requireOwner(ctx), args.afterDays),
});

export const setCleanupInternal = internalMutation({
  args: { owner: v.string(), afterDays: v.union(v.null(), v.number()) },
  handler: async (ctx, args) => setCleanupFor(ctx, args.owner, args.afterDays),
});

/** Deletes the owner's unused files now. Returns how many went and whether more are left. */
async function cleanupNowFor(ctx: MutationCtx, owner: string) {
  const unused = await unusedFor(ctx, owner);
  const batch = unused.slice(0, BATCH);
  for (const upload of batch) await discard(ctx, upload.storageId);
  return { deleted: batch.length, more: unused.length > BATCH };
}

export const cleanupNow = mutation({
  args: {},
  handler: async (ctx) => cleanupNowFor(ctx, await requireOwner(ctx)),
});

export const cleanupNowInternal = internalMutation({
  args: { owner: v.string() },
  handler: async (ctx, args) => cleanupNowFor(ctx, args.owner),
});

/** Runs hourly: deletes every unused file whose time is up and every upload nobody claimed, in batches. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const due = await ctx.db
      .query("uploads")
      .withIndex("by_expiresAt", (q) => q.gt("expiresAt", 0).lt("expiresAt", Date.now()))
      .take(BATCH);
    for (const upload of due) {
      // A file a draft picked up again is never deleted, whatever its row says.
      if (upload.draftId === undefined) await discard(ctx, upload.storageId);
      else await ctx.db.patch("uploads", upload._id, { expiresAt: undefined, unusedSince: undefined });
    }
    const abandoned = await ctx.db
      .query("pendingUploads")
      .withIndex("by_expiresAt", (q) => q.lt("expiresAt", Date.now()))
      .take(BATCH);
    for (const pending of abandoned) {
      await ctx.db.delete("pendingUploads", pending._id);
      await dropFile(ctx, pending.storageId);
    }
    if (due.length === BATCH || abandoned.length === BATCH) {
      await ctx.scheduler.runAfter(0, internal.media.sweep, {});
    }
    return null;
  },
});
