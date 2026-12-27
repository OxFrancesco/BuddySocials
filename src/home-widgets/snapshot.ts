import AsyncStorage from "@react-native-async-storage/async-storage";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as SecureStore from "expo-secure-store";
import type { Platform } from "@shared/platforms";
import { convexSiteUrl } from "@/lib/config";

export type HomeSnapshot = {
  today: string;
  since: string;
  /** Views per day for the last 14 days, all platforms. */
  daily: number[];
  week: number;
  previousWeek: number;
  newFollowers: number;
  followersTotal: number;
  engagement: number;
  perPlatform: {
    platform: Platform;
    views: number;
    previousViews: number;
    engagement: number;
    newFollowers: number;
    followers: number | null;
    daily: number[];
  }[];
  goals: {
    id: string;
    title: string;
    value: number;
    target: number;
    progress: number;
    pace: number;
    state: "done" | "ahead" | "behind" | "missed" | "upcoming";
    daysLeft: number;
    streak: number;
  }[];
  latestPost: {
    id: string;
    platform: Platform;
    title: string;
    publishedAt: number;
    views: number | null;
    likes: number | null;
    comments: number | null;
    curve: number[];
  } | null;
  openCount: number;
  latest: { id: string; platform: Platform; author: string; text: string; publishedAt: number }[];
};

const TOKEN_KEY = "home-widget-token";
const CACHE_KEY = "home-widget-snapshot";
const PICTURE_KEY = "home-widget-picture";

/** The read-only widget token and the person it was issued to. Everything kept for the widgets carries the same person. */
type Token = { token: string; userId: string };
type KeptSnapshot = { userId: string; snapshot: HomeSnapshot };
type KeptPicture = { userId: string; postId: string; data: string };
export type WidgetData = { snapshot: HomeSnapshot | null; picture: string | null };

const NOTHING: WidgetData = { snapshot: null, picture: null };

function parse<T extends { userId: string }>(raw: string | null): T | null {
  if (!raw?.startsWith("{")) return null;
  try {
    const value = JSON.parse(raw) as Partial<T>;
    return typeof value.userId === "string" ? (value as T) : null;
  } catch {
    return null;
  }
}

/**
 * Versions before 28 December 2026 kept the bare token, without whose it was. That one is never used: the widgets ask
 * for the app, and opening it issues a new token to whoever is signed in.
 */
async function readToken(): Promise<Token | null> {
  return parse<Token>(await SecureStore.getItemAsync(TOKEN_KEY));
}

const sameToken = async (kept: Token) => (await readToken())?.token === kept.token;

/** True when this person already has a token on this phone. */
export async function hasWidgetToken(userId: string): Promise<boolean> {
  return (await readToken())?.userId === userId;
}

/** A new token for a person. What was kept for anyone before goes first. */
export async function saveWidgetToken(token: string, userId: string): Promise<void> {
  await forgetWidgets();
  await SecureStore.setItemAsync(TOKEN_KEY, JSON.stringify({ token, userId } satisfies Token));
}

/** Drops the token and everything kept for the widgets. Resolves false when there was nothing to drop. */
export async function forgetWidgets(): Promise<boolean> {
  const had = (await SecureStore.getItemAsync(TOKEN_KEY)) !== null || (await AsyncStorage.getItem(CACHE_KEY)) !== null;
  // The token goes first: nothing is shown without it, also when the rest fails.
  await SecureStore.deleteItemAsync(TOKEN_KEY);
  await AsyncStorage.multiRemove([CACHE_KEY, PICTURE_KEY]);
  return had;
}

/** Fills fields an older app version may not have cached. */
function withDefaults(snapshot: HomeSnapshot): HomeSnapshot {
  return {
    ...snapshot,
    followersTotal: snapshot.followersTotal ?? 0,
    engagement: snapshot.engagement ?? 0,
    goals: snapshot.goals ?? [],
    latestPost: snapshot.latestPost ?? null,
    perPlatform: (snapshot.perPlatform ?? []).map((entry) => ({
      ...entry,
      previousViews: entry.previousViews ?? 0,
      newFollowers: entry.newFollowers ?? 0,
      daily: entry.daily ?? [],
    })),
  };
}

async function keptSnapshot(userId: string): Promise<HomeSnapshot | null> {
  const kept = parse<KeptSnapshot>(await AsyncStorage.getItem(CACHE_KEY));
  return kept?.userId === userId ? withDefaults(kept.snapshot) : null;
}

/** The latest numbers from the server, or null when it said the token is no longer good. Throws when it can't be reached. */
async function fetchSnapshot({ token }: Token): Promise<HomeSnapshot | null> {
  const response = await fetch(`${convexSiteUrl}/widget-snapshot`, { headers: { authorization: `Bearer ${token}` } });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`Widget snapshot: ${response.status}`);
  return withDefaults((await response.json()) as HomeSnapshot);
}

/**
 * What the widgets show: fresh numbers, or the last good ones when the server can't be reached. A request can take long
 * enough for someone to sign out, or for the next person to sign in, so the token is checked again before anything is
 * saved and before anything is returned.
 */
export async function loadWidgetData(): Promise<WidgetData> {
  const kept = await readToken();
  if (kept === null) return NOTHING;
  const fresh = convexSiteUrl ? await fetchSnapshot(kept).catch(() => "unreachable" as const) : "unreachable";
  if (!(await sameToken(kept))) return await loadWidgetData();
  if (fresh === null) {
    await forgetWidgets();
    return NOTHING;
  }
  if (fresh !== "unreachable") await AsyncStorage.setItem(CACHE_KEY, JSON.stringify({ userId: kept.userId, snapshot: fresh } satisfies KeptSnapshot));
  const snapshot = fresh === "unreachable" ? await keptSnapshot(kept.userId) : fresh;
  const picture = await keptPicture(kept.userId, snapshot?.latestPost?.id);
  if (await sameToken(kept)) return { snapshot, picture };
  // Signed out while the numbers were being saved: they are nobody's now.
  const now = await readToken();
  if (now?.userId !== kept.userId && (await keptSnapshot(kept.userId)) !== null) await AsyncStorage.removeItem(CACHE_KEY);
  return await loadWidgetData();
}

/** Keeps the latest post's thumbnail as a small JPEG, because its link expires. Resolves true when it is a new picture. */
export async function savePicture(userId: string, postId: string, url: string): Promise<boolean> {
  const kept = parse<KeptPicture>(await AsyncStorage.getItem(PICTURE_KEY));
  if (kept?.postId === postId && kept.userId === userId) return false;
  const image = await ImageManipulator.manipulate(url).resize({ width: 320 }).renderAsync();
  const { base64 } = await image.saveAsync({ base64: true, compress: 0.8, format: SaveFormat.JPEG });
  if (!base64 || !(await hasWidgetToken(userId))) return false;
  await AsyncStorage.setItem(PICTURE_KEY, JSON.stringify({ userId, postId, data: `data:image/jpeg;base64,${base64}` } satisfies KeptPicture));
  return true;
}

/** The kept picture, when it belongs to this person and to the post the widget shows. */
async function keptPicture(userId: string, postId: string | undefined): Promise<string | null> {
  const kept = postId ? parse<KeptPicture>(await AsyncStorage.getItem(PICTURE_KEY)) : null;
  return kept?.userId === userId && kept.postId === postId ? kept.data : null;
}
