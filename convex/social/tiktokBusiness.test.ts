import { afterEach, beforeEach, expect, test } from "bun:test";
import { addDays, dayKey } from "../../shared/format";
import {
  authorizationUrl,
  businessDays,
  businessVideos,
  exchangeCode,
  readComments,
  readVideo,
  refreshBusinessToken,
  replyTikTok,
  type BusinessCredential,
} from "./tiktokBusiness";
import { countersFrom } from "./extract";

const realFetch = globalThis.fetch;
let requests: { url: URL; init: RequestInit }[] = [];
const credential: BusinessCredential = { accessToken: "act", businessId: "biz", refreshToken: "ref", expiresAt: Date.now() - 1000 };

/** Answers each request in turn with TikTok's envelope. */
function answer(...bodies: object[]) {
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    requests.push({ url: new URL(String(input)), init });
    return Response.json(bodies[Math.min(requests.length, bodies.length) - 1]);
  }) as typeof fetch;
}
const ok = (data: object) => ({ code: 0, message: "OK", request_id: "r", data });

beforeEach(() => {
  requests = [];
  process.env.TIKTOK_BUSINESS_APP_ID = "app";
  process.env.TIKTOK_BUSINESS_APP_SECRET = "secret";
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the sign-in link always shows TikTok's consent page", () => {
  const url = new URL(authorizationUrl("st", "https://x.convex.site/oauth/callback/"));
  expect(url.searchParams.get("client_key")).toBe("app");
  expect(url.searchParams.get("disable_auto_auth")).toBe("1");
  expect(url.searchParams.get("redirect_uri")).toBe("https://x.convex.site/oauth/callback/");
});

test("the code is exchanged for a credential that carries the app's account ID", async () => {
  answer(ok({ access_token: "a", refresh_token: "r", expires_in: 86400, open_id: "biz-1", scope: "video.list,comment.list" }));
  const result = await exchangeCode("https://x.convex.site/oauth/callback/?code=c0de&state=s", "https://x.convex.site/oauth/callback/");
  expect(JSON.parse(String(requests[0]!.init.body))).toMatchObject({ auth_code: "c0de", grant_type: "authorization_code", client_id: "app" });
  expect(result).toMatchObject({ accessToken: "a", refreshToken: "r", businessId: "biz-1", scopes: ["video.list", "comment.list"] });
});

test("a refresh keeps the account ID, and a revoked token asks for a new sign-in", async () => {
  answer(ok({ access_token: "a2", expires_in: 86400 }));
  expect(await refreshBusinessToken(credential)).toMatchObject({ accessToken: "a2", refreshToken: "ref", businessId: "biz" });
  answer({ code: 40105, message: "Access token is incorrect or has been revoked.", data: {} });
  expect(refreshBusinessToken(credential)).rejects.toMatchObject({ code: "reconnect_required" });
  expect(await refreshBusinessToken({ ...credential, expiresAt: Date.now() + 3_600_000 })).toBeNull();
});

test("a video's numbers become saves and watch time, never its delayed views or likes", () => {
  const video = readVideo({
    item_id: "7",
    video_views: 603,
    likes: 9,
    favorites: 12,
    reach: 136,
    average_time_watched: 3.862,
    full_video_watched_rate: 0.0395,
    new_followers: 0,
    video_view_retention: [
      { second: "1", percentage: 0.8 },
      { second: "0", percentage: 1 },
    ],
    impression_sources: [
      { impression_source: "Follow", percentage: 0.24 },
      { impression_source: "For You", percentage: 0.76 },
      { impression_source: "Sound", percentage: 0 },
    ],
  })!;
  const { counters, native } = countersFrom(video.metrics);
  expect(counters).toEqual({ saves: 12, reach: 136 });
  expect(native).toEqual({ saves: 12, reach: 136, average_time_watched: 3.862, full_video_watched_rate: 0.0395 });
  expect(video.insights.retention).toEqual([{ second: 0, share: 1 }, { second: 1, share: 0.8 }]);
  expect(video.insights.sources.map((source) => source.name)).toEqual(["For You", "Follow"]);
});

