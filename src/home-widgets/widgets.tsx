import { Children } from "react";
import { PixelRatio } from "react-native";
import { FlexWidget, SvgWidget, TextWidget } from "react-native-android-widget";
import { compact, percentChange, relativeTime, signedPercent } from "@shared/format";
import { PLATFORM_LABEL, platformLogoSvg, type Platform } from "@shared/platforms";
import { graphite, paper, font, type Colors } from "@/theme";
import type { HomeSnapshot } from "./snapshot";
import { barSvg, columnsSvg, postSvg, stackSvg } from "./svg";

type Color = `#${string}`;
type Size = { width: number; height: number };
type Tone = "fg" | "soft" | "meta" | "good" | "danger" | "warn";

const PAD = 18;
const RADIUS = 24;

/** A widget stands on the wallpaper, so in dark it takes the tile's grey and not the page's black. */
const ground = (c: Colors) => (c.dark ? c.muted : c.bg) as Color;

/**
 * Widgets lay themselves out from their live size, so expanding one on the
 * home screen reveals more instead of stretching the same content.
 */
function layout({ width, height }: Size) {
  return { narrow: width < 220, short: height < 150, tall: height >= 260, inner: width - PAD * 2 };
}

/** Every widget is drawn twice, once per theme. Android shows the one that matches the phone. */
export type Themed = Size & { c: Colors };

function Shell({
  children, uri, chart, c, stack = false, ...size
}: Themed & { children: React.ReactNode; uri: string; chart?: React.ReactNode; stack?: boolean }) {
  return (
    <FlexWidget
      clickAction="OPEN_URI"
      clickActionData={{ uri }}
      style={{ width: size.width, height: size.height, backgroundColor: ground(c), borderRadius: RADIUS, flexDirection: "column", overflow: "hidden" }}
    >
      <FlexWidget
        style={{
          flex: 1,
          width: "match_parent",
          paddingHorizontal: PAD,
          paddingTop: PAD - 2,
          paddingBottom: chart ? 10 : PAD,
          flexDirection: "column",
          justifyContent: stack ? "flex-start" : "space-between",
          flexGap: stack ? 12 : 0,
        }}
      >
        {/* The widget library leaves room for a missing child too, so only real ones go in. */}
        {Children.toArray(children)}
      </FlexWidget>
      {/* Columns stand on the widget's bottom edge, like in the app. */}
      {chart ? <FlexWidget style={{ paddingHorizontal: PAD, flexDirection: "row" }}>{chart}</FlexWidget> : null}
    </FlexWidget>
  );
}

function Words({ text, c, tone = "soft", size = 13, lines = 1, strong = false }: { text: string; c: Colors; tone?: Tone; size?: number; lines?: number; strong?: boolean }) {
  return (
    <TextWidget
      text={text}
      maxLines={lines}
      truncate="END"
      style={{ fontFamily: strong ? font.bold : size <= 13 ? font.medium : font.regular, fontSize: size, color: c[tone] as Color, letterSpacing: strong ? -0.012 : 0 }}
    />
  );
}

function Figure({ text, c, size, tone = "fg" }: { text: string; c: Colors; size: number; tone?: Tone }) {
  return <TextWidget text={text} maxLines={1} style={{ fontFamily: font.mono, fontSize: size, letterSpacing: size >= 20 ? -0.04 : 0, color: c[tone] as Color }} />;
}

function Logo({ platform, c, size = 14, color }: { platform: Platform; c: Colors; size?: number; color?: string }) {
  return <SvgWidget svg={platformLogoSvg(platform, size, color ?? c.soft)} style={{ width: size, height: size }} />;
}

function Row({ children, gap = 12, between = false, fill = true }: { children: React.ReactNode; gap?: number; between?: boolean; fill?: boolean }) {
  return (
    <FlexWidget style={{ flexDirection: "row", alignItems: "center", flexGap: gap, width: fill ? "match_parent" : "wrap_content", justifyContent: between ? "space-between" : "flex-start" }}>
      {children}
    </FlexWidget>
  );
}

