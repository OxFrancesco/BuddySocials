import * as Haptics from "expo-haptics";
import { useEffect } from "react";
import { Modal, Pressable, View, useWindowDimensions } from "react-native";
import Animated, { FadeIn, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { GoalView } from "../../convex/goals";
import { grouped } from "@shared/format";
import { motion, useColors } from "@/theme";
import { ArchEyes } from "./eyes";
import { Body, Display, Num } from "./text";

/** Plays once when a goal is hit: the eyes rise from the bottom and look up at what was reached. */
export function Celebration({ goal, onDone }: { goal: GoalView | null; onDone: () => void }) {
  const c = useColors();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const rise = useSharedValue(0);

  useEffect(() => {
    if (!goal) return;
    rise.set(0);
    rise.set(withTiming(1, { duration: reduced ? 0 : 650, easing: motion.easeOut }));
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  }, [goal?._id, reduced, rise]);

  const archHeight = height * 0.62;
  const archWidth = Math.min(width * 0.84, 340, archHeight);
  const risen = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - rise.get()) * archHeight }] }));

  if (!goal) return null;
  return (
    <Modal transparent visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onDone}>
      <Pressable testID="celebration" style={{ flex: 1 }} onPress={onDone} accessibilityRole="button" accessibilityLabel={`Goal hit: ${goal.title}. Tap to close`}>
        <Animated.View entering={reduced ? undefined : FadeIn.duration(motion.ui)} style={{ flex: 1, backgroundColor: c.bg }}>
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, paddingTop: insets.top, gap: 8 }}>
            <Display size={40} adjustsFontSizeToFit numberOfLines={3} style={{ textAlign: "center" }}>
              {goal.title}
            </Display>
            <Num size={22}>{grouped(goal.value)}</Num>
            <Body size={17}>
              Goal hit{goal.streak >= 1 ? `. Streak ${goal.streak + 1}` : ""}
            </Body>
          </View>
          <Animated.View style={[{ alignItems: "center" }, risen]}>
            <ArchEyes width={archWidth} height={archHeight} mood="up" />
          </Animated.View>
        </Animated.View>
      </Pressable>
    </Modal>
  );
}
