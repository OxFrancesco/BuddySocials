import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Animated, { FadeOut, useAnimatedStyle, useFrameCallback, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useMovement } from "@/lib/shake";
import { motion, useColors } from "@/theme";
import { Button } from "./button";
import { ArchEyes } from "./eyes";

const WIDTH = 148;
const HEIGHT = 232;
const RISE_MS = 600;

/** The pupils hang on a loose spring: they fall behind when the phone moves, hit the edge of the white and bounce off. */
const STIFFNESS = 180;
const DAMPING = 4;
const PUSH = 45;
const BOUNCE = 0.7;
/** Holding a phone moves it about this much, in m/s². */
const STILL = 1.2;
/** From here it is a shake, with a tick in the hand, at most one every TICK_MS. */
const SHAKE = 9;
const TICK_MS = 140;

const exit = FadeOut.duration(motion.ui).easing(motion.easeOut);
const tick = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

/**
 * The native splash (app.config, scripts/icon.ts) is this empty background. The eyes come up from the bottom edge and stand
 * there, looking around until the app is ready. Shaking the phone rattles them.
 */
export function LaunchScreen({ canSkip, onFinish }: { canSkip: boolean; onFinish: () => void }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const [slow, setSlow] = useState(false);
  const height = HEIGHT + insets.bottom;

  const down = useSharedValue(reduced ? 0 : 1);
  const movement = useMovement();
  const thrown = useSharedValue({ x: 0, y: 0 });
  const speed = useSharedValue({ x: 0, y: 0 });
  const sinceTick = useSharedValue(TICK_MS);

  useEffect(() => {
    down.set(withTiming(0, { duration: RISE_MS, easing: motion.easeOut }));
  }, [down]);

  const shaking = useFrameCallback(({ timeSincePreviousFrame }) => {
    const ms = Math.min(timeSincePreviousFrame ?? 16, 32);
    const { x: ax, y: ay } = movement.get();
    const force = Math.hypot(ax, ay);
    const push = force < STILL ? 0 : PUSH;
    const at = thrown.get();
    const v = speed.get();
    if (push === 0 && Math.hypot(at.x, at.y) < 0.004 && Math.hypot(v.x, v.y) < 0.04) {
      if (at.x !== 0 || at.y !== 0) {
        thrown.set({ x: 0, y: 0 });
        speed.set({ x: 0, y: 0 });
      }
    } else {
      // Small steps, so a slow frame can't blow the spring up.
      const steps = Math.max(1, Math.ceil(ms / 8));
      const dt = ms / steps / 1000;
      let { x, y } = at;
      let { x: vx, y: vy } = v;
      for (let step = 0; step < steps; step++) {
        vx += (-ax * push - STIFFNESS * x - DAMPING * vx) * dt;
        vy += (ay * push - STIFFNESS * y - DAMPING * vy) * dt;
        x += vx * dt;
        y += vy * dt;
        const far = Math.hypot(x, y);
        if (far > 1) {
          x /= far;
          y /= far;
          const out = vx * x + vy * y;
          if (out > 0) {
            vx -= (1 + BOUNCE) * out * x;
            vy -= (1 + BOUNCE) * out * y;
          }
        }
      }
      thrown.set({ x, y });
      speed.set({ x: vx, y: vy });
    }
    sinceTick.set(sinceTick.get() + ms);
    if (force > SHAKE && sinceTick.get() >= TICK_MS) {
      sinceTick.set(0);
      scheduleOnRN(tick);
    }
  }, false);
  useEffect(() => {
    shaking.setActive(!reduced);
    return () => shaking.setActive(false);
  }, [reduced, shaking]);

  // The body giggles along, with its feet on the ground.
  const body = useAnimatedStyle(() => {
    const { x, y } = thrown.get();
    return { transform: [{ translateY: down.get() * height }, { skewX: `${x * 4}deg` }, { scaleY: 1 - y * 0.03 }] };
  });

  useEffect(() => {
    if (!canSkip) return;
    const timer = setTimeout(() => setSlow(true), 6000);
    return () => clearTimeout(timer);
  }, [canSkip]);

  return (
    <Animated.View
      exiting={reduced ? undefined : exit}
      style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, alignItems: "center", justifyContent: "flex-end", gap: 20 }]}
    >
      {canSkip && slow ? <Button label="Continue in background" variant="ghost" onPress={onFinish} /> : null}
      <View testID="launch-eyes" accessible accessibilityRole="progressbar" accessibilityLabel={canSkip ? "Syncing accounts" : "Opening BuddySocials"}>
        <Animated.View style={[{ transformOrigin: "50% 100%" }, body]}>
          <ArchEyes width={WIDTH} height={height} mood="look" hold={RISE_MS} thrown={thrown} />
        </Animated.View>
      </View>
    </Animated.View>
  );
}
