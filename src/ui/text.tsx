import { Text, type TextProps } from "react-native";
import { font, numeric, useColors, type Colors } from "@/theme";

export type Tone = "fg" | "soft" | "meta" | "danger" | "good" | "warn" | "working" | "info";
type Props = TextProps & { tone?: Tone; size?: number };

const paint = (c: Colors, tone: Tone) => c[tone];

/** Large headings. Tight, in sentence case. */
export function Display({ size = 24, tone = "fg", style, ...props }: Props) {
  const c = useColors();
  return (
    <Text
      accessibilityRole="header"
      {...props}
      style={[{ fontFamily: size >= 20 ? font.display : font.bold, fontSize: size, lineHeight: Math.round(size * 1.14), letterSpacing: -0.03 * size, color: paint(c, tone) }, style]}
    />
  );
}

/** Everything people read. */
export function Body({ tone = "fg", size = 15, style, ...props }: Props) {
  const c = useColors();
  return <Text {...props} style={[{ fontFamily: font.regular, fontSize: size, lineHeight: Math.round(size * 1.42), color: paint(c, tone) }, style]} />;
}

/** Names, titles of rows and other words that lead. */
export function Strong({ tone = "fg", size = 15, style, ...props }: Props) {
  const c = useColors();
  return <Text {...props} style={[{ fontFamily: font.bold, fontSize: size, lineHeight: Math.round(size * 1.3), letterSpacing: -0.012 * size, color: paint(c, tone) }, style]} />;
}

/** The quiet line under something: who, where, when. */
export function Small({ tone = "meta", size = 13, style, ...props }: Props) {
  const c = useColors();
  return <Text {...props} style={[{ fontFamily: font.regular, fontSize: size, lineHeight: Math.round(size * 1.4), color: paint(c, tone) }, style]} />;
}

/** A state in a word: Published, Behind by 63, Syncing. The colour never stands alone. */
export function Word({ tone = "soft", style, ...props }: Props) {
  const c = useColors();
  return <Text {...props} style={[{ fontFamily: font.medium, fontSize: 13, lineHeight: 18, color: paint(c, tone) }, style]} />;
}

/** Numbers and times. */
export function Num({ size = 13, tone = "fg", style, ...props }: Props) {
  const c = useColors();
  return (
    <Text
      {...props}
      style={[{ fontFamily: font.mono, fontSize: size, lineHeight: Math.round(size * (size >= 20 ? 1.15 : 1.4)), letterSpacing: size >= 20 ? -0.04 * size : 0, color: paint(c, tone) }, numeric, style]}
    />
  );
}
