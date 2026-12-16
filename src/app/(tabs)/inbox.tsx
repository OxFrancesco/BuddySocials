import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useState } from "react";
import { FlatList, RefreshControl, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { PLATFORM_LABEL, type Platform } from "@shared/platforms";
import { useNow } from "@/lib/hooks";
import { Button } from "@/ui/button";
import { Chips, platformOptions } from "@/ui/chips";
import { CommentRow, ReplyBar } from "@/ui/comments";
import { Body } from "@/ui/text";
import { color } from "@/theme";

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

export default function Inbox() {
  const insets = useSafeAreaInsets();
  const now = useNow();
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
  const selected = results.find((comment) => comment._id === selectedId) ?? null;
  const syncing =
    accounts?.some((account) => account.status === "syncing" && account.syncStartedAt !== null && now - account.syncStartedAt < 120_000) ?? false;
  const limitation = limitationMessage(filter, accounts);

  return (
    <View style={{ flex: 1, backgroundColor: color.bg, paddingTop: insets.top + 12 }}>
      <View style={{ paddingHorizontal: 16, paddingBottom: 8, gap: 10 }}>
        <Chips
          testIDPrefix="inbox-state"
          options={[
            { value: "open", label: "Waiting" },
            { value: "all", label: "All" },
          ]}
          value={open ? "open" : "all"}
          onChange={(value) => setOpen(value === "open")}
        />
        <Chips
          scroll
          bleed={16}
          testIDPrefix="inbox-platform"
          options={platformOptions()}
          value={filter}
          onChange={setFilter}
        />
      </View>
      <FlatList
        data={results}
        keyExtractor={(comment) => comment._id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={syncing}
            onRefresh={() => void syncNow({})}
            tintColor={color.coral}
            colors={[color.coral]}
            progressBackgroundColor={color.bg}
          />
        }
        renderItem={({ item }) => (
          <CommentRow
            comment={item}
            now={now}
            showPost
            selected={item._id === selectedId}
            onSelect={() => setSelectedId(item._id === selectedId ? null : item._id)}
          />
        )}
        onEndReached={() => {
          if (status === "CanLoadMore") loadMore(30);
        }}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          status === "LoadingFirstPage" ? undefined : (
            <View style={{ paddingTop: 24, gap: 12, alignItems: "flex-start" }}>
              <Body tone="dim">
                {limitation ?? (open ? "All caught up." : "No comments yet.")}
              </Body>
              <View style={{ flexDirection: "row", gap: 8 }}>
                {open && !limitation ? (
                  <Button testID="inbox-show-all" size="sm" variant="outline" label="Show all" onPress={() => setOpen(false)} />
                ) : null}
                {filter !== "tiktok" ? (
                  <Button
                    testID="inbox-sync"
                    size="sm"
                    variant="outline"
                    label={syncing ? "Syncing" : "Sync"}
                    disabled={syncing}
                    onPress={() => void syncNow({})}
                  />
                ) : null}
              </View>
            </View>
          )
        }
      />
      <ReplyBar comment={selected} onClose={() => setSelectedId(null)} />
    </View>
  );
}
