import { useMutation, useQuery } from "convex/react";
import type { FunctionReference } from "convex/server";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { api } from "../../convex/_generated/api";
import { useNow } from "./hooks";

/** Longer than any real sync. Past this the claim is treated as dead, like the server does. */
export const SYNC_VISIBLE_MS = 2 * 60_000;

/** Foreground polling cadence while the app stays open. */
const FOREGROUND_SYNC_MS = 3 * 60_000;

/** Short guard so rapid AppState flickers (OAuth sheet, notification shade) don't double-fire. */
const OPEN_TRIGGER_GUARD_MS = 5_000;

export function isAccountSyncing(account: { status: string; syncStartedAt: number | null }, now: number): boolean {
  return account.status === "syncing" && account.syncStartedAt !== null && now - account.syncStartedAt < SYNC_VISIBLE_MS;
}

/** What the server said, for the person, or `fallback` when it only said that something failed. Production never says more. */
export function syncErrorText(cause: unknown, fallback = "Sync didn't start. Try again."): string {
  if (!(cause instanceof Error)) return fallback;
  const said = /Uncaught (?:Convex)?Error: ([^\n]+)/.exec(cause.message)?.[1]?.trim();
  if (said) return said;
  const line = cause.message.split("\n")[0]!.trim();
  return !line || /^\[CONVEX|\[Request ID|Server Error/.test(line) ? fallback : line;
}

/** True while any account is being synced. */
export function useSyncing(): boolean {
  const accounts = useQuery(api.accounts.list, {});
  const now = useNow();
  return accounts?.some((account) => isAccountSyncing(account, now)) ?? false;
}

/**
 * `useQuery` for dashboard numbers. A sync writes each account in several steps, and every
 * step would redraw every chart. This keeps the last result on screen until the sync ends,
 * and preserves object identity when the numbers did not change.
 */
export function useSyncedQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: Query["_args"],
): Query["_returnType"] | undefined {
  const value = useQuery(query, args) as Query["_returnType"] | undefined;
  const syncing = useSyncing();
  const key = JSON.stringify(args);
  const held = useRef<{ key: string; json: string | undefined; value: Query["_returnType"] | undefined } | null>(null);
  if (held.current === null || held.current.key !== key) {
    held.current = { key, json: value === undefined ? undefined : JSON.stringify(value), value };
  } else if (!syncing || held.current.value === undefined || value === undefined) {
    const nextJson = value === undefined ? undefined : JSON.stringify(value);
    if (nextJson !== held.current.json) {
      held.current = { key, json: nextJson, value };
    }
  }
  return held.current.value;
}

/**
 * Mounted only while Convex is authenticated. A reconnect starts a new check
 * without carrying over the previous session's response or cooldown.
 */
export function AutoSync({ onReady }: { onReady?: () => void }) {
  const [openSync, setOpenSync] = useState<"pending" | "ready" | "failed">("pending");
  const syncOnOpen = useMutation(api.accounts.syncOnOpen);
  const lastTriggeredAt = useRef(0);
  const inFlight = useRef(false);

  const trigger = useCallback(() => {
    if (inFlight.current) return;
    const now = Date.now();
    if (now - lastTriggeredAt.current < OPEN_TRIGGER_GUARD_MS) return;
    lastTriggeredAt.current = now;
    inFlight.current = true;
    void syncOnOpen({})
      .then(() => setOpenSync("ready"), () => {
        lastTriggeredAt.current = 0;
        setOpenSync("failed");
      })
      .finally(() => {
        inFlight.current = false;
      });
  }, [syncOnOpen]);

  useEffect(() => {
    trigger();

    let timer: ReturnType<typeof setInterval> | null = null;
    const startTimer = () => {
      if (timer !== null) return;
      timer = setInterval(trigger, FOREGROUND_SYNC_MS);
    };
    const stopTimer = () => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    };

    if (AppState.currentState === "active") startTimer();

    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        trigger();
        startTimer();
      } else {
        stopTimer();
      }
    });

    return () => {
      stopTimer();
      subscription.remove();
    };
  }, [trigger]);

  // The mutation commits all claims before resolving. Only then can an idle list mean done.
  const accounts = useQuery(api.accounts.list, onReady && openSync === "ready" ? {} : "skip");
  useEffect(() => {
    if (!onReady) return;
    if (openSync === "failed") return onReady();
    if (!accounts) return;

    // Abandoned syncs expire without another database update.
    const now = Date.now();
    let deadline = now;
    for (const account of accounts) {
      if (isAccountSyncing(account, now) && account.syncStartedAt !== null) {
        deadline = Math.max(deadline, account.syncStartedAt + SYNC_VISIBLE_MS);
      }
    }
    if (deadline === now) return onReady();
    const timer = setTimeout(onReady, deadline - now);
    return () => clearTimeout(timer);
  }, [accounts, openSync, onReady]);

  return null;
}
