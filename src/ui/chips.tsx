import * as Haptics from "expo-haptics";
import type { ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { PLATFORMS, PLATFORM_LABEL, type Platform } from "@shared/platforms";
import { TOUCH, font, useColors } from "@/theme";
import { Fill } from "./fill";
import { PlatformLogo } from "./platform-logo";

/** With an icon, only the icon shows and the label becomes its accessible name. */
export type Option<T extends string | number> = { value: T; label: string; icon?: (tint: string) => ReactNode; /** A word shown beside the icon. */ note?: string };

/** "All" plus one logo per platform. */
export function platformOptions(withAll: false, list?: readonly Platform[]): Option<Platform>[];
export function platformOptions(withAll?: true, list?: readonly Platform[]): Option<Platform | "all">[];
export function platformOptions(withAll = true, list: readonly Platform[] = PLATFORMS): Option<Platform | "all">[] {
  const logos = list.map((platform) => ({
    value: platform,
    label: PLATFORM_LABEL[platform],
    icon: (tint: string) => <PlatformLogo platform={platform} size={18} tint={tint} />,
  }));
  return withAll ? [{ value: "all", label: "All" }, ...logos] : logos;
}

/**
 * One choice out of a few. What is chosen gets a soft fill; nothing else is drawn. Each choice is a full 44 by 44,
 * even where its fill is smaller. Words that don't fit wrap onto the next line, or scroll with `scroll`.
 */
export function Chips<T extends string | number>({
  options,
  value,
  onChange,
  scroll = false,
  bleed = 0,
  testIDPrefix,
  label,
}: {
  options: readonly Option<T>[];
  value: T | null;
  onChange: (value: T) => void;
  scroll?: boolean;
  /** How far the row runs past its box on each side, so it can scroll under the edge of the screen. */
  bleed?: number;
  testIDPrefix?: string;
  label?: string;
}) {
  const c = useColors();
  const items = options.map((option) => {
    const active = option.value === value;
    return (
      <Pressable
        key={String(option.value)}
        testID={testIDPrefix ? `${testIDPrefix}-${option.value}` : undefined}
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        accessibilityLabel={option.label}
        onPress={() => {
          if (active) return;
          void Haptics.selectionAsync();
          onChange(option.value);
        }}
        style={{ minHeight: TOUCH, minWidth: TOUCH, alignItems: "center", justifyContent: "center" }}
      >
        <View
          style={{ minHeight: 36, minWidth: 40, paddingHorizontal: option.icon && !option.note ? 0 : 12, paddingVertical: 4, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center" }}
        >
          <Fill on={active} />
          {option.icon ? (
            <>
              {option.icon(active ? c.fg : c.soft)}
              {option.note ? <Text style={{ fontFamily: font.regular, fontSize: 13, lineHeight: 18, color: active ? c.fg : c.soft }}>{option.note}</Text> : null}
            </>
          ) : (
            <Text style={{ fontFamily: font.medium, fontSize: 15, lineHeight: 20, color: active ? c.fg : c.soft }}>{option.label}</Text>
          )}
        </View>
      </Pressable>
    );
  });
  if (scroll) {
    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        accessibilityLabel={label}
        style={{ marginHorizontal: -bleed, flexGrow: 0 }}
        contentContainerStyle={{ paddingHorizontal: Math.max(0, bleed - 2) }}
      >
        {items}
      </ScrollView>
    );
  }
  // The fill starts 2 inside its touch area; pulling the row back lines the first one up with the text above and below.
  return (
    <View accessibilityLabel={label} style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -2 }}>
      {items}
    </View>
  );
}

/** Which network to show. All seven fit on the cover screen at 44 each. */
export function PlatformFilter({ value, onChange, testIDPrefix }: { value: Platform | "all"; onChange: (value: Platform | "all") => void; testIDPrefix?: string }) {
  return <Chips label="Platform" testIDPrefix={testIDPrefix} options={platformOptions()} value={value} onChange={onChange} />;
}
