"use node";

/**
 * Uploads a stored image or video to LinkedIn, which only posts media it already holds. The bytes go from
 * storage straight to LinkedIn; the published SDK (0.5.0) wants the whole file in this server's memory.
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api
 */

import type { SendRange } from "../lib/fileStore";
import { LINKEDIN_API_VERSION } from "./oauth";

type File = { send: SendRange; kind: "image" | "video"; byteSize: number; mimeType: string };

const text = (value: unknown): string => (typeof value === "string" ? value : "");

async function ask(path: string, accessToken: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`https://api.linkedin.com/rest/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      "LinkedIn-Version": LINKEDIN_API_VERSION,
      "X-Restli-Protocol-Version": "2.0.0",
    },
    body: JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => null)) as { value?: Record<string, unknown>; message?: string } | null;
  if (response.ok) return answer?.value ?? {};
  console.error("linkedin upload", path, response.status, answer?.message ?? "");
  if (response.status === 401) throw new Error("Sign in to LinkedIn again, then publish.");
  if (response.status === 403) throw new Error("Sign in to LinkedIn again to allow posting.");
  if (response.status === 429) throw new Error("LinkedIn asked us to slow down. Publish again later.");
  throw new Error(`LinkedIn refused the file${answer?.message ? `: ${answer.message}` : ` (HTTP ${response.status})`}`);
}

/** Uploads the file and returns LinkedIn's ID for it. Nothing is posted yet. */
export async function uploadToLinkedIn(file: File, owner: string, accessToken: string): Promise<string> {
  const put = async (start: number, end: number, url: string, mimeType: string) => {
    const answer = await file.send({ start, end }, url, { "content-type": mimeType });
    if (answer.status < 200 || answer.status >= 300) throw new Error(`LinkedIn stopped the upload part way (HTTP ${answer.status}). Publish again.`);
    return answer;
  };

  if (file.kind === "image") {
    const started = await ask("images?action=initializeUpload", accessToken, { initializeUploadRequest: { owner } });
    const [image, url] = [text(started["image"]), text(started["uploadUrl"])];
    if (!/^urn:li:image:[\w-]+$/.test(image) || !url) throw new Error("LinkedIn didn't say where to upload the image. Publish again.");
    await put(0, file.byteSize, url, file.mimeType);
    return image;
  }

  if (file.mimeType !== "video/mp4") throw new Error("LinkedIn takes MP4 videos. Export it again as MP4.");
  const started = await ask("videos?action=initializeUpload", accessToken, {
    initializeUploadRequest: { owner, fileSizeBytes: file.byteSize, uploadCaptions: false, uploadThumbnail: false },
  });
  const video = text(started["video"]);
  const parts = Array.isArray(started["uploadInstructions"]) ? (started["uploadInstructions"] as Record<string, unknown>[]) : [];
  // The parts have to cover the file from its first byte to its last, or LinkedIn would get a broken video.
  const plan: { start: number; end: number; url: string }[] = [];
  let next = 0;
  for (const part of parts) {
    const [url, last] = [text(part["uploadUrl"]), Number(part["lastByte"])];
    if (part["firstByte"] !== next || !Number.isSafeInteger(last) || last < next || !url) break;
    plan.push({ start: next, end: last + 1, url });
    next = last + 1;
  }
  if (!/^urn:li:video:[\w-]+$/.test(video) || plan.length === 0 || plan.length !== parts.length || next !== file.byteSize) throw new Error("LinkedIn didn't say where to upload the video. Publish again.");
  const uploadedPartIds: string[] = [];
  for (const { start, end, url } of plan) {
    const { etag } = await put(start, end, url, "application/octet-stream");
    // LinkedIn wants each part's ETag back without its quotes.
    const id = etag?.trim().replace(/^"(.*)"$/, "$1");
    if (!id) throw new Error("LinkedIn didn't confirm part of the video. Publish again.");
    uploadedPartIds.push(id);
  }
  await ask("videos?action=finalizeUpload", accessToken, {
    finalizeUploadRequest: { video, uploadToken: text(started["uploadToken"]), uploadedPartIds },
  });
  return video;
}
