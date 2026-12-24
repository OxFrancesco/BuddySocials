/**
 * Stores BuddySocials' files in R2 and serves them, so none of their bytes go through Convex.
 *
 *   POST   /upload/<key>?expires&signature         takes a file of up to 100 MB, answers {"storageId": receipt}
 *   POST   …&step=start | &step=finish&uploadId    the same for a larger file, sent in parts
 *   PUT    …&uploadId&part                         one part
 *   GET    /<key>                                  the file, whole or a range. The key is the secret, as with any share link
 *   DELETE /<key>, POST /internal/copy, /internal/import, /internal/send    for the backend only, with the shared secret
 */
import { receipt, same, uploadAllowed, validKey } from "../shared/files";
import { MAX_IMAGE_BYTES, MAX_VIDEO_BYTES, mediaKindOf } from "../shared/drafts";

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
  put(key: string, body: ReadableStream | Uint8Array | null, options: PutOptions): Promise<Stored | null>;
  delete(key: string): Promise<void>;
  createMultipartUpload(key: string, options: PutOptions): Promise<{ uploadId: string }>;
  resumeMultipartUpload(key: string, uploadId: string): {
    uploadPart(part: number, body: ReadableStream | Uint8Array): Promise<Part>;
    complete(parts: Part[]): Promise<Stored>;
    abort(): Promise<void>;
  };
};
type Env = { FILES: Bucket; MEDIA_SECRET: string };

declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(length: number);
}

/** Uploads only go to the platforms' own upload hosts, whatever the backend asks for. */
const UPLOAD_HOSTS = /^(www\.googleapis\.com|www\.linkedin\.com|open-upload(-[a-z0-9]+)*\.tiktokapis\.com)$/;
/** Imports are held in memory a part at a time, and all requests share 128 MB. R2 wants at least 5 MiB. */
const IMPORT_PART_BYTES = 8 * 1024 * 1024;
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

/** A public web address, or null. Addresses inside a private network can't be reached from Cloudflare; these are refused by name too. */
function publicLink(raw: string, base?: URL): URL | null {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const literal = /^[0-9.]+$/.test(host) || host.includes(":");
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  return literal || !host.includes(".") || /\.(localhost|local|internal)$/.test(host) ? null : url;
}

/** Stores an image or video from a public link and answers with its receipt, as an upload does. */
async function bring(env: Env, { url, key }: { url: string; key: string }): Promise<Response> {
  // Whatever isn't stored is let go, so a refused download doesn't keep running.
  const give = async (status: number, error: string) => {
    await (reader ? reader.cancel() : source?.body?.cancel())?.catch(() => undefined);
    await multipart?.abort().catch(() => undefined);
    return refuse(status, error);
  };
  const unreachable = () => give(502, "That link could not be fetched.");
  if (!validKey(key)) return refuse(400, "Not a file's key.");
  if ((await env.FILES.head(key)) !== null) return refuse(409, "This upload link was already used.");
  const signal = AbortSignal.timeout(120_000);
  let target = publicLink(url);
  let source: Response | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let multipart: ReturnType<Bucket["resumeMultipartUpload"]> | null = null;
  try {
    // Redirects are followed by hand so each address is checked, not only the first.
    for (let hop = 0; hop < 5 && source === null; hop++) {
      if (target === null) return refuse(400, "url must be a public https link.");
      const answer: Response = await fetch(target, { redirect: "manual", signal, headers: { "user-agent": "Mozilla/5.0 (compatible; MediaImport/1.0)" } });
      const next = answer.status >= 300 && answer.status < 400 ? answer.headers.get("location") : null;
      if (next === null) {
        source = answer;
        break;
      }
      await answer.body?.cancel();
      target = publicLink(next, target);
    }
    if (!source?.ok || source.body === null || target === null) return await unreachable();
    const mimeType = (source.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const kind = TYPE.test(mimeType) ? mediaKindOf(mimeType) : null;
    if (kind === null) return await give(415, "That link is not an image or a video.");
    const [limit, tooBig] = kind === "image" ? [MAX_IMAGE_BYTES, "Images can be up to 20 MB."] : [MAX_VIDEO_BYTES, "Videos can be up to 200 MB."];
    if (Number(source.headers.get("content-length") ?? 0) > limit) return await give(413, tooBig);

    // Links don't always say how long the file is, and R2 has to know, so it is stored a full part at a time.
    const options = { httpMetadata: { contentType: mimeType } };
    const part = new Uint8Array(IMPORT_PART_BYTES);
    const parts: Part[] = [];
    let [filled, byteSize] = [0, 0];
    reader = source.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      byteSize += value.length;
      if (byteSize > limit) return await give(413, tooBig);
      for (let from = 0; from < value.length; ) {
        const piece = value.subarray(from, from + part.length - filled);
        part.set(piece, filled);
        filled += piece.length;
        from += piece.length;
        if (filled < part.length) continue;
        multipart ??= env.FILES.resumeMultipartUpload(key, (await env.FILES.createMultipartUpload(key, options)).uploadId);
        parts.push(await multipart.uploadPart(parts.length + 1, part));
        filled = 0;
      }
    }
    if (byteSize === 0) return await unreachable();
    if (multipart === null) await env.FILES.put(key, part.subarray(0, filled), options);
    else {
      if (filled > 0) parts.push(await multipart.uploadPart(parts.length + 1, part.subarray(0, filled)));
      await multipart.complete(parts);
    }
    return json({ storageId: await receipt(env.MEDIA_SECRET, { key, byteSize, mimeType, sha256: null }), url: target.toString() });
  } catch (error) {
    console.error("import", String(error));
    return await unreachable();
  }
}

/** Sends bytes `start` up to `end` of a file to a platform's upload link and says what the platform answered. */
async function send(env: Env, { key, start, end, url, headers }: { key: string; start: number; end: number; url: string; headers: Record<string, string> }) {
  const target = publicLink(url);
  if (target === null || !UPLOAD_HOSTS.test(target.hostname)) return refuse(400, "Not a platform's upload link.");
  const file = await env.FILES.get(key, { range: { offset: start, length: end - start } });
  if (file?.body === undefined || end > file.size) return refuse(404, "File not found.");
  // YouTube answers every piece but the last with 308, which fetch would otherwise follow as a redirect.
  const answer = await fetch(target, { method: "PUT", headers, body: file.body.pipeThrough(new FixedLengthStream(end - start)), redirect: "manual" });
  return json({ status: answer.status, body: await answer.text(), etag: answer.headers.get("etag") });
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
    if (request.method === "POST" && second === "import") return await bring(env, await request.json());
    if (request.method === "POST" && second === "send") return await send(env, await request.json());
    return refuse(404, "Not found.");
  },
};
