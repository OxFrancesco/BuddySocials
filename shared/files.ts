/**
 * How the backend, the apps and the Cloudflare Worker in `media-worker/` name and sign stored files.
 * Files live in R2. A file's ID is "r2_" and its key; the key is long and random, so its link can't be guessed.
 */

export const FILE_PREFIX = "r2_";
/** Cloudflare refuses request bodies over 100 MB, so anything larger goes up in parts. */
export const SINGLE_UPLOAD_BYTES = 95_000_000;
/** R2 wants every part but the last to be the same size, at least 5 MiB. */
export const PART_BYTES = 32 * 1024 * 1024;

const HOUR = 3_600_000;

export type StoredFile = { storageId: string; key: string; byteSize: number; mimeType: string; sha256: string | null };

export function fileKey(storageId: string): string | null {
  return storageId.startsWith(FILE_PREFIX) ? storageId.slice(FILE_PREFIX.length) : null;
}

export function validKey(key: string): boolean {
  return /^[0-9a-f]{48}$/.test(key);
}

export async function sign(secret: string, ...parts: (string | number)[]): Promise<string> {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", bytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, bytes.encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(mac), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Compares without stopping at the first difference, so timing says nothing about the right answer. */
export function same(a: string, b: string): boolean {
  let difference = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return difference === 0;
}

/** A link that takes one file for one key, for an hour. */
export async function uploadUrl(base: string, secret: string, key: string, now: number): Promise<string> {
  const expires = now + HOUR;
  return `${base}/upload/${key}?expires=${expires}&signature=${await sign(secret, "upload", key, expires)}`;
}

export async function uploadAllowed(secret: string, key: string, params: URLSearchParams, now: number): Promise<boolean> {
  const expires = Number(params.get("expires"));
  return validKey(key) && expires > now && same(params.get("signature") ?? "", await sign(secret, "upload", key, expires));
}

/** What the Worker hands back after an upload: the file's ID with its real size and type, signed so nobody can make them up. */
export async function receipt(secret: string, file: Omit<StoredFile, "storageId">): Promise<string> {
  const facts = `${file.byteSize}~${file.mimeType}~${file.sha256 ?? ""}`;
  return `${FILE_PREFIX}${file.key}~${facts}~${await sign(secret, "stored", file.key, facts)}`;
}

export async function readReceipt(secret: string, value: string): Promise<StoredFile | null> {
  const [storageId = "", size, mimeType, sha256, signature] = value.split("~");
  const key = fileKey(storageId);
  if (key === null || !validKey(key) || signature === undefined) return null;
  if (!same(signature, await sign(secret, "stored", key, `${size}~${mimeType}~${sha256}`))) return null;
  return { storageId, key, byteSize: Number(size), mimeType: mimeType!, sha256: sha256 || null };
}
