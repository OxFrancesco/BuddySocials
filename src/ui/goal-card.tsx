import { useEffect } from "react";
import { Pressable, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import type { GoalView } from "../../convex/goals";
import { compact, grouped, shortDay } from "@shared/format";
import { BOXED_TEXT, motion, useColors } from "@/theme";
import { Body, Num, Small, Strong, Word, type Tone } from "./text";

function stateWord(goal: GoalView): { text: string; tone: Tone } {
  switch (goal.state) {
    case "done":
      return { text: "Done", tone: "good" };
    case "ahead":
      return { text: "Ahead", tone: "soft" };
    case "behind":
      return { text: `Behind by ${compact(Math.ceil(goal.expected - goal.value))}`, tone: "warn" };
    case "missed":
      return { text: "Missed", tone: "warn" };
    case "upcoming":
      return { text: `Starts ${shortDay(goal.window.start)}`, tone: "soft" };
  }
}

function windowLabel(goal: GoalView): string {
  const when =
    goal.repeat && goal.period === "week"
      ? "Every week"
      : goal.repeat && goal.period === "month"
        ? "Every month"
        : `${shortDay(goal.window.start)} to ${shortDay(goal.window.end)}`;
  const left = goal.state === "ahead" || goal.state === "behind" ? `${goal.daysLeft}d left` : null;
  const streak = goal.streak >= 2 ? `Streak ${goal.streak}` : null;
  return [when, left, streak].filter(Boolean).join(" · ");
}

/** Fills to `progress` when it first shows, and moves there when the number changes. */
function useFill(progress: number) {
  const reduced = useReducedMotion();
  const share = Math.max(0, Math.min(1, progress));
  const fill = useSharedValue(reduced ? share : 0);
  useEffect(() => {
    fill.set(reduced ? share : withTiming(share, { duration: 700, easing: motion.easeOut }));
  }, [fill, reduced, share]);
  return fill;
}

const VESSEL = 188;

/** A goal is an arch that fills up. The line across it is where today's pace should be. */
export function GoalCard({ goal, onPress, tall = false }: { goal: GoalView; onPress: () => void; tall?: boolean }) {
  const c = useColors();
  const state = stateWord(goal);
  const height = tall ? 260 : VESSEL;
  const fill = useFill(goal.progress);
  const level = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - fill.get()) * height }] }));
  const pace = goal.state === "done" ? 0 : goal.elapsedShare;
  return (
    <Pressable testID={`goal-${goal._id}`} accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
      <View style={{ height, borderTopLeftRadius: 400, borderTopRightRadius: 400, overflow: "hidden", backgroundColor: c.accent }}>
        <Animated.View style={[{ position: "absolute", left: 0, right: 0, top: 0, height, backgroundColor: c.fg }, level]} />
        {pace > 0 && pace < 1 ? (
          <View style={{ position: "absolute", left: 0, right: 0, bottom: pace * height - 2.5, height: 5, backgroundColor: c.bg, justifyContent: "center" }}>
            <View style={{ height: 2, backgroundColor: c.meta }} />
          </View>
        ) : null}
      </View>
      <Strong size={16} style={{ marginTop: 10 }}>
        {goal.title}
      </Strong>
      <Num size={22} style={{ marginTop: 2 }}>
        {grouped(goal.value)}
      </Num>
      <Word tone={state.tone}>{state.text}</Word>
      <Small>{windowLabel(goal)}</Small>
    </Pressable>
  );
}

/** The same goal on one line, for the home tile. */
export function GoalLine({ goal }: { goal: GoalView }) {
  const c = useColors();
  const state = stateWord(goal);
  const fill = useFill(goal.progress);
  const width = useAnimatedStyle(() => ({ width: `${fill.get() * 100}%` }));
  const pace = goal.state === "done" ? 0 : goal.elapsedShare;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 12 }}>
        <Body size={14} numberOfLines={1} maxFontSizeMultiplier={BOXED_TEXT} style={{ flex: 1 }}>
          {goal.title}
        </Body>
        <Word tone={state.tone} maxFontSizeMultiplier={BOXED_TEXT}>
          {state.text}
        </Word>
      </View>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: c.rest, overflow: "hidden" }}>
        <Animated.View style={[{ position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: 4, backgroundColor: c.fg }, width]} />
        {pace > 0 && pace < 1 ? (
          <View style={{ position: "absolute", top: 0, bottom: 0, left: `${pace * 100}%`, width: 5, backgroundColor: c.muted, alignItems: "center" }}>
            <View style={{ width: 2, flex: 1, backgroundColor: c.meta }} />
          </View>
        ) : null}
      </View>
    </View>
  );
}
