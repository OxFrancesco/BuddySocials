import * as Haptics from "expo-haptics";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useColors } from "@/theme";
import { Icon, type IconName } from "./icon";
import { Small, Strong } from "./text";

/** One thing to press in a list: an icon or a logo, its name, at most a quiet line under it, and an arrow when it opens a page or, with `expanded`, more below it. */
export function Row({
  label, note, icon, leading, opens = false, expanded, danger = false, disabled = false, first = false, onPress, testID, accessibilityLabel,
}: {
  label: string;
  note?: ReactNode;
  icon?: IconName;
  leading?: ReactNode;
  opens?: boolean;
  expanded?: boolean;
  danger?: boolean;
  disabled?: boolean;
  first?: boolean;
  onPress?: () => void;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const c = useColors();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, ...(expanded === undefined ? {} : { expanded }) }}
      disabled={disabled}
      onPress={() => {
        void Haptics.selectionAsync();
        onPress?.();
      }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        minHeight: 60,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: c.border,
        opacity: pressed || disabled ? 0.6 : 1,
      })}
    >
      {leading ?? (icon ? <Icon name={icon} size={22} color={danger ? c.danger : c.soft} /> : null)}
      <View style={{ flex: 1 }}>
        <Strong tone={danger ? "danger" : "fg"} numberOfLines={2}>{label}</Strong>
        {typeof note === "string" ? <Small numberOfLines={1}>{note}</Small> : note}
      </View>
      {opens ? <Icon name="next" size={18} color={c.meta} /> : null}
      {expanded === undefined ? null : (
        <View style={{ transform: [{ rotate: expanded ? "-90deg" : "90deg" }] }}>
          <Icon name="next" size={18} color={c.meta} />
        </View>
      )}
    </Pressable>
  );
}
