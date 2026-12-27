import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { compact, dayRange, grouped, percentChange, signedPercent } from "@shared/format";
import { METRIC_LABEL, metricValue } from "@shared/metrics";
import { PLATFORM_LABEL, type Platform } from "@shared/platforms";
import type { WidgetConfig } from "@shared/widgets";
import { ArchChart, NetChart, type Span } from "@/ui/chart";
import { PlatformLogo } from "@/ui/platform-logo";
import { Num, Small } from "@/ui/text";
import { BOXED_TEXT, useColors } from "@/theme";
import { useMetric, useOverview } from "./data";
import { Empty, Loading } from "./frame";

export type WidgetBodyProps = { config: WidgetConfig; width: number; height: number; cols: number; rows: number };

/** The tile title. A single platform shows as its logo in the frame, so the name isn't repeated here. */
export function titleFor(config: WidgetConfig, kind: string, withMetric = true): string {
  return `${withMetric ? METRIC_LABEL[config.metric] : kind} · ${config.range}d`;
}

function Change({ value }: { value: number | undefined }) {
  if (value === undefined || !Number.isFinite(value)) return null;
  return (
    <Num tone={value < 0 ? "danger" : "good"} maxFontSizeMultiplier={BOXED_TEXT}>
      {signedPercent(value)}
    </Num>
  );
}

function useAccent(config: WidgetConfig): string | undefined {
  const c = useColors();
  return config.platform === "all" ? undefined : c.net[config.platform];
}

type Picked = { value: number; when: string };

/** The total with its change, or the days under the finger. A small tile puts the days under the number, in the same height. */
function Reading({ total, change, picked, size, exact = false, small = false }: { total: number; change: number | undefined; picked: Picked | null; size: number; exact?: boolean; small?: boolean }) {
  const line = Math.round(size * 1.15);
  if (picked && small) {
    return (
      <View style={{ height: line }}>
        <Num size={Math.round(size * 0.62)} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1} style={{ lineHeight: Math.round(size * 0.7) }}>
          {grouped(picked.value)}
        </Num>
        <Num size={11} tone="soft" numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1} style={{ lineHeight: 13 }}>
          {picked.when}
        </Num>
      </View>
    );
  }
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", columnGap: 8 }}>
      <Num size={size} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={BOXED_TEXT} style={{ flexShrink: 1 }}>
        {picked ? grouped(picked.value) : exact ? grouped(total) : compact(total)}
      </Num>
      {picked ? (
        <Num tone="soft" maxFontSizeMultiplier={BOXED_TEXT}>
          {picked.when}
        </Num>
      ) : (
        <Change value={change} />
      )}
    </View>
  );
}

/** One metric with its days as columns: the Number and Trend tiles. */
function MetricChart({ config, size, exact, small }: { config: WidgetConfig; size: number; exact?: boolean; small?: boolean }) {
  const data = useMetric(config.metric, config.range, config.platform);
  const accent = useAccent(config);
  const [pick, setPick] = useState<Span | null>(null);
  if (data === undefined) return <Loading />;
  if (data === null || !data.hasData) return <Empty />;
  const [first, last] = pick ? [data.days[pick.from], data.days[pick.to]] : [];
  const picked = pick && first && last ? { value: data.series.slice(pick.from, pick.to + 1).reduce((a, b) => a + b, 0), when: dayRange(first, last) } : null;
  return (
    <View style={{ flex: 1, gap: 8 }}>
      <Reading total={data.total} change={data.change} picked={picked} size={size} exact={exact} small={small} />
      <ArchChart values={data.series} color={accent} pick={pick} onPick={setPick} label={`${METRIC_LABEL[config.metric]} by day, ${grouped(data.total)} in ${config.range} days`} />
    </View>
  );
}

export function MetricBody({ config, width, cols }: WidgetBodyProps) {
  // Four columns beside the rail leave the small tile about 137 wide.
  return <MetricChart config={config} size={width < 150 ? 23 : 27} small={cols === 1} />;
}

export function TrendBody({ config, rows }: WidgetBodyProps) {
  return <MetricChart config={config} size={rows === 1 ? 27 : 34} exact={rows > 1} />;
}

