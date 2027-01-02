import { useEffect } from "react";
import { View } from "react-native";
import Animated, {
  Easing, cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withSequence, withTiming, type SharedValue,
} from "react-native-reanimated";
import { EYES } from "@shared/mark";
import { motion, useColors } from "@/theme";

/** `rest`: look ahead. `look`: side to side while something loads. `up`: at what just happened above them. */
export type Mood = "rest" | "look" | "up";

const SPAN = EYES.whites[1] - EYES.whites[0] + EYES.white * 2;
/** One look to each side and back. */
const LOOK_MS = 3600;
const PUPIL = "#1D1C1A";

/** How far something throws the pupils off where they look, from -1 to 1 on each axis. */
export type Throw = SharedValue<{ x: number; y: number }>;

type EyesProps = { mood?: Mood; thrown?: Throw; hold?: number };

/**
 * The two eyes, drawn from shared/mark.ts and moved on the UI thread. `thrown` rattles the pupils inside their whites.
 * `hold` keeps the eyes still for a moment, while they arrive.
 */
export function Eyes({ width, mood = "rest", thrown, hold = 0 }: EyesProps & { width: number }) {
  const reduced = useReducedMotion();
  const unit = width / SPAN;
  const white = EYES.white * unit;
  const pupil = EYES.pupil * unit;
  const phase = useSharedValue(0);
  const lid = useSharedValue(1);

  useEffect(() => {
    if (reduced) return;
    if (mood === "look") phase.set(withDelay(hold, withRepeat(withTiming(Math.PI * 2, { duration: LOOK_MS, easing: Easing.linear }), -1)));
    lid.set(
      withDelay(
        hold,
        withRepeat(
          withSequence(withDelay(mood === "look" ? 1650 : 5200, withTiming(0.06, { duration: 110, easing: motion.easeInOut })), withTiming(1, { duration: 160, easing: motion.easeOut })),
          -1,
        ),
      ),
    );
    return () => {
      cancelAnimation(phase);
      cancelAnimation(lid);
      phase.set(0);
      lid.set(1);
    };
  }, [hold, lid, mood, phase, reduced]);

  const lids = useAnimatedStyle(() => ({ transform: [{ scaleY: lid.get() }] }));
  const pupils = useAnimatedStyle(() => {
    const off = thrown?.get();
    const reach = EYES.white - EYES.pupil - 1;
    // Thrown pupils swing through the whole white, so the look lets go of them for as long as that lasts.
    const held = off ? 1 - Math.min(1, Math.hypot(off.x, off.y) * 1.5) : 1;
    // tanh holds the look at each side and crosses quickly in between.
    const x = (mood === "up" ? 0 : mood === "look" ? (EYES.rest.x * Math.tanh(4 * Math.cos(phase.get()))) / Math.tanh(4) : EYES.rest.x) * held + (off ? off.x * reach : 0);
    const y = (mood === "up" ? -reach : EYES.rest.y) * held + (off ? off.y * reach : 0);
    // A pupil never leaves its white.
    const fit = Math.min(1, reach / Math.max(reach, Math.hypot(x, y)));
    return { transform: [{ translateX: x * fit * unit }, { translateY: y * fit * unit }] };
  });

  return (
    <Animated.View style={[{ width, height: white * 2, flexDirection: "row", justifyContent: "space-between" }, lids]} pointerEvents="none">
      {EYES.whites.map((x) => (
        <View key={x} style={{ width: white * 2, height: white * 2, borderRadius: white, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center" }}>
          <Animated.View style={[{ width: pupil * 2, height: pupil * 2, borderRadius: pupil, backgroundColor: PUPIL }, pupils]} />
        </View>
      ))}
    </Animated.View>
  );
}

/** The arch the eyes live in. Every screen that shows it uses these proportions. */
export const ARCH = { width: 112, height: 148, eyes: 87, top: 40 } as const;

export function ArchEyes({ width = ARCH.width, height = ARCH.height, ...eyes }: EyesProps & { width?: number; height?: number }) {
  const c = useColors();
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={{ width, height, borderTopLeftRadius: width / 2, borderTopRightRadius: width / 2, backgroundColor: c.coral, alignItems: "center", paddingTop: (ARCH.top / ARCH.width) * width }}
    >
      <Eyes width={(ARCH.eyes / ARCH.width) * width} {...eyes} />
    </View>
  );
}
