"use node";

import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import { readFile } from "./lib/fileStore";
import { drawSlide } from "./lib/slides";

const MAX_PICTURE_BYTES = 10 * 1024 * 1024;

/** Draws words over one of the owner's pictures and stores the result as a new upload, the way an app's upload is stored. */
export const draw = internalAction({
  args: { owner: v.string(), mediaId: v.string(), text: v.string() },
  handler: async (ctx, args): Promise<{ storageId: string; byteSize: number }> => {
    const picture: { storageId: string; mimeType: string; byteSize: number } = await ctx.runMutation(internal.media.attachInternal, { owner: args.owner, storageId: args.mediaId });
    if (picture.mimeType !== "image/jpeg" && picture.mimeType !== "image/png") throw new Error("A slide's picture has to be a JPEG or PNG.");
    if (picture.byteSize > MAX_PICTURE_BYTES) throw new Error("A slide's picture can be up to 10 MB.");
    const file = await readFile(ctx, picture.storageId);
    if (file === null) throw new Error("That picture is missing. Upload it again.");
    const slide = await drawSlide(args.text, { base64: Buffer.from(await file.arrayBuffer()).toString("base64"), mimeType: picture.mimeType });
    const url: string = await ctx.runMutation(internal.media.uploadUrlInternal, { owner: args.owner });
    const response = await fetch(url, { method: "POST", headers: { "content-type": "image/jpeg" }, body: slide });
    if (!response.ok) throw new Error("The slide couldn't be stored. Try again.");
    const { storageId } = (await response.json()) as { storageId: string };
    return await ctx.runMutation(internal.media.attachInternal, { owner: args.owner, storageId, filename: "slide.jpg" });
  },
});
