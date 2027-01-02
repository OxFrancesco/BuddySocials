/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as accounts from "../accounts.js";
import type * as agent from "../agent.js";
import type * as agentWork from "../agentWork.js";
import type * as comments from "../comments.js";
import type * as compliance from "../compliance.js";
import type * as complianceNode from "../complianceNode.js";
import type * as connect from "../connect.js";
import type * as connectStore from "../connectStore.js";
import type * as crons from "../crons.js";
import type * as dashboard from "../dashboard.js";
import type * as desktopReleases from "../desktopReleases.js";
import type * as drafts from "../drafts.js";
import type * as files from "../files.js";
import type * as goals from "../goals.js";
import type * as homeWidgets from "../homeWidgets.js";
import type * as http from "../http.js";
import type * as ingest from "../ingest.js";
import type * as layouts from "../layouts.js";
import type * as lib_agentKeys from "../lib/agentKeys.js";
import type * as lib_agentModel from "../lib/agentModel.js";
import type * as lib_agentWeb from "../lib/agentWeb.js";
import type * as lib_connectErrors from "../lib/connectErrors.js";
import type * as lib_fileStore from "../lib/fileStore.js";
import type * as lib_owner from "../lib/owner.js";
import type * as lib_pieces from "../lib/pieces.js";
import type * as lib_postCounters from "../lib/postCounters.js";
import type * as lib_postDigest from "../lib/postDigest.js";
import type * as lib_rateLimits from "../lib/rateLimits.js";
import type * as lib_signedRequest from "../lib/signedRequest.js";
import type * as lib_slides from "../lib/slides.js";
import type * as lib_syncState from "../lib/syncState.js";
import type * as lib_youtubeViews from "../lib/youtubeViews.js";
import type * as library from "../library.js";
import type * as mcp from "../mcp.js";
import type * as media from "../media.js";
import type * as mediaImport from "../mediaImport.js";
import type * as profiles from "../profiles.js";
import type * as publish from "../publish.js";
import type * as social_batch from "../social/batch.js";
import type * as social_client from "../social/client.js";
import type * as social_comments from "../social/comments.js";
import type * as social_extract from "../social/extract.js";
import type * as social_facebook from "../social/facebook.js";
import type * as social_fetch from "../social/fetch.js";
import type * as social_linkedinDma from "../social/linkedinDma.js";
import type * as social_linkedinPages from "../social/linkedinPages.js";
import type * as social_linkedinUpload from "../social/linkedinUpload.js";
import type * as social_oauth from "../social/oauth.js";
import type * as social_probe from "../social/probe.js";
import type * as social_tiktokBusiness from "../social/tiktokBusiness.js";
import type * as social_tiktokInbox from "../social/tiktokInbox.js";
import type * as social_youtubeUpload from "../social/youtubeUpload.js";
import type * as sync from "../sync.js";
import type * as validators from "../validators.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  accounts: typeof accounts;
  agent: typeof agent;
  agentWork: typeof agentWork;
  comments: typeof comments;
  compliance: typeof compliance;
  complianceNode: typeof complianceNode;
  connect: typeof connect;
  connectStore: typeof connectStore;
  crons: typeof crons;
  dashboard: typeof dashboard;
  desktopReleases: typeof desktopReleases;
  drafts: typeof drafts;
  files: typeof files;
  goals: typeof goals;
  homeWidgets: typeof homeWidgets;
  http: typeof http;
  ingest: typeof ingest;
  layouts: typeof layouts;
  "lib/agentKeys": typeof lib_agentKeys;
  "lib/agentModel": typeof lib_agentModel;
  "lib/agentWeb": typeof lib_agentWeb;
  "lib/connectErrors": typeof lib_connectErrors;
  "lib/fileStore": typeof lib_fileStore;
  "lib/owner": typeof lib_owner;
  "lib/pieces": typeof lib_pieces;
  "lib/postCounters": typeof lib_postCounters;
  "lib/postDigest": typeof lib_postDigest;
  "lib/rateLimits": typeof lib_rateLimits;
  "lib/signedRequest": typeof lib_signedRequest;
  "lib/slides": typeof lib_slides;
  "lib/syncState": typeof lib_syncState;
  "lib/youtubeViews": typeof lib_youtubeViews;
  library: typeof library;
  mcp: typeof mcp;
  media: typeof media;
  mediaImport: typeof mediaImport;
  profiles: typeof profiles;
  publish: typeof publish;
  "social/batch": typeof social_batch;
  "social/client": typeof social_client;
  "social/comments": typeof social_comments;
  "social/extract": typeof social_extract;
  "social/facebook": typeof social_facebook;
  "social/fetch": typeof social_fetch;
  "social/linkedinDma": typeof social_linkedinDma;
  "social/linkedinPages": typeof social_linkedinPages;
  "social/linkedinUpload": typeof social_linkedinUpload;
  "social/oauth": typeof social_oauth;
  "social/probe": typeof social_probe;
  "social/tiktokBusiness": typeof social_tiktokBusiness;
  "social/tiktokInbox": typeof social_tiktokInbox;
  "social/youtubeUpload": typeof social_youtubeUpload;
  sync: typeof sync;
  validators: typeof validators;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
