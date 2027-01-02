import { v } from "convex/values";

export const platformValidator = v.union(
  v.literal("youtube"),
  v.literal("instagram"),
  v.literal("tiktok"),
  v.literal("x"),
  v.literal("linkedin"),
  v.literal("facebook"),
);

export const metricValidator = v.union(
  v.literal("views"),
  v.literal("likes"),
  v.literal("comments"),
  v.literal("shares"),
  v.literal("saves"),
  v.literal("followers"),
  v.literal("engagement"),
);

export const postCountersValidator = v.object({
  views: v.optional(v.number()),
  impressions: v.optional(v.number()),
  reach: v.optional(v.number()),
  likes: v.optional(v.number()),
  comments: v.optional(v.number()),
  shares: v.optional(v.number()),
  saves: v.optional(v.number()),
  clicks: v.optional(v.number()),
  profile_views: v.optional(v.number()),
});

export const widgetValidator = v.object({
  id: v.string(),
  type: v.union(
    v.literal("metric"),
    v.literal("trend"),
    v.literal("split"),
    v.literal("topPosts"),
    v.literal("latestPost"),
    v.literal("inbox"),
    v.literal("platform"),
    v.literal("goals"),
    v.literal("mix"),
  ),
  size: v.union(v.literal("s"), v.literal("m"), v.literal("l"), v.literal("w"), v.literal("xl")),
  config: v.object({
    metric: metricValidator,
    range: v.union(v.literal(7), v.literal(28), v.literal(90)),
    platform: v.union(v.literal("all"), platformValidator),
    chart: v.optional(v.union(v.literal("lines"), v.literal("days"), v.literal("weeks"), v.literal("bars"))),
  }),
});

export const dayCountersFields = {
  views: v.number(),
  likes: v.number(),
  comments: v.number(),
  shares: v.number(),
  saves: v.number(),
  followers: v.number(),
};

/** Which token a credential row holds; see the credentials table. */
export const credentialPurposeValidator = v.union(v.literal("primary"), v.literal("dma"), v.literal("tiktokBusiness"));

/** Sign-ins that use a separate developer app instead of the platform's main one. */
export const connectAppValidator = v.union(v.literal("linkedinPages"), v.literal("linkedinDma"), v.literal("tiktokBusiness"));

/** The marketing agent's kinds of post and formats; see shared/agent. */
export const agentKindValidator = v.union(v.literal("video"), v.literal("images"), v.literal("text"));

export const formatValidator = v.union(
  v.literal("pov"),
  v.literal("fingers"),
  v.literal("question"),
  v.literal("opinion"),
  v.literal("relatable"),
  v.literal("steps"),
);

/** A public post found while looking for trends. */
export const trendPostValidator = v.object({
  platform: v.union(v.literal("tiktok"), v.literal("instagram"), v.literal("youtube"), v.literal("linkedin")),
  url: v.string(),
  author: v.optional(v.string()),
  text: v.string(),
  views: v.optional(v.number()),
  likes: v.optional(v.number()),
  postedAt: v.optional(v.number()),
});

export const kindValidator = v.union(v.literal("video"), v.literal("carousel"), v.literal("plan"), v.literal("short"));
export const stageValidator = v.union(v.literal("draft"), v.literal("in_review"), v.literal("ready"), v.literal("released"));
export const releaseValidator = v.object({ where: v.string(), date: v.string(), url: v.string() });

/** What a draft carries when it is a piece of the content library. Names and words are explained in shared/library.ts. */
export const pieceValidator = v.object({
  slug: v.string(),
  kind: kindValidator,
  series: v.string(),
  topic: v.string(),
  hook: v.string(),
  notes: v.string(),
  stage: stageValidator,
  /** Its place in the library, from 0. */
  position: v.number(),
  files: v.array(
    v.object({
      name: v.string(),
      role: v.union(v.literal("poster"), v.literal("wide"), v.literal("tall"), v.literal("captions"), v.literal("slide"), v.literal("download"), v.literal("note")),
      text: v.string(),
      storageId: v.string(),
      mimeType: v.string(),
      byteSize: v.number(),
    }),
  ),
  releases: v.array(releaseValidator),
});
