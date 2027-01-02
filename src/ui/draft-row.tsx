import * as Haptics from "expo-haptics";
import { useRef } from "react";
import { Pressable, View } from "react-native";
import Swipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import { STAGE_LABEL } from "@shared/library";
import { useColors } from "@/theme";
import { Icon, type IconName } from "./icon";
import { PostPicture, arch } from "./picture";
import { PlatformLogo } from "./platform-logo";
import { Body, Num, Small, Strong, Word, type Tone } from "./text";

export type DraftView = FunctionReturnType<typeof api.drafts.list>[number];

/** Shown only once a draft has been scheduled or sent somewhere; a plain draft needs no word. */
export const DRAFT_STATUS: Record<Exclude<DraftView["status"], "draft">, { label: string; tone: Tone }> = {
  scheduled: { label: "Scheduled", tone: "fg" },
  publishing: { label: "Publishing", tone: "working" },
  published: { label: "Published", tone: "good" },
  partial: { label: "Partly published", tone: "danger" },
  failed: { label: "Failed", tone: "danger" },
};

function scheduledParts(at: number): { day: string; time: string } {
  const date = new Date(at);
  return {
    day: `${date.toLocaleString("en-US", { month: "short" })} ${date.getDate()}`,
    time: `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`,
  };
}

/** The one row that is swiped open. Opening another closes it. */
let opened: SwipeableMethods | null = null;

const ACTION = 76;

function Action({ label, icon, color, ink, onPress, testID }: { label: string; icon: IconName; color: string; ink: string; onPress: () => void; testID: string }) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({ width: ACTION, alignItems: "center", justifyContent: "center", gap: 4, backgroundColor: color, opacity: pressed ? 0.7 : 1 })}
    >
      <Icon name={icon} size={22} color={ink} />
      <Strong size={13} numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: ink }}>{label}</Strong>
    </Pressable>
  );
}

/** A draft in the list. Tap it to edit; swipe it left to edit or delete it. */
export function DraftRow({ draft, onEdit, onDelete }: { draft: DraftView; onEdit: () => void; onDelete: () => void }) {
  const c = useColors();
  const swipe = useRef<SwipeableMethods>(null);
  // What is on its way to a platform can't be called back.
  const canDelete = draft.status !== "publishing";
  const act = (run: () => void) => {
    void Haptics.selectionAsync();
    swipe.current?.close();
    run();
  };
  const written = draft.title?.trim() || draft.text.trim().split("\n")[0];
  const heading = written || "Empty draft";
  const platforms = [...new Set(draft.targets.map((target) => target.platform))];
  const status = draft.status === "draft" ? null : DRAFT_STATUS[draft.status];
  const scheduled = draft.scheduledFor ? scheduledParts(draft.scheduledFor) : null;
  const customCount = Object.keys(draft.platformText ?? {}).length;
  const picture = draft.media.find((item) => item.kind === "image")?.url ?? draft.cover?.url ?? draft.piece?.poster ?? null;
  const stage = draft.piece && draft.piece.stage !== "draft" && !status ? STAGE_LABEL[draft.piece.stage] : null;
  return (
    <Swipeable
      ref={swipe}
      friction={1}
      overshootRight={false}
      rightThreshold={ACTION / 2}
      dragOffsetFromRight={-12}
      containerStyle={{ flexGrow: 1 }}
      childrenContainerStyle={{ flexGrow: 1, backgroundColor: c.bg }}
      onSwipeableWillOpen={() => {
        if (opened !== swipe.current) opened?.close();
        opened = swipe.current;
        void Haptics.selectionAsync();
      }}
      onSwipeableClose={() => {
        if (opened === swipe.current) opened = null;
      }}
      renderRightActions={() => (
        // Always there behind the row, where a screen reader would find them. It gets Delete as an action on the row itself.
        <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={{ flexDirection: "row" }}>
          <Action testID={`draft-edit-${draft._id}`} label="Edit" icon="pencil" color={c.secondary} ink={c.fg} onPress={() => act(onEdit)} />
          {canDelete ? <Action testID={`draft-delete-${draft._id}`} label="Delete" icon="bin" color={c.danger} ink={c.onDanger} onPress={() => act(onDelete)} /> : null}
        </View>
      )}
    >
      <Pressable
        testID={`draft-${draft._id}`}
        accessibilityRole="button"
        accessibilityLabel={status ? `${heading}, ${status.label}${scheduled ? ` ${scheduled.day} ${scheduled.time}` : ""}` : stage ? `${heading}, ${stage}` : heading}
        accessibilityActions={canDelete ? [{ name: "delete", label: "Delete" }] : undefined}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "delete") onDelete();
        }}
        onPress={onEdit}
        style={({ pressed }) => ({ flexGrow: 1, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.border, opacity: pressed ? 0.65 : 1 })}
      >
        {picture ? (
          <PostPicture seed={draft._id} url={picture} style={{ ...arch(52), height: 66 }} />
        ) : (
          <View style={{ ...arch(52), height: 66, backgroundColor: c.accent, alignItems: "center", justifyContent: "center" }}>
            <Icon name={draft.media[0]?.kind === "video" ? "camera" : "pencil"} size={20} color={c.soft} />
          </View>
        )}
        <View style={{ flex: 1, gap: 3 }}>
          <Body numberOfLines={2} tone={written ? "fg" : "soft"}>
            {heading}
          </Body>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 }}>
            {platforms.map((platform) => (
              <PlatformLogo key={platform} platform={platform} size={14} tint={c.soft} />
            ))}
            {draft.media.length > 0 ? <Small>{draft.media[0]?.kind === "video" ? "Video" : `${draft.media.length} img`}</Small> : null}
            {customCount > 0 ? <Small>{customCount} tailored</Small> : null}
            {stage ? <Word tone={draft.piece?.stage === "ready" ? "good" : "info"}>{stage}</Word> : null}
          {status && !scheduled ? (
              <Word testID={`draft-status-${draft._id}`} tone={status.tone}>
                {status.label}
              </Word>
            ) : null}
          </View>
        </View>
        {scheduled ? (
          <View style={{ alignItems: "flex-end" }}>
            <Num>{scheduled.day}</Num>
            <Num>{scheduled.time}</Num>
          </View>
        ) : null}
      </Pressable>
    </Swipeable>
  );
}
