import { afterEach, expect, test } from "bun:test";
import worker, { type Bucket } from "../../media-worker/index";
import { fileKey, readReceipt, receipt, uploadUrl } from "../../shared/files";
import { uploadToLinkedIn } from "../social/linkedinUpload";
import { rangeSender } from "./fileStore";

const MEDIA_SECRET = "s3cret";
const key = "ab".repeat(24);
const realFetch = globalThis.fetch;
afterEach(() => void (globalThis.fetch = realFetch));
/** Answers every request the code under test makes to the internet. */
const internet = (answer: (request: Request) => Response | Promise<Response>) =>
  void (globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => await answer(new Request(input, init))) as typeof fetch);

/** R2 as far as the Worker uses it, in memory. */
function setup() {
  const files = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const parts = new Map<number, Uint8Array>();
  const read = (name: string) => {
    const file = files.get(name);
    return file ? { size: file.bytes.length, httpEtag: '"e"', httpMetadata: { contentType: file.contentType } } : null;
  };
  const bucket = {
    head: async (name: string) => read(name),
    get: async (name: string, options?: { range?: Headers | { offset: number; length: number } }) => {
      const file = files.get(name);
      if (!file) return null;
      if (options?.range && "offset" in options.range) {
        const { offset, length } = options.range;
        return { ...read(name)!, body: new Response(file.bytes.slice(offset, offset + length)).body! };
      }
      const range = (options?.range as Headers | undefined)?.get("range")?.match(/bytes=(\d+)-(\d*)/);
      if (!range) return { ...read(name)!, body: new Response(file.bytes.slice()).body! };
      const offset = Number(range[1]);
      const length = (range[2] ? Number(range[2]) + 1 : file.bytes.length) - offset;
      return { ...read(name)!, range: { offset, length }, body: new Response(file.bytes.slice(offset, offset + length)).body! };
    },
    put: async (name: string, body: ReadableStream, options: { httpMetadata: { contentType: string } }) => {
      if (files.has(name)) return null;
      files.set(name, { bytes: new Uint8Array(await new Response(body).arrayBuffer()), contentType: options.httpMetadata.contentType });
      return read(name);
    },
    delete: async (name: string) => void files.delete(name),
    createMultipartUpload: async (_name: string, options: { httpMetadata: { contentType: string } }) => ({ uploadId: options.httpMetadata.contentType }),
    resumeMultipartUpload: (name: string, contentType: string) => ({
      uploadPart: async (partNumber: number, body: Uint8Array) => {
        parts.set(partNumber, body.slice());
        return { partNumber, etag: "" };
      },
      complete: async (list: { partNumber: number }[]) => {
        files.set(name, { bytes: new Uint8Array(Buffer.concat(list.map((part) => parts.get(part.partNumber)!))), contentType });
        return read(name);
      },
      abort: async () => parts.clear(),
    }),
  } as unknown as Bucket;
  const ask = (url: string, init?: RequestInit) => worker.fetch(new Request(url, init), { FILES: bucket, MEDIA_SECRET });
  return { files, ask };
}

test("a receipt can't be changed or made up", async () => {
  const file = { key, byteSize: 5, mimeType: "video/mp4", sha256: null };
  const signed = await receipt(MEDIA_SECRET, file);
  expect(await readReceipt(MEDIA_SECRET, signed)).toEqual({ ...file, storageId: `r2_${key}` });
  expect(await readReceipt(MEDIA_SECRET, signed.replace("~5~", "~9~"))).toBeNull();
  expect(await readReceipt("other", signed)).toBeNull();
  expect(await readReceipt(MEDIA_SECRET, `r2_${key}`)).toBeNull();
  expect(fileKey("kg2abc")).toBeNull();
});

test("an upload link takes one file, once, and the file is served whole or in part", async () => {
  const { ask } = setup();
  const url = await uploadUrl("https://m.test", MEDIA_SECRET, key, Date.now());
  const headers = { "content-type": "video/mp4" };
  const stored = (await (await ask(url, { method: "POST", headers, body: "hello" })).json()) as { storageId: string };
  expect(await readReceipt(MEDIA_SECRET, stored.storageId)).toMatchObject({ byteSize: 5, mimeType: "video/mp4" });
  expect((await ask(url, { method: "POST", headers, body: "again" })).status).toBe(409);

  const whole = await ask(`https://m.test/${key}`);
  expect([whole.status, whole.headers.get("content-type"), await whole.text()]).toEqual([200, "video/mp4", "hello"]);
  const part = await ask(`https://m.test/${key}`, { headers: { range: "bytes=1-3" } });
  expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, "bytes 1-3/5", "ell"]);
});

test("a link that expired, was changed, or carries a web page is refused", async () => {
  const { ask, files } = setup();
  const send = (url: string, type = "video/mp4") => ask(url, { method: "POST", headers: { "content-type": type }, body: "x" });
  const url = await uploadUrl("https://m.test", MEDIA_SECRET, key, Date.now());
  expect((await send(await uploadUrl("https://m.test", MEDIA_SECRET, key, Date.now() - 2 * 3_600_000))).status).toBe(403);
  expect((await send(url.replace(key, "cd".repeat(24)))).status).toBe(403);
  expect((await send(url, "text/html")).status).toBe(415);
  expect(files.size).toBe(0);
});

