import { Pressable, View } from "react-native";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import { useColors } from "@/theme";
import { Icon } from "./icon";
import { PostPicture, arch } from "./picture";
import { PlatformLogo } from "./platform-logo";
import { Body, Num, Small, Word, type Tone } from "./text";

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

export function DraftRow({ draft, onPress }: { draft: DraftView; onPress: () => void }) {
  const c = useColors();
  const written = draft.title?.trim() || draft.text.trim().split("\n")[0];
  const heading = written || "Empty draft";
  const platforms = [...new Set(draft.targets.map((target) => target.platform))];
  const status = draft.status === "draft" ? null : DRAFT_STATUS[draft.status];
  const scheduled = draft.scheduledFor ? scheduledParts(draft.scheduledFor) : null;
  const customCount = Object.keys(draft.platformText ?? {}).length;
  const picture = draft.media.find((item) => item.kind === "image")?.url ?? draft.cover?.url ?? null;
  return (
    <Pressable
      testID={`draft-${draft._id}`}
      accessibilityRole="button"
      accessibilityLabel={status ? `${heading}, ${status.label}${scheduled ? ` ${scheduled.day} ${scheduled.time}` : ""}` : heading}
      onPress={onPress}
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
  );
}
