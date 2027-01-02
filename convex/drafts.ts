import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { optionalOwner, requireOwner } from "./lib/owner";
import { enforceRateLimit } from "./lib/rateLimits";
import { fileUrl } from "./lib/fileStore";
import { keepShared, merged } from "./lib/pieces";
import { discard, hold, newUpload, release, uploadFor } from "./media";
import {
  accountIssues,
  COVER_TYPE,
  MAX_COVER_BYTES,
  MAX_DRAFT_MEDIA,
  MAX_DRAFT_TEXT,
  mediaKindOf,
  postingIssues,
  textForPlatform,
  YOUTUBE_TITLE_LIMIT,
  YOUTUBE_VISIBILITY,
  type YoutubeVisibility,
} from "../shared/drafts";
import { MAX_NOTES, MAX_TITLE, type Stage } from "../shared/library";
import { isPlatform } from "../shared/platforms";
import { stageValidator } from "./validators";

const mediaValidator = v.object({
  storageId: v.string(),
  kind: v.union(v.literal("image"), v.literal("video")),
  mimeType: v.string(),
  byteSize: v.number(),
  filename: v.optional(v.string()),
});

const youtubeVisibilityValidator = v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"));
const platformTextValidator = v.record(v.string(), v.string());

const baseValidator = v.object({ title: v.union(v.null(), v.string()), platformText: platformTextValidator, stage: v.optional(stageValidator), notes: v.optional(v.string()) });

const saveArgs = {
  /** Omit to create a draft. */
  draftId: v.optional(v.id("drafts")),
  /** Optional working title (and YouTube video title). Null clears it; omit to leave unchanged. */
  title: v.optional(v.union(v.null(), v.string())),
  text: v.string(),
  /** Optional per-platform copy overrides. Null clears all overrides; omit to leave unchanged. */
  platformText: v.optional(v.union(v.null(), platformTextValidator)),
  /** YouTube upload visibility. Null resets to default; omit to leave unchanged. */
  youtubeVisibility: v.optional(v.union(v.null(), youtubeVisibilityValidator)),
  accountIds: v.array(v.id("accounts")),
  media: v.optional(v.array(mediaValidator)),
  /** An uploaded JPEG to show before the video plays. Null takes the cover off; omit it to leave the cover as it is. */
  cover: v.optional(v.union(v.null(), v.string())),
  /** Optional linked Claude Code Studio session ID. */
  claudeSessionId: v.optional(v.union(v.null(), v.string())),
  /** Only for a piece of the content library: where it stands and its notes. Omit to leave them unchanged. */
  stage: v.optional(stageValidator),
  notes: v.optional(v.string()),
  /**
   * What these fields were when the person opened the draft. For a piece of the content library, which its page edits too:
   * a field they didn't touch keeps what it is now, and one that both changed refuses the save.
   */
  base: v.optional(baseValidator),
};

type Status = "draft" | "scheduled" | "publishing" | "published" | "partial" | "failed";

/** A post takes at most ten minutes to send. One still marked as going after this long was cut off part way. */
const STALLED_MS = 15 * 60_000;
const STALLED = "Publishing stopped part way. Check the platform, then publish again.";

/** LinkedIn and X posts are stored as they go out, and TikTok's wait in the person's TikTok inbox. */
const SYNCED_AFTER_POST: readonly string[] = ["youtube", "instagram", "facebook"];
const SYNC_AFTER_POST_MS = 15_000;

/** Where a delivery stands now: a cut-off one counts as failed, so the draft can be edited and sent again. */
export function settled(delivery: Doc<"draftDeliveries">, now: number): { state: Doc<"draftDeliveries">["state"]; error: string | null } {
  const going = delivery.state === "queued" || delivery.state === "sending";
  if (going && now - delivery.updatedAt > STALLED_MS) return { state: "failed", error: STALLED };
  return { state: delivery.state, error: delivery.error ?? null };
}

