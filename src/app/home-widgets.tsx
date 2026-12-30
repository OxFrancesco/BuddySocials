import { router } from "expo-router";
import { Image, Pressable, ScrollView, View, type ImageSourcePropType } from "react-native";
import { requestPinWidget } from "react-native-android-widget";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { HOME_WIDGETS } from "@/home-widgets/task-handler";
import { Bar } from "@/ui/bar";
import { ask } from "@/ui/dialog";
import { Strong } from "@/ui/text";
import { PAD, useColors } from "@/theme";
import { useGridCell } from "@/widgets/grid";

type Name = (typeof HOME_WIDGETS)[number];

/** The pictures Android's own widget picker shows, with the names from app.config. */
const PICTURES: Record<Name, { label: string; source: ImageSourcePropType; ratio: number }> = {
  Views: { label: "Views", source: require("../../assets/widget-preview/views.png"), ratio: 664 / 378 },
  Mix: { label: "Platform Mix", source: require("../../assets/widget-preview/mix.png"), ratio: 664 / 378 },
  Platforms: { label: "Platforms", source: require("../../assets/widget-preview/platforms.png"), ratio: 664 / 378 },
  Goals: { label: "Goals", source: require("../../assets/widget-preview/goals.png"), ratio: 664 / 378 },
  Inbox: { label: "Inbox", source: require("../../assets/widget-preview/inbox.png"), ratio: 664 / 378 },
  LatestPost: { label: "Latest Post", source: require("../../assets/widget-preview/latest-post.png"), ratio: 664 / 378 },
  Pulse: { label: "Pulse", source: require("../../assets/widget-preview/pulse.png"), ratio: 320 / 378 },
};

/** Every widget for the phone's home screen. Tapping one asks Android to put it there. */
export default function HomeWidgets() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const grid = useGridCell();
  const height = Math.round(grid.cell / (664 / 378));

  const pin = (name: Name) =>
    void requestPinWidget({ widgetName: name }).then((shown) => {
      if (!shown) ask("Add from Home Screen", "Your home screen doesn't let apps add widgets. Long-press your home screen to add one instead.");
    });

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Home Screen Widgets" back="back" backTestID="widgets-back" onBack={() => (router.canGoBack() ? router.back() : router.replace("/settings"))} />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: 4, paddingHorizontal: PAD, paddingBottom: insets.bottom + 24, flexDirection: "row", flexWrap: "wrap", columnGap: grid.gap, rowGap: 20 }}
      >
        {(Object.keys(PICTURES) as Name[]).map((name) => {
          const { label, source, ratio } = PICTURES[name];
          return (
            <Pressable
              key={name}
              testID={`pin-${name}`}
              accessibilityRole="button"
              accessibilityLabel={`Add ${label} widget to the home screen`}
              onPress={() => pin(name)}
              style={({ pressed }) => ({ width: grid.cell, gap: 8, opacity: pressed ? 0.6 : 1 })}
            >
              <View style={{ height, aspectRatio: ratio, borderRadius: 12, borderWidth: c.dark ? 0 : 1, borderColor: c.border, overflow: "hidden" }}>
                <Image source={source} resizeMode="cover" style={{ width: "100%", height: "100%" }} />
              </View>
              <Strong numberOfLines={2}>{label}</Strong>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
