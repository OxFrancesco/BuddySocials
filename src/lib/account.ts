import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import type { Tone } from "@/ui/text";
import { isAccountSyncing } from "./sync";

export type Account = FunctionReturnType<typeof api.accounts.list>[number];

/** What is going on with an account, when something is. */
export function statusOf(account: Account, now: number): { text: string; tone: Tone } | null {
  if (isAccountSyncing(account, now)) return { text: "Syncing", tone: "working" };
  if (account.status === "reconnect") return { text: "Signed Out", tone: "danger" };
  if (account.status === "error") return { text: account.lastError ?? "Sync Failed", tone: "danger" };
  if (account.publishOnly) return { text: "Publishing Only", tone: "soft" };
  return null;
}

/** What the platform doesn't let the app read. */
export function limitOf(account: Account): string | null {
  return account.limited?.length ? `No Access to ${account.limited.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(", ")}` : null;
}
