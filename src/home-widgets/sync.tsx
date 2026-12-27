import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { requestWidgetUpdate } from "react-native-android-widget";
import { api } from "../../convex/_generated/api";
import { isAccountSyncing } from "@/lib/sync";
import { forgetSnapshot, getWidgetToken, loadPicture, loadSnapshot, savePicture, setWidgetToken } from "./snapshot";
import { HOME_WIDGETS, renderHomeWidget } from "./task-handler";

async function refreshAll() {
  const snapshot = await loadSnapshot();
  const picture = await loadPicture(snapshot);
  for (const widgetName of HOME_WIDGETS) {
    await requestWidgetUpdate({
      widgetName,
      renderWidget: (info) => renderHomeWidget(widgetName, info, snapshot, picture),
      widgetNotFound: () => {},
    });
  }
}

/** Before signing out: the widgets go back to asking for the app. Signing out never waits on a failure here. */
export async function clearHomeWidgets(): Promise<void> {
  if (Platform.OS !== "android") return;
  try {
    await forgetSnapshot();
    await refreshAll();
  } catch {
    // The next sign-in issues a new token either way.
  }
}

/**
 * Runs once after sign-in. On every platform it records who signed in. On
 * Android it also keeps the home screen widgets in step with the app: issues
 * the read-only widget token once, then redraws the widgets once after each
 * sync settles or when the app goes to the background.
 */
export function HomeWidgetSync() {
  const { isAuthenticated } = useConvexAuth();
  const issueToken = useMutation(api.homeWidgets.issueToken);
  const accounts = useQuery(api.accounts.list, isAuthenticated ? {} : "skip");
  const open = useQuery(api.comments.openSummary, isAuthenticated ? {} : "skip");
  const latest = useQuery(api.dashboard.latestPost, Platform.OS === "android" && isAuthenticated ? {} : "skip");
  const issuing = useRef(false);
  const tokenReady = useRef(false);
  const ensureProfile = useMutation(api.profiles.ensure);
  const ensured = useRef(false);

  useEffect(() => {
    if (!isAuthenticated || ensured.current) return;
    ensured.current = true;
    void ensureProfile({}).catch(() => {
      ensured.current = false;
    });
  }, [isAuthenticated, ensureProfile]);

  useEffect(() => {
    if (Platform.OS !== "android" || !isAuthenticated || issuing.current) return;
    issuing.current = true;
    void (async () => {
      if (!(await getWidgetToken())) await setWidgetToken(await issueToken({}));
      tokenReady.current = true;
      await refreshAll();
    })()
      .catch(() => {})
      .finally(() => {
        issuing.current = false;
      });
  }, [isAuthenticated, issueToken]);

  // The widget server doesn't send pictures, so the app keeps a small copy of the latest post's for the widget to use.
  const latestId = latest?.post._id;
  const latestUrl = latest?.post.thumbnailUrl;
  useEffect(() => {
    if (!latestId || !latestUrl) return;
    void savePicture(latestId, latestUrl).then((changed) => (changed && tokenReady.current ? refreshAll() : undefined), () => {});
  }, [latestId, latestUrl]);

  const now = Date.now();
  const syncing = accounts?.some((account) => isAccountSyncing(account, now)) ?? false;
  const lastSync = accounts?.reduce((max, account) => Math.max(max, account.lastSyncedAt ?? 0), 0);

  useEffect(() => {
    if (Platform.OS !== "android" || !isAuthenticated || !tokenReady.current || lastSync === undefined || syncing) return;
    const timer = setTimeout(() => {
      void refreshAll().catch(() => {});
    }, 400);
    return () => clearTimeout(timer);
  }, [isAuthenticated, lastSync, open?.count, syncing]);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") void refreshAll().catch(() => {});
    });
    return () => subscription.remove();
  }, []);

  return null;
}
