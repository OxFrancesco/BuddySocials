import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import Svg, { ClipPath, Defs, G, Path, Rect } from "react-native-svg";
import { bucket, columnPath, fitColumns, layoutColumns, layoutStacks, sample } from "@shared/arches";
import type { Platform } from "@shared/platforms";
import { useColors } from "@/theme";

export function useBox() {
  const [box, setBox] = useState({ width: 0, height: 0 });
  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setBox((now) => (Math.abs(now.width - width) < 0.5 && Math.abs(now.height - height) < 0.5 ? now : { width, height }));
  };
  return [box, onLayout] as const;
}

/** Sliding sideways reads the values one by one; a tap picks one and a second tap lets go. Up and down still scrolls the page. */
function useScrub(count: number, width: number, pick: number | null, onPick?: (index: number | null) => void) {
  const last = useSharedValue(-1);
  return useMemo(() => {
    const send = (index: number) => {
      void Haptics.selectionAsync();
      onPick?.(index);
    };
    const clear = () => onPick?.(null);
    const toggle = (index: number) => (index === pick ? clear() : send(index));
    const at = (x: number) => {
      "worklet";
      return Math.max(0, Math.min(count - 1, Math.floor((x / Math.max(1, width)) * count)));
    };
    const slide = Gesture.Pan()
      .enabled(onPick !== undefined && count > 0)
      .activeOffsetX([-8, 8])
      .failOffsetY([-12, 12])
      .onUpdate((event) => {
        const index = at(event.x);
        if (index === last.get()) return;
        last.set(index);
        scheduleOnRN(send, index);
      })
      .onFinalize(() => {
        if (last.get() === -1) return;
        last.set(-1);
        scheduleOnRN(clear);
      });
    const tap = Gesture.Tap()
      .enabled(onPick !== undefined && count > 0)
      .onEnd((event) => {
        scheduleOnRN(toggle, at(event.x));
      });
    return Gesture.Exclusive(slide, tap);
  }, [count, last, onPick, pick, width]);
}

/** The values one column stands for: their first and last place in the list. */
export type Span = { from: number; to: number };

/**
 * Columns over time. The newest one is full ink, or the one under the finger. A column can add up several values when
 * there is no room for all, so what is picked is always the whole column. `running` is for totals that only grow.
 */
export function ArchChart({
  values, pick = null, onPick, color, running = false, label,
}: {
  values: readonly number[];
  pick?: Span | null;
  onPick?: (span: Span | null) => void;
  color?: string;
  running?: boolean;
  label?: string;
}) {
  const c = useColors();
  const [box, onLayout] = useBox();
  const { columns, size } = useMemo(() => (running ? sample : bucket)(values, fitColumns(box.width)), [box.width, running, values]);
  const paths = useMemo(() => layoutColumns(columns, box.width, box.height), [box, columns]);
  // The last column ends on the last value, so a shorter one sits at the start.
  const lead = columns.length * size - values.length;
  const choose = useMemo(
    () => (onPick ? (column: number | null) => onPick(column === null ? null : { from: Math.max(0, column * size - lead), to: (column + 1) * size - lead - 1 }) : undefined),
    [lead, onPick, size],
  );
  const picked = pick === null ? null : Math.floor((pick.to + lead) / size);
  const scrub = useScrub(columns.length, box.width, picked, choose);
  const chosen = picked ?? columns.length - 1;
  const ink = color ?? c.fg;
  return (
    <GestureDetector gesture={scrub}>
      <View onLayout={onLayout} collapsable={false} accessible={label !== undefined} accessibilityRole={label ? "image" : undefined} accessibilityLabel={label} style={{ flex: 1 }}>
        {box.width > 0 ? (
          <Svg width={box.width} height={box.height}>
            {paths.map(({ d, index }) => (
              <Path key={index} d={d} fill={ink} fillOpacity={index === chosen ? 1 : 0.22} />
            ))}
          </Svg>
        ) : null}
      </View>
    </GestureDetector>
  );
}

export type NetSeries = { platform: Platform; values: number[] };

/**
 * Several networks at once. `lines` overlaps them, `stack` puts them on top of each other, `group` side by side.
 * One group per point in time.
 */
export function NetChart({ series, kind, pick, onPick }: { series: readonly NetSeries[]; kind: "lines" | "stack" | "group"; pick: number | null; onPick: (index: number | null) => void }) {
  const c = useColors();
  const [box, onLayout] = useBox();
  const count = series[0]?.values.length ?? 0;
  const scrub = useScrub(count, box.width, pick, onPick);
  const { width, height } = box;
  const marks = useMemo(() => {
    if (width <= 0 || count === 0) return null;
    if (kind === "lines") {
      const top = Math.max(1, ...series.flatMap((entry) => entry.values));
      const x = (index: number) => (count === 1 ? width / 2 : (index / (count - 1)) * width);
      return series.map((entry) => {
        const line = entry.values.map((value, index) => `${index ? "L" : "M"}${x(index).toFixed(1)} ${(height - 2 - (value / top) * (height - 6)).toFixed(1)}`).join("");
        return (
          <Path key={entry.platform} d={`${line}V${height}H0z`} fill={c.net[entry.platform]} fillOpacity={0.12} />
        );
      }).concat(
        series.map((entry) => (
          <Path key={`${entry.platform}-line`} d={entry.values.map((value, index) => `${index ? "L" : "M"}${x(index).toFixed(1)} ${(height - 2 - (value / top) * (height - 6)).toFixed(1)}`).join("")} stroke={c.net[entry.platform]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" fill="none" />
        )),
      );
    }
    const gap = count > 14 ? 3 : 6;
    if (kind === "stack") {
      return layoutStacks(series.map((entry) => entry.values), width, height, gap).map((stack, index) => (
        <G key={index} opacity={pick !== null && pick !== index ? 0.3 : 1}>
          <Defs>
            <ClipPath id={`stack-${index}`}>
              <Path d={stack.arch} />
            </ClipPath>
          </Defs>
          <G clipPath={`url(#stack-${index})`}>
            {stack.layers.map((layer) => (
              <Rect key={layer.series} x={layer.x} y={layer.y} width={layer.width} height={layer.height + 0.3} fill={c.net[series[layer.series]!.platform]} />
            ))}
          </G>
        </G>
      ));
    }
    const slot = (width - gap * (count - 1)) / count;
    const top = Math.max(1, ...series.flatMap((entry) => entry.values));
    const each = (slot - (series.length - 1)) / series.length;
    return Array.from({ length: count }, (_, index) =>
      series.map((entry, place) =>
        entry.values[index]! > 0 ? (
          <Path
            key={`${index}-${entry.platform}`}
            d={columnPath(index * (slot + gap) + place * (each + 1), each, (entry.values[index]! / top) * height, height)}
            fill={c.net[entry.platform]}
            fillOpacity={pick !== null && pick !== index ? 0.3 : 1}
          />
        ) : null,
      ),
    ).flat();
  }, [c, count, height, kind, pick, series, width]);
  return (
    <GestureDetector gesture={scrub}>
      <View onLayout={onLayout} collapsable={false} style={{ flex: 1 }}>
        {width > 0 ? (
          <Svg width={width} height={height}>
            {marks}
            {kind === "lines" && pick !== null ? <Path d={`M${count === 1 ? width / 2 : (pick / (count - 1)) * width} 0V${height}`} stroke={c.fg} strokeWidth={1} /> : null}
          </Svg>
        ) : null}
      </View>
    </GestureDetector>
  );
}