/** `waiting` counts the accounts still connected that the draft is meant for and hasn't reached. */
function statusOf(waiting: number, deliveries: Doc<"draftDeliveries">[], scheduledFor: number | undefined, now: number): Status {
  if (deliveries.length === 0) return scheduledFor !== undefined ? "scheduled" : "draft";
  const states = deliveries.map((delivery) => settled(delivery, now).state);
  if (states.some((state) => state === "queued" || state === "sending")) return "publishing";
  const published = states.filter((state) => state === "published").length;
  if (published === 0) return scheduledFor !== undefined ? "scheduled" : "failed";
  return waiting === 0 ? "published" : "partial";
}

async function posterOf(ctx: QueryCtx, draft: Doc<"drafts">): Promise<string | null> {
  const poster = draft.piece?.files.find((file) => file.role === "poster");
  return poster ? await fileUrl(ctx, poster.storageId) : null;
}

async function hydrateDraft(ctx: QueryCtx, draft: Doc<"drafts">, accounts: Doc<"accounts">[], now: number) {
  const deliveries = await ctx.db
    .query("draftDeliveries")
    .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
    .take(40);
  const targets = draft.accountIds.flatMap((accountId) => {
    const account = accounts.find((candidate) => candidate._id === accountId);
    if (!account) return [];
    const delivery = deliveries.find((candidate) => candidate.accountId === accountId);
    const current = delivery ? settled(delivery, now) : null;
    const effectiveText = textForPlatform(draft.text, account.platform, draft.platformText);
    return [
      {
        accountId,
        platform: account.platform,
        handle: account.handle,
        text: effectiveText,
        issues:
          current?.state === "published"
            ? []
            : postingIssues(account, draft.text, draft.media, { platformText: draft.platformText, title: draft.title }),
        state: current?.state ?? null,
        permalink: delivery?.permalink ?? null,
        platformPostId: delivery?.platformPostId ?? null,
        /** What the video sent to this account is on YouTube now. Null for everything else. */
        youtubeVisibility: account.platform === "youtube" && delivery?.platformPostId ? (delivery.youtubeVisibility ?? draft.youtubeVisibility ?? YOUTUBE_VISIBILITY) : null,
        error: current?.error ?? null,
      },
    ];
  });
  return {
    _id: draft._id,
    title: draft.title ?? null,
    text: draft.text,
    platformText: draft.platformText ?? {},
    youtubeVisibility: draft.youtubeVisibility ?? YOUTUBE_VISIBILITY,
    media: await Promise.all(
      draft.media.map(async (item) => ({ ...item, filename: item.filename ?? null, url: await fileUrl(ctx, item.storageId) })),
    ),
    cover: draft.cover ? { storageId: draft.cover.storageId, url: await fileUrl(ctx, draft.cover.storageId) } : null,
    targets,
    // A piece released by hand is out, though nothing was sent from here.
    status: deliveries.length === 0 && targets.length === 0 && draft.piece?.stage === "released" ? ("published" as const) : statusOf(targets.filter((target) => target.state !== "published").length, deliveries, draft.scheduledFor, now),
    piece: draft.piece ? { stage: draft.piece.stage, notes: draft.piece.notes, poster: await posterOf(ctx, draft) } : null,
    scheduledFor: draft.scheduledFor ?? null,
    claudeSessionId: draft.claudeSessionId ?? null,
    updatedAt: draft.updatedAt,
  };
}

/** How many drafts are looked at, and how many of those that went out everywhere are kept. Sent ones never push out a waiting one. */
const LISTED = 200;
const LISTED_SENT = 60;

/** The owner's drafts, newest first, each with where it goes and what happened there. */
async function listFor(ctx: QueryCtx, owner: string) {
  const drafts = await ctx.db
    .query("drafts")
    .withIndex("by_owner_and_updatedAt", (q) => q.eq("owner", owner))
    .order("desc")
    .take(LISTED);
  const accounts = await ctx.db
    .query("accounts")
    .withIndex("by_owner", (q) => q.eq("owner", owner))
    .take(20);
  const now = Date.now();
  const all = await Promise.all(drafts.map((draft) => hydrateDraft(ctx, draft, accounts, now)));
  let sent = 0;
  return all.filter((draft) => draft.status !== "published" || ++sent <= LISTED_SENT);
}

