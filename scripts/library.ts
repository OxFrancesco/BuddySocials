/**
 * Puts pieces into BuddySocials' content library, the one https://oddofrancesco.com/content shows, and checks them.
 *
 *   bun scripts/library.ts add piece.json files/      one piece, or an array of them, with the files they name
 *   bun scripts/library.ts check catalog.json files/  compares every field and every byte with what the library has
 *   bun scripts/library.ts export folder/             writes catalog.json and every file, as the old library had them
 *   bun scripts/library.ts list
 *
 * A piece looks like CatalogPiece in shared/library.ts. Its files are named "/content/media/<name>" and sit in the folder
 * under that name. A piece whose slug exists is left alone. Nothing is ever posted or scheduled from here.
 * Needs LIBRARY_SECRET: doppler run -p francescos-keys -c prd --only-secrets BUDDYSOCIALS_LIBRARY_SECRET -- …
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PART_BYTES, SINGLE_UPLOAD_BYTES } from "../shared/files";
import { filesOf, type CatalogPiece } from "../shared/library";

const site = (process.env.LIBRARY_URL ?? "https://perfect-vole-798.convex.site").replace(/\/+$/, "");
const secret = process.env.LIBRARY_SECRET ?? process.env.BUDDYSOCIALS_LIBRARY_SECRET;
if (!secret) throw new Error("Set LIBRARY_SECRET.");
const [command, source, folder = "."] = process.argv.slice(2);

const TYPES: Record<string, string> = {
  jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", webm: "video/webm",
  vtt: "text/vtt", pdf: "application/pdf", zip: "application/zip", md: "text/markdown",
};
const typeOf = (name: string) => TYPES[name.split(".").pop()!] ?? "application/octet-stream";
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function call<T>(init: { file?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(`${site}/library${init.file ? `?file=${encodeURIComponent(init.file)}` : ""}`, {
    method: init.body ? "POST" : "GET",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const answer = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? `The library answered ${response.status}.`);
  return answer;
}

async function sent(response: Response): Promise<Record<string, string>> {
  const answer = (await response.json()) as Record<string, string>;
  if (!response.ok) throw new Error(answer["error"] ?? `The upload answered ${response.status}.`);
  return answer;
}

/** Uploads one file and answers with its receipt. Only pictures and videos may go up under their own type. */
async function upload(name: string): Promise<string> {
  const bytes = await readFile(join(folder, name));
  const type = /^(image|video)\//.test(typeOf(name)) ? typeOf(name) : "application/octet-stream";
  const { url } = await call<{ url: string }>({ body: { action: "upload" } });
  const headers = { "content-type": type };
  if (bytes.length <= SINGLE_UPLOAD_BYTES) {
    return (await sent(await fetch(url, { method: "POST", headers: { ...headers, "x-sha256": sha256(bytes) }, body: bytes })))["storageId"]!;
  }
  const { uploadId } = await sent(await fetch(`${url}&step=start`, { method: "POST", headers }));
  const parts: unknown[] = [];
  for (let part = 1, at = 0; at < bytes.length; part++, at += PART_BYTES) {
    parts.push(await sent(await fetch(`${url}&uploadId=${encodeURIComponent(uploadId!)}&part=${part}`, { method: "PUT", body: bytes.subarray(at, at + PART_BYTES) })));
  }
  return (await sent(await fetch(`${url}&step=finish&uploadId=${encodeURIComponent(uploadId!)}`, { method: "POST", headers, body: JSON.stringify({ parts }) })))["storageId"]!;
}

/** Downloads one of the library's files, or null when it has none by that name. */
async function stored(name: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  const place = await call<{ url: string; mimeType: string }>({ file: name }).catch((error: Error) => {
    if (error.message === "Not found.") return null;
    throw error;
  });
  if (place === null) return null;
  const response = await fetch(place.url);
  if (!response.ok) throw new Error(`${name}: the file answered ${response.status}.`);
  return { bytes: new Uint8Array(await response.arrayBuffer()), mimeType: place.mimeType };
}

/** The same text whatever order an object's keys come in. */
const plain = (value: unknown): string =>
  JSON.stringify(value, (_, part: unknown) => (part && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part));

