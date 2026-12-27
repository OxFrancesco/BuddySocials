import { StyleSheet, View } from "react-native";
import { corner, useColors } from "@/theme";

/**
 * The soft fill behind what is selected. It is its own view, added and removed with the choice: Android forgets the
 * rounded corners of a view whose background appears later.
 */
export function Fill({ on, color }: { on: boolean; color?: string }) {
  const c = useColors();
  return on ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, corner, { backgroundColor: color ?? c.accent }]} /> : null;
}