test("deleting, copying and sending need the backend's secret, and only go to the platforms", async () => {
  const { ask, files } = setup();
  files.set(key, { bytes: new Uint8Array(3), contentType: "image/jpeg" });
  const authorization = `Bearer ${MEDIA_SECRET}`;
  const body = JSON.stringify({ key, start: 0, end: 3, url: "https://example.com/upload", headers: {} });
  expect((await ask(`https://m.test/${key}`, { method: "DELETE" })).status).toBe(404);
  expect((await ask("https://m.test/internal/send", { method: "POST", body })).status).toBe(404);
  expect((await ask("https://m.test/internal/send", { method: "POST", body, headers: { authorization } })).status).toBe(400);
  expect(files.size).toBe(1);
  expect((await ask(`https://m.test/${key}`, { method: "DELETE", headers: { authorization } })).status).toBe(200);
  expect(files.size).toBe(0);
});

test("a link is stored whole whatever its length, and only public links to media are fetched", async () => {
  const { ask, files } = setup();
  const bring = async (url: string) => {
    files.clear();
    const headers = { authorization: `Bearer ${MEDIA_SECRET}` };
    const response = await ask("https://m.test/internal/import", { method: "POST", headers, body: JSON.stringify({ url, key }) });
    return { status: response.status, ...((await response.json()) as { storageId?: string; error?: string }) };
  };
  // Two full parts and a bit, sent in uneven pieces and without a length, as many servers do.
  const video = new Uint8Array(20_000_000).map((_, index) => index % 251);
  const asked: string[] = [];
  internet((request) => {
    asked.push(request.url);
    const { pathname } = new URL(request.url);
    if (pathname === "/moved") return new Response(null, { status: 302, headers: { location: "/video.mp4" } });
    if (pathname === "/inside") return new Response(null, { status: 302, headers: { location: "https://169.254.169.254/secrets" } });
    if (pathname === "/page") return new Response("hi", { headers: { "content-type": "text/html" } });
    if (pathname === "/endless") {
      return new Response(new ReadableStream({ pull: (out) => out.enqueue(new Uint8Array(8_000_000)) }), { headers: { "content-type": "image/png" } });
    }
    let at = 0;
    const pull = (out: ReadableStreamDefaultController) => (at < video.length ? out.enqueue(video.slice(at, (at += 7_654_321))) : out.close());
    return new Response(new ReadableStream({ pull }), { headers: { "content-type": "video/mp4; x=y" } });
  });

  const stored = await bring("https://a.test/moved");
  expect(await readReceipt(MEDIA_SECRET, stored.storageId!)).toMatchObject({ key, byteSize: video.length, mimeType: "video/mp4" });
  expect(Buffer.compare(files.get(key)!.bytes, video)).toBe(0);
  expect(await bring("https://a.test/inside")).toMatchObject({ status: 400 });
  expect(await bring("https://a.test/page")).toMatchObject({ status: 415 });
  expect(await bring("https://a.test/endless")).toMatchObject({ status: 413, error: "Images can be up to 20 MB." });
  expect(files.size).toBe(0);
  asked.length = 0;
  for (const url of ["http://a.test/v", "https://10.0.0.1/v", "https://[::1]/v", "https://localhost/v", "https://db.internal/v", "https://me:pw@a.test/v", "nonsense"]) {
    expect(await bring(url)).toMatchObject({ status: 400 });
  }
  expect(asked).toEqual([]);
});

test("LinkedIn gets every byte of a video from the Worker, in its own parts, and each part's receipt back", async () => {
  process.env.MEDIA_URL = "https://m.test";
  process.env.MEDIA_SECRET = MEDIA_SECRET;
  const { ask, files } = setup();
  const video = new Uint8Array(100_000).map((_, index) => index % 251);
  files.set(key, { bytes: video, contentType: "video/mp4" });
  const received: Uint8Array[] = [];
  let finished: unknown = null;
  // The runtime's own FixedLengthStream only exists on Cloudflare.
  (globalThis as Record<string, unknown>)["FixedLengthStream"] ??= class extends TransformStream {
    constructor() {
      super();
    }
  };
  internet(async (request) => {
    const url = new URL(request.url);
    if (url.host === "m.test") return await ask(request.url, { method: request.method, headers: request.headers, body: await request.text() });
    if (url.host === "www.linkedin.com") {
      expect(request.headers.get("authorization")).toBeNull();
      received[Number(url.searchParams.get("part"))] = new Uint8Array(await request.arrayBuffer());
      return new Response(null, { status: 201, headers: { etag: `"tag${url.searchParams.get("part")}"` } });
    }
    const body = (await request.json()) as Record<string, unknown>;
    if (url.search.includes("finalize")) {
      finished = body;
      return new Response(null, { status: 200 });
    }
    expect(body).toMatchObject({ initializeUploadRequest: { owner: "urn:li:person:me", fileSizeBytes: 100_000 } });
    const part = (index: number, firstByte: number, lastByte: number) => ({ uploadUrl: `https://www.linkedin.com/dms-uploads/x?part=${index}`, firstByte, lastByte });
    return Response.json({ value: { video: "urn:li:video:1", uploadToken: "", uploadInstructions: [part(0, 0, 59_999), part(1, 60_000, 99_999)] } });
  });
  const file = { send: rangeSender(`r2_${key}`), kind: "video" as const, byteSize: video.length, mimeType: "video/mp4" };
  expect(await uploadToLinkedIn(file, "urn:li:person:me", "token")).toBe("urn:li:video:1");
  expect(Buffer.compare(Buffer.concat(received), video)).toBe(0);
  expect(finished).toEqual({ finalizeUploadRequest: { video: "urn:li:video:1", uploadToken: "", uploadedPartIds: ["tag0", "tag1"] } });
  // A plan that leaves bytes out is refused before anything is sent.
  await expect(uploadToLinkedIn({ ...file, byteSize: 100_001 }, "urn:li:person:me", "token")).rejects.toThrow();
});
