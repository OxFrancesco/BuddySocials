import { Canvas, Fill, Path, Skia } from "@shopify/react-native-skia";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, useWindowDimensions } from "react-native";
import Animated, {
  cancelAnimation, Easing, FadeOut, useDerivedValue, useReducedMotion,
  useSharedValue, withRepeat, withTiming, type DerivedValue,
} from "react-native-reanimated";
import { GRID, markCells } from "@shared/mark";
import { color, motion } from "@/theme";
import { Button } from "./button";

// Merge neighbouring pixels into strips so the solid part of each bar has no seams.
type Strip = { x: number; y: number; width: number; height: number; bar: number };
const rows: Strip[] = [];
for (const [col, row] of markCells()) {
  const x = col - GRID / 2;
  const y = row - GRID / 2;
  const last = rows.at(-1);
  if (last && last.y === y && last.x + last.width === x) last.width++;
  else rows.push({ x, y, width: 1, height: 1, bar: Math.floor((x + 11) / 8) });
}
const strips: Strip[] = [];
for (const row of rows) {
  const above = strips.find((s) => s.x === row.x && s.width === row.width && s.y + s.height === row.y);
  if (above) above.height++;
  else strips.push(row);
}

function projection(phase: number, progress: number, size: number) {
  "worklet";
  const yaw = progress * (0.46 + 0.21 * Math.sin(phase));
  const pitch = progress * (0.35 + 0.12 * Math.cos(phase));
  // Start at the native splash's 72dp image width and 1.6x mark scale.
  const start = (72 * 1.6) / GRID;
  const scale = start + progress * (size / 32 - start);
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  const tilt = Math.sin(pitch) * scale;
  return {
    center: size / 2,
    baseline: size / 2 - 7 * sin * tilt,
    right: cos * scale,
    slope: sin * tilt,
    down: Math.cos(pitch) * scale,
    depthX: 2.4 * sin * scale,
    depthY: -2.4 * cos * tilt,
    lift: [0, 1, 2].map((i) => 1.5 * progress * Math.sin(2 * phase - i * 1.6)),
  };
}

function useFace(view: DerivedValue<ReturnType<typeof projection>>, face: "top" | "side" | "front") {
  const path = useMemo(() => Skia.PathBuilder.Make(), []);
  return useDerivedValue(() => {
    const { center, baseline, right, slope, down, depthX, depthY, lift } = view.get();
    for (const strip of strips) {
      const col = face === "side" ? strip.x + strip.width : strip.x;
      const x = center + col * right - depthX / 2;
      const y = baseline + col * slope + (strip.y - lift[strip.bar]!) * down - depthY / 2;
      const dx = face === "side" ? 0 : strip.width * right;
      const dy = face === "side" ? strip.height * down : strip.width * slope;
      const ex = face === "front" ? 0 : depthX;
      const ey = face === "front" ? strip.height * down : depthY;
      path.moveTo(x, y).rLineTo(dx, dy).rLineTo(ex, ey).rLineTo(-dx, -dy).close();
    }
    return path.detach();
  });
}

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
    phase.set(withRepeat(withTiming(Math.PI * 2, { duration: 4800, easing: Easing.linear }), -1));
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

  const view = useDerivedValue(() => projection(phase.get(), progress.get(), size));
  const side = useFace(view, "side");
  const top = useFace(view, "top");
  const front = useFace(view, "front");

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
        <Path path={side} color="#79251E" />
        <Path path={top} color="#FF9585" />
        <Path path={front} color={color.coral} />
      </Canvas>
      {canSkip && slow ? (
        <Button label="Continue in background" variant="ghost" onPress={onFinish} style={{ position: "absolute", bottom: "10%" }} />
      ) : null}
    </Animated.View>
  );
}
