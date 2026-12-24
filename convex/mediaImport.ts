import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { askWorker } from "./lib/fileStore";
import { enforceRateLimit } from "./lib/rateLimits";

type Attached = { storageId: string; kind: "image" | "video"; mimeType: string; byteSize: number; filename: string | null; url: string | null };

function nameIn(url: string): string | undefined {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "") || undefined;
  } catch {
    return undefined;
  }
}

/** Stores an image or video from a public link, ready to attach to a draft. The Worker fetches it, so its bytes never pass through here. */
export const fromUrl = internalAction({
  args: { owner: v.string(), url: v.string(), filename: v.optional(v.string()) },
  handler: async (ctx, args): Promise<Attached> => {
    await enforceRateLimit(ctx, "mediaImport", args.owner);
    const uploadUrl: string = await ctx.runMutation(internal.media.uploadUrlInternal, { owner: args.owner });
    const key = new URL(uploadUrl).pathname.split("/").pop();
    const response = await askWorker("internal/import", { method: "POST", body: { url: args.url, key } });
    const answer = (await response.json().catch(() => null)) as { storageId?: string; url?: string; error?: string } | null;
    if (!response.ok || !answer?.storageId) throw new Error(answer?.error ?? "That link could not be fetched.");
    // A short link redirects to the file, and that last address carries its name.
    const filename = args.filename ?? nameIn(answer.url ?? args.url);
    return await ctx.runMutation(internal.media.attachInternal, { owner: args.owner, storageId: answer.storageId, ...(filename ? { filename } : {}) });
  },
});
