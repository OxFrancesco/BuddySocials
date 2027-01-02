import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { FILE_PATH } from "../../shared/library";

export type Filed = Doc<"drafts"> & { piece: NonNullable<Doc<"drafts">["piece"]> };

/** Everyone's pieces are few: a library is looked through by hand. */
const MOST = 500;

export async function allPieces(ctx: QueryCtx, owner: string): Promise<Filed[]> {
  const drafts = await ctx.db
    .query("drafts")
    .withIndex("by_owner_and_slug", (q) => q.eq("owner", owner).gt("piece.slug", ""))
    .take(MOST);
  return (drafts as Filed[]).sort((a, b) => a.piece.position - b.piece.position);
}

const textsOf = ({ piece, platformText }: Filed) => [piece.notes, piece.hook, ...Object.values(platformText ?? {})];

/**
 * Two pieces can share a file, and one's notes can link to another's. Before a piece goes, whatever the others still use
 * is handed to one of them. Returns the storage IDs that have to stay.
 */
export async function keepShared(ctx: MutationCtx, draft: Doc<"drafts">): Promise<Set<string>> {
  const kept = new Set<string>();
  if (!draft.piece) return kept;
  const others = (await allPieces(ctx, draft.owner)).filter((other) => other._id !== draft._id);
  for (const file of draft.piece.files) {
    if (kept.has(file.storageId)) continue;
    if (others.some((other) => other.piece.files.some((held) => held.storageId === file.storageId))) {
      kept.add(file.storageId);
      continue;
    }
    const at = others.findIndex((other) => textsOf(other).some((text) => text.includes(FILE_PATH + file.name)));
    if (at === -1) continue;
    kept.add(file.storageId);
    const heir = others[at]!;
    const piece = { ...heir.piece, files: [...heir.piece.files, { ...file, role: "note" as const, text: "" }] };
    await ctx.db.patch("drafts", heir._id, { piece });
    others[at] = { ...heir, piece };
  }
  return kept;
}

/** What someone's save does to one field that may have changed elsewhere since they opened it. Throws when both changed it. */
export function merged<T>(current: T, base: T | undefined, next: T): T {
  if (base === undefined || current === base || current === next) return next;
  if (next === base) return current;
  throw new Error("This was changed somewhere else while you had it open. Copy your text, then open it again.");
}
