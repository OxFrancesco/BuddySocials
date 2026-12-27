import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PAD, TOUCH, useColors } from "@/theme";
import { Icon } from "./icon";
import { Display } from "./text";

/** The top bar: the page's name, or the way back, and what this page can do. `sheet` leaves out the status bar's space. */
export function Bar({
  title, back, onBack, backTestID, sheet = false, titleTestID, children,
}: {
  title?: string;
  back?: "back" | "cross";
  onBack?: () => void;
  backTestID?: string;
  sheet?: boolean;
  titleTestID?: string;
  children?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const c = useColors();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minHeight: 56 + (sheet ? 0 : insets.top), paddingTop: sheet ? 0 : insets.top, paddingLeft: PAD, paddingRight: 8, backgroundColor: sheet ? c.popover : c.bg }}>
      {back ? (
        <Pressable
          testID={backTestID}
          accessibilityRole="button"
          accessibilityLabel={back === "cross" ? "Close" : "Back"}
          onPress={onBack}
          style={({ pressed }) => ({ width: TOUCH, height: TOUCH, marginLeft: -12, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
        >
          <Icon name={back} />
        </Pressable>
      ) : null}
      <View style={{ flex: 1 }}>
        {title ? (
          <Display testID={titleTestID} size={19} numberOfLines={2} maxFontSizeMultiplier={1.4}>
            {title}
          </Display>
        ) : null}
      </View>
      {children}
    </View>
  );
}
