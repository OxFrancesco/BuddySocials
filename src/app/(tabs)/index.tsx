import { useMutation, useQuery } from "convex/react";
import { router } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshControl, View } from "react-native";
import Animated, { useAnimatedRef } from "react-native-reanimated";
import { api } from "../../../convex/_generated/api";
import { relativeTime } from "@shared/format";
import { useGround, useNow } from "@/lib/hooks";
import { isAccountSyncing, syncErrorText, useSyncing } from "@/lib/sync";
import { Bar } from "@/ui/bar";
import { AddButton, Button } from "@/ui/button";
import { EmptyPage } from "@/ui/empty";
import { Body, Num, Small } from "@/ui/text";
import { useColors } from "@/theme";
import { WidgetGrid } from "@/widgets/grid";
import { useLayout } from "@/widgets/layout";

/** On its own, so the minute ticking over never draws the tiles again. */
function SyncStatus({ error }: { error: string | null }) {
  const accounts = useQuery(api.accounts.list, {});
  const now = useNow();
  const syncing = accounts?.some((account) => isAccountSyncing(account, now)) ?? false;
  const lastSync = accounts?.reduce<number | null>(
    (latest, account) => (account.lastSyncedAt && (!latest || account.lastSyncedAt > latest) ? account.lastSyncedAt : latest),
    null,
  );
  if (error) {
    return (
      <Small testID="sync-status" tone="danger" numberOfLines={2} style={{ flexShrink: 1, textAlign: "right" }}>
        {error}
      </Small>
    );
  }
  if (!syncing && !lastSync) return null;
  return (
    <Small testID="sync-status" tone={syncing ? "working" : "soft"} size={14} numberOfLines={1} maxFontSizeMultiplier={1.4}>
      {syncing ? "Syncing" : "Updated "}
      {syncing || !lastSync ? null : (
        <Num size={14} tone="soft" maxFontSizeMultiplier={1.4}>
          {relativeTime(lastSync, now)}
        </Num>
      )}
    </Small>
  );
}

export default function Home() {
  const c = useColors();
  const ground = useGround();
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const [editing, setEditing] = useState(false);
  const layout = useLayout();
  const accounts = useQuery(api.accounts.list, {});
  const syncNow = useMutation(api.accounts.syncNow);
  const loadDemo = useMutation(api.accounts.loadDemo);
  // "sending" until the server claims syncs, then "waiting" until that sync ends.
  const [pull, setPull] = useState<"idle" | "sending" | "waiting">("idle");
  const [syncError, setSyncError] = useState<string | null>(null);
  const sawSyncing = useRef(false);
  const syncing = useSyncing();

  useEffect(() => {
    if (pull !== "waiting") {
      sawSyncing.current = false;
      return;
    }
    if (syncing) {
      sawSyncing.current = true;
      return;
    }
    if (sawSyncing.current) {
      sawSyncing.current = false;
      setPull("idle");
      return;
    }
    // If sync finished before the subscription saw status === "syncing", settle cleanly.
    const timer = setTimeout(() => setPull("idle"), 1500);
    return () => clearTimeout(timer);
  }, [pull, syncing]);

  useEffect(() => {
    if (!syncError) return;
    const timer = setTimeout(() => setSyncError(null), 4000);
    return () => clearTimeout(timer);
  }, [syncError]);

  const onRefresh = useCallback(async () => {
    setSyncError(null);
    setPull("sending");
    try {
      const result = await syncNow({});
      if (result.started === 0 && result.alreadySyncing === 0) {
        setPull("idle");
      } else {
        setPull("waiting");
      }
    } catch (cause) {
      setPull("idle");
      setSyncError(syncErrorText(cause));
    }
  }, [syncNow]);

  const refreshing = pull === "sending" || (pull === "waiting" && syncing);
  const hasAccounts = (accounts?.length ?? 0) > 0;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Home">
        <SyncStatus error={syncError} />
        {editing ? (
          <Button testID="done-editing" label="Done" onPress={() => setEditing(false)} />
        ) : hasAccounts ? (
          <Button testID="edit-home" variant="ghost" label="Edit" onPress={() => setEditing(true)} />
        ) : null}
      </Bar>

      {accounts !== undefined && accounts.length === 0 ? (
        <EmptyPage>
          <Button testID="go-accounts" label="Connect accounts" onPress={() => router.navigate("/accounts")} />
          <Button testID="load-demo" variant="ghost" label="Try with demo data" onPress={() => void loadDemo({})} />
        </EmptyPage>
      ) : (
        <Animated.ScrollView
          ref={scrollRef}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: (editing ? 96 : 16) + ground }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              tintColor={c.coral}
              colors={[c.coral]}
              progressBackgroundColor={c.popover}
              onRefresh={() => void onRefresh()}
            />
          }
        >
          {layout.widgets ? (
            <WidgetGrid
              widgets={layout.widgets}
              editing={editing}
              scrollRef={scrollRef}
              onReorder={layout.replace}
              onRemove={layout.remove}
              onCycleSize={layout.cycleSize}
            />
          ) : null}
          {editing && layout.widgets?.length === 0 ? (
            <Body tone="soft" style={{ padding: 16 }}>
              Add a widget to build your home.
            </Body>
          ) : null}
        </Animated.ScrollView>
      )}
      {editing ? <AddButton testID="add-widget" label="Add widget" onPress={() => router.push("/add-widget")} /> : null}
    </View>
  );
}
