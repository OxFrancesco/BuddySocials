import { useSyncExternalStore } from "react";
import { Alert, Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeIn, ZoomIn, useReducedMotion } from "react-native-reanimated";
import { corner, motion, useColors } from "@/theme";
import { Button } from "./button";
import { Body, Display } from "./text";

export type DialogAction = { text: string; style?: "default" | "cancel" | "destructive" | "primary"; onPress?: () => void };
type Open = { title: string; message?: string; actions: readonly DialogAction[] };

const grow = ZoomIn.withInitialValues({ transform: [{ scale: 0.96 }] }).duration(motion.ui).easing(motion.easeOut);

let open: Open | null = null;
const listeners = new Set<() => void>();
function put(next: Open | null) {
  open = next;
  for (const listener of listeners) listener();
}

/**
 * Asks in the app's own dialog. Works like React Native's Alert: call it from anywhere, one at a time.
 * On iOS it is the system's alert, because a Modal at the root can't open there while a page is presented over it.
 */
export function ask(title: string, message?: string, actions: readonly DialogAction[] = [{ text: "OK" }]) {
  if (Platform.OS === "ios") {
    Alert.alert(title, message, actions.map((action) => ({ text: action.text, onPress: action.onPress, style: action.style === "primary" ? "default" : action.style })));
    return;
  }
  put({ title, message, actions });
}

/** Lives once at the root of the app, above every page and sheet. */
export function DialogHost() {
  const c = useColors();
  const reduced = useReducedMotion();
  const dialog = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
  );
  if (!dialog) return null;
  const choose = (action?: DialogAction) => {
    put(null);
    action?.onPress?.();
  };
  // Back and a tap outside mean the same as the button that backs out. A dialog without one just closes.
  const leave = () => choose(dialog.actions.find((action) => action.style === "cancel"));
  // Two answers sit side by side; three choices stand on top of each other.
  const stacked = dialog.actions.length > 2;
  return (
    <Modal transparent visible animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={leave}>
      <Animated.View entering={FadeIn.duration(motion.ui)} style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }]} />
      <Pressable accessible={false} onPress={leave} style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
        <Animated.View entering={reduced ? FadeIn.duration(motion.ui) : grow} style={{ width: "100%", maxWidth: 360 }}>
          <Pressable
            testID="dialog"
            accessible={false}
            accessibilityRole="alert"
            onPress={() => {}}
            style={[{ backgroundColor: c.popover, padding: 20, gap: 10, boxShadow: c.dark ? "0 16px 40px -12px rgba(0,0,0,0.7)" : "0 16px 48px -12px rgba(29,28,26,0.22)" }, corner]}
          >
            <Display size={20}>{dialog.title}</Display>
            {dialog.message ? <Body tone="soft">{dialog.message}</Body> : null}
            <View style={{ marginTop: 8, flexDirection: stacked ? "column" : "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
              {dialog.actions.map((action, index) => (
                <Button
                  key={action.text}
                  testID={`dialog-${index}`}
                  label={action.text}
                  variant={action.style === "destructive" ? "danger" : action.style === "primary" ? "primary" : "grey"}
                  onPress={() => choose(action)}
                />
              ))}
            </View>
          </Pressable>
        </Animated.View>
      </Pressable>
    </Modal>
  );
}