function Stat({ value, label, size, c }: { value: string; label: string; size: number; c: Colors }) {
  return (
    <FlexWidget style={{ flexDirection: "column" }}>
      <Figure c={c} text={value} size={size} />
      <Words c={c} tone="meta" size={12} text={label} />
    </FlexWidget>
  );
}

function Change({ current, previous, c, size = 13 }: { current: number; previous: number; c: Colors; size?: number }) {
  const change = percentChange(current, previous);
  if (change === undefined || !Number.isFinite(change)) return <Words c={c} text="" />;
  return <Figure c={c} text={signedPercent(change)} tone={change < 0 ? "danger" : "good"} size={size} />;
}

function Columns({ values, width, height, c, inkFrom, running }: { values: number[]; width: number; height: number; c: Colors; inkFrom?: number; running?: boolean }) {
  return <SvgWidget svg={columnsSvg(values, { width, height, ink: c.fg, pale: c.rest, inkFrom, running })} style={{ width, height }} />;
}

/** How many logo-and-number pairs fit on one line, so the last number is never cut. A mono digit is 0.6 of its size. */
function fitting(texts: readonly string[], width: number, { logo, gap, between, size }: { logo: number; gap: number; between: number; size: number }): number {
  let used = -between;
  let count = 0;
  for (const text of texts) {
    used += between + logo + gap + Math.ceil(text.length * size * 0.62);
    if (used > width) break;
    count++;
  }
  return count;
}

/** Shown before the app has issued a widget token, or when it was revoked. */
export function SetupWidget({ c, ...size }: Themed) {
  return (
    <Shell c={c} {...size} uri="buddysocials://">
      <Words c={c} tone="fg" size={18} strong text="BuddySocials" />
      <Words c={c} lines={2} text="Open the app to load your stats" />
    </Shell>
  );
}

/* ---------------------------------------------------------------- Views */

export function ViewsWidget({ snapshot, c, ...size }: Themed & { snapshot: HomeSnapshot }) {
  const { narrow, short, tall, inner } = layout(size);
  const platforms = snapshot.perPlatform.filter((entry) => entry.views > 0).sort((a, b) => b.views - a.views);
  if (short) {
    // One row: the number on the left, the week's columns on the right.
    const chartWidth = Math.round(inner * (narrow ? 0.42 : 0.55));
    return (
      <FlexWidget
        clickAction="OPEN_URI"
        clickActionData={{ uri: "buddysocials://" }}
        style={{ width: size.width, height: size.height, backgroundColor: ground(c), borderRadius: RADIUS, flexDirection: "row", alignItems: "flex-end", overflow: "hidden", paddingHorizontal: PAD }}
      >
        <FlexWidget style={{ flex: 1, height: "match_parent", paddingVertical: 14, flexDirection: "column", justifyContent: "space-between" }}>
          <Words c={c} text="Views · 7d" />
          <Figure c={c} text={compact(snapshot.week)} size={narrow ? 24 : 30} />
        </FlexWidget>
        <Columns c={c} values={snapshot.daily.slice(7)} width={chartWidth} height={Math.round(size.height * 0.66)} />
      </FlexWidget>
    );
  }
  const chartHeight = Math.max(32, Math.round(size.height * (tall ? 0.34 : 0.4)));
  const rows = tall ? Math.max(0, Math.floor((size.height - chartHeight - 150) / 26)) : 0;
  return (
    <Shell c={c} {...size} uri="buddysocials://" chart={<Columns c={c} values={snapshot.daily} width={inner} height={chartHeight} inkFrom={7} />}>
      <Row between>
        <Words c={c} text="Views · 7d" />
        <Change c={c} current={snapshot.week} previous={snapshot.previousWeek} />
      </Row>
      <Figure c={c} text={compact(snapshot.week)} size={narrow ? 32 : tall ? 48 : 36} />
      {rows > 0 ? (
        <FlexWidget style={{ flexDirection: "column", flexGap: 8, width: "match_parent" }}>
          {platforms.slice(0, rows).map((entry) => (
            <Row key={entry.platform} between>
              <Row gap={8} fill={false}>
                <Logo c={c} platform={entry.platform} color={c.fg} />
                <Words c={c} tone="fg" text={PLATFORM_LABEL[entry.platform]} />
              </Row>
              <Row gap={10} fill={false}>
                <Figure c={c} text={compact(entry.views)} size={13} />
                <Change c={c} current={entry.views} previous={entry.previousViews} size={12} />
              </Row>
            </Row>
          ))}
        </FlexWidget>
      ) : !narrow && platforms.length > 0 ? (
        <Row>
          {platforms.slice(0, fitting(platforms.map((entry) => compact(entry.views)), inner, { logo: 12, gap: 5, between: 12, size: 12 })).map((entry) => (
            <Row key={entry.platform} gap={5} fill={false}>
              <Logo c={c} platform={entry.platform} size={12} />
              <Figure c={c} text={compact(entry.views)} size={12} />
            </Row>
          ))}
        </Row>
      ) : (
        <Words c={c} text="" />
      )}
    </Shell>
  );
}

