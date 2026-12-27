import { Canvas, Circle, Fill, Group } from "@shopify/react-native-skia";
import { useEffect, useState } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  cancelAnimation, Easing, FadeOut, useDerivedValue, useReducedMotion,
  useSharedValue, withDelay, withRepeat, withTiming,
} from "react-native-reanimated";
import { CANVAS, EYES } from "@shared/mark";
import { color, motion } from "@/theme";
import { Button } from "./button";

/** The native splash (app.config, scripts/icon.ts) draws the same eyes at 1.6x in this width, so the handover doesn't show. */
const SIZE = 160;
const SCALE = (SIZE * 1.6) / CANVAS;
/** The eyes hold still while the native splash fades out over them. */
const HOLD_MS = 300;
/** One look to each side and back, with a blink on the way across. */
const LOOK_MS = 3600;

const exit = FadeOut.duration(motion.ui).easing(motion.easeOut);

const toCanvas = [{ translateX: SIZE / 2 }, { translateY: SIZE / 2 }, { scale: SCALE }, { translateX: -CANVAS / 2 }, { translateY: -EYES.y }];

export function LaunchScreen({ canSkip, onFinish }: { canSkip: boolean; onFinish: () => void }) {
  const reduced = useReducedMotion();
  const phase = useSharedValue(0);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (reduced) return;
    phase.set(withDelay(HOLD_MS, withRepeat(withTiming(Math.PI * 2, { duration: LOOK_MS, easing: Easing.linear }), -1)));
    return () => cancelAnimation(phase);
  }, [phase, reduced]);

  useEffect(() => {
    if (!canSkip) return;
    const timer = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(timer);
  }, [canSkip]);

  // tanh holds the look at each side and crosses quickly in between.
  const look = useDerivedValue(() => [{ translateX: (EYES.rest.x * Math.tanh(4 * Math.cos(phase.get()))) / Math.tanh(4) }]);
  const blink = useDerivedValue(() => [{ scaleY: 1 - 0.94 * Math.exp(-(((phase.get() - Math.PI / 2) / 0.13) ** 2)) }]);

  return (
    <Animated.View
      exiting={reduced ? undefined : exit}
      style={[StyleSheet.absoluteFill, { backgroundColor: color.bg, alignItems: "center", justifyContent: "center" }]}
    >
      <Canvas
        androidWarmup
        style={{ width: SIZE, height: SIZE }}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={canSkip ? "Syncing accounts" : "Opening BuddySocials"}
      >
        <Fill color={color.bg} />
        <Group transform={toCanvas}>
          <Group transform={blink} origin={{ x: CANVAS / 2, y: EYES.y }}>
            {EYES.whites.map((x) => <Circle key={x} cx={x} cy={EYES.y} r={EYES.white} color={color.fg} />)}
            <Group transform={look}>
              {EYES.whites.map((x) => <Circle key={x} cx={x} cy={EYES.y + EYES.rest.y} r={EYES.pupil} color={color.bg} />)}
            </Group>
          </Group>
        </Group>
      </Canvas>
      {canSkip && slow ? (
        <Button label="Continue in background" variant="ghost" onPress={onFinish} style={{ position: "absolute", bottom: "10%" }} />
      ) : null}
    </Animated.View>
  );
}
