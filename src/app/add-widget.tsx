import { router } from "expo-router";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MIX_CHARTS, MIX_CHART_LABEL, WIDGET_TYPES, WIDGETS, newWidget, type WidgetConfig, type WidgetType } from "@shared/widgets";
import { Bar } from "@/ui/bar";
import { Strong } from "@/ui/text";
import { useColors } from "@/theme";
import { GRID_PAD, useGridCell } from "@/widgets/grid";
import { useLayout } from "@/widgets/layout";
import { Widget, tileSize } from "@/widgets/registry";

/** Gallery entries: one per widget type, and one per chart for the platform mix. */
type Entry = { key: string; type: WidgetType; config?: Partial<WidgetConfig>; sample: ReturnType<typeof newWidget> };
const ENTRIES: Entry[] = WIDGET_TYPES.flatMap((type): Entry[] =>
  type === "mix"
    ? MIX_CHARTS.map((chart) => ({ key: `mix-${chart}`, type, config: { chart }, sample: newWidget(type, `preview-mix-${chart}`, { chart }) }))
    : [{ key: type, type, sample: newWidget(type, `preview-${type}`) }],
);

/**
 * Every widget type, live, at the size it will land on home, on the same grid.
 * Tapping a preview adds it to the end of the home layout.
 */
export default function AddWidget() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const grid = useGridCell();
  const layout = useLayout();

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Add widget" back="cross" backTestID="close-gallery" onBack={() => router.back()} />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: 4, paddingBottom: insets.bottom + 24, paddingHorizontal: GRID_PAD, flexDirection: "row", flexWrap: "wrap", columnGap: grid.gap, rowGap: 24 }}
      >
        {ENTRIES.map(({ key, type, config, sample }) => {
          const size = tileSize(sample, grid);
          const name = config?.chart ? `${WIDGETS[type].title}, ${MIX_CHART_LABEL[config.chart].toLowerCase()}` : WIDGETS[type].title;
          return (
            <Pressable
              key={key}
              testID={`add-${key}`}
              accessibilityRole="button"
              accessibilityLabel={`Add ${name}`}
              onPress={() => {
                layout.add(type, config);
                router.back();
              }}
              style={({ pressed }) => ({ width: size.width, gap: 8, opacity: pressed ? 0.6 : 1 })}
            >
              <Strong numberOfLines={1}>{name}</Strong>
              <View pointerEvents="none" importantForAccessibility="no-hide-descendants">
                <Widget widget={sample} grid={grid} />
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
