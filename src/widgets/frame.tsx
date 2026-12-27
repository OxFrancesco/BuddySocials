import type { ReactNode } from "react";
import { View } from "react-native";
import type { Platform } from "@shared/platforms";
import { BOXED_TEXT, corner, font, useColors } from "@/theme";
import { PlatformLogo } from "@/ui/platform-logo";
import { Small } from "@/ui/text";

export const TILE_PAD = 14;

/** A quiet filled tile with its name on top. `bare` leaves out the fill and the padding: the line stands on the page itself. */
export function Frame({
  title, platform, children, width, height, bare = false, testID,
}: {
  title: string;
  platform?: Platform;
  children: ReactNode;
  width: number;
  height: number;
  bare?: boolean;
  testID?: string;
}) {
  const c = useColors();
  const name = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {platform ? <PlatformLogo platform={platform} size={13} tint={c.soft} /> : null}
      <Small tone="soft" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={BOXED_TEXT} style={{ flexShrink: 1, fontFamily: font.medium }}>
        {title}
      </Small>
    </View>
  );
  if (bare) {
    return (
      <View testID={testID} style={{ width, height, gap: 4 }}>
        {name}
        <View style={{ flex: 1 }}>{children}</View>
      </View>
    );
  }
  return (
    <View testID={testID} style={[{ width, height, paddingHorizontal: TILE_PAD, paddingTop: 12, gap: 4, backgroundColor: c.muted, overflow: "hidden" }, corner]}>
      {name}
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

/** Shown when a tile has nothing to say yet, instead of a zero. */
export function Empty({ text = "No data yet" }: { text?: string }) {
  return (
    <View style={{ flex: 1, justifyContent: "flex-end", paddingBottom: 12 }}>
      <Small maxFontSizeMultiplier={BOXED_TEXT}>{text}</Small>
    </View>
  );
}

/** Room for what is on its way, in the tile's own shape. */
export function Loading() {
  const c = useColors();
  return <View style={[{ flex: 1, marginTop: 6, marginBottom: 14, backgroundColor: c.accent }, corner]} />;
}