function normalizePlatformText(input: Record<string, string> | null | undefined): Record<string, string> | undefined {
  if (!input) return undefined;
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!isPlatform(key)) throw new Error(`Unknown platform override: ${key}.`);
    if (value.length > MAX_DRAFT_TEXT) throw new Error(`${key} text holds up to ${MAX_DRAFT_TEXT} characters.`);
    if (value.trim().length > 0) cleaned[key] = value;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

async function cancelJob(ctx: MutationCtx, jobId: Id<"_scheduled_functions"> | undefined) {
  if (jobId === undefined) return;
  try {
    await ctx.scheduler.cancel(jobId);
  } catch {
    // Already ran or was cancelled earlier.
  }
}

/** The save of someone who opened a piece before it may have changed on its page. */
function mergePiece(
  draft: Doc<"drafts">,
  piece: NonNullable<Doc<"drafts">["piece"]>,
  args: { title?: string | null; platformText?: Record<string, string> | null; stage?: Stage; notes?: string },
  base: Infer<typeof baseValidator>,
) {
  const words = (text: string | null | undefined) => text?.trim() ?? "";
  const platformText: Record<string, string> = {};
  for (const platform of new Set([...Object.keys(draft.platformText ?? {}), ...Object.keys(args.platformText ?? {})])) {
    const text = merged(draft.platformText?.[platform] ?? "", base.platformText[platform] ?? "", args.platformText?.[platform] ?? "");
    if (text) platformText[platform] = text;
  }
  return {
    ...(args.title !== undefined ? { title: words(args.title) === words(base.title) ? undefined : merged(words(draft.title), words(base.title), words(args.title)) } : {}),
    ...(args.platformText !== undefined ? { platformText } : {}),
    ...(args.stage !== undefined ? { stage: merged(piece.stage, base.stage, args.stage) } : {}),
    ...(args.notes !== undefined ? { notes: merged(piece.notes, base.notes, args.notes) } : {}),
  };
}