test("a fresh video whose numbers are still zero reports nothing", () => {
  const video = readVideo({ item_id: "7", favorites: 0, reach: 0, video_view_retention: [{ second: "0", percentage: 0 }], impression_sources: [] })!;
  expect(video.metrics).toEqual([]);
  expect(video.insights).toEqual({ platformPostId: "7", retention: [], sources: [] });
});

test("a long video keeps its first and last second", () => {
  const points = Array.from({ length: 600 }, (_, second) => ({ second: String(second), percentage: 1 - second / 600 }));
  const { retention } = readVideo({ item_id: "7", video_view_retention: points })!.insights;
  expect(retention).toHaveLength(60);
  expect([retention[0]!.second, retention.at(-1)!.second]).toEqual([0, 599]);
});

test("videos are read page by page until TikTok says there are no more", async () => {
  answer(ok({ videos: [{ item_id: "1", favorites: 1 }], has_more: true, cursor: 111 }), ok({ videos: [{ item_id: "2", favorites: 2 }], has_more: false }));
  expect([...(await businessVideos(credential, 50)).keys()]).toEqual(["1", "2"]);
  expect(requests[0]!.url.searchParams.get("business_id")).toBe("biz");
  expect(JSON.parse(requests[0]!.url.searchParams.get("fields")!)).toContain("video_view_retention");
  expect(requests[1]!.url.searchParams.get("cursor")).toBe("111");
});

test("only settled days with views replace the counted totals", async () => {
  const today = dayKey(Date.now());
  const day = (back: number, video_views: number) => ({ date: addDays(today, -back), video_views, likes: 1, comments: 0, shares: 0 });
  answer(ok({ metrics: [day(5, 80), day(4, 0), day(3, 30), day(1, 7)] }));
  expect((await businessDays(credential, 10)).map((row) => row.views)).toEqual([80, 30]);
});

test("comments skip the owner's own and carry the owner's reply", () => {
  const at = (seconds: number) => String(1_700_000_000 + seconds);
  const items = readComments(
    "v1",
    [
      {
        comment_id: "c1", text: "VIDEO", create_time: at(0), username: "ana", display_name: "Ana", likes: 2, owner: false,
        reply_list: [
          { comment_id: "r2", text: "Thanks!", create_time: at(20), username: "me", owner: true },
          { comment_id: "r1", text: "same", create_time: at(10), username: "bo", owner: false },
          { comment_id: "r3", text: "again?", create_time: at(30), username: "bo", owner: false },
        ],
      },
      { comment_id: "c2", text: "my own", create_time: at(5), owner: true },
      { comment_id: "c1", text: "VIDEO", create_time: at(0), username: "ana", owner: false },
    ],
    Date.now(),
  );
  expect(items.map((item) => [item.platformCommentId, item.parentId, item.existingReply?.text])).toEqual([
    ["c1", undefined, "Thanks!"],
    ["r1", "c1", "Thanks!"],
    ["r3", "c1", undefined],
  ]);
  expect(items[0]).toMatchObject({ authorName: "Ana", authorHandle: "ana", likeCount: 2, publishedAt: 1_700_000_000_000 });
});

test("a reply goes to the comment, and one that is too long is refused before sending", async () => {
  answer(ok({ comment_id: "n" }));
  await replyTikTok(credential, "v1", "c1", "Here you go");
  expect(JSON.parse(String(requests[0]!.init.body))).toEqual({ business_id: "biz", video_id: "v1", comment_id: "c1", text: "Here you go" });
  expect(new Headers(requests[0]!.init.headers).get("access-token")).toBe("act");
  expect(replyTikTok(credential, "v1", "c1", "x".repeat(1201))).rejects.toThrow("1,200");
  expect(requests).toHaveLength(1);
});
