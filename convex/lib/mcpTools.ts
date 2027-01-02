import { AGENT_KINDS, FORMATS, TREND_HOSTS } from "../../shared/agent";
import { CLEANUP_DAYS } from "../../shared/drafts";
import { GOAL_METRICS } from "../../shared/goals";
import { FILE_ROLES, PIECE_KINDS, STAGES } from "../../shared/library";
import { DASHBOARD_METRICS } from "../../shared/metrics";
import { PLATFORMS } from "../../shared/platforms";
import { MIX_CHARTS, RANGES, WIDGET_SIZES, WIDGET_TYPES } from "../../shared/widgets";

/**
 * What the MCP server offers. The CLI builds its commands from this list, and mcp.test.ts checks that
 * everything the apps can do has a tool here.
 */

export type Tool = {
  name: string;
  description: string;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean };
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: readonly string[]; additionalProperties: false };
};

const READ = { readOnlyHint: true };
const WRITE = { readOnlyHint: false, destructiveHint: false };
/** Goes out in public, now or later, or deletes something for good. AI apps ask the person before these. */
const FINAL = { readOnlyHint: false, destructiveHint: true };

export const POST_METRICS = ["views", "likes", "comments", "shares", "saves", "engagement"] as const;
export const CONNECT_ACCESS = ["account", "linkedin_page", "linkedin_posts", "tiktok_insights"] as const;

/** What each platform does differently when a post goes out, for whoever is choosing where to post. */
const PLATFORM_NOTES =
  "Use platform_text to tailor copy per platform (e.g. <=280 chars for x, longer for linkedin/facebook/instagram/youtube). " +
  "Instagram needs an image or a video (JPEG images). YouTube takes one MP4 video; set title (or first line of text) and youtube_visibility (public, unlisted, or private; default unlisted). " +
  "TikTok takes one MP4 video and sends it to the TikTok app's inbox, where the caption and privacy are set before posting.";

const accountIds = { type: "array", items: { type: "string" }, description: "Account IDs from list_accounts." };
const mediaIds = {
  type: "array",
  items: { type: "string" },
  description:
    "Images or one video to attach, as media IDs from add_media_from_url or create_media_upload. Up to 4 images, or 1 video on its own. On an existing draft this replaces its attachments; omit it to leave them as they are.",
};

const coverId = {
  type: ["string", "null"],
  description:
    "A JPEG up to 2 MB to show before the video plays, as a media ID. It becomes the YouTube thumbnail and the Instagram Reel cover; TikTok's cover is chosen in the TikTok app. Null takes the cover off; omit it to leave it as it is. Setting it on a draft already on YouTube changes that video's thumbnail.",
};

const titleProp = {
  type: ["string", "null"],
  description: "Optional working title and YouTube video title (up to 100 chars for YouTube). Null clears it; omit to leave unchanged.",
};

const platformTextProp = {
  type: ["object", "null"],
  additionalProperties: { type: "string" },
  description:
    "Optional per-platform copy overrides keyed by platform name (x, linkedin, facebook, instagram, tiktok, youtube). Platforms omitted fall back to text. Null clears all overrides.",
};

const youtubeVisibilityProp = {
  type: ["string", "null"],
  enum: ["public", "unlisted", "private", null],
  description: "YouTube upload visibility (default unlisted). Null resets to default.",
};

const scheduledForProp = {
  type: ["string", "number", "null"],
  description: "Optional future ISO-8601 timestamp (e.g. '2026-11-23T15:00:00Z') or Unix ms to auto-publish this draft. Null cancels a schedule.",
};

const pieceTexts = {
  title: { type: "string" },
  series: { type: "string" },
  kind: { type: "string", enum: PIECE_KINDS },
  topic: { type: "string" },
  stage: { type: "string", enum: STAGES },
  notes: { type: "string" },
  hook: { type: "string" },
  post_x: { type: "string" },
  post_linkedin: { type: "string" },
};

