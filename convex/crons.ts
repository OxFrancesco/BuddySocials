import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval("sync accounts", { minutes: 30 }, internal.accounts.syncDue, {});
crons.interval("delete unused uploads", { hours: 1 }, internal.media.sweep, {});
// New accounts are linked as they connect; this catches the ones that failed.
crons.interval("link instagram users for meta callbacks", { hours: 6 }, internal.complianceNode.linkInstagramAccounts, {});

export default crons;
