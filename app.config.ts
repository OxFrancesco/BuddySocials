import type { ConfigContext, ExpoConfig } from "expo/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AndroidConfig, withAndroidColorsNight, withAndroidManifest, withDangerousMod, type ConfigPlugin } from "expo/config-plugins";
import type { WithAndroidWidgetsParams } from "react-native-android-widget";

type HomeWidget = WithAndroidWidgetsParams["widgets"][number];

const W = (name: string, label: string, description: string, cols: number, rows: number, preview: string): HomeWidget => ({
  name,
  label,
  description,
  minWidth: "110dp",
  minHeight: "50dp",
  targetCellWidth: cols,
  targetCellHeight: rows,
  maxResizeWidth: "900dp",
  maxResizeHeight: "900dp",
  resizeMode: "horizontal|vertical",
  updatePeriodMillis: 1_800_000,
  previewImage: `./assets/widget-preview/${preview}.png`,
});

/** Inter is made by scripts/fonts.py. The file names are the family names the app uses. */
const FONTS = ["Inter-Regular", "Inter-Medium", "Inter-SemiBold", "InterDisplay-SemiBold", "IBMPlexMono-Regular"].map((name) => `./assets/fonts/${name}.ttf` as const);

/** Paper and Graphite, the page colours in src/theme.ts. */
const PAPER = "#FFFFFF";
const GRAPHITE = "#111214";

/** `backgroundColor` only sets the light one, and the window would flash white behind a dark app. */
const withDarkWindow: ConfigPlugin = (config) =>
  withAndroidColorsNight(config, (mod) => {
    const colors = (mod.modResults.resources.color ??= []);
    const kept = colors.filter((entry) => entry.$.name !== "activityBackground");
    mod.modResults.resources.color = [...kept, { $: { name: "activityBackground" }, _: GRAPHITE }];
    return mod;
  });

/**
 * React Native only listens for Android's new back signal on Android 16 and up. Asking for it on 13 to 15 as well makes
 * the back button leave the app from every page, so those keep the old one.
 */
const withBackByVersion: ConfigPlugin = (config) =>
  withDangerousMod(
    withAndroidManifest(config, (mod) => {
      const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
      application.$["android:enableOnBackInvokedCallback"] = "@bool/predictive_back" as never;
      return mod;
    }),
    [
      "android",
      (mod) => {
        for (const [folder, on] of [["values", false], ["values-v36", true]] as const) {
          const path = join(mod.modRequest.platformProjectRoot, "app/src/main/res", folder);
          mkdirSync(path, { recursive: true });
          writeFileSync(join(path, "predictive_back.xml"), `<resources>\n  <bool name="predictive_back">${on}</bool>\n</resources>\n`);
        }
        return mod;
      },
    ],
  );

const homeWidgets: WithAndroidWidgetsParams = {
  fonts: FONTS,
  widgets: [
    // Every widget resizes from 2x1 up; each one lays itself out for its current size.
    W("Views", "Views", "Views this week with the daily trend", 4, 2, "views"),
    W("Mix", "Platform mix", "Daily views with each platform in its own colour", 4, 2, "mix"),
    W("Pulse", "Pulse", "Views, interactions and new followers this week", 2, 2, "pulse"),
    W("Platforms", "Platforms", "Views by platform with the change from last week", 4, 2, "platforms"),
    W("Goals", "Goals", "Progress on your goals", 4, 2, "goals"),
    W("Inbox", "Inbox", "Comments waiting for a reply", 4, 2, "inbox"),
    W("LatestPost", "Latest post", "Your newest post and how it is doing", 4, 2, "latest-post"),
  ],
};

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "BuddySocials",
  slug: "buddysocials",
  version: "1.0.0",
  scheme: "buddysocials",
  orientation: "default",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  backgroundColor: PAPER,
  android: {
    package: "com.francescooddo.buddysocials",
    adaptiveIcon: {
      backgroundColor: "#E8654F",
      foregroundImage: "./assets/android-icon-foreground.png",
      monochromeImage: "./assets/android-icon-monochrome.png",
    },
    predictiveBackGestureEnabled: true,
    // Added by the development client; the app never draws over other apps, and Play asks why it would.
    blockedPermissions: ["android.permission.SYSTEM_ALERT_WINDOW"],
  },
  ios: { bundleIdentifier: "com.francescooddo.buddysocials", supportsTablet: true },
  plugins: [
    "expo-router",
    "expo-secure-store",
    "expo-web-browser",
    [
      "expo-image-picker",
      {
        photosPermission: "BuddySocials attaches the photos and videos you choose to your posts.",
        cameraPermission: "BuddySocials uses the camera to take photos and videos for your posts.",
        microphonePermission: "BuddySocials records sound with the videos you take for your posts.",
      },
    ],
    [
      "expo-font",
      {
        fonts: FONTS,
      },
    ],
    ["expo-splash-screen", { backgroundColor: PAPER, image: "./assets/splash-icon.png", imageWidth: 160, dark: { backgroundColor: GRAPHITE, image: "./assets/splash-icon.png" } }],
    [
      "expo-build-properties",
      {
        android: {
          buildArchs: ["arm64-v8a"],
          // WorkManager builds its database, workers and input mergers by reflection; R8 must keep them
          // or background widget renders (resize, scheduled refresh) silently fail.
          extraProguardRules: [
            "-keep class * extends androidx.room.RoomDatabase { <init>(); }",
            "-keep class androidx.work.** { *; }",
            "-keep class * extends androidx.work.ListenableWorker { public <init>(android.content.Context, androidx.work.WorkerParameters); }",
            "-keep class * extends androidx.work.InputMerger { public <init>(); }",
            "-keep class com.reactnativeandroidwidget.** { *; }",
          ].join("\n"),
        },
      },
    ],
    ["react-native-android-widget", homeWidgets],
    withDarkWindow as unknown as string,
    withBackByVersion as unknown as string,
  ],
  experiments: { typedRoutes: true },
});
