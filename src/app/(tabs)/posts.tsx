import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, View } from "react-native";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { isOut } from "@shared/drafts";
import { PIECE_LOSS } from "@shared/library";
import type { Platform } from "@shared/platforms";
import { useGround, useNow, useWide } from "@/lib/hooks";
import { syncErrorText } from "@/lib/sync";
import { Bar } from "@/ui/bar";
import { AddButton, Button } from "@/ui/button";
import { Chips, PlatformFilter } from "@/ui/chips";
import { CleanupBar } from "@/ui/cleanup-bar";
import { ask } from "@/ui/dialog";
import { DraftRow } from "@/ui/draft-row";
import { EmptyPage } from "@/ui/empty";
import { Ideas } from "@/ui/ideas";
import { PostRow } from "@/ui/post-row";
import { PAD, useColors } from "@/theme";

type Filter = Platform | "all";
type Mode = "published" | "drafts" | "ideas";

export default function Posts() {
  const c = useColors();
  const wide = useWide();
  const ground = useGround();
  const now = useNow();
  const [view, setView] = useState<Mode>("published");
  const [filter, setFilter] = useState<Filter>("all");
  // Both lists stay subscribed and mounted, so switching between them never waits on a load.
  const { results, status, loadMore } = usePaginatedQuery(
    api.dashboard.posts,
    filter === "all" ? {} : { platform: filter },
    { initialNumItems: 30 },
  );
  const saved = useQuery(api.drafts.list, {});
  // Once a draft is out on every account it is a post, and the Published list has it.
  const drafts = useMemo(() => saved?.filter((draft) => !isOut(draft)), [saved]);
  const remove = useMutation(api.drafts.remove);
  const accounts = useQuery(api.accounts.list, {});
  const ideas = useQuery(api.agent.available, {}) === true;

  const openDraft = (id: string) => router.push({ pathname: "/draft/[id]", params: { id } });
  const deleteDraft = (draftId: Id<"drafts">, piece: boolean) =>
    ask("Delete this draft?", piece ? PIECE_LOSS : undefined, [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => void remove({ draftId, ...(piece ? { withPiece: true } : {}) }).catch((cause) => ask(syncErrorText(cause, "That didn't go through. Try again."))) },
    ]);
  const noDrafts = view === "drafts" && drafts !== undefined && drafts.length === 0;
  const columns = wide ? { columnGap: 20 } : undefined;
  const list = { paddingHorizontal: PAD, paddingBottom: 96 + ground, flexGrow: 1 } as const;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Posts" />
      <View style={{ paddingHorizontal: PAD, paddingBottom: 4, flexDirection: wide ? "row" : "column", flexWrap: "wrap", justifyContent: "space-between" }}>
        <Chips
          label="Show"
          testIDPrefix="posts-view"
          options={[
            { value: "published", label: "Published" },
            { value: "drafts", label: "Drafts" },
            ...(ideas ? [{ value: "ideas" as const, label: "Ideas" }] : []),
          ]}
          value={view}
          onChange={setView}
        />
        {view === "published" ? <PlatformFilter testIDPrefix="posts-filter" value={filter} onChange={setFilter} /> : null}
      </View>
      <FlatList
        key={wide ? "wide" : "narrow"}
        testID="posts-list"
        style={{ display: view === "published" ? "flex" : "none" }}
        showsVerticalScrollIndicator={false}
        data={results}
        numColumns={wide ? 2 : 1}
        columnWrapperStyle={columns}
        keyExtractor={(post) => post._id}
        contentContainerStyle={results.length === 0 ? { ...list, paddingBottom: 0 } : list}
        renderItem={({ item, index }) => (
          // The last post of an odd count keeps its half instead of stretching across both columns.
          <View style={wide && index === results.length - 1 && index % 2 === 0 ? { width: "50%", paddingRight: 10 } : { flex: 1, minWidth: 0 }}>
            <PostRow post={item} now={now} />
          </View>
        )}
        onEndReached={() => {
          if (status === "CanLoadMore") loadMore(30);
        }}
        onEndReachedThreshold={0.5}
        ListEmptyComponent={
          status === "LoadingFirstPage" ? undefined : (
            <EmptyPage text="No posts yet.">
              {accounts?.length === 0 ? <Button label="Connect accounts" onPress={() => router.navigate("/accounts")} /> : filter !== "all" ? <Button label="Show all" onPress={() => setFilter("all")} /> : null}
            </EmptyPage>
          )
        }
      />
      <FlatList
        key={wide ? "drafts-wide" : "drafts-narrow"}
        testID="drafts-list"
        style={{ display: view === "drafts" ? "flex" : "none" }}
        showsVerticalScrollIndicator={false}
        data={drafts ?? []}
        numColumns={wide ? 2 : 1}
        columnWrapperStyle={columns}
        keyExtractor={(draft) => draft._id}
        contentContainerStyle={noDrafts ? { ...list, paddingBottom: 0 } : list}
        renderItem={({ item, index }) => (
          <View style={wide && index === (drafts?.length ?? 0) - 1 && index % 2 === 0 ? { width: "50%", paddingRight: 10 } : { flex: 1, minWidth: 0 }}>
            <DraftRow draft={item} onEdit={() => openDraft(item._id)} onDelete={() => deleteDraft(item._id, item.piece !== null && item.piece !== undefined)} />
          </View>
        )}
        ListHeaderComponent={noDrafts ? <CleanupBar onlyWithFiles /> : undefined}
        ListFooterComponent={noDrafts ? undefined : <CleanupBar />}
        ListEmptyComponent={
          drafts === undefined ? undefined : (
            <EmptyPage>
              <Button testID="write-draft" label="Write a draft" onPress={() => openDraft("new")} />
            </EmptyPage>
          )
        }
      />
      <Ideas visible={view === "ideas"} />
      {noDrafts || view === "ideas" || (view === "published" && accounts?.length === 0) ? null : (
        <AddButton
          testID="add-draft"
          label="New draft"
          onPress={() => {
            setView("drafts");
            openDraft("new");
          }}
        />
      )}
    </View>
  );
}
