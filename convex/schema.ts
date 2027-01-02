import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  agentKindValidator,
  connectAppValidator,
  credentialPurposeValidator,
  dayCountersFields,
  formatValidator,
  platformValidator,
  postCountersValidator,
  trendPostValidator,
  widgetValidator,
  pieceValidator,
} from "./validators";

export default defineSchema({
  accounts: defineTable({
    owner: v.string(),
    platform: platformValidator,
    /** Installed desktop apps read it. */
    source: v.literal("direct"),
    platformAccountId: v.string(),
    handle: v.string(),
    displayName: v.string(),
    status: v.union(
      v.literal("connected"),
      v.literal("syncing"),
      v.literal("reconnect"),
      v.literal("error"),
    ),
    followers: v.optional(v.number()),
    /** These three and `openedAt` are from before syncStates, and only used until an account has a row there. */
    lastSyncedAt: v.optional(v.number()),
    syncStartedAt: v.optional(v.number()),
    lastAttemptAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    /** Consecutive failed sync attempts since the last success, used for retry backoff. */
    consecutiveErrors: v.optional(v.number()),
    /** Parts of the account the platform doesn't share with this app, e.g. LinkedIn posts before approval. */
    limited: v.optional(v.array(v.string())),
    /** What the account allowed at sign-in. Missing on accounts connected before posting existed. */
    scopes: v.optional(v.array(v.string())),
    /** Set on LinkedIn company Pages, whose tokens come from the separate Pages developer app. */
    app: v.optional(v.literal("linkedinPages")),
    /** True when LinkedIn EU DMA post-reading OAuth is linked to this personal profile. */
    dmaConnected: v.optional(v.boolean()),
    /** True when TikTok's business access (comments, saves, watch time, retention) is linked to this account. */
    tiktokBusinessConnected: v.optional(v.boolean()),
    /** When the slow-moving insights were last read. TikTok updates them about once a day. */
    insightsSyncedAt: v.optional(v.number()),
    openedAt: v.optional(v.number()),
  })
    .index("by_owner", ["owner"])
    .index("by_platform", ["platform"])
    .index("by_owner_and_platform", ["owner", "platform"]),

  /** When each account's syncs start and end, kept off the account because screens watch those rows. See lib/syncState. */
  syncStates: defineTable({
    owner: v.string(),
    accountId: v.id("accounts"),
    /** When the running sync was claimed. Unset while none is running. */
    startedAt: v.optional(v.number()),
    /** When the last sync worked, and when the last one ended whether it worked or not. */
    syncedAt: v.optional(v.number()),
    attemptAt: v.optional(v.number()),
    /** When the owner last had the app open or asked for a sync. Accounts nobody looks at sync once a day. */
    openedAt: v.optional(v.number()),
  })
    .index("by_account", ["accountId"])
    .index("by_owner", ["owner"]),

  /** Encrypted platform tokens for direct accounts. Never returned to clients. */
  credentials: defineTable({
    accountId: v.id("accounts"),
    /**
     * "primary" (default when omitted) is the main platform token; "dma" holds LinkedIn EU DMA read
     * access and "tiktokBusiness" TikTok's Accounts API access.
     */
    purpose: v.optional(credentialPurposeValidator),
    keyId: v.string(),
    iv: v.string(),
    ciphertext: v.string(),
    expiresAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_account", ["accountId"]),

  posts: defineTable({
    owner: v.string(),
    accountId: v.id("accounts"),
    platform: platformValidator,
    platformPostId: v.string(),
    kind: v.string(),
    title: v.optional(v.string()),
    text: v.optional(v.string()),
    permalink: v.optional(v.string()),
    thumbnailUrl: v.optional(v.string()),
    publishedAt: v.number(),
    counters: postCountersValidator,
    /** Provider metric names and values as the platform reported them. */
    native: v.record(v.string(), v.number()),
    lastSyncedAt: v.number(),
  })
    .index("by_owner_and_publishedAt", ["owner", "publishedAt"])
    .index("by_owner_and_platform_and_publishedAt", ["owner", "platform", "publishedAt"])
    .index("by_account_and_platformPostId", ["accountId", "platformPostId"])
    .index("by_account_and_lastSyncedAt", ["accountId", "lastSyncedAt"]),

  /**
   * One row per account: a hash of each post as last stored. A sync reads this instead of every post,
   * and only sends the posts that moved. At most one entry per listed post, dropped after a week unseen.
   */
  postDigests: defineTable({
    accountId: v.id("accounts"),
    entries: v.array(v.object({ id: v.string(), hash: v.number(), at: v.number() })),
  }).index("by_account", ["accountId"]),

  /** One row per sync per post, used for the growth curve on the post screen. */
  postSnapshots: defineTable({
    postId: v.id("posts"),
    takenAt: v.number(),
    views: v.optional(v.number()),
    likes: v.optional(v.number()),
    comments: v.optional(v.number()),
    shares: v.optional(v.number()),
  }).index("by_post_and_takenAt", ["postId", "takenAt"]),

  /** Watch behaviour for one post, where the platform shares it (TikTok's business access). */
  postInsights: defineTable({
    postId: v.id("posts"),
    updatedAt: v.number(),
    /** Share of viewers still watching at each second, 0 to 1. */
    retention: v.array(v.object({ second: v.number(), share: v.number() })),
    /** Where the views came from, largest first, 0 to 1. */
    sources: v.array(v.object({ name: v.string(), share: v.number() })),
  }).index("by_post", ["postId"]),

  /** Per-account counters for one UTC day. */
  dailyStats: defineTable({
    owner: v.string(),
    accountId: v.id("accounts"),
    platform: platformValidator,
    day: v.string(),
    ...dayCountersFields,
    followersTotal: v.optional(v.number()),
    /** True when the platform reported the day directly instead of us summing post deltas. */
    fromReport: v.boolean(),
  })
    .index("by_owner_and_day", ["owner", "day"])
    .index("by_account_and_day", ["accountId", "day"]),

  comments: defineTable({
    owner: v.string(),
    accountId: v.id("accounts"),
    postId: v.id("posts"),
    platform: platformValidator,
    platformCommentId: v.string(),
    parentId: v.optional(v.string()),
    authorName: v.string(),
    authorHandle: v.optional(v.string()),
    text: v.string(),
    publishedAt: v.number(),
    likeCount: v.optional(v.number()),
    state: v.union(v.literal("open"), v.literal("replied"), v.literal("done")),
    reply: v.optional(
      v.object({
        text: v.string(),
        at: v.number(),
        status: v.union(v.literal("sending"), v.literal("sent"), v.literal("failed")),
        error: v.optional(v.string()),
      }),
    ),
  })
    .index("by_owner_and_publishedAt", ["owner", "publishedAt"])
    .index("by_owner_and_state_and_publishedAt", ["owner", "state", "publishedAt"])
    .index("by_owner_and_platform_and_publishedAt", ["owner", "platform", "publishedAt"])
    .index("by_owner_and_platform_and_state_and_publishedAt", ["owner", "platform", "state", "publishedAt"])
    .index("by_post_and_publishedAt", ["postId", "publishedAt"])
    .index("by_account_and_platformCommentId", ["accountId", "platformCommentId"]),

  layouts: defineTable({
    owner: v.string(),
    widgets: v.array(widgetValidator),
    updatedAt: v.number(),
  }).index("by_owner", ["owner"]),

  /** Targets the owner sets for themselves. Progress is computed from dailyStats and posts. */
  goals: defineTable({
    owner: v.string(),
    metric: v.union(
      v.literal("views"),
      v.literal("likes"),
      v.literal("comments"),
      v.literal("shares"),
      v.literal("followers"),
      v.literal("engagement"),
      v.literal("posts"),
    ),
    platform: v.union(v.literal("all"), platformValidator),
    target: v.number(),
    /** "week" and "month" follow the calendar (UTC) and can repeat; "range" is a fixed window. */
    period: v.union(v.literal("week"), v.literal("month"), v.literal("range")),
    repeat: v.boolean(),
    startDay: v.string(),
    endDay: v.string(),
    /** Period start (YYYY-MM-DD) whose completion was already celebrated. */
    celebrated: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_owner", ["owner"]),

  /** A post written once and published later to one or more connected accounts. */
  drafts: defineTable({
    owner: v.string(),
    /** Optional working title; also used as the YouTube video title when set. */
    title: v.optional(v.string()),
    text: v.string(),
    /** Optional per-platform copy overrides keyed by platform name (x, linkedin, facebook, instagram, tiktok, youtube). */
    platformText: v.optional(v.record(v.string(), v.string())),
    /** YouTube upload privacy status; defaults to unlisted when omitted. */
    youtubeVisibility: v.optional(v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"))),
    media: v.array(
      v.object({
        storageId: v.string(),
        kind: v.union(v.literal("image"), v.literal("video")),
        mimeType: v.string(),
        byteSize: v.number(),
        filename: v.optional(v.string()),
      }),
    ),
    /** The picture shown before the video plays, where the platform takes one. */
    cover: v.optional(v.object({ storageId: v.string(), mimeType: v.string(), byteSize: v.number() })),
    /** The accounts this draft goes to. */
    accountIds: v.array(v.id("accounts")),
    /** UTC ms when the draft is scheduled to publish automatically. */
    scheduledFor: v.optional(v.number()),
    scheduledJobId: v.optional(v.id("_scheduled_functions")),
    /** Optional linked Claude Code session ID from the desktop Studio. */
    claudeSessionId: v.optional(v.string()),
    /** Set when the draft is a piece of the content library (convex/library.ts). */
    piece: v.optional(pieceValidator),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner_and_updatedAt", ["owner", "updatedAt"])
    .index("by_owner_and_slug", ["owner", "piece.slug"]),

  /** Every file uploaded for a draft. `unusedSince` is set while no draft holds it; `expiresAt` is when cleanup deletes it. */
  uploads: defineTable({
    owner: v.string(),
    storageId: v.string(),
    kind: v.union(v.literal("image"), v.literal("video")),
    mimeType: v.string(),
    byteSize: v.number(),
    filename: v.optional(v.string()),
    draftId: v.optional(v.id("drafts")),
    unusedSince: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
  })
    .index("by_storageId", ["storageId"])
    .index("by_owner_and_unusedSince", ["owner", "unusedSince"])
    .index("by_expiresAt", ["expiresAt"]),

  /** Upload links that were handed out. A file that arrives and is never claimed is deleted after `expiresAt`. */
  pendingUploads: defineTable({
    owner: v.string(),
    storageId: v.string(),
    expiresAt: v.number(),
  })
    .index("by_storageId", ["storageId"])
    .index("by_expiresAt", ["expiresAt"]),

  /** Per-owner choices. `cleanupAfterDays` is null when unused uploads are only deleted by hand. */
  settings: defineTable({
    owner: v.string(),
    cleanupAfterDays: v.union(v.null(), v.number()),
  }).index("by_owner", ["owner"]),

  /** One row per draft and account, so a failure on one platform never hides a success on another. */
  draftDeliveries: defineTable({
    owner: v.string(),
    draftId: v.id("drafts"),
    accountId: v.id("accounts"),
    platform: platformValidator,
    state: v.union(v.literal("queued"), v.literal("sending"), v.literal("published"), v.literal("failed")),
    permalink: v.optional(v.string()),
    platformPostId: v.optional(v.string()),
    /** What this video is on YouTube now. Rows from before January 2027 lack it and go by their draft. */
    youtubeVisibility: v.optional(v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"))),
    error: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_draft", ["draftId"]),

  /** What the marketing agent promotes: a website or app, and what the agent learned from its page. */
  products: defineTable({
    owner: v.string(),
    url: v.string(),
    status: v.union(v.literal("reading"), v.literal("ready"), v.literal("failed")),
    error: v.optional(v.string()),
    name: v.optional(v.string()),
    summary: v.optional(v.string()),
    audience: v.optional(v.string()),
    problem: v.optional(v.string()),
    /** Facts stated on the page. Posts may claim these and nothing else. */
    facts: v.array(v.string()),
    /** Unused since agents do the searching. */
    searches: v.array(v.string()),
    /** Links to pictures of the product on its own page. */
    images: v.array(v.string()),
    /** When the person asked for trends, until an agent saves them. */
    searchingSince: v.optional(v.number()),
    trendsAt: v.optional(v.number()),
    trendsError: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_owner", ["owner"]),

  /** A kind of post doing well in a product's niche, with the real posts behind it. */
  trends: defineTable({
    owner: v.string(),
    productId: v.id("products"),
    title: v.string(),
    why: v.string(),
    /** How to use it for this product. */
    angle: v.string(),
    format: formatValidator,
    posts: v.array(trendPostValidator),
    createdAt: v.number(),
  })
    .index("by_product", ["productId"])
    .index("by_owner", ["owner"]),

  /** One post asked for in the app or made by an agent. Once ready, the post itself is the draft it points to. */
  agentPosts: defineTable({
    owner: v.string(),
    productId: v.id("products"),
    trendId: v.optional(v.id("trends")),
    format: formatValidator,
    kind: agentKindValidator,
    note: v.optional(v.string()),
    state: v.union(v.literal("making"), v.literal("ready"), v.literal("failed")),
    error: v.optional(v.string()),
    draftId: v.optional(v.id("drafts")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_owner", ["owner"])
    .index("by_product", ["productId"])
    .index("by_draft", ["draftId"]),

  /** Costs from when Ideas ran on paid AI. Nothing writes here any more; the table stays until its rows are gone, so deleting an account still clears them. */
  agentSpend: defineTable({ owner: v.string(), day: v.string(), usd: v.number() }).index("by_owner_and_day", ["owner", "day"]),

  /** Who signed in, by email, so the MCP server can find the same person the apps know. */
  profiles: defineTable({
    owner: v.string(),
    email: v.string(),
  })
    .index("by_owner", ["owner"])
    .index("by_email", ["email"]),

  /** In-flight OAuth connections, keyed by the state sent to the platform. Ten minutes to finish. */
  connectAttempts: defineTable({
    owner: v.string(),
    platform: platformValidator,
    state: v.string(),
    codeVerifier: v.string(),
    providerState: v.optional(v.string()),
    redirectUri: v.string(),
    /** Set when the desktop app started it, so the callback ends on a web page instead of the phone app. */
    client: v.optional(v.literal("desktop")),
    /** The signed-in user's masked email, shown on the confirm page so nobody links an account into someone else's dashboard. */
    ownerLabel: v.optional(v.string()),
    /** Set when connecting LinkedIn company Pages or LinkedIn DMA post access instead of the primary profile flow. */
    app: v.optional(connectAppValidator),
    /** Target account when attaching extra access (LinkedIn DMA, TikTok business) to an existing account. */
    accountId: v.optional(v.id("accounts")),
    createdAt: v.number(),
  }).index("by_state", ["state"]),

  /** Read-only tokens the Android home screen widgets use to fetch a snapshot. */
  widgetTokens: defineTable({
    owner: v.string(),
    tokenHash: v.string(),
    createdAt: v.number(),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_owner", ["owner"]),

  /** Builds of the desktop app. The newest per platform is what installed apps update to. */
  desktopReleases: defineTable({
    /** The build's operating system and chip, such as "linux-aarch64" or "macos-aarch64". */
    platform: v.string(),
    version: v.string(),
    /** The file to download: the program itself on Linux, a .tar.gz of the app bundle on macOS. */
    storageId: v.string(),
    byteSize: v.number(),
    /** SHA-256 of the downloaded file, and of the program inside it. An app whose own program differs is out of date. */
    fileSha256: v.string(),
    programSha256: v.string(),
    createdAt: v.number(),
  }).index("by_platform_and_createdAt", ["platform", "createdAt"]),

  /**
   * The app-scoped Meta user behind an Instagram or Facebook account. Meta's deauthorize and
   * deletion callbacks name only that ID, which differs from the stored account or Page ID.
   */
  metaUsers: defineTable({
    owner: v.string(),
    accountId: v.id("accounts"),
    source: v.string(),
    metaUserId: v.string(),
  })
    .index("by_source_and_metaUserId", ["source", "metaUserId"])
    .index("by_account", ["accountId"])
    .index("by_owner", ["owner"]),

  /** Data deletion requests from Meta's callback. The code is what the person sees on the status page. */
  deletionRequests: defineTable({
    code: v.string(),
    /** Whose app sent it: "instagram" or "facebook". */
    source: v.string(),
    state: v.union(v.literal("pending"), v.literal("done")),
    accountsFound: v.number(),
    requestedAt: v.number(),
    doneAt: v.optional(v.number()),
  }).index("by_code", ["code"]),
});
