import { useAction, useQuery } from "convex/react";
import { router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { isHiddenVideo } from "@shared/drafts";
import { compact, durationLabel, grouped, relativeTime } from "@shared/format";
import { NATIVE_POST_METRICS } from "@shared/metrics";
import { PLATFORM_LABEL } from "@shared/platforms";
import { useNow, useWide } from "@/lib/hooks";
import { syncErrorText } from "@/lib/sync";
import { Bar } from "@/ui/bar";
import { Button } from "@/ui/button";
import { Byline } from "@/ui/byline";
import { ArchChart, type Span } from "@/ui/chart";
import { CommentRow, ReplyBar, useReplies } from "@/ui/comments";
import { ask } from "@/ui/dialog";
import { PostPicture, arch } from "@/ui/picture";
import { Body, Display, Num, Small, Strong } from "@/ui/text";
import { PAD, useColors } from "@/theme";

/** TikTok's traffic source names, in its app's own words. */
const SOURCE_LABEL: Record<string, string> = {
  Follow: "Following",
  "Personal Profile": "Your profile",
  "Direct Message": "Messages",
  Others: "Other",
};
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

/** A chart with its name, the value under the finger, and what its two ends mean. */
function Growth({ name, values, running, read, from, to, testID }: { name: string; values: number[]; running?: boolean; read: (index: number) => string; from: string; to: string; testID?: string }) {
  const [pick, setPick] = useState<Span | null>(null);
  return (
    <View testID={testID} style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 12 }}>
        <Strong accessibilityRole="header" style={{ flex: 1 }}>
          {name}
        </Strong>
        {pick !== null && pick.to < values.length ? <Num tone="soft">{read(pick.to)}</Num> : null}
      </View>
      <View style={{ height: 132 }}>
        <ArchChart values={values} running={running} pick={pick} onPick={setPick} label={`${name}: ${read(values.length - 1)}`} />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Num size={12} tone="meta">
          {from}
        </Num>
        <Num size={12} tone="meta">
          {to}
        </Num>
      </View>
    </View>
  );
}

