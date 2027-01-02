import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Button } from "./button";

/** Copies, and says so for a moment in the button itself. */
export function CopyButton({ label, text, testID }: { label: string; text: string; testID: string }) {
  const [copied, setCopied] = useState(false);
  // Keeps its size under the shorter word, so nothing around it moves.
  const [size, setSize] = useState({ width: 0, height: 0 });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <View onLayout={(event) => (copied ? undefined : setSize(event.nativeEvent.layout))} style={{ maxWidth: "100%", ...(copied ? { minWidth: size.width, minHeight: size.height } : {}) }}>
      <Button
        testID={testID}
        icon="copy"
        label={copied ? "Copied" : label}
        onPress={() => {
          void Clipboard.setStringAsync(text).then(() => {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setCopied(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 1800);
          });
        }}
      />
    </View>
  );
}
