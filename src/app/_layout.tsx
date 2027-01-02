import { ClerkProvider, useAuth } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import { ConvexProviderWithAuth, ConvexReactClient, useConvexAuth } from "convex/react";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppState, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useReducedMotion } from "react-native-reanimated";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { createConvexClerkAuth } from "@/lib/convex-clerk-auth";
import { clerkPublishableKey, convexUrl } from "@/lib/config";
import { HomeWidgetSync, clearHomeWidgets } from "@/home-widgets/sync";
import { AutoSync, SYNC_VISIBLE_MS } from "@/lib/sync";
import { DialogHost } from "@/ui/dialog";
import { LaunchScreen } from "@/ui/launch-screen";
import { Body } from "@/ui/text";
import { useColors } from "@/theme";

void SplashScreen.preventAutoHideAsync();

const { useAuthForConvex, ConvexAuthRecovery } = createConvexClerkAuth(useAuth, (onResume) => {
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") onResume();
  });
  return () => subscription.remove();
});

export default function RootLayout() {
  const c = useColors();
  const convex = useMemo(() => (convexUrl ? new ConvexReactClient(convexUrl) : null), []);

  // What shows behind the app while it turns, unfolds or resizes.
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(c.bg);
  }, [c.bg]);

  if (!clerkPublishableKey || !convex) {
    return (
      <View onLayout={SplashScreen.hide} style={{ flex: 1, backgroundColor: c.bg, justifyContent: "center", padding: 24 }}>
        <Body>Missing EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY or EXPO_PUBLIC_CONVEX_URL.</Body>
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: c.bg }}>
      <StatusBar style="auto" />
      <KeyboardProvider>
      <ClerkProvider publishableKey={clerkPublishableKey} tokenCache={tokenCache}>
        <ConvexProviderWithAuth client={convex} useAuth={useAuthForConvex}>
          <ConvexAuthRecovery />
          <Navigator />
        </ConvexProviderWithAuth>
      </ClerkProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

function Navigator() {
  const { isLoaded, isSignedIn } = useAuth();
  const { isAuthenticated } = useConvexAuth();
  const [launching, setLaunching] = useState(true);
  const finish = useCallback(() => setLaunching(false), []);
  const signedIn = isSignedIn === true;

  if (launching && isLoaded && !signedIn) setLaunching(false);

  // Whoever opens the app signed out, for any reason, leaves no numbers on the home screen.
  useEffect(() => {
    if (isLoaded && isSignedIn === false) void clearHomeWidgets();
  }, [isLoaded, isSignedIn]);

  useEffect(() => {
    if (!launching || !signedIn) return;
    const timer = setTimeout(finish, SYNC_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [finish, launching, signedIn]);

  return (
    <View style={{ flex: 1 }} onLayout={SplashScreen.hide}>
      {signedIn && isAuthenticated ? <AutoSync onReady={launching ? finish : undefined} /> : null}
      {signedIn ? <HomeWidgetSync /> : null}
      {isLoaded ? (
        <View style={{ flex: 1 }} aria-hidden={launching}>
          <Routes signedIn={signedIn} />
        </View>
      ) : null}
      <DialogHost />
      {launching ? <LaunchScreen canSkip={signedIn} onFinish={finish} /> : null}
    </View>
  );
}

function Routes({ signedIn }: { signedIn: boolean }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const sheet = { presentation: "formSheet", sheetGrabberVisible: true, sheetCornerRadius: 10, contentStyle: { backgroundColor: c.popover } } as const;
  const modal = { presentation: "modal", animation: reduced ? "fade" : "slide_from_bottom" } as const;
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.bg }, animation: reduced ? "fade" : "default" }}>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="post/[id]" />
        <Stack.Screen name="widget/[id]" options={{ ...sheet, sheetAllowedDetents: [0.75, 1] }} />
        <Stack.Screen name="add-account" options={{ ...sheet, sheetAllowedDetents: "fitToContents" }} />
        <Stack.Screen name="account/[id]" options={{ ...sheet, sheetAllowedDetents: "fitToContents" }} />
        <Stack.Screen name="settings" />
        <Stack.Screen name="home-widgets" />
        <Stack.Screen name="mcp" />
        <Stack.Screen name="add-widget" options={modal} />
        <Stack.Screen name="goal/[id]" options={modal} />
        <Stack.Screen name="draft/[id]" options={modal} />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Screen name="sso-callback" />
    </Stack>
  );
}
