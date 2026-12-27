import { router, useLocalSearchParams } from "expo-router";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DASHBOARD_METRICS, METRIC_LABEL } from "@shared/metrics";
import { MIX_CHARTS, MIX_CHART_LABEL, RANGES, WIDGETS, WIDGET_SIZES } from "@shared/widgets";
import { useAppWidth } from "@/lib/hooks";
import { Bar } from "@/ui/bar";
import { Button } from "@/ui/button";
import { Chips, platformOptions } from "@/ui/chips";
import { PAD, useColors } from "@/theme";
import { useGridCell } from "@/widgets/grid";
import { useLayout } from "@/widgets/layout";
import { Widget, tileSize } from "@/widgets/registry";

export default function EditWidget() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const width = useAppWidth();
  const grid = useGridCell({ rail: true });
  const layout = useLayout();
  const widget = layout.widgets?.find((candidate) => candidate.id === id);
  if (!widget) return <View style={{ flex: 1, backgroundColor: c.popover }} />;

  const definition = WIDGETS[widget.type];
  const set = (change: Partial<typeof widget.config>) =>
    layout.update(widget.id, (current) => ({ ...current, config: { ...current.config, ...change } }));
  // The preview shows the tile at its own size, narrowed to the sheet when it is wider.
  const size = tileSize(widget, grid);
  const previewWidth = Math.min(width - PAD * 2, 560, size.width);
  const platformChoices = definition.needsSinglePlatform ? platformOptions(false) : platformOptions();

  return (
    <View style={{ flex: 1, backgroundColor: c.popover }}>
      <Bar sheet title={definition.title}>
        <Button testID="widget-done" variant="ghost" label="Done" onPress={() => router.back()} />
      </Bar>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: PAD, paddingTop: 4, paddingBottom: insets.bottom + 24, gap: 16 }}>
        <View style={{ alignItems: "flex-start" }} pointerEvents="none">
          <Widget widget={widget} grid={grid} sizeOverride={{ width: previewWidth, height: size.height }} />
        </View>
        {definition.sizes.length > 1 ? (
          <Chips
            label="Size"
            testIDPrefix="size"
            options={definition.sizes.map((value) => ({ value, label: WIDGET_SIZES[value].label }))}
            value={widget.size}
            onChange={(value) => layout.update(widget.id, (current) => ({ ...current, size: value }))}
          />
        ) : null}
        {definition.settings.includes("chart") ? (
          <Chips label="Chart" testIDPrefix="chart" options={MIX_CHARTS.map((chart) => ({ value: chart, label: MIX_CHART_LABEL[chart] }))} value={widget.config.chart ?? "lines"} onChange={(chart) => set({ chart })} />
        ) : null}
        {definition.settings.includes("metric") ? (
          <Chips label="Metric" testIDPrefix="metric" options={DASHBOARD_METRICS.map((metric) => ({ value: metric, label: METRIC_LABEL[metric] }))} value={widget.config.metric} onChange={(metric) => set({ metric })} />
        ) : null}
        {definition.settings.includes("range") ? (
          <Chips label="Range" testIDPrefix="range" options={RANGES.map((range) => ({ value: range, label: `${range} days` }))} value={widget.config.range} onChange={(range) => set({ range })} />
        ) : null}
        {definition.settings.includes("platform") ? (
          <Chips label="Platform" testIDPrefix="platform" options={platformChoices} value={widget.config.platform} onChange={(platform) => set({ platform })} />
        ) : null}
        <View style={{ flexDirection: "row" }}>
          <Button
            testID="widget-remove"
            label="Remove"
            onPress={() => {
              layout.remove(widget.id);
              router.back();
            }}
          />
        </View>
      </ScrollView>
    </View>
  );
}
