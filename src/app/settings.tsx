import { useClerk, useUser } from "@clerk/expo";
import { useMutation, useQuery } from "convex/react";
import { router } from "expo-router";
import { Platform as RNPlatform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../convex/_generated/api";
import { PLATFORMS } from "@shared/platforms";
import { clearHomeWidgets } from "@/home-widgets/sync";
import { setNotice } from "@/lib/connect";
import { syncErrorText } from "@/lib/sync";
import { Bar } from "@/ui/bar";
import { ask } from "@/ui/dialog";
import { Row } from "@/ui/row";
import { PAD, useColors } from "@/theme";

/** Everything about the app and the person's own sign-in. Opened from the Accounts page. */
export default function Settings() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const accounts = useQuery(api.accounts.list, {});
  const loadDemo = useMutation(api.accounts.loadDemo);
  const deleteMyAccount = useMutation(api.compliance.deleteMyAccount);
  const { signOut } = useClerk();
  const { user } = useUser();

  const android = RNPlatform.OS === "android";
  const canFill = accounts !== undefined && !accounts.some((account) => account.source === "demo") && PLATFORMS.some((platform) => !accounts.some((account) => account.platform === platform));

  // Its accounts show up on the Accounts page, which is also where they can be taken away again.
  const addDemo = () => {
    router.dismissTo("/accounts");
    void loadDemo({}).catch((cause) => setNotice({ text: syncErrorText(cause, "That didn't go through. Try again."), error: true }));
  };
  const confirmDelete = () =>
    ask(
      "Delete All Your Data?",
      "This deletes every connected account, its saved sign-ins, and all synced posts, stats, and comments. It also deletes your drafts, uploads, goals, and layout. You can't undo this.",
      [
        { text: "Keep", style: "cancel" },
        {
          text: "Delete Everything",
          style: "destructive",
          onPress: () => {
            router.dismissTo("/accounts");
            void deleteMyAccount({}).then(
              () => setNotice({ text: "Deleting your data. Accounts, drafts, and uploads disappear while this runs.", error: false }),
              () => setNotice({ text: "That didn't go through. Try again.", error: true }),
            );
          },
        },
      ],
    );

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Settings" back="back" backTestID="settings-back" onBack={() => (router.canGoBack() ? router.back() : router.replace("/accounts"))} />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: insets.bottom + 24 }}>
        {android ? <Row first testID="open-home-widgets" label="Home Screen Widgets" opens onPress={() => router.push("/home-widgets")} /> : null}
        {canFill ? <Row first={!android} testID="load-demo-accounts" label="Add Demo Data" onPress={addDemo} /> : null}
        <Row first={!android && !canFill} testID="sign-out" label="Sign Out" note={user?.primaryEmailAddress?.emailAddress} onPress={() => void clearHomeWidgets().then(() => signOut())} />
        <Row testID="delete-account" danger label="Delete All Data" onPress={confirmDelete} />
      </ScrollView>
    </View>
  );
}
