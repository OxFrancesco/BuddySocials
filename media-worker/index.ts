/**
 * Stores BuddySocials' files in R2 and serves them, so none of their bytes go through Convex.
 *
 *   POST   /upload/<key>?expires&signature         takes a file of up to 100 MB, answers {"storageId": receipt}
 *   POST   …&step=start | &step=finish&uploadId    the same for a larger file, sent in parts
 *   PUT    …&uploadId&part                         one part
 *   GET    /<key>                                  the file, whole or a range. The key is the secret, as with any share link
 *   DELETE /<key>, POST /internal/copy, /internal/send    for the backend only, with the shared secret
 */
import { receipt, same, uploadAllowed, validKey } from "../shared/files";
import { MAX_VIDEO_BYTES } from "../shared/drafts";

type Stored = {
  size: number;
  httpEtag: string;
  range?: { offset?: number; length?: number; suffix?: number };
  body?: ReadableStream;
  httpMetadata?: { contentType?: string };
};
type Part = { partNumber: number; etag: string };
type PutOptions = { httpMetadata: { contentType: string }; sha256?: string; onlyIf?: Headers };
/** The parts of R2's binding used here: https://developers.cloudflare.com/r2/api/workers/workers-api-reference/ */
export type Bucket = {
  head(key: string): Promise<Stored | null>;
  get(key: string, options?: { range?: Headers | { offset: number; length: number } }): Promise<Stored | null>;
  put(key: string, body: ReadableStream | ArrayBuffer | null, options: PutOptions): Promise<Stored | null>;
  delete(key: string): Promise<void>;
  createMultipartUpload(key: string, options: PutOptions): Promise<{ uploadId: string }>;
  resumeMultipartUpload(key: string, uploadId: string): {
    uploadPart(part: number, body: ReadableStream | ArrayBuffer): Promise<Part>;
    complete(parts: Part[]): Promise<Stored>;
  };
};
type Env = { FILES: Bucket; MEDIA_SECRET: string };

declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(length: number);
}

/** Uploads only go to the platforms' own upload hosts, whatever the backend asks for. */
const UPLOAD_HOSTS = /^(www\.googleapis\.com|open-upload(-[a-z0-9]+)*\.tiktokapis\.com)$/;
const TYPE = /^((image|video)\/[\w.+-]+|application\/octet-stream)$/;

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
const refuse = (status: number, error: string) => json({ error }, status);

