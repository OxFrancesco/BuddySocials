import { useQuery } from "convex/react";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming, type SharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { api } from "../../convex/_generated/api";
import type { PostSummary } from "../../convex/dashboard";
import { compact, relativeTime } from "@shared/format";
import { METRIC_LABEL, type DashboardMetric } from "@shared/metrics";
import { useNow } from "@/lib/hooks";
import { BOXED_TEXT, motion, useColors } from "@/theme";
import { Byline } from "@/ui/byline";
import { useBox } from "@/ui/chart";
import { Eyes } from "@/ui/eyes";
import { Icon } from "@/ui/icon";
import { PostPicture } from "@/ui/picture";
import { Num, Small, Strong } from "@/ui/text";
import type { DraftView } from "@/ui/draft-row";

const GAP = 4;
/** How much wider the open one is. */
const OPEN = 1.9;
const EYES = "eyes";

/** Finished drafts with somewhere to go and nothing in the way: all they need is a yes. */
export function useWaitingDrafts(): DraftView[] {
  const drafts = useQuery(api.drafts.list, {});
  return useMemo(() => (drafts ?? []).filter((draft) => draft.status === "draft" && draft.targets.length > 0 && draft.targets.every((target) => target.issues.length === 0)), [drafts]);
}

export function openWaitingDrafts() {
  router.navigate({ pathname: "/posts", params: { view: "drafts", at: String(Date.now()) } });
}

export const draftHeading = (draft: DraftView) => draft.title?.trim() || draft.text.trim().split("\n")[0] || "Empty draft";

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
 * Your posts standing in a line, short to tall, by the metric you chose. The eyes join them when a draft waits for a yes.
 * Slide a finger along the line to read each one; tap the open one to go there.
 */
export function Crowd({ posts, metric, most }: { posts: PostSummary[]; metric: DashboardMetric; most: number }) {
  const c = useColors();
  const now = useNow();
  const reduced = useReducedMotion();
  const waiting = useWaitingDrafts();
  const [box, onLayout] = useBox();
  const field = metric === "followers" ? "views" : metric;

  const line = useMemo(() => {
    const rising = posts.slice(0, most).reverse();
    const people: { key: string; post?: PostSummary }[] = rising.map((post) => ({ key: post._id, post }));
    if (waiting.length > 0) people.splice(Math.min(2, people.length), 0, { key: EYES });
    return people;
  }, [most, posts, waiting.length]);
  const [chosen, setChosen] = useState<string | null>(null);
  const found = line.findIndex((person) => person.key === chosen);
  const at = found === -1 ? line.length - 1 : found;
  const open = line[at];
  const top = Math.max(1, ...posts.map((post) => post[field] ?? 0));

  const count = line.length;
  const focus = useSharedValue(at);
  const start = useSharedValue<number[]>([]);
  const t = useSharedValue(1);
  const gaze = useSharedValue<{ x: number; y: number } | null>(null);
  const seat = line.findIndex((person) => person.key === EYES);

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
    const keys = line.map((person) => person.key);
    const pick = (index: number) => {
      void Haptics.selectionAsync();
      setChosen(keys[index] ?? null);
    };
    const width = box.width;
    return Gesture.Pan()
      .activeOffsetX([-8, 8])
      .failOffsetY([-14, 14])
      .onUpdate((event) => {
        const all = keys.length - 1 + OPEN;
        const unit = (width - GAP * (keys.length - 1)) / all;
        let edge = 0;
        let hit = keys.length - 1;
        let middle = 0;
        for (let index = 0; index < keys.length; index++) {
          const wide = (index === focus.get() ? OPEN : 1) * unit + GAP;
          if (index === seat) middle = edge + wide / 2;
          if (event.x < edge + wide) {
            hit = Math.min(hit, index);
          }
          edge += wide;
        }
        if (seat >= 0) {
          const dx = event.x - middle;
          gaze.set({ x: Math.max(-1, Math.min(1, dx / 90)), y: -0.2 });
        }
        if (hit !== focus.get()) scheduleOnRN(pick, hit);
      })
      .onFinalize(() => gaze.set(null));
  }, [box.width, focus, gaze, line, seat]);

  if (!open) return null;
  const enter = () => (open.post ? router.push({ pathname: "/post/[id]", params: { id: open.post._id } }) : openWaitingDrafts());

  return (
    <View style={{ flex: 1 }}>
      <GestureDetector gesture={slide}>
        <View onLayout={onLayout} collapsable={false} style={{ flex: 1, overflow: "hidden" }}>
          {box.width > 0
            ? line.map((person, index) => {
                const share = person.post ? 0.26 + 0.74 * Math.sqrt((person.post[field] ?? 0) / top) : 0.34;
                const height = Math.max(48, share * box.height);
                const wide = ((box.width - GAP * (count - 1)) / (count - 1 + OPEN)) * OPEN;
                return (
                  <Person key={person.key} index={index} order={index} height={height} focus={focus} start={start} t={t} count={count} width={box.width}>
                    <Pressable
                      testID={person.post ? `line-${person.post._id}` : "line-eyes"}
                      accessibilityRole="button"
                      accessibilityState={{ selected: index === at }}
                      accessibilityLabel={person.post ? `${person.post.title ?? person.post.text ?? "Untitled"}, ${compact(person.post[field] ?? 0)}` : "Drafts waiting"}
                      onPress={() => {
                        if (index === at) return enter();
                        void Haptics.selectionAsync();
                        setChosen(person.key);
                      }}
                      style={{ flex: 1 }}
                    >
                      {person.post ? (
                        <PostPicture seed={person.post._id} url={person.post.thumbnailUrl} imageWidth={Math.max(wide, height * 0.5625)} style={{ flex: 1 }} />
                      ) : (
                        <View style={{ flex: 1, backgroundColor: c.coral, alignItems: "center", paddingTop: Math.min(height * 0.3, wide * 0.3) }}>
                          <Eyes width={(wide / OPEN) * 0.84} gaze={gaze} />
                        </View>
                      )}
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
            {open.post ? (open.post.title ?? open.post.text ?? "Untitled") : waiting.length === 1 ? "1 draft is waiting" : `${waiting.length} drafts are waiting`}
          </Strong>
          {open.post ? (
            <Byline platform={open.post.platform} accountId={open.post.accountId} age={relativeTime(open.post.publishedAt, now)} />
          ) : (
            <Small numberOfLines={1} maxFontSizeMultiplier={BOXED_TEXT}>
              {waiting[0] ? draftHeading(waiting[0]) : ""}
            </Small>
          )}
        </View>
        {open.post ? (
          <View style={{ alignItems: "flex-end" }}>
            <Num size={22} maxFontSizeMultiplier={BOXED_TEXT}>
              {compact(open.post[field] ?? 0)}
            </Num>
            {/* Views is what a number beside a post means; any other choice says its name. */}
            {field === "views" ? null : (
              <Small size={12} maxFontSizeMultiplier={BOXED_TEXT}>
                {METRIC_LABEL[field]}
              </Small>
            )}
          </View>
        ) : null}
        <Icon name="next" size={20} />
      </Pressable>
    </View>
  );
}
