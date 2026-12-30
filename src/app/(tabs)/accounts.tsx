import { useQuery } from "convex/react";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { ScrollView, View, useWindowDimensions } from "react-native";
import { api } from "../../../convex/_generated/api";
import { compact } from "@shared/format";
import { PLATFORMS, PLATFORM_LABEL } from "@shared/platforms";
import { statusOf, type Account } from "@/lib/account";
import { noticeFor, setNotice, useConnect, useNotice } from "@/lib/connect";
import { useGround, useNow } from "@/lib/hooks";
import { Bar } from "@/ui/bar";
import { AddButton, Button } from "@/ui/button";
import { EmptyPage } from "@/ui/empty";
import { PlatformLogo } from "@/ui/platform-logo";
import { Row } from "@/ui/row";
import { Body, Num, Small, Word } from "@/ui/text";
import { BOXED_TEXT, PAD, corner, useColors } from "@/theme";

/** One line under the name: what is going on, or how many people follow. The rest is a tap away. */
function noteOf(account: Account, now: number) {
  const status = statusOf(account, now);
  if (status) return <Word tone={status.tone} numberOfLines={1}>{status.text}</Word>;
  if (account.followers) {
    return (
      <Small numberOfLines={1}>
        <Num tone="meta">{compact(account.followers)}</Num> {account.followers === 1 ? "follower" : "followers"}
      </Small>
    );
  }
  return account.kind === "page" ? `${PLATFORM_LABEL[account.platform]} Page` : undefined;
}

export default function Accounts() {
  const c = useColors();
  const ground = useGround();
  const now = useNow();
  // With large text a name and a button no longer fit beside each other.
  const stacked = useWindowDimensions().fontScale > BOXED_TEXT;
  const params = useLocalSearchParams<{ connected?: string; handle?: string; existing?: string; error?: string }>();
  const accounts = useQuery(api.accounts.list, {});
  const available = useQuery(api.connectStore.availability, {});
  const pagesAvailable = useQuery(api.connectStore.pagesAvailable, {}) === true;
  // Only an account's sheet shows these. Asked for here, so its rows don't move just after it opens.
  useQuery(api.connectStore.dmaAvailable, {});
  useQuery(api.connectStore.tiktokBusinessAvailable, {});
  const { connect, busy } = useConnect();
  const notice = useNotice();

  // The OAuth callback can also land here as a deep link when the sign-in browser hands back to a cold app.
  useEffect(() => {
    const next = noticeFor(params, "reconnect");
    if (next) setNotice(next);
  }, [params.connected, params.error]);

  const canAdd = PLATFORMS.some((platform) => available?.[platform] === true);
  const rows = PLATFORMS.flatMap((platform) => accounts?.filter((account) => account.platform === platform) ?? []);

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Accounts">
        <Button testID="open-settings" variant="ghost" icon="settings" iconOnly label="Settings" onPress={() => router.push("/settings")} />
      </Bar>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: 96 + ground, flexGrow: 1 }}>
        {notice ? (
          <View accessibilityLiveRegion="polite" style={[{ padding: 12, marginBottom: 8, backgroundColor: c.muted }, corner]}>
            <Body tone={notice.error ? "danger" : "fg"}>{notice.text}</Body>
          </View>
        ) : null}

        {accounts !== undefined && rows.length === 0 ? (
          <View style={{ height: 380 }}>
            <EmptyPage>{canAdd ? <Button testID="connect-first" label="Connect an account" onPress={() => router.push("/add-account")} /> : null}</EmptyPage>
          </View>
        ) : null}

        {rows.map((account, index) => {
          const { platform } = account;
          const demo = account.source === "demo";
          const signIn = account.status === "reconnect" && !demo && (account.kind === "page" ? pagesAvailable : available?.[platform] === true);
          return (
            <View key={account._id} style={[{ borderTopWidth: index === 0 ? 0 : 1, borderTopColor: c.border }, signIn && !stacked ? { flexDirection: "row", alignItems: "center", gap: 8 } : null]}>
              <View style={signIn && !stacked ? { flex: 1 } : null}>
                <Row
                  first
                  testID={`account-${platform}`}
                  leading={<PlatformLogo platform={platform} size={22} />}
                  label={demo ? "Demo data" : account.handle}
                  note={noteOf(account, now)}
                  opens={!signIn}
                  onPress={() => {
                    setNotice(null);
                    router.push({ pathname: "/account/[id]", params: { id: account._id } });
                  }}
                />
              </View>
              {signIn ? (
                <Button
                  style={stacked ? { alignSelf: "flex-start", marginLeft: 36, marginBottom: 12 } : null}
                  testID={`reconnect-${platform}`}
                  label={busy === platform ? "Opening" : "Sign in again"}
                  disabled={busy !== null}
                  onPress={() => void connect(platform, "reconnect", { pages: account.kind === "page" })}
                />
              ) : null}
            </View>
          );
        })}
      </ScrollView>
      {canAdd && rows.length > 0 ? <AddButton testID="add-account" label="Add account" onPress={() => router.push("/add-account")} /> : null}
    </View>
  );
}