async function serve(request: Request, bucket: Bucket, key: string): Promise<Response> {
  const ranged = request.headers.has("range");
  let file: Stored | null;
  try {
    file = request.method === "HEAD" ? await bucket.head(key) : await bucket.get(key, ranged ? { range: request.headers } : undefined);
  } catch {
    return refuse(416, "That range is outside the file.");
  }
  if (file === null) return refuse(404, "File not found.");
  const headers = new Headers({
    "content-type": file.httpMetadata?.contentType ?? "application/octet-stream",
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=31536000, immutable",
    etag: file.httpEtag,
    // An uploaded file is only ever a file, never a page that runs on this domain.
    "content-security-policy": "sandbox; default-src 'none'",
    "x-content-type-options": "nosniff",
  });
  if (request.method === "HEAD" || !ranged || file.range === undefined) {
    headers.set("content-length", String(file.size));
    return new Response(request.method === "HEAD" ? null : file.body, { headers });
  }
  const offset = file.range.suffix !== undefined ? Math.max(0, file.size - file.range.suffix) : (file.range.offset ?? 0);
  const length = file.range.suffix !== undefined ? file.size - offset : (file.range.length ?? file.size - offset);
  headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${file.size}`);
  headers.set("content-length", String(length));
  return new Response(file.body, { status: 206, headers });
}

async function upload(request: Request, env: Env, key: string, params: URLSearchParams): Promise<Response> {
  if (!(await uploadAllowed(env.MEDIA_SECRET, key, params, Date.now()))) return refuse(403, "This upload link has expired. Ask for a new one.");
  const mimeType = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const uploadId = params.get("uploadId");
  const step = params.get("step");

  if (request.method === "PUT") {
    const part = Number(params.get("part"));
    if (!uploadId || !request.body || !(part >= 1 && part <= 100)) return refuse(400, "Name the upload and the part.");
    return json(await env.FILES.resumeMultipartUpload(key, uploadId).uploadPart(part, request.body));
  }
  if (step === "finish") {
    if (!uploadId) return refuse(400, "Name the upload.");
    const { parts } = (await request.json()) as { parts: Part[] };
    await env.FILES.resumeMultipartUpload(key, uploadId).complete(parts);
    const file = await env.FILES.head(key);
    if (file === null) return refuse(500, "The file didn't arrive. Upload it again.");
    if (file.size > MAX_VIDEO_BYTES) {
      await env.FILES.delete(key);
      return refuse(413, "Files can be up to 200 MB.");
    }
    return json({ storageId: await receipt(env.MEDIA_SECRET, { key, byteSize: file.size, mimeType: file.httpMetadata?.contentType ?? "", sha256: null }) });
  }
  if (!TYPE.test(mimeType)) return refuse(415, "Send the file's own Content-Type, such as image/jpeg or video/mp4.");
  // A key takes one file, once: a link that leaks later can't replace what is stored.
  const options: PutOptions = { httpMetadata: { contentType: mimeType }, onlyIf: new Headers({ "if-none-match": "*" }) };
  if (step === "start") {
    if ((await env.FILES.head(key)) !== null) return refuse(409, "This upload link was already used.");
    return json({ uploadId: (await env.FILES.createMultipartUpload(key, { httpMetadata: options.httpMetadata })).uploadId });
  }
  const sha256 = request.headers.get("x-sha256");
  let file: Stored | null;
  try {
    file = await env.FILES.put(key, request.body, sha256 ? { ...options, sha256 } : options);
  } catch (error) {
    return refuse(400, `The file couldn't be stored: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (file === null) return refuse(409, "This upload link was already used.");
  return json({ storageId: await receipt(env.MEDIA_SECRET, { key, byteSize: file.size, mimeType, sha256 }) });
}

/** Brings a file over from a link. R2 refuses it unless every byte matches the checksum. */
async function copy(env: Env, { url, key, mimeType, byteSize, sha256 }: { url: string; key: string; mimeType: string; byteSize: number; sha256: string }) {
  const source = await fetch(url);
  if (!source.ok || source.body === null) return refuse(502, `The source answered ${source.status}.`);
  const file = await env.FILES.put(key, source.body.pipeThrough(new FixedLengthStream(byteSize)), { httpMetadata: { contentType: mimeType }, sha256 });
  return json({ byteSize: file?.size ?? 0 });
}

/** Sends bytes `start` up to `end` of a file to a platform's upload link and says what the platform answered. */
async function send(env: Env, { key, start, end, url, headers }: { key: string; start: number; end: number; url: string; headers: Record<string, string> }) {
  const target = new URL(url);
  if (target.protocol !== "https:" || !UPLOAD_HOSTS.test(target.hostname)) return refuse(400, "Not a platform's upload link.");
  const file = await env.FILES.get(key, { range: { offset: start, length: end - start } });
  if (file?.body === undefined || end > file.size) return refuse(404, "File not found.");
  // YouTube answers every piece but the last with 308, which fetch would otherwise follow as a redirect.
  const answer = await fetch(target, { method: "PUT", headers, body: file.body.pipeThrough(new FixedLengthStream(end - start)), redirect: "manual" });
  return json({ status: answer.status, body: await answer.text() });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const [, first = "", second = ""] = url.pathname.split("/");
    if (first === "upload" && (request.method === "POST" || request.method === "PUT")) return await upload(request, env, second, url.searchParams);
    if ((request.method === "GET" || request.method === "HEAD") && validKey(first) && !second) return await serve(request, env.FILES, first);

    const internal = first === "internal" || request.method === "DELETE";
    if (!internal || !same(request.headers.get("authorization") ?? "", `Bearer ${env.MEDIA_SECRET}`)) return refuse(404, "Not found.");
    if (request.method === "DELETE" && validKey(first)) {
      await env.FILES.delete(first);
      return json({ deleted: true });
    }
    if (request.method === "POST" && second === "copy") return await copy(env, await request.json());
    if (request.method === "POST" && second === "send") return await send(env, await request.json());
    return refuse(404, "Not found.");
  },
};
