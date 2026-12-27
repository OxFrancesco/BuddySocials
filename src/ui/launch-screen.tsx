import { Canvas, Circle, Fill, Group } from "@shopify/react-native-skia";
import { useEffect, useState } from "react";
import { StyleSheet, useWindowDimensions } from "react-native";
import Animated, {
  cancelAnimation, Easing, FadeOut, useDerivedValue, useReducedMotion,
  useSharedValue, withRepeat, withTiming,
} from "react-native-reanimated";
import { CANVAS, EYES } from "@shared/mark";
import { color, motion } from "@/theme";
import { Button } from "./button";

/** The native splash draws the eyes at 1.6x in a 72dp image. Starting there hides the handover. */
const SPLASH_SCALE = (72 * 1.6) / CANVAS;
const EYES_WIDTH = EYES.whites[1] - EYES.whites[0] + EYES.white * 2;
/** One look to each side and back, with a blink on the way across. */
const LOOK_MS = 3600;

const exit = FadeOut.duration(motion.ui).easing(motion.easeOut);

export function LaunchScreen({ canSkip, onFinish }: { canSkip: boolean; onFinish: () => void }) {
  const { width, height } = useWindowDimensions();
  const size = Math.min(196, width * 0.65, height * 0.52);
  const reduced = useReducedMotion();
  const progress = useSharedValue(reduced ? 1 : 0);
  const phase = useSharedValue(0);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (reduced) return;
    progress.set(withTiming(1, { duration: 540, easing: motion.easeOut }));
    phase.set(withRepeat(withTiming(Math.PI * 2, { duration: LOOK_MS, easing: Easing.linear }), -1));
    return () => {
      cancelAnimation(progress);
      cancelAnimation(phase);
    };
  }, [phase, progress, reduced]);

  useEffect(() => {
    if (!canSkip) return;
    const timer = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(timer);
  }, [canSkip]);

  const grow = useDerivedValue(() => {
    const scale = SPLASH_SCALE + progress.get() * (size / (EYES_WIDTH + 4) - SPLASH_SCALE);
    return [{ translateX: size / 2 }, { translateY: size / 2 }, { scale }, { translateX: -CANVAS / 2 }, { translateY: -EYES.y }];
  });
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
        style={{ width: size, height: size }}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={canSkip ? "Syncing accounts" : "Opening BuddySocials"}
      >
        <Fill color={color.bg} />
        <Group transform={grow}>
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
