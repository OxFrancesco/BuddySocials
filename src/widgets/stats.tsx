import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { Area, AreaChart, Bar, BarChart, Sparkline, Tooltip } from "react-native-dither-kit";
import { compact, grouped, percentChange, shortDay, signedPercent } from "@shared/format";
import { METRIC_LABEL, metricValue } from "@shared/metrics";
import { PLATFORM_COLOR, PLATFORM_LABEL, accentFor, type Platform } from "@shared/platforms";
import type { WidgetConfig } from "@shared/widgets";
import { PlatformLogo } from "@/ui/platform-logo";
import { Figure, Label } from "@/ui/text";
import { color } from "@/theme";
import { useMetric, useOverview } from "./data";
import { Empty, Loading, TILE_PAD } from "./frame";

export type WidgetBodyProps = { config: WidgetConfig; width: number; height: number; cols: number; rows: number };

const CHART_FILL = { flex: 1, minHeight: 0 } as const;
const SPARKLINE_FILL = { flex: 1, minHeight: 0, height: undefined } as const;
const AREA_MARGINS = { top: 6, right: 0, bottom: 0, left: 0 } as const;
const MIX_BAR_MARGINS = { top: 4, right: 0, bottom: 0, left: 0 } as const;
const SPLIT_BAR_MARGINS = { top: 4, right: 8, bottom: 0, left: 8 } as const;
const formatGrouped = (value: number) => grouped(value);

/** Mirrors react-native-dither-kit's categoryX so bar logos sit dead-center under each bar pair. */
function barCenterX(index: number, length: number, plotWidth: number): number {
  const innerPadding = 0.28;
  const outerPadding = 0.18;
  const step = plotWidth / Math.max(1, length + outerPadding * 2 - innerPadding);
  return step * (outerPadding + index + (1 - innerPadding) / 2);
}

/** The tile title. A single platform shows as its logo in the frame, so the name isn't repeated here. */
export function titleFor(config: WidgetConfig, kind: string, withMetric = true): string {
  const parts = [withMetric ? METRIC_LABEL[config.metric] : kind];
  parts.push(`${config.range}d`);
  return parts.join(" · ");
}

function Change({ value }: { value: number | undefined }) {
  if (value === undefined || !Number.isFinite(value)) return null;
  return (
    <Label size={11} tone={value < 0 ? "coral" : "fg"}>
      {signedPercent(value)}
    </Label>
  );
}

/** Lets a chart run to the tile's edges and bottom so it reads as part of the card, not a box inside it. */
function Bleed({ children, sides = "all" }: { children: React.ReactNode; sides?: "all" | "right" }) {
  return (
    <View
      style={{
        flex: 1,
        marginLeft: sides === "all" ? -TILE_PAD : 0,
        marginRight: -TILE_PAD,
        marginBottom: -TILE_PAD,
      }}
    >
      {children}
    </View>
  );
}

export function MetricBody({ config, width, height, cols }: WidgetBodyProps) {
  const data = useMetric(config.metric, config.range, config.platform);
  if (data === undefined) return <Loading />;
  if (data === null || !data.hasData) return <Empty />;
  if (cols === 1) {
    return (
      <View style={{ flex: 1, gap: 8 }}>
        <View style={{ gap: 4 }}>
          <Figure size={Math.min(34, height * 0.2)} numberOfLines={1} adjustsFontSizeToFit>
            {compact(data.total)}
          </Figure>
          <Change value={data.change} />
        </View>
        <Bleed>
          <Sparkline data={data.series} color={accentFor(config.platform, color.coral)} variant="gradient" animate style={SPARKLINE_FILL} />
        </Bleed>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, flexDirection: "row", gap: 12 }}>
      <View style={{ minWidth: width * 0.38, justifyContent: "flex-end", gap: 6 }}>
        <Figure size={Math.min(48, height * 0.36)} numberOfLines={1} adjustsFontSizeToFit>
          {compact(data.total)}
        </Figure>
        <Change value={data.change} />
      </View>
      <Bleed sides="right">
        <View style={{ flex: 1, paddingTop: height * 0.15 }}>
          <Sparkline data={data.series} color={accentFor(config.platform, color.coral)} variant="gradient" animate style={SPARKLINE_FILL} />
        </View>
      </Bleed>
    </View>
  );
}