/** Creates or updates a draft for `owner`, checking every account and file against them. */
export async function saveFor(
  ctx: MutationCtx,
  owner: string,
  args: {
    draftId?: Id<"drafts">;
    title?: string | null;
    text: string;
    platformText?: Record<string, string> | null;
    youtubeVisibility?: YoutubeVisibility | null;
    accountIds: Id<"accounts">[];
    media?: Doc<"drafts">["media"];
    cover?: string | null;
    claudeSessionId?: string | null;
    stage?: Stage;
    notes?: string;
    base?: Infer<typeof baseValidator>;
  },
): Promise<Id<"drafts">> {
  if (args.notes !== undefined && args.notes.length > MAX_NOTES) throw new Error(`Notes hold up to ${MAX_NOTES} characters.`);
  if (args.text.length > MAX_DRAFT_TEXT) throw new Error(`A draft holds up to ${MAX_DRAFT_TEXT} characters.`);
  if (args.title && [...args.title.trim()].length > YOUTUBE_TITLE_LIMIT * 2) {
    throw new Error(`Title holds up to ${YOUTUBE_TITLE_LIMIT * 2} characters.`);
  }
  if (args.media && args.media.length > MAX_DRAFT_MEDIA) throw new Error(`A draft holds up to ${MAX_DRAFT_MEDIA} attachments.`);
  const accountIds = [...new Set(args.accountIds)];
  for (const accountId of accountIds) {
    const account = await ctx.db.get("accounts", accountId);
    if (account === null || account.owner !== owner) throw new Error("Account not found.");
  }
  const now = Date.now();
  const draft = args.draftId === undefined ? null : await ctx.db.get("drafts", args.draftId);
  if (args.draftId !== undefined && (draft === null || draft.owner !== owner)) throw new Error("Draft not found.");
  if (draft?.piece && args.base) args = { ...args, ...mergePiece(draft, draft.piece, args, args.base) };
  // The page counts a title its own way, and refuses a library with one that is too long.
  if (draft?.piece && args.title && args.title.trim().length > MAX_TITLE) throw new Error(`Title holds up to ${MAX_TITLE} characters.`);
  const cleanedTitle = args.title === undefined ? undefined : args.title === null || !args.title.trim() ? null : args.title.trim();
  const cleanedPlatformText = args.platformText === undefined ? undefined : args.platformText === null ? null : normalizePlatformText(args.platformText) ?? null;
  const cleanedSession =
    args.claudeSessionId === undefined ? undefined : args.claudeSessionId === null || !args.claudeSessionId.trim() ? null : args.claudeSessionId.trim();

  // Each attachment must be a file this person uploaded, and its type and size are the server's own record.
  let media: Doc<"drafts">["media"] | undefined;
  const uploads: Doc<"uploads">[] = [];
  if (args.media) {
    media = [];
    for (const item of args.media) {
      const own = draft?.piece?.files.find((file) => file.storageId === item.storageId);
      const ownKind = own ? mediaKindOf(own.mimeType) : null;
      const kept = draft?.media.find((existing) => existing.storageId === item.storageId) ?? (own && ownKind ? { storageId: own.storageId, kind: ownKind, mimeType: own.mimeType, byteSize: own.byteSize, filename: own.name } : undefined);
      const upload = await uploadFor(ctx, item.storageId);
      if (upload === null) {
        // Attached before uploads were tracked.
        if (!kept) throw new Error("An attachment is missing. Add it again.");
        media.push(kept);
        continue;
      }
      if (upload.owner !== owner) throw new Error("An attachment is missing. Add it again.");
      if (upload.draftId !== undefined && upload.draftId !== draft?._id) throw new Error("That file is already on another draft. Add it again to use it here.");
      uploads.push(upload);
      media.push({
        storageId: upload.storageId,
        kind: upload.kind,
        mimeType: upload.mimeType,
        byteSize: upload.byteSize,
        ...(upload.filename ? { filename: upload.filename } : {}),
      });
    }
  }
  // A cover is one of this person's uploads too. Undefined leaves the draft's cover alone; null takes it off.
  let cover: Doc<"drafts">["cover"] | null | undefined;
  if (args.cover === null) cover = null;
  else if (args.cover !== undefined && args.cover !== draft?.cover?.storageId) {
    const upload = await uploadFor(ctx, args.cover);
    if (upload === null || upload.owner !== owner) throw new Error("The cover is missing. Add it again.");
    if (upload.draftId !== undefined && upload.draftId !== draft?._id) throw new Error("That cover is already on another draft. Add it again to use it here.");
    if (upload.mimeType !== COVER_TYPE) throw new Error("A cover has to be a JPEG image.");
    if (upload.byteSize > MAX_COVER_BYTES) throw new Error("A cover can be up to 2 MB.");
    if (media?.some((item) => item.storageId === upload.storageId)) throw new Error("The cover can't also be an attachment.");
    uploads.push(upload);
    cover = { storageId: upload.storageId, mimeType: upload.mimeType, byteSize: upload.byteSize };
  }
  if (draft === null) {
    const draftId = await ctx.db.insert("drafts", {
      owner,
      ...(cleanedTitle ? { title: cleanedTitle } : {}),
      text: args.text,
      ...(cleanedPlatformText ? { platformText: cleanedPlatformText } : {}),
      ...(args.youtubeVisibility ? { youtubeVisibility: args.youtubeVisibility } : {}),
      media: media ?? [],
      ...(cover ? { cover } : {}),
      accountIds,
      ...(cleanedSession ? { claudeSessionId: cleanedSession } : {}),
      createdAt: now,
      updatedAt: now,
    });
    for (const upload of uploads) await hold(ctx, upload, draftId);
    return draftId;
  }
  const deliveries = await ctx.db
    .query("draftDeliveries")
    .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
    .take(40);
  if (deliveries.some((delivery) => ["queued", "sending"].includes(settled(delivery, now).state))) {
    throw new Error("This draft is being published. Wait for it to finish.");
  }
  // What already went out stays as it was posted; only the text for the remaining accounts changes.
  const sent = deliveries.filter((delivery) => delivery.state === "published").map((delivery) => delivery.accountId);
  await ctx.db.patch("drafts", draft._id, {
    ...(cleanedTitle !== undefined ? { title: cleanedTitle ?? undefined } : {}),
    text: args.text,
    ...(cleanedPlatformText !== undefined ? { platformText: cleanedPlatformText ?? undefined } : {}),
    ...(args.youtubeVisibility !== undefined ? { youtubeVisibility: args.youtubeVisibility ?? undefined } : {}),
    accountIds: [...new Set([...sent, ...accountIds])],
    ...(media ? { media } : {}),
    ...(cover !== undefined ? { cover: cover ?? undefined } : {}),
    ...(cleanedSession !== undefined ? { claudeSessionId: cleanedSession ?? undefined } : {}),
    ...(draft.piece && (args.stage !== undefined || args.notes !== undefined) ? { piece: { ...draft.piece, stage: args.stage ?? draft.piece.stage, notes: args.notes ?? draft.piece.notes } } : {}),
    updatedAt: now,
  });
  for (const upload of uploads) if (upload.draftId === undefined) await hold(ctx, upload, draft._id);
  // A piece keeps its own files, also when they are taken off the post.
  const held = (storageId: string) => draft.piece?.files.some((file) => file.storageId === storageId) ?? false;
  if (cover !== undefined && draft.cover && !held(draft.cover.storageId)) await release(ctx, owner, { ...draft.cover, kind: "image" });
  if (cover) {
    // A video already on YouTube gets the new cover as its thumbnail.
    for (const delivery of deliveries) {
      if (delivery.platform === "youtube" && delivery.state === "published" && delivery.platformPostId) {
        await ctx.scheduler.runAfter(0, internal.publish.applyCover, { deliveryId: delivery._id });
      }
    }
  }
  if (media) {
    // Anything taken off the draft waits for cleanup instead of staying in storage for good.
    for (const item of draft.media) {
      if (!media.some((next) => next.storageId === item.storageId) && !held(item.storageId)) await release(ctx, owner, item);
    }
  }
  return draft._id;
}