/* ---------------------------------------------------------------- Inbox */

export function InboxWidget({ snapshot, c, ...size }: Themed & { snapshot: HomeSnapshot }) {
  const { narrow, short, tall } = layout(size);
  const now = Date.now();
  const count = snapshot.openCount >= 100 ? "99+" : String(snapshot.openCount);
  const show = narrow ? (short ? 0 : 1) : short ? 1 : tall ? Math.max(2, Math.floor((size.height - 110) / 56)) : 2;
  const comments = snapshot.latest.slice(0, show).map((comment) => (
    <FlexWidget key={comment.id} style={{ flexDirection: "column", width: "match_parent", flexGap: 1 }}>
      <Row gap={6}>
        <Logo c={c} platform={comment.platform} size={12} />
        <Words c={c} tone="meta" size={12} text={`${comment.author} · ${relativeTime(comment.publishedAt, now)}`} />
      </Row>
      <Words c={c} tone="fg" size={15} lines={narrow || tall ? 2 : 1} text={comment.text} />
    </FlexWidget>
  ));
  if (snapshot.openCount === 0) {
    return (
      <Shell c={c} {...size} uri="buddysocials://inbox">
        <Words c={c} text="Inbox" />
        <Words c={c} tone="fg" size={18} strong text="All caught up" />
      </Shell>
    );
  }
  if (short && !narrow) {
    return (
      <Shell c={c} {...size} uri="buddysocials://inbox">
        <Row gap={18}>
          <FlexWidget style={{ flexDirection: "column" }}>
            <Words c={c} text="Inbox" />
            <Figure c={c} text={count} size={30} />
          </FlexWidget>
          <FlexWidget style={{ flex: 1, flexDirection: "column" }}>{comments}</FlexWidget>
        </Row>
      </Shell>
    );
  }
  return (
    <Shell c={c} {...size} uri="buddysocials://inbox">
      <Row between>
        <Words c={c} text="Inbox" />
        {narrow ? <Words c={c} text="" /> : <Figure c={c} text={count} size={30} />}
      </Row>
      {narrow ? <Figure c={c} text={count} size={32} /> : null}
      <FlexWidget style={{ flexDirection: "column", flexGap: 10, width: "match_parent" }}>{comments}</FlexWidget>
    </Shell>
  );
}

/* ---------------------------------------------------------------- Pulse */

export function PulseWidget({ snapshot, c, ...size }: Themed & { snapshot: HomeSnapshot }) {
  const { narrow, short, inner } = layout(size);
  const chartHeight = Math.max(24, Math.round(size.height * 0.34));
  const stats = [
    { value: compact(snapshot.week), label: "Views" },
    ...(snapshot.engagement > 0 ? [{ value: compact(snapshot.engagement), label: "Interactions" }] : []),
    ...(snapshot.newFollowers > 0 ? [{ value: `+${compact(snapshot.newFollowers)}`, label: "Followers" }] : []),
  ];
  if (short) {
    return (
      <Shell c={c} {...size} uri="buddysocials://">
        <Words c={c} text="This week" />
        <Row gap={18}>
          {stats.slice(0, narrow ? 1 : size.width >= 300 ? 3 : 2).map((stat) => (
            <Stat key={stat.label} c={c} value={stat.value} label={stat.label} size={22} />
          ))}
        </Row>
      </Shell>
    );
  }
  return (
    <Shell c={c} {...size} uri="buddysocials://" chart={<Columns c={c} values={snapshot.daily.slice(7)} width={inner} height={chartHeight} />}>
      <Words c={c} text="This week" />
      {narrow ? (
        <FlexWidget style={{ flexDirection: "column" }}>
          <Stat c={c} value={stats[0]!.value} label="Views" size={30} />
          {snapshot.newFollowers > 0 ? <Words c={c} tone="fg" size={12} text={`+${compact(snapshot.newFollowers)} followers`} /> : null}
        </FlexWidget>
      ) : (
        <Row gap={22}>
          {stats.slice(0, size.width >= 300 ? 3 : 2).map((stat) => (
            <Stat key={stat.label} c={c} value={stat.value} label={stat.label} size={26} />
          ))}
        </Row>
      )}
    </Shell>
  );
}

