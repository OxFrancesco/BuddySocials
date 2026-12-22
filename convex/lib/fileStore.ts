import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import { fileKey, PART_BYTES, SINGLE_UPLOAD_BYTES } from "../../shared/files";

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

export async function readFile(ctx: ActionCtx, storageId: string): Promise<Blob | null> {
  const url = await fileUrl(ctx, storageId);
  const response = url === null ? null : await fetch(url);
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
export type SendRange = (range: { start: number; end: number }, url: string, headers: Record<string, string>) => Promise<{ status: number; body: string }>;

/** The Worker does the sending, so the video goes from Cloudflare to the platform and never through Convex. */
export function rangeSender(storageId: string): SendRange {
  return async ({ start, end }, url, headers) => {
    const key = fileKey(storageId);
    const response = key === null ? null : await askWorker("internal/send", { method: "POST", body: { key, start, end, url, headers } });
    if (!response?.ok) throw new Error("The video couldn't be read from storage. Publish again.");
    return (await response.json()) as { status: number; body: string };
  };
}

/** Stores bytes this server already holds and returns the Worker's receipt for them. */
export async function storeBytes(uploadUrl: string, bytes: Uint8Array<ArrayBuffer>, mimeType: string): Promise<string> {
  const ask = async (query: string, method: "POST" | "PUT", body: BodyInit, type = mimeType) => {
    const response = await fetch(`${uploadUrl}${query}`, { method, headers: { "content-type": type }, body });
    if (!response.ok) throw new Error("The file couldn't be stored. Try again.");
    return (await response.json()) as Record<string, unknown>;
  };
  if (bytes.byteLength <= SINGLE_UPLOAD_BYTES) return String((await ask("", "POST", bytes))["storageId"]);
  const upload = `&uploadId=${encodeURIComponent(String((await ask("&step=start", "POST", ""))["uploadId"]))}`;
  const parts: unknown[] = [];
  for (let from = 0; from < bytes.byteLength; from += PART_BYTES) {
    parts.push(await ask(`${upload}&part=${parts.length + 1}`, "PUT", bytes.subarray(from, from + PART_BYTES)));
  }
  return String((await ask(`${upload}&step=finish`, "POST", JSON.stringify({ parts }), "application/json"))["storageId"]);
}
