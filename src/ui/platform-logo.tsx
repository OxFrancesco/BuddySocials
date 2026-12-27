import Svg, { Path } from "react-native-svg";
import { PLATFORM_LABEL, PLATFORM_LOGO, type Platform } from "@shared/platforms";
import { useColors } from "@/theme";

/** A network's own mark. It keeps its shape; only the ink follows the theme. */
export function PlatformLogo({ platform, size = 16, tint }: { platform: Platform; size?: number; tint?: string }) {
  const c = useColors();
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessibilityLabel={PLATFORM_LABEL[platform]}>
      <Path d={PLATFORM_LOGO[platform]} fill={tint ?? c.fg} />
    </Svg>
  );
}
