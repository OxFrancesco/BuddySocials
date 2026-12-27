import { useQuery } from "convex/react";
import { router } from "expo-router";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../convex/_generated/api";
import { CONNECT_HINT, PLATFORMS, PLATFORM_LABEL, type Platform } from "@shared/platforms";
import { useConnect } from "@/lib/connect";
import { PlatformLogo } from "@/ui/platform-logo";
import { Small, Strong, Word } from "@/ui/text";
import { PAD, useColors } from "@/theme";

type Row = { key: string; platform: Platform; label: string; pages: boolean };

/** One row per platform the server can sign in to. Tapping opens that platform's sign-in, then closes the sheet. */
export default function AddAccount() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const available = useQuery(api.connectStore.availability, {});
  const pagesAvailable = useQuery(api.connectStore.pagesAvailable, {}) === true;
  const { connect, busy } = useConnect();
  const rows: Row[] = PLATFORMS.filter((platform) => available?.[platform] === true).map((platform) => ({
    key: platform,
    platform,
    // Facebook connects the Pages you manage, never a personal profile.
    label: platform === "facebook" ? "Facebook Page" : PLATFORM_LABEL[platform],
    pages: false,
  }));
  // Company Pages you administer, signed in through LinkedIn's separate Pages app.
  if (pagesAvailable) rows.push({ key: "linkedin-pages", platform: "linkedin", label: "LinkedIn Page", pages: true });

  return (
    <View style={{ backgroundColor: c.popover, paddingTop: 20, paddingHorizontal: PAD, paddingBottom: insets.bottom + 16 }}>
      {rows.map((row, index) => (
        <Pressable
          key={row.key}
          testID={`add-account-${row.key}`}
          accessibilityRole="button"
          accessibilityLabel={row.pages ? "Add a LinkedIn Page you administer" : `Add a ${row.label} account`}
          disabled={busy !== null}
          onPress={() => {
            void connect(row.platform, "add", { pages: row.pages }).then((finished) => {
              if (finished) router.back();
            });
          }}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 14,
            minHeight: 60,
            paddingVertical: 10,
            borderTopWidth: index === 0 ? 0 : 1,
            borderTopColor: c.border,
            opacity: pressed || (busy !== null && busy !== row.platform) ? 0.6 : 1,
          })}
        >
          <PlatformLogo platform={row.platform} size={22} />
          <View style={{ flex: 1 }}>
            <Strong size={16}>{row.label}</Strong>
            {!row.pages && CONNECT_HINT[row.platform] ? <Small>{CONNECT_HINT[row.platform]}</Small> : null}
          </View>
          {busy === row.platform ? <Word tone="working">Opening</Word> : null}
        </Pressable>
      ))}
    </View>
  );
}
