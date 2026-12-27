import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useState } from "react";
import { router } from "expo-router";
import { FlatList, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { relativeTime } from "@shared/format";
import { PLATFORM_LABEL, type Platform } from "@shared/platforms";
import { useGround, useNow, useWide } from "@/lib/hooks";
import { Bar } from "@/ui/bar";
import { Button } from "@/ui/button";
import { Byline } from "@/ui/byline";
import { Chips, PlatformFilter } from "@/ui/chips";
import { CommentRow, ReplyBar, type CommentItem } from "@/ui/comments";
import { EmptyPage } from "@/ui/empty";
import { PostPicture, arch } from "@/ui/picture";
import { Display, Strong } from "@/ui/text";
import { PAD, TOUCH, useColors } from "@/theme";

type Filter = Platform | "all";
type AccountRow = NonNullable<ReturnType<typeof useQuery<typeof api.accounts.list>>>[number];

function limitationMessage(filter: Filter, accounts: readonly AccountRow[] | undefined): string | null {
  if (filter === "tiktok") return "TikTok doesn't share comments with other apps.";
  if (!accounts) return null;
  const scoped = filter === "all" ? accounts : accounts.filter((account) => account.platform === filter);
  const direct = scoped.filter((account) => account.source === "direct");
  if (direct.length === 0) return null;
  const blocked = direct.filter((account) => account.platform === "tiktok" || account.limited?.includes("comments"));
  if (blocked.length === 0) return null;
  if (filter !== "all" && blocked.length === direct.length) {
    if (filter === "linkedin" && direct.every((account) => account.kind === "profile")) {
      return "LinkedIn doesn't share comments for personal profiles.";
    }
    return `${PLATFORM_LABEL[filter]} isn't sharing comments for this account right now.`;
  }
  if (filter === "all" && blocked.length === direct.length) {
    return "Your connected accounts aren't sharing comments right now.";
  }
  return null;
}

/** All seven filters at 44 each, plus the page's margins: the list never gets narrower than this. */
const LIST = TOUCH * 7 + PAD * 2;

export default function Inbox() {
  const c = useColors();
  const now = useNow();
  const wide = useWide();
  const ground = useGround();
  const [open, setOpen] = useState(true);
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedId, setSelectedId] = useState<Id<"comments"> | null>(null);
  const accounts = useQuery(api.accounts.list, {});
  const syncNow = useMutation(api.accounts.syncNow);
  const { results, status, loadMore } = usePaginatedQuery(
    api.comments.list,
    { open, ...(filter === "all" ? {} : { platform: filter }) },
    { initialNumItems: 30 },
  );
  // Open, the first comment is already beside the list, so there is always something to answer.
  const selected = results.find((comment) => comment._id === selectedId) ?? (wide ? (results[0] ?? null) : null);
  const syncing =
    accounts?.some((account) => account.status === "syncing" && account.syncStartedAt !== null && now - account.syncStartedAt < 120_000) ?? false;
  const limitation = limitationMessage(filter, accounts);

  const list = (
    <View style={wide ? { width: "54%", minWidth: LIST } : { flex: 1 }}>
      <View style={{ paddingHorizontal: PAD, paddingBottom: 4 }}>
        <Chips
          label="Show"
          testIDPrefix="inbox-state"
          options={[
            { value: "open", label: "Waiting" },
            { value: "all", label: "All" },
          ]}
          value={open ? "open" : "all"}
          onChange={(value) => setOpen(value === "open")}
        />
        <PlatformFilter testIDPrefix="inbox-platform" value={filter} onChange={setFilter} />
      </View>
      <FlatList
        data={results}
        keyExtractor={(comment) => comment._id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: results.length > 0 ? 24 + ground : 0, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={syncing}
            onRefresh={() => void syncNow({})}
            tintColor={c.coral}
            colors={[c.coral]}
            progressBackgroundColor={c.popover}
          />
        }
        renderItem={({ item }) => (
          <CommentRow
            comment={item}
            now={now}
            showPost={!wide}
            selected={item._id === selected?._id}
            onSelect={() => setSelectedId(item._id === selectedId && !wide ? null : item._id)}
          />
        )}
        onEndReached={() => {
          if (status === "CanLoadMore") loadMore(30);
        }}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          status === "LoadingFirstPage" ? undefined : (
            <EmptyPage text={limitation ?? (open ? "All caught up." : "No comments yet.")}>
              {open && !limitation ? <Button testID="inbox-show-all" label="Show all" onPress={() => setOpen(false)} /> : null}
              {filter !== "tiktok" ? (
                <Button testID="inbox-sync" variant="ghost" label={syncing ? "Syncing" : "Sync"} disabled={syncing} onPress={() => void syncNow({})} />
              ) : null}
            </EmptyPage>
          )
        }
      />
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Inbox" />
      <View style={{ flex: 1, flexDirection: "row" }}>
        {list}
        {wide ? (
          <View style={{ flex: 1, borderLeftWidth: 1, borderLeftColor: c.border }}>
            {selected ? (
              <>
                <OpenComment comment={selected} now={now} />
                <ReplyBar comment={selected} autoFocus={selectedId !== null} />
              </>
            ) : null}
          </View>
        ) : null}
      </View>
      {wide ? null : <ReplyBar comment={selected} aboveTabs onClose={() => setSelectedId(null)} />}
    </View>
  );
}

/** The comment beside the list, large, under the post it belongs to. */
function OpenComment({ comment, now }: { comment: CommentItem; now: number }) {
  const post = useQuery(api.dashboard.post, comment.postId ? { postId: comment.postId } : "skip");
  return (
    <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: PAD, paddingTop: 4, paddingBottom: 24, gap: 24 }}>
      {post ? (
        <Pressable
          testID="inbox-post"
          accessibilityRole="button"
          onPress={() => router.push({ pathname: "/post/[id]", params: { id: post._id } })}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "flex-end", gap: 14, opacity: pressed ? 0.7 : 1 })}
        >
          <PostPicture seed={post._id} url={post.thumbnailUrl} style={{ ...arch(88), height: 130 }} />
          <View style={{ flex: 1, gap: 6 }}>
            <Strong size={17} numberOfLines={4}>
              {post.title ?? post.text ?? "Untitled"}
            </Strong>
            <Byline platform={post.platform} accountId={post.accountId} age={relativeTime(post.publishedAt, now)} />
          </View>
        </Pressable>
      ) : comment.postTitle ? (
        <Strong size={17}>{comment.postTitle}</Strong>
      ) : null}
      <Display size={23} accessibilityRole="text">
        {comment.text}
      </Display>
    </ScrollView>
  );
}
