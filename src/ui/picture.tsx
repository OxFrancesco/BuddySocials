import { useEffect, useState } from "react";
import { Image, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Circle, G, Path, Rect } from "react-native-svg";
import { facePicture, postPicture, postPicturePaths } from "@shared/pictures";
import { useColors } from "@/theme";

/** A person without a photo gets a picture made from their name. */
export function Face({ name, size = 36 }: { name: string; size?: number }) {
  const face = facePicture(name);
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: "hidden" }}>
      <Svg width={size} height={size} viewBox="0 0 36 36">
        <Rect width={36} height={36} fill={face.back} />
        <G rotation={face.turn} origin="18, 18">
          <Path d="M0 36A18 18 0 0 1 36 36z" fill={face.body} />
          <Circle cx={18} cy={face.headY} r={6} fill="#FFFFFF" fillOpacity={0.85} />
        </G>
      </Svg>
    </View>
  );
}

/**
 * A post's picture: the platform's thumbnail, or three arches made from its id when it has none or the link expired.
 * It fills its box; give the box a size, or let it stretch.
 */
export function PostPicture({ seed, url, style, imageWidth }: { seed: string; url: string | null; style?: StyleProp<ViewStyle>; imageWidth?: number }) {
  const c = useColors();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  return (
    <View style={[{ overflow: "hidden", backgroundColor: c.accent }, style]}>
      {url && !failed ? (
        // With a fixed width the picture stays put while its box widens around it.
        <Image
          source={{ uri: url }}
          onError={() => setFailed(true)}
          resizeMode="cover"
          style={imageWidth ? { position: "absolute", top: 0, bottom: 0, left: "50%", width: imageWidth, marginLeft: -imageWidth / 2 } : { width: "100%", height: "100%" }}
        />
      ) : (
        <Svg width="100%" height="100%" viewBox="0 0 90 120" preserveAspectRatio="xMidYMax slice" style={{ backgroundColor: postPicture(seed).back }}>
          {postPicturePaths(seed).map((path) => (
            <Path key={path.d} d={path.d} fill={path.fill} fillOpacity={path.opacity ?? 1} />
          ))}
        </Svg>
      )}
    </View>
  );
}

/** The rounded top every picture of a post has. */
export const arch = (width: number) => ({ width, borderTopLeftRadius: width / 2, borderTopRightRadius: width / 2 });