/* ------------------------------------------------------------ Platforms */

export function PlatformsWidget({ snapshot, c, ...size }: Themed & { snapshot: HomeSnapshot }) {
  const { narrow, tall, inner } = layout(size);
  const entries = snapshot.perPlatform.filter((entry) => entry.views > 0).sort((a, b) => b.views - a.views);
  const max = Math.max(1, ...entries.map((entry) => entry.views));
  const bar = (entry: (typeof entries)[number], width: number, height: number) => (
    <SvgWidget svg={barSvg({ width, height, share: entry.views / max, ink: c.net[entry.platform], track: c.accent })} style={{ width, height }} />
  );
  if (tall && !narrow) {
    // Expanded: each platform gets its own line, a full-width bar and its followers.
    const withFollowers = size.height >= 420;
    const fit = Math.max(1, Math.floor((size.height - 60) / (withFollowers ? 72 : 50)));
    return (
      <Shell c={c} {...size} uri="buddysocials://">
        <Words c={c} text="Views by platform · 7d" />
        <FlexWidget style={{ flex: 1, flexDirection: "column", justifyContent: "space-around", width: "match_parent", paddingTop: 8 }}>
          {entries.slice(0, fit).map((entry) => (
            <FlexWidget key={entry.platform} style={{ flexDirection: "column", flexGap: 6, width: "match_parent" }}>
              <Row between>
                <Words c={c} tone="fg" size={14} strong text={PLATFORM_LABEL[entry.platform]} />
                <Row gap={10} fill={false}>
                  <Figure c={c} text={compact(entry.views)} size={13} />
                  <Change c={c} current={entry.views} previous={entry.previousViews} size={12} />
                </Row>
              </Row>
              {bar(entry, inner, 10)}
              {withFollowers && entry.followers ? <Words c={c} tone="meta" size={12} text={`${compact(entry.followers)} followers`} /> : null}
            </FlexWidget>
          ))}
        </FlexWidget>
      </Shell>
    );
  }
  const rowHeight = narrow ? 30 : 26;
  const fit = Math.max(1, Math.floor((size.height - 60) / rowHeight));
  const tagWidth = 14;
  const valueWidth = narrow ? 0 : 104;
  const barWidth = Math.max(24, inner - tagWidth - valueWidth - (narrow ? 10 : 20));
  return (
    <Shell c={c} {...size} uri="buddysocials://" stack>
      <Words c={c} text="Views by platform · 7d" />
      <FlexWidget style={{ flexDirection: "column", flexGap: narrow ? 8 : 9, width: "match_parent" }}>
        {entries.slice(0, fit).map((entry) => (
          <FlexWidget key={entry.platform} style={{ flexDirection: "row", alignItems: "center", flexGap: 10, width: "match_parent" }}>
            <Logo c={c} platform={entry.platform} color={c.fg} />
            {bar(entry, barWidth, 10)}
            {narrow ? null : (
              <FlexWidget style={{ width: valueWidth, flexDirection: "row", justifyContent: "flex-end", flexGap: 8 }}>
                <Figure c={c} text={compact(entry.views)} size={13} />
                <Change c={c} current={entry.views} previous={entry.previousViews} size={12} />
              </FlexWidget>
            )}
          </FlexWidget>
        ))}
      </FlexWidget>
    </Shell>
  );
}

