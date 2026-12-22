import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { convexTest } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import rateLimiterSchema from "../node_modules/@convex-dev/rate-limiter/src/component/schema";
import { receipt } from "../shared/files";

// Deleting a file schedules a request to Cloudflare. With fake timers it never starts.
beforeAll(() => {
  jest.useFakeTimers();
  process.env.MEDIA_URL = "https://m.test/";
  process.env.MEDIA_SECRET = "s3cret";
});
afterAll(() => void jest.useRealTimers());

const modules = {
  "./_generated/api.js": () => import("./_generated/api"),
  "./drafts.ts": () => import("./drafts"),
  "./files.ts": () => import("./files"),
  "./media.ts": () => import("./media"),
};
const component = {
  "./_generated/api.ts": () => import("../node_modules/@convex-dev/rate-limiter/src/component/_generated/api"),
  "./internal.ts": () => import("../node_modules/@convex-dev/rate-limiter/src/component/internal"),
  "./time.ts": () => import("../node_modules/@convex-dev/rate-limiter/src/component/time"),
  "./lib.ts": () => import("../node_modules/@convex-dev/rate-limiter/src/component/lib"),
};

function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("rateLimiter", rateLimiterSchema, component);
  return t;
}
type T = ReturnType<typeof setup>;

/** Asks for a link and returns the receipt the Worker would give for a file sent to it. */
async function uploaded(t: T, owner: string, file = { byteSize: 1000, mimeType: "video/mp4" }) {
  const url = new URL(await t.mutation(internal.media.uploadUrlInternal, { owner }));
  expect(url.origin).toBe("https://m.test");
  return await receipt("s3cret", { key: url.pathname.split("/")[2]!, sha256: null, ...file });
}
const deletions = (t: T) =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) => job.name.startsWith("files")).length);

test("an upload is claimed by its owner with the Worker's size and type, and saving keeps it", async () => {
  const t = setup();
  const id = await uploaded(t, "me");
  await expect(t.mutation(internal.media.attachInternal, { owner: "you", storageId: id })).rejects.toThrow("File not found.");
  const file = await t.mutation(internal.media.attachInternal, { owner: "me", storageId: id, filename: "a.mp4" });
  expect(file).toMatchObject({ kind: "video", byteSize: 1000, url: `https://m.test/${file.storageId.slice(3)}` });
  // Attaching again, by receipt or by ID, is the same file.
  expect((await t.mutation(internal.media.attachInternal, { owner: "me", storageId: id })).storageId).toBe(file.storageId);
  await expect(t.mutation(internal.media.attachInternal, { owner: "you", storageId: file.storageId })).rejects.toThrow("File not found.");

  const draftId = await t.mutation(internal.drafts.saveInternal, { owner: "me", text: "Hi", accountIds: [], mediaIds: [file.storageId] });
  const draft = await t.query(internal.drafts.getInternal, { owner: "me", draftId });
  expect(draft?.media).toMatchObject([{ storageId: file.storageId, byteSize: 1000, url: file.url }]);
  await t.mutation(internal.drafts.removeInternal, { owner: "me", draftId });
  expect(await deletions(t)).toBe(1);
});

test("files that are too large, not media, or never claimed don't stay", async () => {
  const t = setup();
  const attach = (storageId: string) => t.mutation(internal.media.attachInternal, { owner: "me", storageId });
  await expect(attach(await uploaded(t, "me", { byteSize: 21 * 1024 * 1024, mimeType: "image/jpeg" }))).rejects.toThrow("20 MB");
  await expect(attach(await uploaded(t, "me", { byteSize: 201 * 1024 * 1024, mimeType: "video/mp4" }))).rejects.toThrow("200 MB");
  await expect(attach(await uploaded(t, "me", { byteSize: 5, mimeType: "application/octet-stream" }))).rejects.toThrow("Only images and videos");
  await t.mutation(internal.media.sweep, {});
  expect(await deletions(t)).toBe(0);
  jest.setSystemTime(Date.now() + 25 * 3_600_000);
  await t.mutation(internal.media.sweep, {});
  expect(await deletions(t)).toBe(3);
  expect(await t.run((ctx) => ctx.db.query("pendingUploads").collect())).toEqual([]);
});

test("moving a file points its upload, draft, cover and build at the copy and keeps everything else", async () => {
  const t = setup();
  const { video, cover, draftId } = await t.run(async (ctx) => {
    const [video, cover, build] = await Promise.all(["v", "c", "b"].map((text) => ctx.storage.store(new Blob([text]))));
    const item = { storageId: video as string, kind: "video" as const, mimeType: "video/mp4", byteSize: 1, filename: "v.mp4" };
    const draftId = await ctx.db.insert("drafts", {
      owner: "me", text: "Hi", media: [item], cover: { storageId: cover as string, mimeType: "image/jpeg", byteSize: 1 }, accountIds: [], createdAt: 1, updatedAt: 2,
    });
    await ctx.db.insert("uploads", { owner: "me", ...item, draftId });
    await ctx.db.insert("desktopReleases", { platform: "linux-aarch64", version: "1", storageId: build as string, byteSize: 1, fileSha256: "", programSha256: "", createdAt: 1 });
    return { video: video as Id<"_storage">, cover: cover as Id<"_storage">, draftId };
  });
  expect(await t.query(internal.files.inConvex, {})).toHaveLength(3);
  await t.mutation(internal.files.moved, { from: video, to: "r2_video" });
  await t.mutation(internal.files.moved, { from: cover, to: "r2_cover" });
  const after = await t.run(async (ctx) => ({ draft: await ctx.db.get("drafts", draftId), upload: await ctx.db.query("uploads").first(), kept: await ctx.db.system.get("_storage", video) }));
  expect(after.draft).toMatchObject({ updatedAt: 2, media: [{ storageId: "r2_video", filename: "v.mp4" }], cover: { storageId: "r2_cover" } });
  expect(after.upload).toMatchObject({ storageId: "r2_video", draftId });
  expect(after.kept).not.toBeNull();
  expect(await t.query(internal.files.inConvex, {})).toHaveLength(1);
  await t.mutation(internal.files.dropOldCopy, { storageId: video });
  expect(await t.run((ctx) => ctx.db.system.get("_storage", video))).toBeNull();
});
