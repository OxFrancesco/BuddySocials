import { useMutation, useQuery } from "convex/react";
import { router } from "expo-router";
import { useState } from "react";
import { FlatList, View } from "react-native";
import { api } from "../../../convex/_generated/api";
import type { GoalView } from "../../../convex/goals";
import { useGround, useToday, useWide } from "@/lib/hooks";
import { Bar } from "@/ui/bar";
import { AddButton, Button } from "@/ui/button";
import { Celebration } from "@/ui/celebration";
import { EmptyPage } from "@/ui/empty";
import { GoalCard } from "@/ui/goal-card";
import { Num, Small } from "@/ui/text";
import { PAD, useColors } from "@/theme";

export default function Goals() {
  const c = useColors();
  const today = useToday();
  const wide = useWide();
  const ground = useGround();
  const data = useQuery(api.goals.list, { today });
  const markCelebrated = useMutation(api.goals.markCelebrated);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const celebrate = data?.goals.find((goal) => goal.celebrate && goal._id !== dismissed) ?? null;
  const goals = data?.goals ?? [];
  const columns = wide ? 4 : 2;

  const open = (goal?: GoalView) => router.push({ pathname: "/goal/[id]", params: { id: goal?._id ?? "new" } });

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Goals">
        {data && data.hits > 0 ? (
          <Small testID="goal-hits" tone="soft" size={14} style={{ paddingRight: 8 }}>
            <Num size={14} tone="soft">
              {data.hits}
            </Num>{" "}
            hit
          </Small>
        ) : null}
      </Bar>
      <FlatList
        key={columns}
        data={goals}
        numColumns={columns}
        showsVerticalScrollIndicator={false}
        columnWrapperStyle={{ gap: 16 }}
        keyExtractor={(goal) => goal._id}
        contentContainerStyle={{ paddingHorizontal: PAD, paddingTop: 4, paddingBottom: goals.length > 0 ? 96 + ground : 0, gap: 28, flexGrow: 1 }}
        renderItem={({ item }) => (
          // Every goal keeps its column's width, also in a row that isn't full.
          <View style={{ flexBasis: 0, flexGrow: 1, maxWidth: `${100 / columns}%`, minWidth: 0 }}>
            <GoalCard goal={item} tall={wide} onPress={() => open(item)} />
          </View>
        )}
        ListEmptyComponent={
          data === undefined ? undefined : (
            <EmptyPage text="No goals yet.">
              <Button testID="first-goal" label="Set goal" onPress={() => open()} />
            </EmptyPage>
          )
        }
      />
      {goals.length > 0 ? <AddButton testID="add-goal" label="New goal" onPress={() => open()} /> : null}
      <Celebration
        goal={celebrate}
        onDone={() => {
          if (!celebrate) return;
          setDismissed(celebrate._id);
          void markCelebrated({ goalId: celebrate._id, windowStart: celebrate.window.start });
        }}
      />
    </View>
  );
}