/** `withPiece` says the person was told that a piece takes its notes and files along. Apps from before pieces don't send it. */
export async function removeFor(ctx: MutationCtx, owner: string, draftId: Id<"drafts">, withPiece = false): Promise<boolean> {
  const draft = await ctx.db.get("drafts", draftId);
  if (draft === null || draft.owner !== owner) return false;
  if (draft.piece && !withPiece) throw new Error("This is in your content library, with its notes and files. Update the app to delete it.");
  const deliveries = await ctx.db
    .query("draftDeliveries")
    .withIndex("by_draft", (q) => q.eq("draftId", draftId))
    .take(40);
  // Its files are on their way to a platform, and the post may go out anyway.
  if (deliveries.some((delivery) => ["queued", "sending"].includes(settled(delivery, Date.now()).state))) {
    throw new Error("This draft is being published. Wait for it to finish.");
  }
  await cancelJob(ctx, draft.scheduledJobId);
  for (const delivery of deliveries) await ctx.db.delete("draftDeliveries", delivery._id);
  const kept = await keepShared(ctx, draft);
  const files = [...draft.media, ...(draft.cover ? [draft.cover] : []), ...(draft.piece?.files ?? [])];
  for (const storageId of new Set(files.map((file) => file.storageId))) if (!kept.has(storageId)) await discard(ctx, storageId);
  // A post the agent made is that draft, so it goes with it.
  const made = await ctx.db
    .query("agentPosts")
    .withIndex("by_draft", (q) => q.eq("draftId", draftId))
    .take(5);
  for (const post of made) await ctx.db.delete("agentPosts", post._id);
  await ctx.db.delete("drafts", draftId);
  return true;
}

