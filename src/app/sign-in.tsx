import { useSSO } from "@clerk/expo";
import * as AuthSession from "expo-auth-session";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useState } from "react";
import { Image, ScrollView, View, useWindowDimensions } from "react-native";
import Animated, { FadeInDown, useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppWidth, useWide } from "@/lib/hooks";
import { Button } from "@/ui/button";
import { Eyes } from "@/ui/eyes";
import { Body, Display } from "@/ui/text";
import { motion, useColors } from "@/theme";

WebBrowser.maybeCompleteAuthSession();

/** The line of creators from the website, short to tall, with the eyes among them. Every person in it is AI generated. */
const LINE = [
  { photo: require("../../assets/people/bed-journal.webp"), height: 0.3 },
  { photo: require("../../assets/people/skincare.webp"), height: 0.4 },
  { photo: null, height: 0.52 },
  { photo: require("../../assets/people/kitchen-talk.webp"), height: 0.66 },
  { photo: require("../../assets/people/cooking.webp"), height: 0.82 },
  { photo: require("../../assets/people/street-vlog.webp"), height: 1 },
] as const;
const GAP = 4;
/** The last one stands in front, so it is wider. */
const FRONT = 1.9;

function PeopleLine({ height }: { height: number }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const width = useAppWidth();
  const unit = (width - GAP * (LINE.length + 1)) / (LINE.length - 1 + FRONT);
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ height, flexDirection: "row", alignItems: "flex-end", gap: GAP, paddingHorizontal: GAP, overflow: "hidden" }}>
      {LINE.map((person, index) => {
        const wide = index === LINE.length - 1 ? unit * FRONT : unit;
        const tall = Math.max(wide * 0.8, person.height * height);
        return (
          <Animated.View
            key={index}
            entering={reduced ? undefined : FadeInDown.duration(500).delay(index * 60).easing(motion.easeOut)}
            style={{ width: wide, height: tall, borderTopLeftRadius: wide / 2, borderTopRightRadius: wide / 2, overflow: "hidden", backgroundColor: person.photo ? c.accent : c.coral }}
          >
            {person.photo ? (
              <Image source={person.photo} resizeMode="cover" style={{ width: "100%", height: "100%" }} />
            ) : (
              <View style={{ alignItems: "center", paddingTop: wide * 0.36 }}>
                <Eyes width={wide * 0.84} />
              </View>
            )}
          </Animated.View>
        );
      })}
    </View>
  );
}

export default function SignIn() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const { height } = useWindowDimensions();
  // Turned sideways there is no room for the line to rise, but the button always stays on screen.
  const line = Math.max(180, height - insets.top - (wide ? 260 : 250));
  const { startSSOFlow } = useSSO();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Warming the browser makes the Google sheet open instantly on Android.
  useEffect(() => {
    void WebBrowser.warmUpAsync();
    return () => {
      void WebBrowser.coolDownAsync();
    };
  }, []);

  async function signIn() {
    setBusy(true);
    setError(null);
    try {
      const { createdSessionId, setActive } = await startSSOFlow({
        strategy: "oauth_google",
        redirectUrl: AuthSession.makeRedirectUri({ scheme: "buddysocials", path: "sso-callback" }),
      });
      if (createdSessionId && setActive) await setActive({ session: createdSessionId });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Google sign-in did not finish.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView showsVerticalScrollIndicator={false} style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + 40 }}>
      <View style={{ paddingHorizontal: 20, gap: 20, alignItems: "flex-start" }}>
        <Display size={wide ? 68 : 46} numberOfLines={1} adjustsFontSizeToFit>
          BuddySocials
        </Display>
        {error ? <Body tone="danger">{error}</Body> : null}
        <Button testID="google-sign-in" variant="ink" label={busy ? "Opening Google" : "Continue with Google"} onPress={() => void signIn()} disabled={busy} />
      </View>
      <View style={{ flex: 1, minHeight: 28 }} />
      <PeopleLine height={line} />
    </ScrollView>
  );
}
