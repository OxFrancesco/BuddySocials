import { useQuery } from "convex/react";
import { router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { Area, AreaChart, Tooltip, XAxis, YAxis } from "react-native-dither-kit";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { compact, durationLabel, grouped, relativeTime } from "@shared/format";
import { NATIVE_POST_METRICS } from "@shared/metrics";
import { PLATFORM_LABEL } from "@shared/platforms";
import { useNow, useWide } from "@/lib/hooks";
import { Button } from "@/ui/button";
import { CommentRow, ReplyBar } from "@/ui/comments";
import { Thumb } from "@/ui/thumb";
import { Byline } from "@/ui/byline";
import { Body, Display, Figure, Label } from "@/ui/text";
import { color } from "@/theme";

/** TikTok's traffic source names, in its app's own words. */
const SOURCE_LABEL: Record<string, string> = {
  Follow: "Following",
  "Personal Profile": "Your profile",
  "Direct Message": "Messages",
  Others: "Other",
};
const POST_CHART_CONFIG = { views: { label: "Views", color: color.coral } } as const;
const POST_CHART_STYLE = { height: 180, minHeight: 0 } as const;
const POST_CHART_MARGINS = { top: 8, right: 24, bottom: 22, left: 40 } as const;
const RETENTION_CONFIG = { share: { label: "Still watching", color: color.coral } } as const;
const formatShare = (value: number) => `${Math.round(value)}%`;
const formatSecond = (value: unknown) => `${Number(value)}s`;
const formatGrouped = (value: number) => grouped(value);

function formatNative(value: number, unit?: "seconds" | "minutes" | "percent") {
  if (unit === "seconds" || unit === "minutes") return durationLabel(value, unit);
  if (unit === "percent") return `${Math.round(value * (value <= 1 ? 100 : 1))}%`;
  return grouped(value);
}

function snapshotLabel(timestamp: number): string {
  const date = new Date(timestamp);
  const day = date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${day} · ${time}`;
}

export default function PostScreen() {
  const { id } = useLocalSearchParams<{ id: Id<"posts"> }>();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const now = useNow();
  const post = useQuery(api.dashboard.post, { postId: id });
  const comments = useQuery(api.comments.forPost, { postId: id });
  const [selectedId, setSelectedId] = useState<Id<"comments"> | null>(null);

  const chartData = useMemo(() => {
    if (!post) return [];
    return post.snapshots
      .filter((point) => point.views !== null)
      .map((point) => ({ at: point.at, label: snapshotLabel(point.at), views: point.views ?? 0 }));
  }, [post]);

  const retention = useMemo(
    () => (post?.insights?.retention ?? []).map((point) => ({ second: point.second, label: `${point.second}s in`, share: point.share * 100 })),
    [post?.insights],
  );

  const formatTick = useCallback((value: unknown) => relativeTime(Number(value), now), [now]);

  if (post === undefined) return <View style={{ flex: 1, backgroundColor: color.bg }} />;
  if (post === null) {
    return (
      <View style={{ flex: 1, backgroundColor: color.bg, padding: 24, paddingTop: insets.top + 24, gap: 16 }}>
        <Body>This post is no longer available.</Body>
        <Button label="Back" onPress={() => router.back()} />
      </View>
    );
  }

  const metrics = NATIVE_POST_METRICS[post.platform]
    .map((metric) => ({ ...metric, value: post.native[metric.name] }))
    .filter((metric): metric is typeof metric & { value: number } => typeof metric.value === "number" && metric.value > 0);
  const selected = comments?.find((comment) => comment._id === selectedId) ?? null;

  const stats = (
    <View style={{ gap: 20 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 18 }}>
        {metrics.map((metric) => (
          <View key={metric.name} style={{ width: wide ? "33%" : "50%", gap: 2, paddingRight: 8 }}>
            <Figure size={24}>{metric.unit ? formatNative(metric.value, metric.unit) : compact(metric.value)}</Figure>
            <Label size={10}>{metric.label}</Label>
          </View>
        ))}
      </View>
      {chartData.length > 2 ? (
        <View style={{ gap: 8 }}>
          <Label>Views</Label>
          <AreaChart data={chartData} config={POST_CHART_CONFIG} style={POST_CHART_STYLE} margins={POST_CHART_MARGINS} animate>
            <Area dataKey="views" variant="gradient" />
            <XAxis dataKey="at" maxTicks={4} tickFormatter={formatTick} />
            <YAxis tickCount={3} tickFormatter={compact} />
            <Tooltip labelKey="label" valueFormatter={formatGrouped} />
          </AreaChart>
        </View>
      ) : null}
      {retention.length > 2 ? (
        <View testID="post-retention" style={{ gap: 8 }}>
          <Label>Still watching</Label>
          <AreaChart data={retention} config={RETENTION_CONFIG} style={POST_CHART_STYLE} margins={POST_CHART_MARGINS} animate>
            <Area dataKey="share" variant="gradient" />
            <XAxis dataKey="second" maxTicks={4} tickFormatter={formatSecond} />
            <YAxis tickCount={3} tickFormatter={formatShare} />
            <Tooltip labelKey="label" valueFormatter={formatShare} />
          </AreaChart>
        </View>
      ) : null}
      {post.insights && post.insights.sources.length > 0 ? (
        <View testID="post-sources" style={{ gap: 10 }}>
          <Label>Where views came from</Label>
          {post.insights.sources.slice(0, 5).map((source) => (
            <View key={source.name} style={{ gap: 4 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                <Body>{SOURCE_LABEL[source.name] ?? source.name}</Body>
                <Body>{formatNative(source.share, "percent")}</Body>
              </View>
              <View style={{ height: 4, backgroundColor: color.line }}>
                <View style={{ height: 4, width: `${Math.min(100, source.share * 100)}%`, backgroundColor: color.coral }} />
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );

  const commentList = (
    <View style={{ gap: 4 }}>
      {comments && comments.length === 0 ? <Label tone="faint">No comments yet</Label> : null}
      {comments?.map((comment) => (
        <CommentRow
          key={comment._id}
          comment={comment}
          now={now}
          showPost={false}
          selected={comment._id === selectedId}
          onSelect={() => setSelectedId(comment._id === selectedId ? null : comment._id)}
        />
      ))}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: color.bg, paddingTop: insets.top }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingTop: 12, paddingHorizontal: 16, paddingBottom: 32, gap: 24 }}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Button testID="post-back" size="sm" variant="outline" label="Back" onPress={() => router.back()} />
          {post.permalink ? (
            <Button size="sm" variant="ghost" label={`Open in ${PLATFORM_LABEL[post.platform]}`} onPress={() => void WebBrowser.openBrowserAsync(post.permalink!)} />
          ) : null}
        </View>
        <View style={{ flexDirection: "row", gap: 16 }}>
          <Thumb seed={post._id} url={post.thumbnailUrl} size={wide ? 96 : 72} />
          <View style={{ flex: 1, gap: 6 }}>
            <Display size={20} numberOfLines={3}>
              {post.title ?? post.text ?? "Untitled"}
            </Display>
            <Byline
              platform={post.platform}
              accountId={post.accountId}
              parts={[relativeTime(post.publishedAt, now), `updated ${relativeTime(post.lastSyncedAt, now)}`]}
            />
          </View>
        </View>
        {wide ? (
          <View style={{ flexDirection: "row", gap: 32 }}>
            <View style={{ flex: 1 }}>{stats}</View>
            <View style={{ flex: 1 }}>{commentList}</View>
          </View>
        ) : (
          <>
            {stats}
            {commentList}
          </>
        )}
      </ScrollView>
      <ReplyBar comment={selected} onClose={() => setSelectedId(null)} />
    </View>
  );
}