export function TrendBody({ config, rows }: WidgetBodyProps) {
  const data = useMetric(config.metric, config.range, config.platform);
  const rowsData = useMemo(
    () => (data ? data.days.map((day, index) => ({ label: shortDay(day), value: data.series[index] ?? 0 })) : []),
    [data],
  );
  const chartConfig = useMemo(
    () => ({ value: { label: METRIC_LABEL[config.metric], color: accentFor(config.platform, color.coral) } }),
    [config.metric, config.platform],
  );
  if (data === undefined) return <Loading />;
  if (data === null || !data.hasData) return <Empty />;
  return (
    <View style={{ flex: 1, gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
        <Figure size={rows === 1 ? 26 : 34}>{rows === 1 ? compact(data.total) : grouped(data.total)}</Figure>
        <Change value={data.change} />
      </View>
      <Bleed>
        <AreaChart data={rowsData} config={chartConfig} style={CHART_FILL} margins={AREA_MARGINS} animate>
          <Area dataKey="value" variant="gradient" />
          <Tooltip labelKey="label" valueFormatter={formatGrouped} />
        </AreaChart>
      </Bleed>
    </View>
  );
}

export function SplitBody({ config, rows }: WidgetBodyProps) {
  const data = useMetric(config.metric, config.range, "all");
  const [stripWidth, setStripWidth] = useState(0);
  const bars = useMemo(
    () =>
      data
        ? data.byPlatform
            .filter((entry) => entry.total > 0 || entry.previous > 0)
            .sort((a, b) => b.total - a.total)
            .map((entry) => ({
              platform: entry.platform,
              label: PLATFORM_LABEL[entry.platform],
              current: entry.total,
              previous: entry.previous,
            }))
        : [],
    [data],
  );
  const chartConfig = useMemo(
    () => ({
      current: { label: `Last ${config.range}d`, color: color.coral },
      previous: { label: "Previous", color: "#FFFFFF" as const },
    }),
    [config.range],
  );
  if (data === undefined) return <Loading />;
  if (data === null || !data.hasData) return <Empty />;
  const plotWidth = Math.max(0, stripWidth - SPLIT_BAR_MARGINS.left - SPLIT_BAR_MARGINS.right);
  return (
    <View style={{ flex: 1, gap: 8 }}>
      {rows === 1 ? null : (
        <View style={{ flexDirection: "row", gap: 16 }}>
          <LegendSwatch fill={color.coral} label={`Last ${config.range}d`} />
          <LegendSwatch fill={color.fg} dotted label="Previous" />
        </View>
      )}
      <Bleed>
        <BarChart data={bars} config={chartConfig} style={CHART_FILL} margins={SPLIT_BAR_MARGINS} animate>
          <Bar dataKey="current" variant="gradient" />
          <Bar dataKey="previous" variant="dotted" />
          <Tooltip labelKey="label" valueFormatter={formatGrouped} />
        </BarChart>
        {/* Logos under each pair of bars, matched to BarChart's exact category geometry. */}
        <View
          style={{ height: 24, position: "relative" }}
          onLayout={(event) => {
            const next = event.nativeEvent.layout.width;
            if (Math.abs(next - stripWidth) > 1) setStripWidth(next);
          }}
        >
          {plotWidth > 0
            ? bars.map((bar, index) => (
                <View
                  key={bar.platform}
                  style={{
                    position: "absolute",
                    top: 4,
                    left: SPLIT_BAR_MARGINS.left + barCenterX(index, bars.length, plotWidth) - 6,
                    width: 12,
                    alignItems: "center",
                  }}
                >
                  <PlatformLogo platform={bar.platform} size={12} />
                </View>
              ))
            : null}
        </View>
      </Bleed>
    </View>
  );
}

function LegendSwatch({ fill, label, dotted }: { fill: string; label: string; dotted?: boolean }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 8, height: 8, backgroundColor: dotted ? "transparent" : fill, borderWidth: dotted ? 1 : 0, borderColor: fill, borderStyle: dotted ? "dotted" : "solid" }} />
      <Label size={10}>{label}</Label>
    </View>
  );
}

