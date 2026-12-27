import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeOut, useReducedMotion } from "react-native-reanimated";
import { motion, useColors } from "@/theme";
import { Button } from "./button";
import { ARCH, ArchEyes } from "./eyes";

/** The eyes hold still while the native splash fades out over them. */
const HOLD_MS = 300;

const exit = FadeOut.duration(motion.ui).easing(motion.easeOut);

/**
 * The native splash (app.config, scripts/icon.ts) shows this same arch, in this size and place, on this background in
 * light and dark. So there is one pair of eyes from the first frame, and they start to look around once the app runs.
 */
export function LaunchScreen({ canSkip, onFinish }: { canSkip: boolean; onFinish: () => void }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!canSkip) return;
    const timer = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(timer);
  }, [canSkip]);

  return (
    <Animated.View
      exiting={reduced ? undefined : exit}
      style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, alignItems: "center", justifyContent: "center" }]}
    >
      <View accessible accessibilityRole="progressbar" accessibilityLabel={canSkip ? "Syncing accounts" : "Opening BuddySocials"} style={{ width: ARCH.width, height: ARCH.height }}>
        <ArchEyes mood="look" hold={HOLD_MS} />
      </View>
      {canSkip && slow ? <Button label="Continue in background" variant="ghost" onPress={onFinish} style={{ position: "absolute", bottom: "10%" }} /> : null}
    </Animated.View>
  );
}
