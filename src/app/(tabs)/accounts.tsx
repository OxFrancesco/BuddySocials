import { useClerk, useUser } from "@clerk/expo";
import { useMutation, useQuery } from "convex/react";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Platform as RNPlatform, ScrollView, View } from "react-native";
import { requestPinWidget } from "react-native-android-widget";
import { clearHomeWidgets } from "@/home-widgets/sync";
import { HOME_WIDGETS } from "@/home-widgets/task-handler";
import { api } from "../../../convex/_generated/api";
import { compact, relativeTime } from "@shared/format";
import { PLATFORMS, PLATFORM_LABEL } from "@shared/platforms";
import { noticeFor, setNotice, useConnect, useNotice } from "@/lib/connect";
import { useGround, useNow } from "@/lib/hooks";
import { isAccountSyncing, syncErrorText } from "@/lib/sync";
import { Bar } from "@/ui/bar";
import { AddButton, Button } from "@/ui/button";
import { ask } from "@/ui/dialog";
import { EmptyPage } from "@/ui/empty";
import { PlatformLogo } from "@/ui/platform-logo";
import { Body, Num, Small, Strong, Word, type Tone } from "@/ui/text";
import { PAD, corner, useColors } from "@/theme";

type Account = NonNullable<ReturnType<typeof useQuery<typeof api.accounts.list>>>[number];

/** The words for a home screen widget where its name in app.config isn't one. */
const PIN_LABEL: Partial<Record<(typeof HOME_WIDGETS)[number], string>> = { LatestPost: "Latest post", Mix: "Platform mix" };

function statusOf(account: Account, now: number): { text: string; tone: Tone } | null {
  if (isAccountSyncing(account, now)) return { text: "Syncing", tone: "working" };
  if (account.status === "reconnect") return { text: "Signed out", tone: "danger" };
  if (account.status === "error") return { text: account.lastError ?? "Sync failed", tone: "danger" };
  if (account.publishOnly) return { text: "Publishing only", tone: "soft" };
  if (account.limited?.length) return { text: `No access to ${account.limited.join(", ")}`, tone: "warn" };
  return null;
}