/** Queues the draft for every account it hasn't reached yet (or only `onlyAccountIds` when provided). */
async function publishFor(
  ctx: MutationCtx,
  owner: string,
  draftId: Id<"drafts">,
  onlyAccountIds?: Id<"accounts">[],
): Promise<number> {
  const draft = await ctx.db.get("drafts", draftId);
  if (draft === null || draft.owner !== owner) throw new Error("Draft not found.");
  if (draft.accountIds.length === 0) throw new Error("Choose at least one account to post to.");
  const filter = onlyAccountIds && onlyAccountIds.length > 0 ? new Set(onlyAccountIds) : null;
  const deliveries = await ctx.db
    .query("draftDeliveries")
    .withIndex("by_draft", (q) => q.eq("draftId", draftId))
    .take(40);
  const started = Date.now();
  const pending: { account: Doc<"accounts">; delivery: Doc<"draftDeliveries"> | undefined }[] = [];
  for (const accountId of draft.accountIds) {
    if (filter !== null && !filter.has(accountId)) continue;
    const delivery = deliveries.find((candidate) => candidate.accountId === accountId);
    if (delivery && settled(delivery, started).state !== "failed") continue;
    const account = await ctx.db.get("accounts", accountId);
    if (account === null || account.owner !== owner) continue;
    const issues = postingIssues(account, draft.text, draft.media, { platformText: draft.platformText, title: draft.title });
    // Nothing is sent unless every remaining account can take the post, so a draft never goes out half-checked.
    if (issues.length > 0) throw new Error(`${account.handle}: ${issues[0]}`);
    pending.push({ account, delivery });
  }
  if (draft.scheduledJobId !== undefined && filter === null) {
    await cancelJob(ctx, draft.scheduledJobId);
    await ctx.db.patch("drafts", draft._id, { scheduledFor: undefined, scheduledJobId: undefined, updatedAt: started });
  }
  const now = Date.now();
  for (const { account, delivery } of pending) {
    const deliveryId =
      delivery?._id ??
      (await ctx.db.insert("draftDeliveries", { owner, draftId, accountId: account._id, platform: account.platform, state: "queued", updatedAt: now }));
    if (delivery) await ctx.db.patch("draftDeliveries", delivery._id, { state: "queued", error: undefined, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.publish.deliver, { deliveryId });
  }
  return pending.length;
}

async function scheduleFor(ctx: MutationCtx, owner: string, draftId: Id<"drafts">, at: number): Promise<Id<"_scheduled_functions">> {
  const now = Date.now();
  if (!Number.isFinite(at) || at <= now + 10_000) throw new Error("Choose a time in the future.");
  const draft = await ctx.db.get("drafts", draftId);
  if (draft === null || draft.owner !== owner) throw new Error("Draft not found.");
  if (draft.accountIds.length === 0) throw new Error("Choose at least one account to post to.");
  const deliveries = await ctx.db
    .query("draftDeliveries")
    .withIndex("by_draft", (q) => q.eq("draftId", draftId))
    .take(40);
  let remaining = 0;
  for (const accountId of draft.accountIds) {
    const delivery = deliveries.find((candidate) => candidate.accountId === accountId);
    if (delivery && settled(delivery, now).state !== "failed") continue;
    const account = await ctx.db.get("accounts", accountId);
    if (account === null || account.owner !== owner) continue;
    const issues = postingIssues(account, draft.text, draft.media, { platformText: draft.platformText, title: draft.title });
    if (issues.length > 0) throw new Error(`${account.handle}: ${issues[0]}`);
    remaining += 1;
  }
  if (remaining === 0) throw new Error("This draft has already been published to every target account.");
  await cancelJob(ctx, draft.scheduledJobId);
  const jobId = await ctx.scheduler.runAt(at, internal.drafts.runScheduledPublish, { owner, draftId });
  await ctx.db.patch("drafts", draftId, { scheduledFor: at, scheduledJobId: jobId, updatedAt: now });
  return jobId;
}

async function cancelScheduleFor(ctx: MutationCtx, owner: string, draftId: Id<"drafts">) {
  const draft = await ctx.db.get("drafts", draftId);
  if (draft === null || draft.owner !== owner) throw new Error("Draft not found.");
  await cancelJob(ctx, draft.scheduledJobId);
  await ctx.db.patch("drafts", draftId, { scheduledFor: undefined, scheduledJobId: undefined, updatedAt: Date.now() });
}

export const list = query({
  args: {},
  handler: async (ctx) => {
    const owner = await optionalOwner(ctx);
    return owner === null ? [] : await listFor(ctx, owner);
  },
});

export const save = mutation({
  args: saveArgs,
  handler: async (ctx, args) => saveFor(ctx, await requireOwner(ctx), args),
});

export const remove = mutation({
  args: { draftId: v.id("drafts"), withPiece: v.optional(v.boolean()) },
  handler: async (ctx, args) => removeFor(ctx, await requireOwner(ctx), args.draftId, args.withPiece),
});

export const publish = mutation({
  args: { draftId: v.id("drafts"), accountIds: v.optional(v.array(v.id("accounts"))) },
  handler: async (ctx, args) => {
    const owner = await requireOwner(ctx);
    await enforceRateLimit(ctx, "publish", owner);
    return await publishFor(ctx, owner, args.draftId, args.accountIds);
  },
});

export const schedule = mutation({
  args: { draftId: v.id("drafts"), at: v.number() },
  handler: async (ctx, args) => {
    const owner = await requireOwner(ctx);
    await enforceRateLimit(ctx, "publish", owner);
    await scheduleFor(ctx, owner, args.draftId, args.at);
    return null;
  },
});

export const cancelSchedule = mutation({
  args: { draftId: v.id("drafts") },
  handler: async (ctx, args) => {
    await cancelScheduleFor(ctx, await requireOwner(ctx), args.draftId);
    return null;
  },
});

/** Where a client uploads a file before saving it on a draft. Valid for one hour. */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    const owner = await requireOwner(ctx);
    await enforceRateLimit(ctx, "uploadUrl", owner);
    return await newUpload(ctx, owner);
  },
});