export function PlatformBody({ config, height, cols }: WidgetBodyProps) {
  const overview = useOverview(config.range);
  const views = useMetric("views", config.range, config.platform);
  if (overview === undefined || views === undefined) return <Loading />;
  const platform = config.platform as Platform;
  if (overview === null || views === null || !overview.platforms.includes(platform)) return <Empty text="Not connected" />;
  const followers = overview.followersTotal[platform];
  const hasFollowers = followers !== undefined && followers > 0;
  const showViews = views.total > 0 && (cols > 1 || !hasFollowers);
  return (
    <View style={{ flex: 1, gap: 8 }}>
      <View style={{ flexDirection: "row", gap: 16 }}>
        {hasFollowers ? (
          <View style={{ gap: 2 }}>
            <Figure size={Math.min(30, height * 0.18)}>{compact(followers)}</Figure>
            <Label size={10}>Followers</Label>
          </View>
        ) : null}
        {showViews ? (
          <View style={{ gap: 2 }}>
            <Figure size={Math.min(30, height * 0.18)}>{compact(views.total)}</Figure>
            <Label size={10}>Views</Label>
          </View>
        ) : null}
      </View>
      {views.hasData ? (
        <Bleed>
          <Sparkline data={views.series} color={accentFor(config.platform, color.coral)} variant="gradient" animate style={SPARKLINE_FILL} />
        </Bleed>
      ) : null}
    </View>
  );
}

type MixEntry = { platform: Platform; total: number; change: number | undefined; days: number[] };

