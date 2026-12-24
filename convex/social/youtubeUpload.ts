/**
 * Uploads a stored video to YouTube with its resumable upload API:
 * https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
 *
 * The video goes a piece at a time from storage straight to YouTube, so none of it passes through here. The published SDK (0.5.0) can't do this job: it asks YouTube for a part it refuses,
 * fails on YouTube's "keep going" answer between pieces, and runs out of memory on a 100 MB video.
 */

import type { SendRange } from "../lib/fileStore";

const START = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
/** YouTube takes pieces in multiples of 256 KB. */
const PIECE = 16 * 1024 * 1024;

type Video = {
  send: SendRange;
  byteSize: number;
  mimeType: string;
  title: string;
  description: string;
  visibility: "public" | "unlisted" | "private";
};

/** What YouTube's refusals mean for the person posting. */
async function refusal(response: Response): Promise<Error> {
  const body = (await response.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null;
  const reason = body?.error?.errors?.[0]?.reason ?? "";
  console.error("youtube upload", response.status, reason, body?.error?.message ?? "");
  if (response.status === 401) return new Error("Sign in to YouTube again, then publish.");
  if (reason === "quotaExceeded" || reason === "uploadLimitExceeded") {
    return new Error("YouTube's upload limit for today is reached. Publish again tomorrow.");
  }
  if (reason === "insufficientPermissions" || reason === "forbidden") return new Error("Sign in to YouTube again to allow posting.");
  if (reason === "youtubeSignupRequired") return new Error("This Google account has no YouTube channel yet. Create one on YouTube, then publish.");
  return new Error(`YouTube refused the video${body?.error?.message ? `: ${body.error.message}` : ` (HTTP ${response.status})`}`);
}

/** Uploads the video and returns its YouTube ID. */
export async function uploadToYouTube(video: Video, accessToken: string): Promise<string> {
  const start = await fetch(START, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json; charset=UTF-8",
      "x-upload-content-length": String(video.byteSize),
      "x-upload-content-type": video.mimeType,
    },
    body: JSON.stringify({
      snippet: { title: video.title, description: video.description },
      status: { privacyStatus: video.visibility, selfDeclaredMadeForKids: false },
    }),
  });
  if (!start.ok) throw await refusal(start);
  const session = start.headers.get("location");
  if (!session || !session.startsWith("https://www.googleapis.com/")) throw new Error("YouTube didn't say where to upload the video. Publish again.");
  for (let from = 0; from < video.byteSize; from += PIECE) {
    const end = Math.min(from + PIECE, video.byteSize);
    const answer = await video.send({ start: from, end }, session, {
      "content-type": video.mimeType,
      "content-range": `bytes ${from}-${end - 1}/${video.byteSize}`,
    });
    // YouTube answers every piece but the last with 308.
    if (answer.status === 308) continue;
    const sent = new Response(answer.body, { status: answer.status });
    if (!sent.ok) throw await refusal(sent);
    const id = ((await sent.json().catch(() => null)) as { id?: string } | null)?.id;
    if (!id) throw new Error("YouTube took the video but didn't say where it is. Check YouTube before publishing again.");
    return id;
  }
  throw new Error("YouTube didn't confirm the upload. Check YouTube before publishing again, so it isn't posted twice.");
}

/**
 * Sets a video's thumbnail. YouTube only lets verified channels do this, and says so when it refuses.
 * https://developers.google.com/youtube/v3/docs/thumbnails/set
 */
export async function setYouTubeThumbnail(videoId: string, image: { send: SendRange; byteSize: number; mimeType: string }, accessToken: string): Promise<void> {
  let response = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?uploadType=resumable&videoId=${encodeURIComponent(videoId)}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "x-upload-content-length": String(image.byteSize),
      "x-upload-content-type": image.mimeType,
    },
  });
  if (response.ok) {
    const session = response.headers.get("location");
    if (!session || !session.startsWith("https://www.googleapis.com/")) throw new Error("YouTube didn't say where to upload the cover. Try again.");
    const answer = await image.send({ start: 0, end: image.byteSize }, session, { "content-type": image.mimeType });
    if (answer.status >= 200 && answer.status < 300) return;
    response = new Response(answer.body, { status: answer.status });
  }
  const body = (await response.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null;
  const reason = body?.error?.errors?.[0]?.reason ?? "";
  console.error("youtube thumbnail", response.status, reason, body?.error?.message ?? "");
  if (response.status === 401) throw new Error("Sign in to YouTube again to set the cover.");
  if (response.status === 403) throw new Error("YouTube didn't allow the cover. Custom thumbnails need a verified channel: youtube.com/verify.");
  throw new Error(`YouTube refused the cover${body?.error?.message ? `: ${body.error.message}` : ` (HTTP ${response.status})`}`);
}

/**
 * Changes who can see a video, or its title and description, after it is up.
 * https://developers.google.com/youtube/v3/docs/videos/update
 */
export async function updateYouTubeVideo(
  videoId: string,
  change: { visibility?: Video["visibility"]; title?: string; description?: string },
  accessToken: string,
): Promise<void> {
  const headers = { authorization: `Bearer ${accessToken}`, "content-type": "application/json; charset=UTF-8" };
  const parts: string[] = [];
  const body: Record<string, unknown> = { id: videoId };
  if (change.visibility !== undefined) {
    parts.push("status");
    body["status"] = { privacyStatus: change.visibility, selfDeclaredMadeForKids: false };
  }
  if (change.title !== undefined || change.description !== undefined) {
    // An update replaces the whole snippet, so the category and anything unchanged come from the video itself.
    const current = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(videoId)}`, { headers });
    if (!current.ok) throw await refusal(current);
    const snippet = ((await current.json()) as { items?: { snippet?: Record<string, unknown> }[] }).items?.[0]?.snippet;
    if (!snippet) throw new Error("That video isn't on this YouTube channel.");
    parts.push("snippet");
    body["snippet"] = {
      title: change.title ?? snippet["title"],
      description: change.description ?? snippet["description"],
      categoryId: snippet["categoryId"],
      ...(snippet["tags"] ? { tags: snippet["tags"] } : {}),
    };
  }
  if (parts.length === 0) return;
  const response = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=${parts.join(",")}`, { method: "PUT", headers, body: JSON.stringify(body) });
  if (!response.ok) throw await refusal(response);
}
