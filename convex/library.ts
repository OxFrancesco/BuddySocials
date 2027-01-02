import { v, type Infer } from "convex/values";
import { httpAction, internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { removeFor, settled } from "./drafts";
import { fileUrl } from "./lib/fileStore";
import { allPieces, type Filed } from "./lib/pieces";
import { claimUpload, newUpload } from "./media";
import { MAX_COVER_BYTES, COVER_TYPE, MAX_DRAFT_MEDIA, MAX_DRAFT_TEXT, mediaKindOf } from "../shared/drafts";
import { same } from "../shared/files";
import { EDITABLE, FILE_PATH, MAX_NOTES, MAX_TITLE, PIECE_KINDS, STAGES, filesOf, validFileName, validSlug, type CatalogPiece, type Editable, type FileRole } from "../shared/library";
import { kindValidator, pieceValidator, releaseValidator, stageValidator } from "./validators";

/**
 * The content library: pieces that are planned, reviewed and then posted. Each is a draft with a `piece` on it, so it is
 * edited and published like any other. The page at /content reads and writes them over HTTP with a secret of its own
 * (`LIBRARY_SECRET`), always as one person (`LIBRARY_OWNER_EMAIL`). Without both set, the routes don't exist.
 */

type Piece = Infer<typeof pieceValidator>;

const catalogArgs = {
  slug: v.string(),
  title: v.string(),
  kind: kindValidator,
  series: v.string(),
  topic: v.string(),
  stage: stageValidator,
  prompt: v.string(),
  notes: v.string(),
  postX: v.string(),
  postLinkedin: v.string(),
  poster: v.optional(v.string()),
  wide: v.optional(v.string()),
  tall: v.optional(v.string()),
  captions: v.optional(v.string()),
  slides: v.array(v.object({ src: v.string(), headline: v.string() })),
  downloads: v.array(v.object({ src: v.string(), label: v.string() })),
  releases: v.array(releaseValidator),
};

async function findPiece(ctx: QueryCtx, owner: string, slug: string): Promise<Filed | null> {
  const draft = await ctx.db
    .query("drafts")
    .withIndex("by_owner_and_slug", (q) => q.eq("owner", owner).eq("piece.slug", slug))
    .first();
  return draft?.piece ? (draft as Filed) : null;
}

function toCatalog({ title, platformText, piece }: Filed): CatalogPiece {
  const src = (role: FileRole) => {
    const file = piece.files.find((candidate) => candidate.role === role);
    return file ? { [role]: FILE_PATH + file.name } : {};
  };
  return {
    title: title ?? "Untitled",
    topic: piece.topic,
    stage: piece.stage,
    notes: piece.notes,
    prompt: piece.hook,
    postX: platformText?.["x"] ?? "",
    postLinkedin: platformText?.["linkedin"] ?? "",
    slug: piece.slug,
    kind: piece.kind,
    series: piece.series,
    ...src("poster"),
    ...src("wide"),
    ...src("tall"),
    ...src("captions"),
    slides: piece.files.filter((file) => file.role === "slide").map((file) => ({ src: FILE_PATH + file.name, headline: file.text })),
    downloads: piece.files.filter((file) => file.role === "download").map((file) => ({ src: FILE_PATH + file.name, label: file.text })),
    releases: piece.releases,
  };
}

/** The fields that go out with the post. */
const POSTED = ["title", "postX", "postLinkedin"] as const;

function checkText(name: Editable, value: string): void {
  if (name === "title" && (value.trim().length === 0 || value.length > MAX_TITLE)) throw new Error(`A title has 1 to ${MAX_TITLE} characters.`);
  if (name === "series" && (value.trim().length === 0 || value.length > MAX_TITLE)) throw new Error(`A series has 1 to ${MAX_TITLE} characters.`);
  if (name === "stage" && !(STAGES as readonly string[]).includes(value)) throw new Error("Unknown status.");
  if (name === "kind" && !(PIECE_KINDS as readonly string[]).includes(value)) throw new Error("Unknown type.");
  const limit = name === "postX" || name === "postLinkedin" ? MAX_DRAFT_TEXT : MAX_NOTES;
  if (value.length > limit) throw new Error(`${name} holds up to ${limit} characters.`);
}

/** The page refuses a library with one piece it can't read, so these are its own rules. */
function checkFacts(piece: CatalogPiece): void {
  const named = (value: string) => value.length > 0 && value.length <= MAX_TITLE;
  if (!piece.downloads.every((download) => named(download.label))) throw new Error("Every download needs a label.");
  for (const { where, date, url } of piece.releases) {
    if (!named(where) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !url.startsWith("https://")) throw new Error("A release needs where, a date like 2027-01-02 and an https link.");
  }
}

/** The whole library, in its own order, as the page shows it. */
export const list = internalQuery({
  args: { owner: v.string() },
  handler: async (ctx, args): Promise<CatalogPiece[]> => (await allPieces(ctx, args.owner)).map(toCatalog),
});

/** Where one of the library's files is, by the name the page and the notes use for it. */
export const file = internalQuery({
  args: { owner: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    for (const { piece } of await allPieces(ctx, args.owner)) {
      const found = piece.files.find((candidate) => candidate.name === args.name);
      if (found) return { url: await fileUrl(ctx, found.storageId), mimeType: found.mimeType, byteSize: found.byteSize };
    }
    return null;
  },
});

/**
 * Adds a piece with the files it names, each already uploaded: `receipts` holds what the upload answered, by file name.
 * A file another piece already has is shared with it, not stored again. The piece goes in as a draft for no account, so
 * nothing is sent or scheduled. A slug that exists is left alone. It goes last, or `first`, which is where the page puts a
 * new one.
 */
export const add = internalMutation({
  args: { owner: v.string(), piece: v.object(catalogArgs), receipts: v.record(v.string(), v.string()), mimeTypes: v.record(v.string(), v.string()), first: v.optional(v.boolean()) },
  handler: async (ctx, { owner, piece, receipts, mimeTypes, first: atTop = false }) => {
    if (!validSlug(piece.slug)) throw new Error("A piece needs a short name made of a-z, 0-9 and dashes.");
    if ((await findPiece(ctx, owner, piece.slug)) !== null) return { added: false };
    for (const name of EDITABLE) checkText(name, piece[name]);
    checkFacts(piece);
    const others = await allPieces(ctx, owner);
    const positions = others.map((other) => other.piece.position);
    const position = atTop ? Math.min(1, ...positions) - 1 : Math.max(-1, ...positions) + 1;
    const shared = new Map(others.flatMap((other) => other.piece.files.map((held) => [held.name, held] as const)));
    const stored = new Map<string, { storageId: string; byteSize: number; mimeType: string }>();
    const files: Piece["files"] = [];
    for (const wanted of filesOf(piece)) {
      let held = stored.get(wanted.name);
      if (held === undefined) {
        const other = shared.get(wanted.name);
        const uploaded = !other && receipts[wanted.name] ? await claimUpload(ctx, owner, receipts[wanted.name]!) : null;
        if (!other && uploaded === null) {
          // A link in the text to a file nobody has is only a broken link, as it is when a text is edited.
          if (wanted.role === "note") continue;
          throw new Error(`${wanted.name} hasn't been uploaded.`);
        }
        held = other
          ? { storageId: other.storageId, byteSize: other.byteSize, mimeType: other.mimeType }
          : { storageId: uploaded!.storageId, byteSize: uploaded!.byteSize, mimeType: mimeTypes[wanted.name] ?? uploaded!.mimeType };
        stored.set(wanted.name, held);
      }
      files.push({ ...wanted, ...held });
    }
    // What can be posted from the app: the upright video, or the wide one, or the slides. The rest stays with the piece.
    const first = (role: FileRole) => files.find((candidate) => candidate.role === role);
    const video = first("tall") ?? first("wide");
    const attached = piece.kind === "carousel" ? files.filter((candidate) => candidate.role === "slide").slice(0, MAX_DRAFT_MEDIA) : video ? [video] : [];
    const media = attached.flatMap(({ storageId, mimeType, byteSize, name }) => {
      const kind = mediaKindOf(mimeType);
      return kind === null ? [] : [{ storageId, kind, mimeType, byteSize, filename: name }];
    });
    const poster = first("poster");
    const cover = video && poster && poster.mimeType === COVER_TYPE && poster.byteSize <= MAX_COVER_BYTES ? { storageId: poster.storageId, mimeType: poster.mimeType, byteSize: poster.byteSize } : undefined;
    const platformText = { ...(piece.postX ? { x: piece.postX } : {}), ...(piece.postLinkedin ? { linkedin: piece.postLinkedin } : {}) };
    const now = Date.now();
    await ctx.db.insert("drafts", {
      owner,
      title: piece.title,
      text: "",
      ...(Object.keys(platformText).length > 0 ? { platformText } : {}),
      media,
      ...(cover ? { cover } : {}),
      accountIds: [],
      piece: {
        slug: piece.slug, kind: piece.kind, series: piece.series, topic: piece.topic, hook: piece.prompt, notes: piece.notes, stage: piece.stage, position, files, releases: piece.releases,
      },
      createdAt: now,
      // Drafts are listed newest first, and the library has its own order.
      updatedAt: atTop ? now : now - position * 1000,
    });
    return { added: true };
  },
});

/**
 * Changes a piece's fields. Only a field that changed since the person started editing is a conflict; then nothing is saved.
 * What a scheduled post says, or one that is being sent, can't be changed from here.
 */
export const edit = internalMutation({
  args: { owner: v.string(), slug: v.string(), base: v.record(v.string(), v.string()), next: v.record(v.string(), v.string()) },
  handler: async (ctx, { owner, slug, base, next }): Promise<{ status: "missing" | "conflict" | "busy" } | { status: "saved"; piece: CatalogPiece }> => {
    const draft = await findPiece(ctx, owner, slug);
    if (draft === null) return { status: "missing" };
    const current = toCatalog(draft);
    for (const [name, value] of Object.entries(next)) {
      if (!(EDITABLE as readonly string[]).includes(name)) throw new Error(`${name} can't be changed here.`);
      checkText(name as Editable, value);
      if (current[name as Editable] !== base[name] && current[name as Editable] !== value) return { status: "conflict" };
    }
    if (POSTED.some((name) => next[name] !== undefined && next[name] !== current[name])) {
      const deliveries = await ctx.db
        .query("draftDeliveries")
        .withIndex("by_draft", (q) => q.eq("draftId", draft._id))
        .take(40);
      if (draft.scheduledFor !== undefined || deliveries.some((delivery) => ["queued", "sending"].includes(settled(delivery, Date.now()).state))) return { status: "busy" };
    }
    const texts: Record<string, string> = { ...draft.platformText };
    for (const [field, platform] of [["postX", "x"], ["postLinkedin", "linkedin"]] as const) {
      const value = next[field];
      if (value === undefined) continue;
      if (value) texts[platform] = value;
      else delete texts[platform];
    }
    await ctx.db.patch("drafts", draft._id, {
      ...(next["title"] !== undefined ? { title: next["title"] } : {}),
      platformText: Object.keys(texts).length > 0 ? texts : undefined,
      piece: {
        ...draft.piece,
        series: next["series"] ?? draft.piece.series,
        kind: (next["kind"] as Piece["kind"] | undefined) ?? draft.piece.kind,
        topic: next["topic"] ?? draft.piece.topic,
        hook: next["prompt"] ?? draft.piece.hook,
        notes: next["notes"] ?? draft.piece.notes,
        stage: (next["stage"] as Piece["stage"] | undefined) ?? draft.piece.stage,
      },
      updatedAt: Date.now(),
    });
    return { status: "saved", piece: toCatalog((await findPiece(ctx, owner, slug))!) };
  },
});

/** Deletes a piece with its notes and the files no other piece uses. What was already posted stays where it is. */
export const remove = internalMutation({
  args: { owner: v.string(), slug: v.string() },
  handler: async (ctx, args) => {
    const draft = await findPiece(ctx, args.owner, args.slug);
    if (draft === null) return { removed: false };
    await removeFor(ctx, args.owner, draft._id, true);
    return { removed: true };
  },
});

/** Keeps a picture or video that was added to a piece's notes. The same file twice is stored once, and each piece that uses it says so. */
export const addNoteFile = internalMutation({
  args: { owner: v.string(), slug: v.string(), name: v.string(), receipt: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const draft = await findPiece(ctx, args.owner, args.slug);
    if (draft === null) throw new Error("Piece not found.");
    if (!validFileName(args.name)) throw new Error("Not a file name.");
    if (draft.piece.files.some((held) => held.name === args.name)) return null;
    const known = (await allPieces(ctx, args.owner)).flatMap((other) => other.piece.files).find((held) => held.name === args.name);
    const stored = known ?? (args.receipt ? await claimUpload(ctx, args.owner, args.receipt) : null);
    if (stored === null) throw new Error("File not found.");
    const added = { name: args.name, role: "note" as const, text: "", storageId: stored.storageId, mimeType: stored.mimeType, byteSize: stored.byteSize };
    await ctx.db.patch("drafts", draft._id, { piece: { ...draft.piece, files: [...draft.piece.files, added] } });
    return null;
  },
});

export const uploadLink = internalMutation({
  args: { owner: v.string() },
  handler: async (ctx, args) => await newUpload(ctx, args.owner),
});

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Whose library this is, or null when the caller doesn't hold the secret. */
async function ownerFor(ctx: ActionCtx, request: Request): Promise<string | null> {
  const secret = process.env.LIBRARY_SECRET?.trim();
  const email = process.env.LIBRARY_OWNER_EMAIL?.trim();
  if (!secret || secret.length < 32 || !email || !same(request.headers.get("authorization") ?? "", `Bearer ${secret}`)) return null;
  return await ctx.runQuery(internal.profiles.ownerByEmail, { email });
}

/** GET /library is the catalog. GET /library?file=name says where one file is. */
export const read = httpAction(async (ctx, request) => {
  const owner = await ownerFor(ctx, request);
  if (owner === null) return answer({ error: "Not found." }, 404);
  const name = new URL(request.url).searchParams.get("file");
  if (name === null) return answer({ pieces: await ctx.runQuery(internal.library.list, { owner }) });
  const found = await ctx.runQuery(internal.library.file, { owner, name });
  return found === null ? answer({ error: "Not found." }, 404) : answer(found);
});

/** POST /library with an `action`: edit, upload (a link that takes one file), note (keeps an uploaded file), add or remove. */
export const write = httpAction(async (ctx, request) => {
  const owner = await ownerFor(ctx, request);
  if (owner === null) return answer({ error: "Not found." }, 404);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return answer({ error: "Send JSON." }, 400);
  }
  if (typeof body !== "object" || body === null || !("action" in body)) return answer({ error: "Say which action." }, 400);
  const { action, ...args } = body as { action: unknown } & Record<string, unknown>;
  try {
    // The functions check every argument themselves.
    if (action === "upload") return answer({ url: await ctx.runMutation(internal.library.uploadLink, { owner }) });
    if (action === "add") return answer(await ctx.runMutation(internal.library.add, { ...(args as never as Omit<typeof internal.library.add._args, "owner">), owner }));
    if (action === "note") return answer(await ctx.runMutation(internal.library.addNoteFile, { ...(args as never as Omit<typeof internal.library.addNoteFile._args, "owner">), owner }));
    if (action === "remove") {
      const result = await ctx.runMutation(internal.library.remove, { ...(args as never as Omit<typeof internal.library.remove._args, "owner">), owner });
      return answer(result, result.removed ? 200 : 404);
    }
    if (action === "edit") {
      const result = await ctx.runMutation(internal.library.edit, { ...(args as never as Omit<typeof internal.library.edit._args, "owner">), owner });
      return answer(result, result.status === "missing" ? 404 : result.status === "conflict" ? 409 : result.status === "busy" ? 423 : 200);
    }
    return answer({ error: "Unknown action." }, 400);
  } catch (error) {
    console.error("library", String(action), String(error));
    return answer({ error: error instanceof Error ? error.message : "Failed." }, 400);
  }
});