/* ---------------------------------------------------------------- Goals */

export function GoalsWidget({ snapshot, c, ...size }: Themed & { snapshot: HomeSnapshot }) {
  const { narrow, inner, tall } = layout(size);
  const goals = snapshot.goals ?? [];
  const perGoal = narrow ? 48 : tall ? 60 : 46;
  const fit = Math.max(1, Math.floor((size.height - 50) / perGoal));
  return (
    <Shell c={c} {...size} uri="buddysocials://goals" stack>
      <Words c={c} text="Goals" />
      {goals.length === 0 ? (
        <Words c={c} tone="meta" size={14} text="Set a goal in the app" />
      ) : (
        <FlexWidget style={{ flexDirection: "column", flexGap: 12, width: "match_parent" }}>
          {goals.slice(0, fit).map((goal) => {
            const percent = `${Math.round(goal.progress * 100)}%`;
            const behind = goal.state === "behind";
            return (
              <FlexWidget key={goal.id} style={{ flexDirection: "column", flexGap: 5, width: "match_parent" }}>
                <Row between>
                  <FlexWidget style={{ flex: 1 }}>
                    <Words c={c} tone="fg" size={14} text={goal.title} />
                  </FlexWidget>
                  {narrow ? null : <Words c={c} tone={goal.state === "done" ? "good" : behind ? "warn" : "soft"} text={goal.state === "done" ? "Done" : behind ? `${percent} · behind` : percent} />}
                </Row>
                <SvgWidget
                  svg={barSvg({ width: inner, height: 8, share: goal.progress, ink: c.fg, track: c.rest, ...(goal.state === "done" ? {} : { pace: goal.pace, mark: c.meta, ground: ground(c) }) })}
                  style={{ width: inner, height: 8 }}
                />
                {tall ? (
                  <Words
                    c={c}
                    tone="meta"
                    size={12}
                    text={[`${compact(goal.value)} of ${compact(goal.target)}`, goal.daysLeft > 0 && goal.state !== "done" ? `${goal.daysLeft}d left` : null, goal.streak >= 2 ? `Streak ${goal.streak}` : null].filter(Boolean).join(" · ")}
                  />
                ) : null}
              </FlexWidget>
            );
          })}
        </FlexWidget>
      )}
    </Shell>
  );
}

/* ---------------------------------------------------------- Latest post */

/** Shorter columns than this say nothing about how a post grew. */
const GROWTH_MIN = 34;

