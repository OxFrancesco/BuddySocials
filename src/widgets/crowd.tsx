import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { PostSummary } from "../../convex/dashboard";
import { compact, relativeTime } from "@shared/format";
import type { DashboardMetric } from "@shared/metrics";
import { useNow } from "@/lib/hooks";
import { BOXED_TEXT, motion } from "@/theme";
import { Byline } from "@/ui/byline";
import { useBox } from "@/ui/chart";
import { Icon } from "@/ui/icon";
import { PostPicture } from "@/ui/picture";
import { Num, Strong } from "@/ui/text";

const GAP = 4;
/** How much wider the open one is. */
const OPEN = 1.9;

function Person({
  index, height, focus, start, t, count, width, order, children,
}: {
  index: number;
  height: number;
  focus: SharedValue<number>;
  start: SharedValue<number[]>;
  t: SharedValue<number>;
  count: number;
  width: number;
  order: number;
  children: React.ReactNode;
}) {
  const reduced = useReducedMotion();
  const rise = useSharedValue(reduced ? 0 : 1);
  useEffect(() => {
    rise.set(withDelay(order * 45, withTiming(0, { duration: 600, easing: motion.easeOut })));
  }, [order, rise]);
  // Out of the page's flow, so widening one never lays out anything but the line itself.
  const box = useAnimatedStyle(() => {
    const from = start.get();
    const share = (at: number) => {
      const target = at === focus.get() ? OPEN : 1;
      const begin = from[at] ?? target;
      return begin + (target - begin) * t.get();
    };
    let before = 0;
    let all = 0;
    for (let at = 0; at < count; at++) {
      if (at < index) before += share(at);
      all += share(at);
    }
    const unit = (width - GAP * (count - 1)) / all;
    return { left: before * unit + index * GAP, width: share(index) * unit, transform: [{ translateY: rise.get() * height }] };
  });
  return <Animated.View style={[{ position: "absolute", bottom: 0, height, borderTopLeftRadius: 999, borderTopRightRadius: 999, overflow: "hidden" }, box]}>{children}</Animated.View>;
}

/**
 * Your posts standing in a line, short to tall, by the metric you chose.
 * Slide a finger along the line to read each one; tap the open one to go there.
 */
export function Crowd({ posts, metric, most }: { posts: PostSummary[]; metric: DashboardMetric; most: number }) {
  const now = useNow();
  const reduced = useReducedMotion();
  const [box, onLayout] = useBox();
  const field = metric === "followers" ? "views" : metric;

  const line = useMemo(() => posts.slice(0, most).reverse(), [most, posts]);
  const [chosen, setChosen] = useState<string | null>(null);
  const found = line.findIndex((post) => post._id === chosen);
  const at = found === -1 ? line.length - 1 : found;
  const open = line[at];
  const top = Math.max(1, ...posts.map((post) => post[field] ?? 0));

  const count = line.length;
  const focus = useSharedValue(at);
  const start = useSharedValue<number[]>([]);
  const t = useSharedValue(1);
  /** The post under the finger. `focus` only follows after React has drawn, which is too late to tick once per post. */
  const last = useSharedValue(-1);

  useEffect(() => {
    if (focus.get() === at) return;
    const from = start.get();
    const before = focus.get();
    const done = t.get();
    start.set(Array.from({ length: count }, (_, index) => {
      const target = index === before ? OPEN : 1;
      const begin = from[index] ?? target;
      return begin + (target - begin) * done;
    }));
    focus.set(at);
    t.set(reduced ? 1 : 0);
    if (!reduced) t.set(withTiming(1, { duration: 300, easing: motion.easeOut }));
  }, [at, count, focus, reduced, start, t]);

  const slide = useMemo(() => {
    const keys = line.map((post) => post._id);
    const pick = (index: number) => {
      void Haptics.selectionAsync();
      setChosen(keys[index] ?? null);
    };
    const width = box.width;
    return Gesture.Pan()
      .activeOffsetX([-8, 8])
      .failOffsetY([-14, 14])
      .onStart(() => last.set(focus.get()))
      .onUpdate((event) => {
        const all = keys.length - 1 + OPEN;
        const unit = (width - GAP * (keys.length - 1)) / all;
        let edge = 0;
        let hit = keys.length - 1;
        for (let index = 0; index < keys.length; index++) {
          const wide = (index === focus.get() ? OPEN : 1) * unit + GAP;
          if (event.x < edge + wide) {
            hit = Math.min(hit, index);
          }
          edge += wide;
        }
        if (hit === last.get()) return;
        last.set(hit);
        scheduleOnRN(pick, hit);
      });
  }, [box.width, focus, last, line]);

  if (!open) return null;
  const enter = () => router.push({ pathname: "/post/[id]", params: { id: open._id } });

  return (
    <View style={{ flex: 1 }}>
      <GestureDetector gesture={slide}>
        <View onLayout={onLayout} collapsable={false} style={{ flex: 1, overflow: "hidden" }}>
          {box.width > 0
            ? line.map((post, index) => {
                const share = 0.26 + 0.74 * Math.sqrt((post[field] ?? 0) / top);
                const height = Math.max(48, share * box.height);
                const wide = ((box.width - GAP * (count - 1)) / (count - 1 + OPEN)) * OPEN;
                return (
                  <Person key={post._id} index={index} order={index} height={height} focus={focus} start={start} t={t} count={count} width={box.width}>
                    <Pressable
                      testID={`line-${post._id}`}
                      accessibilityRole="button"
                      accessibilityState={{ selected: index === at }}
                      accessibilityLabel={`${post.title ?? post.text ?? "Untitled"}, ${compact(post[field] ?? 0)}`}
                      onPress={() => {
                        if (index === at) return enter();
                        void Haptics.selectionAsync();
                        setChosen(post._id);
                      }}
                      style={{ flex: 1 }}
                    >
                      <PostPicture seed={post._id} url={post.thumbnailUrl} imageWidth={Math.max(wide, height * 0.5625)} style={{ flex: 1 }} />
                    </Pressable>
                  </Person>
                );
              })
            : null}
        </View>
      </GestureDetector>
      <Pressable testID="line-open" accessibilityRole="button" onPress={enter} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 60, paddingHorizontal: 12, paddingTop: 8, opacity: pressed ? 0.65 : 1 })}>
        <View style={{ flex: 1, gap: 1 }}>
          <Strong size={16} numberOfLines={1} maxFontSizeMultiplier={BOXED_TEXT}>
            {open.title ?? open.text ?? "Untitled"}
          </Strong>
          <Byline platform={open.platform} accountId={open.accountId} age={relativeTime(open.publishedAt, now)} />
        </View>
        <Num size={22} maxFontSizeMultiplier={BOXED_TEXT}>
          {compact(open[field] ?? 0)}
        </Num>
        <Icon name="next" size={20} />
      </Pressable>
    </View>
  );
}