// The MCP server has already verified who is calling, so these take the owner directly.

export const listInternal = internalQuery({
  args: { owner: v.string() },
  handler: async (ctx, args) => listFor(ctx, args.owner),
});

export const getInternal = internalQuery({
  args: { owner: v.string(), draftId: v.id("drafts") },
  handler: async (ctx, args) => {
    const draft = await ctx.db.get("drafts", args.draftId);
    if (draft === null || draft.owner !== args.owner) return null;
    const accounts = await ctx.db
      .query("accounts")
      .withIndex("by_owner", (q) => q.eq("owner", args.owner))
      .take(20);
    return await hydrateDraft(ctx, draft, accounts, Date.now());
  },
});

export const saveInternal = internalMutation({
  /** `mediaIds` names uploads by their storage ID; omit it to leave a draft's attachments as they are. */
  args: {
    owner: v.string(),
    draftId: saveArgs.draftId,
    title: saveArgs.title,
    text: saveArgs.text,
    platformText: saveArgs.platformText,
    youtubeVisibility: saveArgs.youtubeVisibility,
    accountIds: saveArgs.accountIds,
    mediaIds: v.optional(v.array(v.string())),
    cover: saveArgs.cover,
    claudeSessionId: saveArgs.claudeSessionId,
    stage: saveArgs.stage,
    notes: saveArgs.notes,
    base: saveArgs.base,
  },
  handler: async (ctx, { owner, mediaIds, ...args }) =>
    // saveFor replaces these with the server's own record of each upload.
    saveFor(ctx, owner, {
      ...args,
      ...(mediaIds ? { media: mediaIds.map((storageId) => ({ storageId, kind: "image" as const, mimeType: "", byteSize: 0 })) } : {}),
    }),
});

export const removeInternal = internalMutation({
  args: { owner: v.string(), draftId: v.id("drafts"), withPiece: v.optional(v.boolean()) },
  handler: async (ctx, args) => removeFor(ctx, args.owner, args.draftId, args.withPiece),
});

export const publishInternal = internalMutation({
  args: { owner: v.string(), draftId: v.id("drafts"), accountIds: v.optional(v.array(v.id("accounts"))) },
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, "publish", args.owner);
    return await publishFor(ctx, args.owner, args.draftId, args.accountIds);
  },
});

export const runScheduledPublish = internalMutation({
  args: { owner: v.string(), draftId: v.id("drafts") },
  handler: async (ctx, args) => {
    const draft = await ctx.db.get("drafts", args.draftId);
    if (draft === null || draft.owner !== args.owner) return null;
    await ctx.db.patch("drafts", args.draftId, { scheduledFor: undefined, scheduledJobId: undefined, updatedAt: Date.now() });
    await publishFor(ctx, args.owner, args.draftId);
    return null;
  },
});

