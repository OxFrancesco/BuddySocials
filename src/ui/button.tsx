import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Pressable, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { useGround } from "@/lib/hooks";
import { TOUCH, corner, font, motion, useColors } from "@/theme";
import { Icon, type IconName } from "./icon";

/** One `primary` per screen. `ink` is the main button where the coral is already taken by the eyes. */
type Variant = "primary" | "ink" | "grey" | "ghost" | "danger";

type Props = {
  /** Without `iconOnly` it is shown; with it, it is what a screen reader says. */
  label: string;
  onPress?: () => void;
  variant?: Variant;
  icon?: IconName;
  iconOnly?: boolean;
  /** Shrinks its words before it breaks them, for buttons that share a row. */
  oneLine?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  accessibilityLabel?: string;
};

export function Button({ label, onPress, variant = "grey", icon, iconOnly = false, oneLine = false, disabled = false, style, testID, accessibilityLabel }: Props) {
  const c = useColors();
  const reduced = useReducedMotion();
  const [pressed, setPressed] = useState(false);
  // A main button that can't be used goes grey, not faded coral.
  const look = disabled && variant !== "ghost" ? "grey" : variant;
  const fill = { primary: c.coral, ink: c.fg, grey: c.secondary, ghost: "transparent", danger: c.danger }[look];
  const ink = disabled ? c.meta : { primary: c.onCoral, ink: c.bg, grey: c.fg, ghost: c.soft, danger: c.onDanger }[look];

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        void Haptics.selectionAsync();
        onPress?.();
      }}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      style={style}
    >
      <Animated.View
        style={[
          {
            minHeight: TOUCH,
            minWidth: TOUCH,
            paddingHorizontal: iconOnly ? 0 : variant === "ghost" ? 10 : 16,
            paddingVertical: iconOnly ? 0 : 8,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            backgroundColor: fill,
            transform: [{ scale: pressed && !reduced ? 0.97 : 1 }],
            transitionProperty: ["transform"],
            transitionDuration: motion.press,
            transitionTimingFunction: "ease-out",
          },
          corner,
        ]}
      >
        {icon ? <Icon name={icon} size={20} color={ink} /> : null}
        {iconOnly ? null : (
          <Animated.Text numberOfLines={oneLine ? 1 : undefined} adjustsFontSizeToFit={oneLine} minimumFontScale={0.5} style={{ flexShrink: 1, fontFamily: font.medium, fontSize: 15, lineHeight: 20, textAlign: "center", color: ink }}>{label}</Animated.Text>
        )}
      </Animated.View>
    </Pressable>
  );
}

/** The one floating add button a page can have. */
export function AddButton({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) {
  const c = useColors();
  const ground = useGround();
  const reduced = useReducedMotion();
  const [pressed, setPressed] = useState(false);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      style={{ position: "absolute", right: 16, bottom: 16 + ground }}
    >
      <Animated.View
        style={[
          {
            width: 56,
            height: 56,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: c.coral,
            boxShadow: c.dark ? "0 4px 12px -2px rgba(0,0,0,0.5)" : "0 4px 12px -2px rgba(29,28,26,0.18)",
            transform: [{ scale: pressed && !reduced ? 0.96 : 1 }],
            transitionProperty: ["transform"],
            transitionDuration: motion.press,
            transitionTimingFunction: "ease-out",
          },
          corner,
        ]}
      >
        <Icon name="plus" color={c.onCoral} />
      </Animated.View>
    </Pressable>
  );
}