export const TOOLS: readonly Tool[] = [
  {
    name: "list_accounts",
    annotations: READ,
    description: "The connected social accounts, with the ID to post to, whether posting works, any issues (such as reconnect needed), and which extra sign-ins each has.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_drafts",
    annotations: READ,
    description: "Saved drafts, newest first: title, core text, per-platform overrides, schedule, target accounts, anything stopping a publish, and delivery state on each platform.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_draft",
    annotations: READ,
    description: "Returns full details of one draft by draft_id.",
    inputSchema: { type: "object", properties: { draft_id: { type: "string" } }, required: ["draft_id"], additionalProperties: false },
  },
  {
    name: "save_draft",
    annotations: WRITE,
    description: `Creates a draft, or updates one when draft_id is given. Nothing is posted, unless you set scheduled_for: then it goes out in public at that time, so ask the person first. ${PLATFORM_NOTES}`,
    inputSchema: {
      type: "object",
      properties: {
        title: titleProp,
        text: { type: "string" },
        platform_text: platformTextProp,
        youtube_visibility: youtubeVisibilityProp,
        account_ids: accountIds,
        media_ids: mediaIds,
        cover_id: coverId,
        scheduled_for: scheduledForProp,
        draft_id: { type: "string", description: "Omit to create a new draft." },
        base: {
          type: "object",
          properties: { title: { type: ["string", "null"] }, platform_text: { type: "object", additionalProperties: { type: "string" } } },
          additionalProperties: false,
          description: "Only for a draft in the content library, when you change its title or platform_text: what get_draft returned for both. If someone changed one since, nothing is saved.",
        },
      },
      required: ["text", "account_ids"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_draft",
    annotations: FINAL,
    description: "Deletes a draft (and cancels any pending schedule). Posts already published stay on their platforms. A draft with a library_stage is in the content library, and its notes and files go too.",
    inputSchema: {
      type: "object",
      properties: { draft_id: { type: "string" }, with_library_piece: { type: "boolean", description: "Needed for a draft in the content library, once the person knows its notes and files go too." } },
      required: ["draft_id"],
      additionalProperties: false,
    },
  },
  {
    name: "schedule_draft",
    annotations: FINAL,
    description: "Schedules a saved draft to publish automatically at a future time, or cancels its schedule when scheduled_for is null.",
    inputSchema: {
      type: "object",
      properties: {
        draft_id: { type: "string" },
        scheduled_for: scheduledForProp,
      },
      required: ["draft_id", "scheduled_for"],
      additionalProperties: false,
    },
  },
  {
    name: "publish_draft",
    annotations: FINAL,
    description: `Posts a saved draft to every target account it hasn't reached yet (or only account_ids when supplied). This is public and cannot be undone here. ${PLATFORM_NOTES}`,
    inputSchema: {
      type: "object",
      properties: {
        draft_id: { type: "string" },
        account_ids: { ...accountIds, description: "Optional subset of target account IDs to publish or retry." },
      },
      required: ["draft_id"],
      additionalProperties: false,
    },
  },
  {
    name: "publish_post",
    annotations: FINAL,
    description: `Posts immediately to the given accounts. This is public and cannot be undone here. Use save_draft to keep it for later or schedule_draft to publish later. ${PLATFORM_NOTES}`,
    inputSchema: {
      type: "object",
      properties: {
        title: titleProp,
        text: { type: "string" },
        platform_text: platformTextProp,
        youtube_visibility: youtubeVisibilityProp,
        account_ids: accountIds,
        media_ids: mediaIds,
        cover_id: coverId,
      },
      required: ["text", "account_ids"],
      additionalProperties: false,
    },
  },
  {
    name: "update_youtube_video",
    annotations: FINAL,
    description: "Changes an already-uploaded YouTube video's visibility (public, unlisted, private), title, or description.",
    inputSchema: {
      type: "object",
      properties: {
        account_id: { type: "string", description: "YouTube account ID from list_accounts." },
        video_id: { type: "string", description: "YouTube video ID (platformPostId from list_drafts or list_posts)." },
        visibility: { type: "string", enum: ["public", "unlisted", "private"] },
        title: { type: "string" },
        description: { type: "string" },
      },
      required: ["account_id", "video_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_posts",
    annotations: READ,
    description: "Lists recent published posts with views, likes, comments, shares, and text so you can match the creator's style and see what performs well.",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", enum: PLATFORMS },
        limit: { type: "number", description: "1 to 50 (default 20)." },
        before: { type: ["string", "number"], description: "Only ones published before this ISO-8601 time or Unix ms. Pass the last one's publishedAt to read further back." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_comments",
    annotations: READ,
    description: "Lists recent audience comments across posts (defaults to open/unreplied comments).",
    inputSchema: {
      type: "object",
      properties: {
        open_only: { type: "boolean", description: "Default true." },
        platform: { type: "string", enum: PLATFORMS },
        limit: { type: "number", description: "1 to 50 (default 25)." },
        before: { type: ["string", "number"], description: "Only ones published before this ISO-8601 time or Unix ms. Pass the last one's publishedAt to read further back." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_overview",
    annotations: READ,
    description: "Returns daily performance counters across platforms for the last N days (default 7).",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "number", description: "1 to 90 (default 7)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "top_posts",
    annotations: READ,
    description: "The person's best posts published in the last N days, ranked by one metric. Looks at the latest 400 in that time.",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "number", description: "1 to 3650 (default 28)." },
        metric: { type: "string", enum: POST_METRICS, description: "Default views." },
        platform: { type: "string", enum: PLATFORMS },
        limit: { type: "number", description: "1 to 20 (default 10)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_post",
    annotations: READ,
    description: "One published post in full: its numbers over time, audience retention and traffic sources where the platform gives them, and its comments.",
    inputSchema: { type: "object", properties: { post_id: { type: "string", description: "_id from list_posts or top_posts." } }, required: ["post_id"], additionalProperties: false },
  },
  {
    name: "reply_to_comment",
    annotations: FINAL,
    description: "Posts a public reply to a comment, as the person. Show them the exact words first and send only once they approve. Delivery runs in the background; list_comments with open_only false shows whether it went out.",
    inputSchema: {
      type: "object",
      properties: { comment_id: { type: "string", description: "_id from list_comments." }, text: { type: "string", description: "Up to 2000 characters." } },
      required: ["comment_id", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "set_comment_done",
    annotations: WRITE,
    description: "Takes a comment out of the inbox without replying, or puts it back with done false. Nothing changes on the platform.",
    inputSchema: {
      type: "object",
      properties: { comment_id: { type: "string" }, done: { type: "boolean", description: "Default true." } },
      required: ["comment_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_goals",
    annotations: READ,
    description: "The person's goals with their progress, pace and streak in the current period.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "save_goal",
    annotations: WRITE,
    description: "Creates a goal, or changes one when goal_id is given. A changed goal keeps whatever you leave out.",
    inputSchema: {
      type: "object",
      properties: {
        goal_id: { type: "string", description: "_id from list_goals. Omit to create a new goal." },
        metric: { type: "string", enum: GOAL_METRICS },
        platform: { type: "string", enum: ["all", ...PLATFORMS], description: "Default all." },
        target: { type: "number", description: "The number to reach in one period." },
        period: { type: "string", enum: ["week", "month", "range"], description: "Default week. range runs once, from start_day to end_day." },
        repeat: { type: "boolean", description: "Start over each week or month. Default true, and always false for a range." },
        start_day: { type: "string", description: "YYYY-MM-DD. Needed for a range; otherwise the current week or month is used." },
        end_day: { type: "string", description: "YYYY-MM-DD. Needed for a range." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "delete_goal",
    annotations: FINAL,
    description: "Deletes a goal and its streak.",
    inputSchema: { type: "object", properties: { goal_id: { type: "string" } }, required: ["goal_id"], additionalProperties: false },
  },
  {
    name: "sync_accounts",
    annotations: WRITE,
    description: "Fetches new posts, comments and numbers from the platforms now, for every account or only account_id. Accounts also sync by themselves about every hour. list_accounts shows when it is done.",
    inputSchema: { type: "object", properties: { account_id: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "list_connections",
    annotations: READ,
    description: "Which platforms and extra sign-ins connect_account can offer on this server.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "connect_account",
    annotations: WRITE,
    description: "Returns a sign-in link for connecting a social account, or signing in again when one needs it. Give the link to the person: only they can sign in and approve it. It works for 10 minutes.",
    inputSchema: {
      type: "object",
      properties: {
        platform: { type: "string", enum: PLATFORMS },
        access: {
          type: "string",
          enum: CONNECT_ACCESS,
          description:
            "Default account. linkedin_page connects company Pages, linkedin_posts adds reading a LinkedIn profile's own posts, tiktok_insights adds comments and watch time to a TikTok account. list_connections says which are available.",
        },
        account_id: { type: "string", description: "The connected account to add linkedin_posts or tiktok_insights to." },
        another: { type: "boolean", description: "True when adding a second account on the same platform." },
      },
      required: ["platform"],
      additionalProperties: false,
    },
  },
  {
    name: "disconnect_account",
    annotations: FINAL,
    description: "Removes a connected account with its tokens, synced posts, comments and numbers. What is on the platform stays. Ask the person first.",
    inputSchema: { type: "object", properties: { account_id: { type: "string" } }, required: ["account_id"], additionalProperties: false },
  },
  {
    name: "get_home_layout",
    annotations: READ,
    description: "The widgets on the person's home screen in the app, in order, and every kind of widget with the sizes and settings it takes.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "save_home_layout",
    annotations: WRITE,
    description: "Replaces the widgets on the home screen with this list, in this order. Start from get_home_layout and keep the id of each widget that stays.",
    inputSchema: {
      type: "object",
      properties: {
        widgets: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Omit for a new widget." },
              type: { type: "string", enum: WIDGET_TYPES },
              size: { type: "string", enum: Object.keys(WIDGET_SIZES) },
              config: {
                type: "object",
                properties: {
                  metric: { type: "string", enum: DASHBOARD_METRICS },
                  range: { type: "number", enum: RANGES },
                  platform: { type: "string", enum: ["all", ...PLATFORMS] },
                  chart: { type: "string", enum: MIX_CHARTS },
                },
                additionalProperties: false,
              },
            },
            required: ["type"],
            additionalProperties: false,
          },
        },
      },
      required: ["widgets"],
      additionalProperties: false,
    },
  },
  {
    name: "get_ideas",
    annotations: READ,
    description:
      "Ideas in full: requests, which are things the person asked for in the app and you can do now, then their products with facts, the trends saved for each, and the posts made from them. BuddySocials has no AI of its own, so you do the reading, searching, writing and pictures. Read get_writing_guide before you start. A post with state ready has a draft_id: show it with get_draft.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_writing_guide",
    annotations: READ,
    description: "How to write for Ideas: voice, formats, lengths per network, and how to find trends and make slides.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "save_product",
    annotations: WRITE,
    description: "Saves what you learned from a product's own page, so posts can be written about it. Answers a save_product request with its product_id, or adds a product by url. Facts have to be stated on the page.",
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "string" },
        url: { type: "string", description: "The product's website or app page, for a new product." },
        name: { type: "string" },
        summary: { type: "string", description: "What it does, in one sentence." },
        audience: { type: "string", description: "Who it's for." },
        problem: { type: "string", description: "What they struggle with, in their own words." },
        facts: { type: "array", items: { type: "string" }, description: "Up to 20 things the page states about the product." },
        image_urls: { type: "array", items: { type: "string" }, description: "Up to 10 public links to pictures of the product on its page." },
      },
      required: ["name", "summary", "audience", "problem", "facts"],
      additionalProperties: false,
    },
  },
  {
    name: "save_trends",
    annotations: WRITE,
    description: "Saves the trends you found for a product and replaces its earlier ones. Example posts have to be real public posts you opened, with their own link, author and view count.",
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "string" },
        trends: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "The pattern, at most 8 words." },
              why: { type: "string", description: "What makes people stop for it, in one sentence." },
              angle: { type: "string", description: "How this product would use it, in one sentence." },
              format: { type: "string", enum: FORMATS },
              posts: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    platform: { type: "string", enum: Object.keys(TREND_HOSTS) },
                    url: { type: "string" },
                    author: { type: "string" },
                    text: { type: "string" },
                    views: { type: "number", description: "Omit when it isn't shown." },
                    likes: { type: "number" },
                    posted_at: { type: ["string", "number"], description: "ISO-8601 or Unix ms." },
                  },
                  required: ["platform", "url", "text"],
                  additionalProperties: false,
                },
              },
            },
            required: ["title", "why", "angle", "format", "posts"],
            additionalProperties: false,
          },
        },
      },
      required: ["product_id", "trends"],
      additionalProperties: false,
    },
  },
  {
    name: "save_idea_post",
    annotations: WRITE,
    description:
      "Saves a post you made for a product as a draft. Answers a request with request_id, or starts a new one with product_id and kind. Nothing is posted: show the person the draft and only publish or schedule it once they approve. kind images takes 1 to 4 pictures, kind video one MP4, kind text takes none.",
    inputSchema: {
      type: "object",
      properties: {
        request_id: { type: "string", description: "From requests in get_ideas." },
        product_id: { type: "string" },
        kind: { type: "string", enum: AGENT_KINDS },
        trend_id: { type: "string", description: "The trend it follows." },
        format: { type: "string", enum: FORMATS, description: "Used when there is no trend_id." },
        title: titleProp,
        text: { type: "string", description: "Used on every network platform_text leaves out." },
        platform_text: platformTextProp,
        media_ids: mediaIds,
        account_ids: { ...accountIds, description: "Omit to use every connected account that takes this kind of post." },
      },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "decline_request",
    annotations: WRITE,
    description: "Says why a request from get_ideas can't be done, such as a page that doesn't open. The person sees the reason in the app and can ask again.",
    inputSchema: {
      type: "object",
      properties: {
        request_id: { type: "string", description: "For a save_idea_post request." },
        product_id: { type: "string", description: "For a save_product or save_trends request." },
        reason: { type: "string", description: "One plain sentence, up to 200 characters." },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  },
  {
    name: "remove_product",
    annotations: FINAL,
    description: "Removes a product from Ideas with its trends and requests. Drafts already made stay.",
    inputSchema: { type: "object", properties: { product_id: { type: "string" } }, required: ["product_id"], additionalProperties: false },
  },
  {
    name: "remove_request",
    annotations: FINAL,
    description: "Takes back a request for a post, or clears one that couldn't be done. Delete a finished one with delete_draft.",
    inputSchema: { type: "object", properties: { request_id: { type: "string" } }, required: ["request_id"], additionalProperties: false },
  },
  {
    name: "make_slide",
    annotations: WRITE,
    description: "Prints words on a picture as a 1080 by 1350 JPEG slide, spelled exactly as given, and returns a new media_id. Instagram takes it as it is.",
    inputSchema: {
      type: "object",
      properties: { media_id: { type: "string", description: "A JPEG or PNG from create_media_upload or add_media_from_url." }, text: { type: "string", description: "About 14 words at most." } },
      required: ["media_id", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "add_media_from_url",
    annotations: WRITE,
    description:
      "Fetches an image or video from a public https link and stores it. Returns a media_id to pass as media_ids to save_draft or publish_post. Images up to 20 MB; videos up to 200 MB, MP4. Instagram takes JPEG images.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "A public https link to the file itself." }, filename: { type: "string" } },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "create_media_upload",
    annotations: WRITE,
    description:
      "For a file on your own machine: returns a one-hour upload_url. POST the file's raw bytes to it with the file's Content-Type header (image/jpeg, image/png, video/mp4). The JSON answer has storageId; pass that as a media_id in media_ids. A file can be up to 100 MB this way; for a larger video use add_media_from_url.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_library",
    annotations: READ,
    description: "The content library: pieces of content planned before they are posts, with their kind, series, topic, stage and releases. get_library_piece has the texts.",
    inputSchema: { type: "object", properties: { stage: { type: "string", enum: STAGES } }, additionalProperties: false },
  },
  {
    name: "get_library_piece",
    annotations: READ,
    description: "One piece of the content library in full: notes, hook, the texts for X and LinkedIn, files and releases.",
    inputSchema: { type: "object", properties: { slug: { type: "string", description: "From list_library." } }, required: ["slug"], additionalProperties: false },
  },
  {
    name: "edit_library_piece",
    annotations: WRITE,
    description:
      "Changes a piece's title, series, kind, topic, stage, notes, hook or texts. Leave out what stays. Pass in base what those fields said when you read them: if someone changed one since, nothing is saved. Only marks the stage, and posts nothing.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        changes: { type: "object", properties: pieceTexts, additionalProperties: false },
        base: { type: "object", properties: pieceTexts, additionalProperties: false, description: "The same fields as in changes, as get_library_piece returned them." },
      },
      required: ["slug", "changes", "base"],
      additionalProperties: false,
    },
  },
  {
    name: "add_library_piece",
    annotations: WRITE,
    description:
      "Adds a piece to the content library, as a draft for no account. Upload its files first with create_media_upload, and refer to one in notes as /content/media/<name>. A slug that exists is left alone.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "A short name of a-z, 0-9 and dashes." },
        title: { type: "string" },
        kind: { type: "string", enum: PIECE_KINDS },
        series: { type: "string", description: "The series it belongs to." },
        topic: { type: "string" },
        stage: { type: "string", enum: STAGES, description: "Default draft." },
        hook: { type: "string" },
        notes: { type: "string", description: "Markdown." },
        post_x: { type: "string" },
        post_linkedin: { type: "string" },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Lower case, with its extension, such as launch-poster.jpg." },
              role: { type: "string", enum: FILE_ROLES, description: "wide and tall are the two cuts of a video. note is a file the notes link to." },
              media_id: { type: "string", description: "The storageId the upload answered. Leave it out to use a file the library already has under this name." },
              mime_type: { type: "string", description: "Needed for files that aren't pictures or videos, such as text/vtt or application/pdf." },
              text: { type: "string", description: "A slide's headline or a download's label." },
            },
            required: ["name", "role"],
            additionalProperties: false,
          },
        },
        releases: {
          type: "array",
          items: {
            type: "object",
            properties: { where: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD" }, url: { type: "string" } },
            required: ["where", "date", "url"],
            additionalProperties: false,
          },
        },
      },
      required: ["slug", "title", "kind", "series"],
      additionalProperties: false,
    },
  },
  {
    name: "add_library_file",
    annotations: WRITE,
    description: "Keeps an uploaded picture or video with a piece, so its notes can show it as /content/media/<name>.",
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string" }, name: { type: "string" }, media_id: { type: "string", description: "The storageId the upload answered." } },
      required: ["slug", "name", "media_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_library_file",
    annotations: READ,
    description: "A link to one of the library's files, by its name.",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"], additionalProperties: false },
  },
  {
    name: "get_media_cleanup",
    annotations: READ,
    description: "How many uploaded files no draft uses, their size, and when they are deleted.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "set_media_cleanup",
    annotations: WRITE,
    description: "Chooses when unused uploads are deleted: after 1, 7 or 30 days, or null for only when asked.",
    inputSchema: { type: "object", properties: { after_days: { type: ["number", "null"], enum: [...CLEANUP_DAYS, null] } }, required: ["after_days"], additionalProperties: false },
  },
  {
    name: "clean_up_media",
    annotations: FINAL,
    description: "Deletes uploads no draft uses, up to 100 at a time. more says whether to call it again.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "delete_all_my_data",
    annotations: FINAL,
    description:
      "Deletes everything this person has in BuddySocials: accounts, synced posts and comments, drafts, files, goals, Ideas and settings. It can't be undone. Only call it when the person asked for exactly this, and have them type their email for confirm_email.",
    inputSchema: { type: "object", properties: { confirm_email: { type: "string" } }, required: ["confirm_email"], additionalProperties: false },
  },
];
