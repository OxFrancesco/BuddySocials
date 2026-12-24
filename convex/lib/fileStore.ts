import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import { fileKey } from "../../shared/files";

/**
 * Files live in Cloudflare R2 behind the Worker in `media-worker/`. IDs that don't start with "r2_" are
 * from when files were kept in Convex storage; `files.moveToR2` brings those over.
 */

export function mediaBase(): string {
  const url = process.env.MEDIA_URL?.trim().replace(/\/+$/, "");
  if (!url) throw new Error("File storage isn't set up on this server.");
  return url;
}

export function mediaSecret(): string {
  const secret = process.env.MEDIA_SECRET?.trim();
  if (!secret) throw new Error("File storage isn't set up on this server.");
  return secret;
}

/** A link to the file. It keeps working until the file is deleted, and nobody can guess it. */
export async function fileUrl(ctx: Pick<QueryCtx | ActionCtx, "storage">, storageId: string): Promise<string | null> {
  const key = fileKey(storageId);
  return key === null ? await ctx.storage.getUrl(storageId as Id<"_storage">) : `${mediaBase()}/${key}`;
}

/** Loads a file into this server, or only its first `bytes`. To pass a file on to a platform, use `rangeSender` or its link instead. */
export async function readFile(ctx: ActionCtx, storageId: string, bytes?: number): Promise<Blob | null> {
  const url = await fileUrl(ctx, storageId);
  const response = url === null ? null : await fetch(url, bytes ? { headers: { range: `bytes=0-${bytes - 1}` } } : undefined);
  if (response === null || response.status === 404) return null;
  if (!response.ok) throw new Error("An attachment couldn't be read from storage. Try again.");
  return await response.blob();
}

export async function dropFile(ctx: MutationCtx, storageId: string): Promise<void> {
  const key = fileKey(storageId);
  if (key !== null) {
    await ctx.scheduler.runAfter(0, internal.files.remove, { key });
    return;
  }
  const id = storageId as Id<"_storage">;
  if ((await ctx.db.system.get("_storage", id)) !== null) await ctx.storage.delete(id);
}

export async function askWorker(path: string, init: { method: "POST" | "DELETE"; body?: unknown }): Promise<Response> {
  return await fetch(`${mediaBase()}/${path}`, {
    method: init.method,
    headers: { authorization: `Bearer ${mediaSecret()}`, "content-type": "application/json" },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

/** Sends bytes `start` up to `end` of one file to a platform's upload link. */
export type SendRange = (range: { start: number; end: number }, url: string, headers: Record<string, string>) => Promise<{ status: number; body: string; etag?: string | null }>;

/** The Worker does the sending, so the file goes from Cloudflare to the platform and never through Convex. */
export function rangeSender(storageId: string): SendRange {
  return async ({ start, end }, url, headers) => {
    const key = fileKey(storageId);
    const response = key === null ? null : await askWorker("internal/send", { method: "POST", body: { key, start, end, url, headers } });
    if (response === null || response.status === 404) throw new Error("An attachment is missing. Add it to the draft again.");
    if (response.status === 400) throw new Error("The platform gave an upload link outside its own servers, so the file wasn't sent.");
    if (!response.ok) throw new Error("The file couldn't be read from storage. Try again.");
    return (await response.json()) as Awaited<ReturnType<SendRange>>;
  };
}
