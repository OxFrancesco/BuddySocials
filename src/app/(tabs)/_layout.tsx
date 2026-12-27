import { useQuery } from "convex/react";
import * as Haptics from "expo-haptics";
import { Tabs, type BottomTabBarProps } from "expo-router/tabs";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../../convex/_generated/api";
import { useWide } from "@/lib/hooks";
import { Icon, type IconName } from "@/ui/icon";
import { Num } from "@/ui/text";
import { RAIL, corner, useColors } from "@/theme";

const TABS: Record<string, { label: string; icon: IconName }> = {
  index: { label: "Home", icon: "home" },
  posts: { label: "Posts", icon: "posts" },
  inbox: { label: "Inbox", icon: "inbox" },
  goals: { label: "Goals", icon: "goals" },
  accounts: { label: "Accounts", icon: "accounts" },
};

/** Along the bottom when the Fold is closed, down the side when it is open. The page's name is in its top bar, so here the icons stand alone. */
function TabBar({ state, navigateToTab }: BottomTabBarProps) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const wide = useWide();
  const open = useQuery(api.comments.openSummary, {});
  return (
    <View
      accessibilityRole="tablist"
      style={[
        { backgroundColor: c.bg, borderColor: c.border },
        wide
          ? { width: RAIL + insets.left, paddingLeft: insets.left, paddingTop: insets.top, paddingBottom: insets.bottom, justifyContent: "center", gap: 4, borderRightWidth: 1 }
          : { flexDirection: "row", paddingHorizontal: 8, paddingTop: 4, paddingBottom: Math.max(6, insets.bottom), borderTopWidth: 1 },
      ]}
    >
      {state.routes.map((route, index) => {
        const tab = TABS[route.name];
        if (!tab) return null;
        const active = state.index === index;
        const count = route.name === "inbox" && open && open.count > 0 ? (open.count >= 100 ? "99+" : String(open.count)) : null;
        return (
          <Pressable
            key={route.key}
            testID={`tab-${route.name}`}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={count ? `${tab.label}, ${count} waiting` : tab.label}
            onPress={() => {
              if (active) return;
              void Haptics.selectionAsync();
              navigateToTab(route.key);
            }}
            style={({ pressed }) => [{ minHeight: 48, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.6 : 1 }, wide ? null : { flex: 1 }]}
          >
            <View
              style={[
                {
                  minWidth: 50,
                  height: wide ? 48 : 40,
                  paddingHorizontal: count && !wide ? 8 : 0,
                  flexDirection: wide ? "column" : "row",
                  alignItems: "center",
                  justifyContent: "center",
                  columnGap: 5,
                  backgroundColor: active ? c.accent : "transparent",
                },
                corner,
              ]}
            >
              <Icon name={tab.icon} color={active ? c.fg : c.soft} />
              {count ? (
                <Num size={wide ? 11 : 13} tone={active ? "fg" : "soft"} maxFontSizeMultiplier={1.2} style={wide ? { lineHeight: 13 } : null}>
                  {count}
                </Num>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

export default function TabsLayout() {
  const c = useColors();
  const wide = useWide();
  return (
    <Tabs
      tabBar={(props) => <TabBar {...props} />}
      screenOptions={{ headerShown: false, animation: "none", tabBarPosition: wide ? "left" : "bottom", sceneStyle: { backgroundColor: c.bg } }}
    >
      <Tabs.Screen name="index" />
      <Tabs.Screen name="posts" />
      <Tabs.Screen name="inbox" />
      <Tabs.Screen name="goals" />
      <Tabs.Screen name="accounts" />
    </Tabs>
  );
}
