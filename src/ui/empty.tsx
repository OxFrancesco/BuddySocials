import type { ReactNode } from "react";
import { View } from "react-native";
import { ArchEyes, type Mood } from "./eyes";
import { Body } from "./text";

/** An empty page is the eyes standing on the ground, waiting for the rest of the line, with one tap to go on. */
export function EmptyPage({ text, children, mood }: { text?: string; children?: ReactNode; mood?: Mood }) {
  return (
    <View style={{ flex: 1, minHeight: 320, alignItems: "center", justifyContent: "flex-end", gap: 14 }}>
      {text ? (
        <Body size={17} accessibilityLiveRegion="polite" style={{ textAlign: "center", paddingHorizontal: 24 }}>
          {text}
        </Body>
      ) : null}
      {children ? <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, paddingHorizontal: 16 }}>{children}</View> : null}
      <View style={{ marginTop: 20 }}>
        <ArchEyes width={148} height={232} mood={mood} />
      </View>
    </View>
  );
}

/** The same eyes, small, beside what they are busy with. */
export function Busy({ text, testID }: { text: string; testID?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
      <ArchEyes width={64} height={68} mood="look" />
      <Body testID={testID} size={17} accessibilityLiveRegion="polite" style={{ flex: 1 }}>
        {text}
      </Body>
    </View>
  );
}