export function LatestPostWidget({ snapshot, picture, c, ...size }: Themed & { snapshot: HomeSnapshot; picture: string | null }) {
  const { narrow, short, tall } = layout(size);
  const post = snapshot.latestPost;
  if (!post) {
    return (
      <Shell c={c} {...size} uri="buddysocials://posts">
        <Words c={c} text="Latest post" />
        <Words c={c} tone="fg" size={18} strong text="No posts yet" />
      </Shell>
    );
  }
  const stats = [
    ["Views", post.views],
    ["Likes", post.likes],
    ["Comments", post.comments],
  ].filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0);
  // The picture stands on the bottom edge in its arch, as in the app. A narrow widget has no room for it.
  const artHeight = size.height - (short ? 12 : 16);
  const artWidth = narrow ? 0 : Math.round(Math.min(artHeight * 0.64, size.width * 0.34));
  const chartWidth = size.width - artWidth - PAD * 2 - (narrow ? 0 : 14);
  // The growth stands under the numbers when enough height is left for it. The title gives up its second line first.
  const scale = PixelRatio.getFontScale();
  const roomWith = (lines: number) => size.height - (PAD - 2) - 21 - (lines * 21 + 16 + 41) * scale;
  const most = short ? 1 : tall ? 4 : narrow ? 3 : 2;
  const canGrow = !short && post.curve.length > 2;
  const lines = canGrow && !tall && roomWith(most) < GROWTH_MIN && roomWith(1) >= GROWTH_MIN ? 1 : most;
  const chartHeight = Math.round(Math.min(size.height * 0.28, roomWith(lines)));
  const showGrowth = canGrow && chartHeight >= GROWTH_MIN;
  return (
    <FlexWidget
      clickAction="OPEN_URI"
      clickActionData={{ uri: `buddysocials://post/${post.id}` }}
      style={{ width: size.width, height: size.height, backgroundColor: ground(c), borderRadius: RADIUS, flexDirection: "row", alignItems: "flex-end", overflow: "hidden", paddingLeft: PAD, paddingRight: narrow ? PAD : 14 }}
    >
      <FlexWidget style={{ flex: 1, height: "match_parent", flexDirection: "column", justifyContent: "space-between", paddingTop: PAD - 2, paddingBottom: showGrowth ? 0 : PAD - 4 }}>
        {Children.toArray([
          <FlexWidget key="words" style={{ flexDirection: "column", flexGap: 5, width: "match_parent" }}>
            <Words c={c} tone="fg" strong size={short ? 15 : 17} lines={lines} text={post.title} />
            <Row gap={6}>
              <Logo c={c} platform={post.platform} size={12} />
              <Figure c={c} tone="meta" size={12} text={relativeTime(post.publishedAt, Date.now())} />
            </Row>
          </FlexWidget>,
          <Row key="stats" gap={18}>
            {stats.slice(0, narrow ? 1 : chartWidth < 210 ? 2 : 3).map(([label, value]) => (
              <Stat key={label} c={c} value={compact(value)} label={label} size={short ? 18 : showGrowth && !tall ? 20 : 24} />
            ))}
          </Row>,
          showGrowth ? <Columns key="growth" c={c} values={post.curve} running width={chartWidth} height={chartHeight} /> : null,
        ])}
      </FlexWidget>
      {artWidth > 0 ? <FlexWidget style={{ width: 14, height: 1 }} /> : null}
      {artWidth > 0 ? <SvgWidget svg={postSvg({ id: post.id, picture, width: artWidth, height: artHeight })} style={{ width: artWidth, height: artHeight }} /> : null}
    </FlexWidget>
  );
}

/* ------------------------------------------------------------------ Mix */

export function MixWidget({ snapshot, c, ...size }: Themed & { snapshot: HomeSnapshot }) {
  const { narrow, short, tall, inner } = layout(size);
  const entries = snapshot.perPlatform.filter((entry) => entry.daily.some((value) => value > 0)).sort((a, b) => b.views - a.views);
  if (entries.length === 0) {
    return (
      <Shell c={c} {...size} uri="buddysocials://">
        <Words c={c} text="Views by platform" />
        <Words c={c} tone="fg" size={18} strong text="No views yet" />
      </Shell>
    );
  }
  // The last seven days, one stack a day with each platform in its own colour.
  const week = entries.map((entry) => ({ color: c.net[entry.platform], values: entry.daily.slice(-7) }));
  const days = Math.max(...week.map((entry) => entry.values.length));
  const total = (entry: (typeof entries)[number]) => compact(entry.daily.slice(-7).reduce((a, b) => a + b, 0));
  const listed = tall && !narrow;
  const legend = entries.slice(0, listed ? 5 : fitting(entries.map(total), inner, { logo: 13, gap: 6, between: 12, size: 12 }));
  const chartHeight = Math.max(24, size.height - (listed ? 66 + legend.length * 24 : short ? 70 : 78));
  return (
    <Shell c={c} {...size} uri="buddysocials://" stack chart={<SvgWidget svg={stackSvg(week, { width: inner, height: chartHeight })} style={{ width: inner, height: chartHeight }} />}>
      <Words c={c} text={`Views by platform · ${days}d`} />
      <FlexWidget style={{ flexDirection: listed ? "column" : "row", flexGap: listed ? 6 : 12, width: "match_parent" }}>
        {legend.map((entry) => (
          <FlexWidget key={entry.platform} style={{ flexDirection: "row", alignItems: "center", flexGap: 6 }}>
            <Logo c={c} platform={entry.platform} size={13} color={c.net[entry.platform]} />
            {listed ? <Words c={c} tone="fg" text={PLATFORM_LABEL[entry.platform]} /> : null}
            <Figure c={c} text={total(entry)} size={12} />
          </FlexWidget>
        ))}
      </FlexWidget>
    </Shell>
  );
}

export const THEMES = { light: paper, dark: graphite } as const;