const pieces = async () => (await call<{ pieces: CatalogPiece[] }>()).pieces;
const wanted = async () => {
  const read = JSON.parse(await readFile(source!, "utf8")) as CatalogPiece | CatalogPiece[];
  return Array.isArray(read) ? read : [read];
};
const count = (list: CatalogPiece[]) =>
  Object.fromEntries([...new Set(list.map((piece) => `${piece.kind}, ${piece.stage}`))].sort().map((key) => [key, list.filter((piece) => `${piece.kind}, ${piece.stage}` === key).length]));

if (command === "list") {
  for (const piece of await pieces()) console.log(`${piece.stage.padEnd(9)} ${piece.kind.padEnd(8)} ${piece.slug}  ${piece.title}`);
} else if (command === "add") {
  const have = await pieces();
  for (const piece of await wanted()) {
    if (have.some((known) => known.slug === piece.slug)) {
      console.log(`there already  ${piece.slug}`);
      continue;
    }
    const names = [...new Set(filesOf(piece).map((file) => file.name))];
    for (const name of names) await stat(join(folder, name));
    const receipts: Record<string, string> = {};
    // Four at a time. Large files are held in memory while they go.
    for (let i = 0; i < names.length; i += 4) {
      await Promise.all(
        names.slice(i, i + 4).map(async (name) => {
          // A file another piece already has is shared, as long as it really is the same one.
          const known = await stored(name);
          if (known === null) receipts[name] = await upload(name);
          else if (sha256(known.bytes) !== sha256(await readFile(join(folder, name)))) throw new Error(`The library has a different file named ${name}. Rename yours.`);
        }),
      );
    }
    await call({ body: { action: "add", piece, receipts, mimeTypes: Object.fromEntries(names.map((name) => [name, typeOf(name)])) } });
    console.log(`added          ${piece.slug} (${names.length} files)`);
  }
} else if (command === "check") {
  const [old, now] = [await wanted(), await pieces()];
  const wrong: string[] = [];
  const same = (a: unknown, b: unknown) => plain(a) === plain(b);
  for (const piece of old) {
    const found = now.find((candidate) => candidate.slug === piece.slug);
    if (!found) {
      wrong.push(`${piece.slug}: missing`);
      continue;
    }
    for (const key of new Set([...Object.keys(piece), ...Object.keys(found)]) as Set<keyof CatalogPiece>) {
      if (!same(piece[key], found[key])) wrong.push(`${piece.slug}: ${key} differs`);
    }
  }
  const order = now.filter((piece) => old.some((known) => known.slug === piece.slug)).map((piece) => piece.slug);
  if (!same(order, old.map((piece) => piece.slug))) wrong.push("the order differs");
  const names = [...new Set(old.flatMap((piece) => filesOf(piece).map((file) => file.name)))];
  let [opened, size] = [0, 0];
  const queue = [...names];
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (let name = queue.pop(); name; name = queue.pop()) {
        try {
          const found = await stored(name);
          if (found === null) wrong.push(`${name}: missing`);
          else if (sha256(found.bytes) !== sha256(await readFile(join(folder, name)))) wrong.push(`${name}: the file differs`);
          else if (found.mimeType !== typeOf(name)) wrong.push(`${name}: its type is ${found.mimeType}`);
          else [opened, size] = [opened + 1, size + found.bytes.length];
        } catch (error) {
          wrong.push(`${name}: ${String(error)}`);
        }
      }
    }),
  );
  console.log("old", old.length, count(old));
  console.log("new", now.length, count(now));
  console.log(`files ${opened} of ${names.length} identical, ${Math.round(size / 1e6)} MB`);
  console.log(wrong.length === 0 ? "everything matches" : wrong.join("\n"));
  process.exitCode = wrong.length === 0 ? 0 : 1;
} else if (command === "export") {
  const [out, all] = [source!, await pieces()];
  await mkdir(join(out, "files"), { recursive: true });
  await writeFile(join(out, "catalog.json"), JSON.stringify(all, null, 2));
  const names = [...new Set(all.flatMap((piece) => filesOf(piece).map((file) => file.name)))];
  const missing: string[] = [];
  for (const name of names) {
    const found = await stored(name);
    if (found === null) missing.push(name);
    else await writeFile(join(out, "files", name), found.bytes);
  }
  console.log(`${all.length} pieces, ${names.length - missing.length} of ${names.length} files in ${out}`);
  if (missing.length > 0) {
    console.log(`named in a piece, but not in the library: ${missing.join(", ")}`);
    process.exitCode = 1;
  }
} else {
  console.log("add, check, export or list. See the top of scripts/library.ts.");
  process.exitCode = 1;
}
