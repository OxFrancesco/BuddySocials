import { router } from "expo-router";
import { Pressable, View, useWindowDimensions } from "react-native";
import { api } from "../../convex/_generated/api";
import { compact, relativeTime } from "@shared/format";
import { useHour, useNow, useToday } from "@/lib/hooks";
import { useSyncedQuery } from "@/lib/sync";
import { Byline } from "@/ui/byline";
import { ArchChart } from "@/ui/chart";
import { GoalLine } from "@/ui/goal-card";
import { Face, PostPicture, arch } from "@/ui/picture";
import { Body, Num, Small } from "@/ui/text";
import { BOXED_TEXT, useColors } from "@/theme";
import { Crowd } from "./crowd";
import { Empty, Loading } from "./frame";
import type { WidgetBodyProps } from "./stats";

function platformArg(platform: WidgetBodyProps["config"]["platform"]) {
  return platform === "all" ? {} : { platform };
}

/** Top posts: the line of people. */
export function TopPostsBody({ config, cols }: WidgetBodyProps) {
  const hour = useHour();
  const most = cols > 2 ? 7 : 5;
  const posts = useSyncedQuery(api.dashboard.topPosts, {
    since: hour - config.range * 86_400_000,
    metric: config.metric,
    limit: most,
    ...platformArg(config.platform),
  });
  if (posts === undefined) return <Loading />;
  if (posts.length === 0) return <Empty text="No posts in this period" />;
  return <Crowd posts={posts} metric={config.metric} most={most} />;
}

export function LatestPostBody({ config, rows }: WidgetBodyProps) {
  const c = useColors();
  const now = useNow();
  const latest = useSyncedQuery(api.dashboard.latestPost, platformArg(config.platform));
  if (latest === undefined) return <Loading />;
  if (latest === null) return <Empty text="No posts yet" />;
  const { post, curve } = latest;
  const stats = [
    ["Views", post.views],
    ["Likes", post.likes],
    ["Comments", post.comments],
  ].filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0);
  const growth = curve.length > 2;
  const small = rows === 1;
  return (
    <Pressable
      testID="latest-post"
      accessibilityRole="button"
      onPress={() => router.push({ pathname: "/post/[id]", params: { id: post._id } })}
      style={({ pressed }) => ({ flex: 1, gap: 8, opacity: pressed ? 0.7 : 1 })}
    >
      <View style={{ flexDirection: "row", gap: 12 }}>
        <PostPicture seed={post._id} url={post.thumbnailUrl} style={{ ...arch(small ? 38 : 56), height: small ? 48 : 72 }} />
        <View style={{ flex: 1, gap: 2 }}>
          <Body size={14} numberOfLines={small ? 1 : 2} maxFontSizeMultiplier={BOXED_TEXT}>
            {post.title ?? post.text ?? "Untitled"}
          </Body>
          <Byline platform={post.platform} accountId={post.accountId} age={relativeTime(post.publishedAt, now)} />
        </View>
      </View>
      {small || !growth ? null : <ArchChart values={curve} running color={c.net[post.platform]} />}
      <View style={{ flex: small || !growth ? 1 : 0, flexDirection: "row", gap: 20, alignItems: "flex-end", paddingBottom: small && growth ? 0 : 12 }}>
        {(small && growth ? stats.slice(0, 2) : stats).map(([label, value]) => (
          <View key={label} style={{ paddingBottom: small && growth ? 10 : 0 }}>
            <Num size={20} maxFontSizeMultiplier={BOXED_TEXT}>
              {compact(value)}
            </Num>
            <Small size={12} maxFontSizeMultiplier={BOXED_TEXT}>
              {label}
            </Small>
          </View>
        ))}
        {small && growth ? (
          // One row: the growth fills the space beside the numbers.
          <View style={{ flex: 1, minWidth: 56, alignSelf: "stretch", marginTop: 4 }}>
            <ArchChart values={curve} running color={c.net[post.platform]} />
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

export function InboxBody({ config, rows }: WidgetBodyProps) {
  const { fontScale } = useWindowDimensions();
  const now = useNow();
  const summary = useSyncedQuery(api.comments.openSummary, platformArg(config.platform));
  if (summary === undefined) return <Loading />;
  if (summary.count === 0) return <Empty text="All caught up" />;
  // The medium tile has room for the name and the words, unless the phone's text is set larger.
  const named = rows > 1 || fontScale <= 1.1;
  return (
    <Pressable
      testID="inbox-widget"
      accessibilityRole="button"
      onPress={() => router.navigate("/inbox")}
      style={({ pressed }) => ({ flex: 1, flexDirection: rows === 1 ? "row" : "column", alignItems: rows === 1 ? "center" : "stretch", gap: 18, paddingBottom: 12, opacity: pressed ? 0.7 : 1 })}
    >
      <Num size={40} maxFontSizeMultiplier={BOXED_TEXT}>
        {summary.count >= 100 ? "99+" : summary.count}
      </Num>
      <View style={{ flex: 1, gap: 10, justifyContent: rows === 1 ? "center" : "flex-end" }}>
        {summary.latest.slice(0, rows === 1 ? 2 : 3).map((comment) => (
          <View key={comment._id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Face name={comment.authorHandle ?? comment.authorName} size={named ? 32 : 24} />
            <View style={{ flex: 1 }}>
              {named ? (
                <Byline
                  name={comment.authorHandle ? `@${comment.authorHandle.replace(/^@/, "")}` : comment.authorName}
                  platform={comment.platform}
                  accountId={rows > 1 ? comment.accountId : undefined}
                  age={relativeTime(comment.publishedAt, now)}
                />
              ) : null}
              <Body size={14} numberOfLines={1} maxFontSizeMultiplier={BOXED_TEXT}>
                {comment.text}
              </Body>
            </View>
          </View>
        ))}
      </View>
    </Pressable>
  );
}

export function GoalsBody({ height }: WidgetBodyProps) {
  const today = useToday();
  const data = useSyncedQuery(api.goals.list, { today });
  if (data === undefined) return <Loading />;
  const active = (data?.goals ?? []).filter((goal) => goal.state !== "missed");
  if (active.length === 0) return <Empty text="No goals yet" />;
  const fit = Math.max(1, Math.floor((height - 46) / 46));
  return (
    <Pressable
      testID="goals-widget"
      accessibilityRole="button"
      onPress={() => router.navigate("/goals")}
      style={({ pressed }) => ({ flex: 1, gap: 12, justifyContent: "center", paddingBottom: 10, opacity: pressed ? 0.7 : 1 })}
    >
      {active.slice(0, fit).map((goal) => (
        <GoalLine key={goal._id} goal={goal} />
      ))}
    </Pressable>
  );
}