export default function Accounts() {
  const c = useColors();
  const ground = useGround();
  const now = useNow();
  const params = useLocalSearchParams<{ connected?: string; handle?: string; existing?: string; error?: string }>();
  const accounts = useQuery(api.accounts.list, {});
  const available = useQuery(api.connectStore.availability, {});
  const pagesAvailable = useQuery(api.connectStore.pagesAvailable, {}) === true;
  const dmaAvailable = useQuery(api.connectStore.dmaAvailable, {}) === true;
  const businessAvailable = useQuery(api.connectStore.tiktokBusinessAvailable, {}) === true;
  const syncNow = useMutation(api.accounts.syncNow);
  const disconnect = useMutation(api.connectStore.disconnect);
  const loadDemo = useMutation(api.accounts.loadDemo);
  const removeDemo = useMutation(api.accounts.removeDemo);
  const deleteMyAccount = useMutation(api.compliance.deleteMyAccount);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { signOut } = useClerk();
  const { user } = useUser();
  const { connect, busy } = useConnect();
  const notice = useNotice();

  // The OAuth callback can also land here as a deep link when the sign-in browser hands back to a cold app.
  useEffect(() => {
    const next = noticeFor(params, "reconnect");
    if (next) setNotice(next);
  }, [params.connected, params.error]);

  const hasDemo = accounts?.some((account) => account.source === "demo") ?? false;
  const missing = PLATFORMS.filter((platform) => !accounts?.some((account) => account.platform === platform));
  const canAdd = PLATFORMS.some((platform) => available?.[platform] === true);
  const rows = PLATFORMS.flatMap((platform) => accounts?.filter((account) => account.platform === platform) ?? []);

  const confirmRemove = (account: Account) =>
    ask(`Remove ${account.handle}?`, undefined, [
      { text: "Keep", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => void disconnect({ accountId: account._id }) },
    ]);
  const sync = (account: Account) => {
    setNotice(null);
    void syncNow({ accountId: account._id }).catch((cause) => setNotice({ text: syncErrorText(cause), error: true }));
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Accounts" />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: 96 + ground, gap: 4, flexGrow: 1 }}>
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
          const status = statusOf(account, now);
          const demo = account.source === "demo";
          const more = [
            account.status === "reconnect" && (account.kind === "page" ? pagesAvailable : available?.[platform]) ? (
              <Button
                key="reconnect"
                testID={`reconnect-${platform}`}
                label={busy === platform ? "Opening" : "Sign in again"}
                disabled={busy !== null}
                onPress={() => void connect(platform, "reconnect", { pages: account.kind === "page" })}
              />
            ) : null,
            account.publishOnly && dmaAvailable && account.status !== "reconnect" ? (
              <Button
                key="dma"
                testID="connect-linkedin-posts"
                label={busy === "linkedin" ? "Opening" : "Sync posts"}
                disabled={busy !== null}
                onPress={() => void connect("linkedin", "reconnect", { dma: true, accountId: account._id })}
              />
            ) : null,
            platform === "tiktok" && !demo && businessAvailable && !account.tiktokBusinessConnected && account.status !== "reconnect" ? (
              <Button
                key="business"
                testID="connect-tiktok-business"
                label={busy === "tiktok" ? "Opening" : "Add comments and insights"}
                disabled={busy !== null}
                onPress={() => void connect("tiktok", "reconnect", { business: true, accountId: account._id })}
              />
            ) : null,
          ].filter(Boolean);
          return (
            <View key={account._id} testID={`account-${platform}`} style={{ paddingVertical: 12, gap: 8, borderTopWidth: index === 0 ? 0 : 1, borderTopColor: c.border }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
                <PlatformLogo platform={platform} size={22} />
                <View style={{ flex: 1 }}>
                  <Strong numberOfLines={1}>{demo ? "Demo data" : account.handle}</Strong>
                  {account.kind === "page" ? <Small>{PLATFORM_LABEL[platform]} Page</Small> : null}
                  {status ? <Word tone={status.tone}>{status.text}</Word> : null}
                  {account.followers || account.lastSyncedAt ? (
                    <Small>
                      {account.followers ? (
                        <>
                          <Num tone="meta">{compact(account.followers)}</Num> {account.followers === 1 ? "follower" : "followers"}
                        </>
                      ) : null}
                      {account.followers && account.lastSyncedAt ? " · " : null}
                      {account.lastSyncedAt ? (
                        <>
                          updated <Num tone="meta">{relativeTime(account.lastSyncedAt, now)}</Num>
                        </>
                      ) : null}
                    </Small>
                  ) : null}
                </View>
                {demo ? null : (
                  <View style={{ flexDirection: "row", marginRight: -10 }}>
                    <Button testID={`sync-${platform}`} variant="ghost" icon="sync" iconOnly label={`Sync ${account.handle}`} onPress={() => sync(account)} />
                    <Button testID={`remove-${platform}`} variant="ghost" icon="cross" iconOnly label={`Remove ${account.handle}`} onPress={() => confirmRemove(account)} />
                  </View>
                )}
              </View>
              {demo || more.length === 0 ? null : <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingLeft: 36 }}>{more}</View>}
            </View>
          );
        })}

        {RNPlatform.OS === "android" ? (
          <View style={{ paddingTop: 28, gap: 10 }}>
            <Strong accessibilityRole="header">Add to your home screen</Strong>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {HOME_WIDGETS.map((name) => {
                const label = PIN_LABEL[name] ?? name;
                return (
                  <Button
                    key={name}
                    testID={`pin-${name}`}
                    label={label}
                    accessibilityLabel={`Add ${label} widget to the home screen`}
                    onPress={() =>
                      void requestPinWidget({ widgetName: name }).then((shown) => {
                        if (!shown) setNotice({ text: "This launcher can't add widgets from apps. Long-press the home screen instead.", error: true });
                      })
                    }
                  />
                );
              })}
            </View>
          </View>
        ) : null}

        <View style={{ paddingTop: 28, gap: 12, alignItems: "flex-start" }}>
          {hasDemo ? (
            <Button testID="remove-demo" label="Remove demo data" onPress={() => void removeDemo({})} />
          ) : missing.length > 0 ? (
            <Button testID="load-demo-accounts" label="Fill empty platforms with demo data" onPress={() => void loadDemo({})} />
          ) : null}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, alignSelf: "stretch" }}>
            <Body tone="soft" numberOfLines={1} style={{ flex: 1 }}>
              {user?.primaryEmailAddress?.emailAddress ?? ""}
            </Body>
            <Button testID="sign-out" variant="ghost" label="Sign out" onPress={() => void clearHomeWidgets().then(() => signOut())} />
          </View>
          {confirmDelete ? (
            <View testID="delete-account-confirm" style={{ gap: 12, alignSelf: "stretch" }}>
              <Body>
                This deletes every connected account with its sign-in tokens and synced posts, stats and comments, plus your drafts, uploads, goals and
                layout. It can't be undone.
              </Body>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  testID="delete-account-yes"
                  variant="danger"
                  label="Delete everything"
                  onPress={() => {
                    setConfirmDelete(false);
                    void deleteMyAccount({}).then(
                      () => setNotice({ text: "Deleting your data. Accounts, drafts and uploads disappear as it runs.", error: false }),
                      () => setNotice({ text: "That didn't go through. Try again.", error: true }),
                    );
                  }}
                />
                <Button testID="delete-account-no" label="Keep it" onPress={() => setConfirmDelete(false)} />
              </View>
            </View>
          ) : (
            <Button testID="delete-account" variant="ghost" label="Delete my account" style={{ marginLeft: -10 }} onPress={() => setConfirmDelete(true)} />
          )}
        </View>
      </ScrollView>
      {canAdd && rows.length > 0 ? <AddButton testID="add-account" label="Add account" onPress={() => router.push("/add-account")} /> : null}
    </View>
  );
}