/** Each connected platform as its own coloured series: overlapping lines, stacked days, side-by-side weeks, or one bar each. */
export function MixBody({ config, rows, cols }: WidgetBodyProps) {
  const overview = useOverview(config.range);
  const chart = config.chart ?? "lines";
  const entries = useMemo<MixEntry[] | null | undefined>(() => {
    if (!overview) return overview;
    return overview.platforms
      .map((platform) => {
        const days = overview.days.map((_, index) => {
          const day = overview.series[platform]?.[index];
          return day ? metricValue(day, config.metric) : 0;
        });
        const total = days.reduce((a, b) => a + b, 0);
        const previous = overview.previous[platform] ? metricValue(overview.previous[platform]!, config.metric) : 0;
        return { platform, total, change: percentChange(total, previous), days };
      })
      .filter((entry) => entry.total > 0)
      .sort((a, b) => b.total - a.total);
  }, [overview, config.metric]);

  const [selected, setSelected] = useState<Platform | null>(null);
  const [point, setPoint] = useState<number | null>(null);
  const canFocus = chart === "lines" && (entries?.length ?? 0) > 1;
  const focused = canFocus ? entries?.find((entry) => entry.platform === selected) : undefined;
  const visible = useMemo(() => (focused ? [focused] : entries), [entries, focused]);
  const estimatedDays = config.metric === "views" ? overview?.pendingYouTubeDays : undefined;

  const chartConfig = useMemo(
    () =>
      visible
        ? Object.fromEntries(
            visible.map((entry) => [entry.platform, { label: PLATFORM_LABEL[entry.platform], color: PLATFORM_COLOR[entry.platform] }]),
          )
        : {},
    [visible],
  );

  const data = useMemo<Record<string, number | string | boolean>[]>(() => {
    if (!entries || !overview || entries.length === 0) return [];
    if (chart === "bars") {
      return entries.map((entry) => ({
        label: PLATFORM_LABEL[entry.platform],
        estimated: entry.platform === "youtube" && !!estimatedDays?.length,
        ...Object.fromEntries(entries.map((other) => [other.platform, other.platform === entry.platform ? entry.total : 0])),
      }));
    }
    const bucket = chart === "weeks" && overview.days.length > 7 ? 7 : 1;
    const count = Math.ceil(overview.days.length / bucket);
    return Array.from({ length: count }, (_, index) => {
      // Buckets end on today, so a partial bucket sits at the start.
      const end = overview.days.length - (count - 1 - index) * bucket;
      const start = Math.max(0, end - bucket);
      return {
        label: shortDay(overview.days[start]!),
        estimated: overview.days.slice(start, end).some((day) => estimatedDays?.includes(day)),
        ...Object.fromEntries(entries.map((entry) => [entry.platform, entry.days.slice(start, end).reduce((a, b) => a + b, 0)])),
      };
    });
  }, [entries, overview, chart, estimatedDays]);

  if (entries === undefined || overview === undefined) return <Loading />;
  if (entries === null || overview === null || entries.length === 0) return <Empty />;

  const isEstimate = (platform: Platform) => platform === "youtube" && !!estimatedDays?.length;
  const formatPoint = (value: number, platform: string) => {
    if (platform !== "youtube" || point === null || !data[point]?.estimated) return grouped(value);
    return value === 0 ? "Pending" : `≈${grouped(value)}`;
  };
  const showChange = chart === "bars" && (rows > 1 || cols >= 4);

  return (
    <View style={{ flex: 1, gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 4 }}>
        {entries.map((entry) => (
          <Pressable
            key={entry.platform}
            disabled={!canFocus}
            accessibilityRole={canFocus ? "button" : "text"}
            accessibilityLabel={`${PLATFORM_LABEL[entry.platform]} ${isEstimate(entry.platform) ? "about " : ""}${grouped(entry.total)}`}
            accessibilityState={{ selected: focused === entry }}
            accessibilityHint={canFocus ? (focused === entry ? "Show all platforms" : "Show only this platform") : undefined}
            hitSlop={6}
            onPress={() => setSelected(focused === entry ? null : entry.platform)}
            style={{ flexDirection: "row", alignItems: "center", gap: 6, opacity: focused && focused !== entry ? 0.6 : 1 }}
          >
            <PlatformLogo platform={entry.platform} size={11} tint={PLATFORM_COLOR[entry.platform]} />
            <Label size={10} tone="fg">
              {isEstimate(entry.platform) ? "≈" : ""}
              {compact(entry.total)}
            </Label>
            {showChange && entry.change !== undefined ? (
              <Label size={10} tone={entry.change < 0 ? "coral" : "dim"}>
                {signedPercent(entry.change)}
              </Label>
            ) : null}
          </Pressable>
        ))}
      </View>
      <Bleed>
        {chart === "lines" ? (
          <AreaChart data={data} config={chartConfig} style={CHART_FILL} margins={AREA_MARGINS} onHoverChange={setPoint} animate>
            {visible?.map((entry) => (
              <Area key={entry.platform} dataKey={entry.platform} variant="gradient" />
            ))}
            <Tooltip labelKey="label" valueFormatter={formatPoint} />
          </AreaChart>
        ) : (
          <BarChart
            data={data}
            config={chartConfig}
            stackType={chart === "weeks" ? "default" : "stacked"}
            style={CHART_FILL}
            margins={MIX_BAR_MARGINS}
            onHoverChange={setPoint}
            animate
          >
            {entries.map((entry) => (
              <Bar key={entry.platform} dataKey={entry.platform} variant="gradient" />
            ))}
            <Tooltip labelKey="label" valueFormatter={formatPoint} />
          </BarChart>
        )}
      </Bleed>
    </View>
  );
}