export default function PostScreen() {
  const { id } = useLocalSearchParams<{ id: Id<"posts"> }>();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const now = useNow();
  const post = useQuery(api.dashboard.post, { postId: id });
  const comments = useQuery(api.comments.forPost, { postId: id });
  const accounts = useQuery(api.accounts.list, {});
  const drafts = useQuery(api.drafts.list, post?.platform === "youtube" ? {} : "skip");
  const updateYouTubePost = useAction(api.publish.updateYouTubePost);
  const [visibility, setVisibility] = useState<"waiting" | "changing" | "public">("waiting");
  const replies = useReplies();
  const [selectedId, setSelectedId] = useState<Id<"comments"> | null>(null);

  const growth = useMemo(() => post?.snapshots.flatMap((point) => (point.views === null ? [] : [{ at: point.at, views: point.views }])) ?? [], [post]);
  const retention = useMemo(() => (post?.insights?.retention ?? []).map((point) => ({ second: point.second, share: Math.round(point.share * 100) })), [post?.insights]);

  if (post === undefined) return <View style={{ flex: 1, backgroundColor: c.bg }} />;
  if (post === null) {
    return (
      <View style={{ flex: 1, backgroundColor: c.bg }}>
        <Bar back="back" backTestID="post-back" onBack={() => router.back()} />
        <Body style={{ paddingHorizontal: PAD }}>This post is no longer available.</Body>
      </View>
    );
  }

  const metrics = NATIVE_POST_METRICS[post.platform]
    .map((metric) => ({ ...metric, value: post.native[metric.name] }))
    .filter((metric): metric is typeof metric & { value: number } => typeof metric.value === "number" && metric.value > 0);
  // A video sent from here starts unlisted unless its draft said otherwise, and its draft is no longer in Drafts.
  const hidden = drafts
    ?.flatMap((draft) => draft.targets.filter((target) => isHiddenVideo(target, draft)))
    .find((target) => target.accountId === post.accountId && target.platformPostId !== null && post.permalink?.includes(target.platformPostId));
  const makePublic = (videoId: string) => {
    setVisibility("changing");
    void updateYouTubePost({ accountId: post.accountId, videoId, visibility: "public" }).then(
      () => setVisibility("public"),
      (cause) => {
        setVisibility("waiting");
        ask(syncErrorText(cause, "Couldn't update YouTube visibility."));
      },
    );
  };
  const selected = comments?.find((comment) => comment._id === selectedId) ?? null;
  const close = () => setSelectedId(null);

  const stats = (
    <View style={{ gap: 28 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 16 }}>
        {metrics.map((metric) => (
          <View key={metric.name} style={{ width: "50%", paddingRight: 8 }}>
            <Num size={25}>{metric.unit ? formatNative(metric.value, metric.unit) : compact(metric.value)}</Num>
            <Small>{metric.label}</Small>
          </View>
        ))}
      </View>
      {growth.length > 2 ? (
        <Growth
          name="Growth"
          values={growth.map((point) => point.views)}
          running
          read={(index) => `${grouped(growth[index]!.views)} · ${snapshotLabel(growth[index]!.at)}`}
          from={relativeTime(growth[0]!.at, now)}
          to={relativeTime(growth.at(-1)!.at, now)}
        />
      ) : null}
      {retention.length > 2 ? (
        <Growth
          testID="post-retention"
          name="Still watching"
          values={retention.map((point) => point.share)}
          running
          read={(index) => `${retention[index]!.share}% at ${retention[index]!.second}s`}
          from={`${retention[0]!.second}s`}
          to={`${retention.at(-1)!.second}s`}
        />
      ) : null}
      {post.insights && post.insights.sources.length > 0 ? (
        <View testID="post-sources" style={{ gap: 12 }}>
          <Strong accessibilityRole="header">Where views came from</Strong>
          {post.insights.sources.slice(0, 5).map((source) => (
            <View key={source.name} style={{ gap: 5 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                <Body size={14} style={{ flex: 1 }}>
                  {SOURCE_LABEL[source.name] ?? source.name}
                </Body>
                <Num>{formatNative(source.share, "percent")}</Num>
              </View>
              <View style={{ height: 6, borderRadius: 3, backgroundColor: c.accent }}>
                <View style={{ height: 6, borderRadius: 3, width: `${Math.min(100, source.share * 100)}%`, backgroundColor: c.fg }} />
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );

  const commentList = (
    <View>
      {/* A network can count comments it doesn't share. Then the number above is right, and "No comments yet" would not be. */}
      {comments && comments.length === 0 ? (
        (post.comments ?? 0) === 0 ? (
          <Body tone="soft">No comments yet</Body>
        ) : post.platform === "tiktok" && !accounts?.some((account) => account._id === post.accountId && account.tiktokBusinessConnected) ? (
          <Body tone="soft">TikTok comments aren't available here yet.</Body>
        ) : null
      ) : null}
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
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar back="back" backTestID="post-back" onBack={() => router.back()}>
        {post.permalink ? (
          <Button variant="ghost" icon="open" label={`Open in ${PLATFORM_LABEL[post.platform]}`} onPress={() => void WebBrowser.openBrowserAsync(post.permalink!)} />
        ) : null}
      </Bar>
      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingTop: 4, paddingHorizontal: PAD, paddingBottom: 32 + (selected ? 0 : insets.bottom), gap: 28 }}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 16 }}>
          <PostPicture seed={post._id} url={post.thumbnailUrl} style={{ ...arch(wide ? 150 : 124), height: wide ? 210 : 184 }} />
          <View style={{ flex: 1, gap: 8 }}>
            <Display size={wide ? 32 : 24} numberOfLines={6}>
              {post.title ?? post.text ?? "Untitled"}
            </Display>
            <Byline platform={post.platform} accountId={post.accountId} age={relativeTime(post.publishedAt, now)} updated={relativeTime(post.lastSyncedAt, now)} />
            {hidden?.platformPostId && visibility !== "public" ? (
              <Button testID="post-make-public" label="Make Public" disabled={visibility === "changing"} style={{ alignSelf: "flex-start" }} onPress={() => makePublic(hidden.platformPostId!)} />
            ) : null}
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
      <ReplyBar comment={selected} replies={replies} onDone={close} onSent={(sent) => setSelectedId((now) => (now === sent ? null : now))} onClose={close} />
    </View>
  );
}