export function SplitBody({ config, height }: WidgetBodyProps) {
  const c = useColors();
  const data = useMetric(config.metric, config.range, "all");
  const [selected, setSelected] = useState<Platform | null>(null);
  const bars = useMemo(
    () => (data ? data.byPlatform.filter((entry) => entry.total > 0 || entry.previous > 0).sort((a, b) => b.total - a.total) : []),
    [data],
  );
  if (data === undefined) return <Loading />;
  if (data === null || !data.hasData) return <Empty />;
  const top = Math.max(1, ...bars.flatMap((bar) => [bar.total, bar.previous]));
  const open = bars.find((bar) => bar.platform === selected);
  // What the tile's name, the numbers and the logos leave for the columns.
  const room = Math.max(16, height - 104);
  const column = (value: number) => Math.max(3, (value / top) * room);
  return (
    <View style={{ flex: 1, paddingBottom: 10 }}>
      <View style={{ minHeight: 20 }}>
        {open ? (
          <Small tone="fg" numberOfLines={1} maxFontSizeMultiplier={BOXED_TEXT}>
            {PLATFORM_LABEL[open.platform]} <Num maxFontSizeMultiplier={BOXED_TEXT}>{grouped(open.total)}</Num>
            <Small tone="meta"> · Previous </Small>
            <Num tone="meta" maxFontSizeMultiplier={BOXED_TEXT}>{grouped(open.previous)}</Num>
          </Small>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <View style={{ width: 8, height: 12, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: c.past }} />
            <Small maxFontSizeMultiplier={BOXED_TEXT}>Previous</Small>
          </View>
        )}
      </View>
      <View style={{ flex: 1, flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
        {bars.map((bar) => (
          <Pressable
            key={bar.platform}
            accessibilityRole="button"
            accessibilityState={{ selected: bar === open }}
            accessibilityLabel={`${PLATFORM_LABEL[bar.platform]} ${grouped(bar.total)}, previous ${grouped(bar.previous)}`}
            onPress={() => setSelected(bar === open ? null : bar.platform)}
            style={{ flex: 1, alignSelf: "stretch", alignItems: "center", justifyContent: "flex-end", gap: 6, opacity: open && bar !== open ? 0.5 : 1 }}
          >
            <Num size={12} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1}>
              {compact(bar.total)}
            </Num>
            <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 3, width: "100%", maxWidth: 64 }}>
              <View style={{ flex: 1, height: column(bar.total), borderTopLeftRadius: 999, borderTopRightRadius: 999, backgroundColor: c.fg }} />
              <View style={{ flex: 1, height: column(bar.previous), borderTopLeftRadius: 999, borderTopRightRadius: 999, backgroundColor: c.past }} />
            </View>
            <PlatformLogo platform={bar.platform} size={14} />
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function PlatformBody({ config, cols }: WidgetBodyProps) {
  const overview = useOverview(config.range);
  const views = useMetric("views", config.range, config.platform);
  const accent = useAccent(config);
  if (overview === undefined || views === undefined) return <Loading />;
  const platform = config.platform as Platform;
  if (overview === null || views === null || !overview.platforms.includes(platform)) return <Empty text="Not connected" />;
  const followers = overview.followersTotal[platform];
  const hasFollowers = followers !== undefined && followers > 0;
  const showViews = views.total > 0 && (cols > 1 || !hasFollowers);
  const figures = [...(hasFollowers ? [["Followers", followers] as const] : []), ...(showViews ? [["Views", views.total] as const] : [])];
  return (
    <View style={{ flex: 1, gap: 6 }}>
      <View style={{ flexDirection: "row", gap: 20 }}>
        {figures.map(([name, value]) => (
          <View key={name}>
            <Num size={24} numberOfLines={1} maxFontSizeMultiplier={BOXED_TEXT}>
              {compact(value)}
            </Num>
            <Small size={12} maxFontSizeMultiplier={BOXED_TEXT}>
              {name}
            </Small>
          </View>
        ))}
      </View>
      {views.hasData ? <ArchChart values={views.series} color={accent} /> : null}
    </View>
  );
}

type MixEntry = { platform: Platform; total: number; change: number | undefined; days: number[] };

/** Each connected platform as its own coloured series: overlapping lines, stacked days, side-by-side weeks, or one column each. */
export function MixBody({ config, rows, cols }: WidgetBodyProps) {
  const c = useColors();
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

  // One group per day, or per week ending today, so a shorter first week sits at the start.
  const groups = useMemo(() => {
    if (!overview) return [];
    const bucket = chart === "weeks" && overview.days.length > 7 ? 7 : chart === "days" && overview.days.length > 28 ? Math.ceil(overview.days.length / 28) : 1;
    const count = Math.ceil(overview.days.length / bucket);
    return Array.from({ length: count }, (_, index) => {
      const end = overview.days.length - (count - 1 - index) * bucket;
      const start = Math.max(0, end - bucket);
      return { start, end, label: dayRange(overview.days[start]!, overview.days[end - 1]!), estimated: overview.days.slice(start, end).some((day) => estimatedDays?.includes(day)) };
    });
  }, [chart, estimatedDays, overview]);
  const series = useMemo(
    () => (visible ?? []).map((entry) => ({ platform: entry.platform, values: groups.map(({ start, end }) => entry.days.slice(start, end).reduce((a, b) => a + b, 0)) })),
    [groups, visible],
  );

  if (entries === undefined || overview === undefined) return <Loading />;
  if (entries === null || overview === null || entries.length === 0) return <Empty />;

  const picked = chart !== "bars" && point !== null ? groups[point] : undefined;
  const isEstimate = (platform: Platform) => platform === "youtube" && !!estimatedDays?.length;
  const reading = (entry: MixEntry) => {
    if (!picked) return `${isEstimate(entry.platform) ? "≈" : ""}${compact(entry.total)}`;
    const value = entry.days.slice(picked.start, picked.end).reduce((a, b) => a + b, 0);
    if (entry.platform !== "youtube" || !picked.estimated) return grouped(value);
    return value === 0 ? "Pending" : `≈${grouped(value)}`;
  };
  const showChange = chart === "bars" && (rows > 1 || cols >= 4);
  const top = Math.max(1, ...entries.map((entry) => entry.total));

  return (
    <View style={{ flex: 1, gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 2 }}>
        {entries.map((entry) => (
          <Pressable
            key={entry.platform}
            disabled={!canFocus}
            accessibilityRole={canFocus ? "button" : "text"}
            accessibilityLabel={`${PLATFORM_LABEL[entry.platform]} ${isEstimate(entry.platform) ? "about " : ""}${grouped(entry.total)}`}
            accessibilityState={{ selected: focused === entry }}
            accessibilityHint={canFocus ? (focused === entry ? "Show all platforms" : "Show only this platform") : undefined}
            hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
            onPress={() => setSelected(focused === entry ? null : entry.platform)}
            style={{ flexDirection: "row", alignItems: "center", gap: 5, opacity: focused && focused !== entry ? 0.5 : 1 }}
          >
            <PlatformLogo platform={entry.platform} size={14} tint={c.net[entry.platform]} />
            <Num size={12} maxFontSizeMultiplier={BOXED_TEXT}>
              {reading(entry)}
            </Num>
            {showChange && entry.change !== undefined ? (
              <Num size={12} tone={entry.change < 0 ? "danger" : "good"} maxFontSizeMultiplier={BOXED_TEXT}>
                {signedPercent(entry.change)}
              </Num>
            ) : null}
          </Pressable>
        ))}
        {picked ? (
          <Num size={12} tone="soft" maxFontSizeMultiplier={BOXED_TEXT}>
            {picked.label}
          </Num>
        ) : null}
      </View>
      {chart === "bars" ? (
        <View style={{ flex: 1, flexDirection: "row", alignItems: "flex-end", gap: 6 }}>
          {entries.map((entry) => (
            <View key={entry.platform} style={{ flex: 1, height: `${Math.max(4, (entry.total / top) * 100)}%`, borderTopLeftRadius: 999, borderTopRightRadius: 999, backgroundColor: c.net[entry.platform] }} />
          ))}
        </View>
      ) : (
        <NetChart series={series} kind={chart === "lines" ? "lines" : chart === "days" ? "stack" : "group"} pick={point} onPick={setPoint} />
      )}
    </View>
  );
}