export const accountsInternal = internalQuery({
  args: { owner: v.string() },
  handler: async (ctx, args) => {
    const accounts = await ctx.db
      .query("accounts")
      .withIndex("by_owner", (q) => q.eq("owner", args.owner))
      .take(20);
    return accounts.map((account) => ({
      accountId: account._id,
      platform: account.platform,
      handle: account.handle,
      displayName: account.displayName,
      status: account.status,
      canPost: accountIssues(account).length === 0,
      issues: accountIssues(account),
    }));
  },
});

export const deliveryInternal = internalQuery({
  args: { deliveryId: v.id("draftDeliveries") },
  handler: async (ctx, args) => {
    const delivery = await ctx.db.get("draftDeliveries", args.deliveryId);
    if (delivery === null) return null;
    const draft = await ctx.db.get("drafts", delivery.draftId);
    return draft === null ? null : { delivery, draft };
  },
});

export const recordDelivery = internalMutation({
  args: {
    deliveryId: v.id("draftDeliveries"),
    state: v.union(v.literal("sending"), v.literal("published"), v.literal("failed")),
    permalink: v.optional(v.string()),
    platformPostId: v.optional(v.string()),
    youtubeVisibility: v.optional(youtubeVisibilityValidator),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { deliveryId, ...fields }) => {
    const delivery = await ctx.db.get("draftDeliveries", deliveryId);
    if (delivery === null) return;
    await ctx.db.patch("draftDeliveries", deliveryId, { ...fields, updatedAt: Date.now() });
    // The apps drop a sent draft from Drafts, so its post has to show up under Published soon, not at the next hourly sync.
    if (fields.state === "published" && delivery.state !== "published" && SYNCED_AFTER_POST.includes(delivery.platform)) {
      await ctx.scheduler.runAfter(SYNC_AFTER_POST_MS, internal.accounts.syncAfterPost, { accountId: delivery.accountId });
    }
  },
});

/** Notes what a video sent from here is on YouTube now, so "Make Public" goes away once it is. */
export const recordVisibility = internalMutation({
  args: { accountId: v.id("accounts"), videoId: v.string(), visibility: youtubeVisibilityValidator },
  handler: async (ctx, args) => {
    const account = await ctx.db.get("accounts", args.accountId);
    if (account === null) return;
    const drafts = await ctx.db
      .query("drafts")
      .withIndex("by_owner_and_updatedAt", (q) => q.eq("owner", account.owner))
      .order("desc")
      .take(LISTED);
    for (const draft of drafts) {
      if (!draft.accountIds.includes(args.accountId)) continue;
      const deliveries = await ctx.db
        .query("draftDeliveries")
        .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
        .take(40);
      const sent = deliveries.find((delivery) => delivery.accountId === args.accountId && delivery.platformPostId === args.videoId);
      if (!sent) continue;
      await ctx.db.patch("draftDeliveries", sent._id, { youtubeVisibility: args.visibility });
      return;
    }
  },
});

/**
 * Publishes a draft later, at `at` (milliseconds since 1970), so a batch of posts goes out spaced apart.
 * The checks run again at that time, so a post that can no longer go out fails then instead of being sent.
 */
export const scheduleInternal = internalMutation({
  args: { owner: v.string(), draftId: v.id("drafts"), at: v.number() },
  handler: async (ctx, args): Promise<Id<"_scheduled_functions">> => {
    await enforceRateLimit(ctx, "publish", args.owner);
    return await scheduleFor(ctx, args.owner, args.draftId, args.at);
  },
});

export const cancelScheduleInternal = internalMutation({
  args: { owner: v.string(), draftId: v.id("drafts") },
  handler: async (ctx, args) => {
    await cancelScheduleFor(ctx, args.owner, args.draftId);
    return null;
  },
});

/** Makes a YouTube video public later, at `at`. */
export const scheduleYouTubePublicInternal = internalMutation({
  args: { accountId: v.id("accounts"), videoId: v.string(), at: v.number() },
  handler: async (ctx, args): Promise<Id<"_scheduled_functions">> =>
    await ctx.scheduler.runAt(args.at, internal.publish.updateYouTube, { accountId: args.accountId, videoId: args.videoId, visibility: "public" }),
});
