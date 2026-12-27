import { useAuth } from "@clerk/expo";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { requestWidgetUpdate } from "react-native-android-widget";
import { api } from "../../convex/_generated/api";
import { isAccountSyncing } from "@/lib/sync";
import { forgetWidgets, hasWidgetToken, loadWidgetData, savePicture, saveWidgetToken } from "./snapshot";
import { HOME_WIDGETS, renderHomeWidget } from "./task-handler";

/** Counts refreshes. Only the newest one draws, so a slow one can't put old numbers back over a sign-out. */
let newest = 0;

/** Resolves false when there was nothing to show, so the widgets ask for the app. */
async function refreshAll(): Promise<boolean> {
  const mine = ++newest;
  const { snapshot, picture } = await loadWidgetData();
  for (const widgetName of HOME_WIDGETS) {
    if (mine !== newest) return true;
    await requestWidgetUpdate({
      widgetName,
      renderWidget: (info) => renderHomeWidget(widgetName, info, snapshot, picture),
      widgetNotFound: () => {},
    });
  }
  return snapshot !== null;
}

/**
 * The widgets go back to asking for the app. Called before signing out, and when the app finds nobody signed in: a
 * session can also end on its own, or have ended in a version that left the token behind. Never throws, so signing out
 * doesn't wait on a failure here.
 */
export async function clearHomeWidgets(): Promise<void> {
  if (Platform.OS !== "android") return;
  try {
    if (await forgetWidgets()) await refreshAll();
  } catch {
    // Nothing kept for one person is ever shown to another, and the next sign-in issues a new token.
  }
}

/**
 * Runs once after sign-in. On every platform it records who signed in. On
 * Android it also keeps the home screen widgets in step with the app: makes
 * sure this person has a read-only widget token, then redraws the widgets once
 * after each sync settles or when the app goes to the background.
 */
export function HomeWidgetSync() {
  const { isAuthenticated } = useConvexAuth();
  const { userId } = useAuth();
  const issueToken = useMutation(api.homeWidgets.issueToken);
  const accounts = useQuery(api.accounts.list, isAuthenticated ? {} : "skip");
  const open = useQuery(api.comments.openSummary, isAuthenticated ? {} : "skip");
  const latest = useQuery(api.dashboard.latestPost, Platform.OS === "android" && isAuthenticated ? {} : "skip");
  const issuing = useRef<Promise<void> | null>(null);
  const ensureProfile = useMutation(api.profiles.ensure);
  const ensured = useRef(false);

  useEffect(() => {
    if (!isAuthenticated || ensured.current) return;
    ensured.current = true;
    void ensureProfile({}).catch(() => {
      ensured.current = false;
    });
  }, [isAuthenticated, ensureProfile]);

  // Set while this person is signed in and this component is on screen, so a late answer never stores a token for them.
  const person = useRef<string | null>(null);
  useEffect(() => {
    person.current = isAuthenticated ? (userId ?? null) : null;
    return () => {
      person.current = null;
    };
  }, [isAuthenticated, userId]);

  // The widget server doesn't send pictures, so the app keeps a small copy of the latest post's for the widget to use.
  const latestId = latest?.post._id;
  const latestUrl = latest?.post.thumbnailUrl;
  const latestPicture = useRef<{ postId: string; url: string } | null>(null);

  const refresh = useCallback(async () => {
    const id = person.current;
    if (id === null) return;
    /** Issuing a token ends the one before it, so refreshes that need one at the same time share it. */
    const ensureToken = async () => {
      if (await hasWidgetToken(id)) return;
      issuing.current ??= (async () => {
        const token = await issueToken({});
        if (person.current === id) await saveWidgetToken(token, id);
      })().finally(() => {
        issuing.current = null;
      });
      await issuing.current;
    };
    try {
      // Twice at most: when the server refuses a token that was fine until now, a new one is issued at once.
      for (let attempt = 0; attempt < 2 && person.current === id; attempt++) {
        await ensureToken();
        if (!(await refreshAll())) continue;
        // After the token, because a new one drops the picture kept with the one before it.
        const wanted = latestPicture.current;
        if (wanted && (await savePicture(id, wanted.postId, wanted.url).catch(() => false))) await refreshAll();
        return;
      }
    } catch {
      // The next sync, or leaving the app, tries again.
    }
  }, [issueToken]);

  useEffect(() => {
    latestPicture.current = latestId && latestUrl ? { postId: latestId, url: latestUrl } : null;
    if (!userId || !latestId || !latestUrl) return;
    void savePicture(userId, latestId, latestUrl).then((changed) => (changed ? refresh() : undefined), () => {});
  }, [latestId, latestUrl, refresh, userId]);

  const now = Date.now();
  const syncing = accounts?.some((account) => isAccountSyncing(account, now)) ?? false;
  const lastSync = accounts?.reduce((max, account) => Math.max(max, account.lastSyncedAt ?? 0), 0);

  useEffect(() => {
    if (Platform.OS !== "android" || !isAuthenticated || lastSync === undefined || syncing) return;
    const timer = setTimeout(() => void refresh(), 400);
    return () => clearTimeout(timer);
  }, [isAuthenticated, lastSync, open?.count, refresh, syncing]);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") void refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  return null;
}
