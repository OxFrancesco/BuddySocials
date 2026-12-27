import { useColorScheme, type TextStyle } from "react-native";
import { Easing } from "react-native-reanimated";
import { PLATFORM_COLOR, PLATFORM_COLOR_ON_LIGHT, type Platform } from "@shared/platforms";

/** TTheme: Paper in light, Graphite in dark, one coral in both. Values from the design system's ttheme.tokens.css. */
export type Colors = {
  readonly dark: boolean;
  readonly bg: string;
  readonly fg: string;
  /** Quiet fill for tiles. */
  readonly muted: string;
  /** What is selected, and pictures that haven't loaded. */
  readonly accent: string;
  /** Grey buttons. */
  readonly secondary: string;
  /** Sheets, dialogs and buttons that float over a tile. */
  readonly popover: string;
  readonly border: string;
  readonly input: string;
  /** Secondary text. */
  readonly soft: string;
  /** Dates, counts and placeholders. */
  readonly meta: string;
  /** The empty part of a bar, and past columns in a chart. */
  readonly rest: string;
  /** The period before, beside this one. At least 3:1 against a tile, because it is a value and not decoration. */
  readonly past: string;
  readonly coral: string;
  readonly onCoral: string;
  readonly danger: string;
  readonly onDanger: string;
  readonly good: string;
  readonly warn: string;
  /** Something is at work. */
  readonly working: string;
  /** Something waits for the person. */
  readonly info: string;
  readonly scrim: string;
  readonly net: Readonly<Record<Platform, string>>;
};

export const paper: Colors = {
  dark: false,
  bg: "#FFFFFF", fg: "#1D1C1A", muted: "#F6F5F2", accent: "#F0EFEB", secondary: "#F3F2EF", popover: "#FFFFFF",
  border: "#E4E1DB", input: "#DFDDD7", soft: "#5F5E59", meta: "#706E68", rest: "#D9D7D2", past: "#8C8A84",
  coral: "#E8654F", onCoral: "#1D1C1A", danger: "#B4233C", onDanger: "#FFFFFF",
  good: "#15804A", warn: "#965F00", working: "#AD4E00", info: "#2B6AAD", scrim: "rgba(29,28,26,0.32)",
  net: PLATFORM_COLOR_ON_LIGHT,
};

export const graphite: Colors = {
  dark: true,
  bg: "#111214", fg: "#EEEFF1", muted: "#191A1E", accent: "#26272C", secondary: "#232429", popover: "#1A1B1E",
  border: "#27282D", input: "#313238", soft: "#9A9CA3", meta: "#85878E", rest: "#3A3B41", past: "#6C6E76",
  coral: "#E8654F", onCoral: "#0F1012", danger: "#F0607E", onDanger: "#111214",
  good: "#5FC488", warn: "#E6B062", working: "#FF9B45", info: "#79A8F2", scrim: "rgba(0,0,0,0.6)",
  net: PLATFORM_COLOR,
};

/** The colours for the phone's own light or dark setting. */
export function useColors(): Colors {
  return useColorScheme() === "dark" ? graphite : paper;
}

/** Inter for words, IBM Plex Mono for numbers and times. Display is Inter cut for large sizes. */
export const font = {
  regular: "Inter-Regular",
  medium: "Inter-Medium",
  bold: "Inter-SemiBold",
  display: "InterDisplay-SemiBold",
  mono: "IBMPlexMono-Regular",
} as const;

/** One corner everywhere. Android can't draw the squircle, so it gets the plain round one. */
export const corner = { borderRadius: 10, borderCurve: "continuous" } as const;

/** Everything a finger presses is at least this tall and wide. */
export const TOUCH = 44;
export const PAD = 16;
/** The rail that replaces the tab bar when the Fold is open. */
export const RAIL = 68;

/** Text inside a box that can't grow follows the phone's text size only this far. */
export const BOXED_TEXT = 1.3;

export const numeric: TextStyle = { fontVariant: ["tabular-nums"] };

export const motion = {
  easeOut: Easing.bezier(0.23, 1, 0.32, 1),
  easeInOut: Easing.bezier(0.77, 0, 0.175, 1),
  ui: 200,
  press: 160,
} as const;

/** Width at which the Fold counts as open: 4 grid columns, the side rail and two-pane screens. */
export const WIDE = 600;
