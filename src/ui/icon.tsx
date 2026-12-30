import Svg, { Path } from "react-native-svg";
import { useColors } from "@/theme";

/** The app's own icons, on a 24 grid with a 1.75 stroke and round ends. Arches and circles, like the line of people. */
const ICONS = {
  home: "M4.5 20v-8.5a7.5 7.5 0 0 1 15 0V20zM9.5 20v-4.5a2.5 2.5 0 0 1 5 0V20",
  posts: "M3.5 20v-4.2a2.2 2.2 0 0 1 4.4 0V20zM9.8 20v-8.6a2.2 2.2 0 0 1 4.4 0V20zM16.1 20V6.7a2.2 2.2 0 0 1 4.4 0V20z",
  inbox: "M20.5 11.6a8 8 0 0 1-11.7 7.1L4 20l1.3-4.4a8 8 0 1 1 15.2-4zM10.2 10.6v2M14.8 10.6v2",
  goals: "M6.5 21V4M6.5 4.8h9.2a1 1 0 0 1 .8 1.6L14.6 9l1.9 2.6a1 1 0 0 1-.8 1.6H6.5",
  accounts: "M12 11.5a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5zM4.5 20.5a7.5 7.5 0 0 1 15 0z",
  settings: "M4 8h8.5M17.5 8H20M15 10.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5zM4 16h2.500M11.500 16H20M9 18.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z",
  plus: "M12 5v14M5 12h14",
  cross: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  back: "M14.5 5.5 8 12l6.5 6.5",
  next: "M9.5 5.5 16 12l-6.500 6.500",
  clock: "M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17zM12 7.500V12l3 2",
  send: "M12 19.500v-15M5.500 11 12 4.500l6.500 6.500",
  image: "M4 20v-8.500a8 8 0 0 1 16 0V20zM4.500 16.500l3.600-3 4 3.500 3-2.400 4.600 3.600",
  camera: "M3.500 18.500V10a2 2 0 0 1 2-2H8a4 4 0 0 1 8 0h2.500a2 2 0 0 1 2 2v8.500zM12 16a2.700 2.700 0 1 0 0-5.400 2.700 2.700 0 0 0 0 5.400z",
  pencil: "M5 19l.9-4L15.700 5.200a2.200 2.200 0 0 1 3.100 3.100L9 18.100zM13.800 7.100l3.100 3.100",
  size: "M13.500 4.500h6v6M10.500 19.500h-6v-6M19 5l-5.500 5.500M5 19l5.500-5.500",
  open: "M9 5.500H7a2.500 2.500 0 0 0-2.500 2.500v9A2.500 2.500 0 0 0 7 19.500h9a2.500 2.500 0 0 0 2.500-2.500v-2M13 4.500h6.500V11M19 5l-7.500 7.500",
  sync: "M4.500 12a7.500 7.500 0 0 1 13-5.100L19.500 9M19.500 4.500V9H15M19.500 12a7.500 7.500 0 0 1-13 5.100L4.500 15M4.500 19.500V15H9",
  turn: "M19.500 12a7.500 7.500 0 1 1-2.500-5.600L19.500 9M19.500 4.500V9H15",
  flip: "M12 4v16M8.500 8 4 17h4.500zM15.500 8 20 17h-4.500z",
  heart: "M12 20.200 4.700 13a4.900 4.900 0 0 1 6.900-6.900l.4.400.4-.4a4.900 4.900 0 0 1 6.900 6.900z",
  comment: "M20.500 11.600a8 8 0 0 1-11.700 7.100L4 20l1.300-4.400a8 8 0 1 1 15.200-4z",
  share: "M20.500 3.800 10.600 13.700M20.500 3.800l-6.200 16.700-3.700-6.800-6.800-3.700z",
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 24, color }: { name: IconName; size?: number; color?: string }) {
  const c = useColors();
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path d={ICONS[name]} stroke={color ?? c.fg} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}
