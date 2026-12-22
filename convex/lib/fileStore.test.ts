import { expect, test } from "bun:test";
import worker, { type Bucket } from "../../media-worker/index";
import { fileKey, readReceipt, receipt, uploadUrl } from "../../shared/files";

const MEDIA_SECRET = "s3cret";
const key = "ab".repeat(24);

/** R2 as far as the Worker uses it, in memory. */
function setup() {
  const files = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const read = (name: string) => {
    const file = files.get(name);
    return file ? { size: file.bytes.length, httpEtag: '"e"', httpMetadata: { contentType: file.contentType } } : null;
  };
  const bucket = {
    head: async (name: string) => read(name),
    get: async (name: string, options?: { range?: Headers }) => {
      const file = files.get(name);
      if (!file) return null;
      const range = options?.range?.get("range")?.match(/bytes=(\d+)-(\d*)/);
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
