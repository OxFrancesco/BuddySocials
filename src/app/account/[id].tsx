import { useMutation, useQuery } from "convex/react";
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../../convex/_generated/api";
import { compact, relativeTime } from "@shared/format";
import { PLATFORM_LABEL } from "@shared/platforms";
import { limitOf, statusOf } from "@/lib/account";
import { setNotice, useConnect } from "@/lib/connect";
import { useNow } from "@/lib/hooks";
import { syncErrorText } from "@/lib/sync";
import { ask } from "@/ui/dialog";
import { PlatformLogo } from "@/ui/platform-logo";
import { Row } from "@/ui/row";
import { Num, Small, Strong, Word } from "@/ui/text";
import { PAD, useColors } from "@/theme";

/** One account: how it is doing, and everything that can be done with it. */
export default function AccountSheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const now = useNow();
  const accounts = useQuery(api.accounts.list, {});
  const available = useQuery(api.connectStore.availability, {});
  const pagesAvailable = useQuery(api.connectStore.pagesAvailable, {}) === true;
  const dmaAvailable = useQuery(api.connectStore.dmaAvailable, {}) === true;
  const businessAvailable = useQuery(api.connectStore.tiktokBusinessAvailable, {}) === true;
  const syncNow = useMutation(api.accounts.syncNow);
  const disconnect = useMutation(api.connectStore.disconnect);
  const removeDemo = useMutation(api.accounts.removeDemo);
  const { connect, busy } = useConnect();

  // Goes back once: an action closes the sheet, and so does the account disappearing, here or on another device.
  const left = useRef(false);
  const leave = useCallback(() => {
    if (left.current) return;
    left.current = true;
    if (router.canGoBack()) router.back();
    else router.replace("/accounts");
  }, []);
  useEffect(() => () => void (left.current = true), []);

  const account = accounts?.find((candidate) => candidate._id === id);
  const gone = accounts !== undefined && account === undefined;
  useEffect(() => {
    if (gone) leave();
  }, [gone, leave]);
  if (!account) return <View style={{ height: 240, backgroundColor: c.popover }} />;

  const { platform } = account;
  const demo = account.source === "demo";
  const status = statusOf(account, now);
  const limit = limitOf(account);
  const signedOut = account.status === "reconnect";
  // The account goes, and the sheet with it. When it doesn't, the Accounts page says so.
  const failed = () => {
    setNotice({ text: "That didn't go through. Try again.", error: true });
    leave();
  };
  const signIn = (options: Parameters<typeof connect>[2]) => void connect(platform, "reconnect", options).then((finished) => (finished ? leave() : undefined));

  return (
    <View testID="account-sheet" style={{ backgroundColor: c.popover, paddingTop: 24, paddingHorizontal: PAD, paddingBottom: insets.bottom + 12 }}>
      <View style={{ flexDirection: "row", gap: 14, paddingBottom: 14 }}>
        <PlatformLogo platform={platform} size={22} />
        <View style={{ flex: 1, gap: 1 }}>
          <Strong size={17} accessibilityRole="header">{demo ? "Demo data" : account.handle}</Strong>
          {account.kind === "page" ? <Small>{PLATFORM_LABEL[platform]} Page</Small> : null}
          {account.followers ? (
            <Small>
              <Num tone="meta">{compact(account.followers)}</Num> {account.followers === 1 ? "follower" : "followers"}
            </Small>
          ) : null}
          {status ? <Word tone={status.tone}>{status.text}</Word> : null}
          {limit ? <Word tone="warn">{limit}</Word> : null}
        </View>
      </View>
      {demo ? (
        <Row testID="remove-demo" icon="cross" danger label="Remove demo data" onPress={() => void removeDemo({}).catch(failed)} />
      ) : (
        <>
          {signedOut && (account.kind === "page" ? pagesAvailable : available?.[platform]) ? (
            <Row testID="account-sign-in" icon="open" label={busy ? "Opening" : "Sign in again"} disabled={busy !== null} onPress={() => signIn({ pages: account.kind === "page" })} />
          ) : null}
          {account.publishOnly && dmaAvailable && !signedOut ? (
            <Row testID="connect-linkedin-posts" icon="posts" label={busy ? "Opening" : "Sync posts"} disabled={busy !== null} onPress={() => signIn({ dma: true, accountId: account._id })} />
          ) : null}
          {platform === "tiktok" && businessAvailable && !account.tiktokBusinessConnected && !signedOut ? (
            <Row testID="connect-tiktok-business" icon="comment" label={busy ? "Opening" : "Add comments and insights"} disabled={busy !== null} onPress={() => signIn({ business: true, accountId: account._id })} />
          ) : null}
          <Row
            testID="account-sync"
            icon="sync"
            label="Sync now"
            note={account.lastSyncedAt ? <Small>updated <Num tone="meta">{relativeTime(account.lastSyncedAt, now)}</Num></Small> : undefined}
            disabled={busy !== null}
            onPress={() => {
              setNotice(null);
              void syncNow({ accountId: account._id }).catch((cause) => setNotice({ text: syncErrorText(cause), error: true }));
              leave();
            }}
          />
          <Row
            testID="account-remove"
            icon="cross"
            danger
            label="Remove account"
            disabled={busy !== null}
            onPress={() =>
              ask(`Remove ${account.handle}?`, undefined, [
                { text: "Keep", style: "cancel" },
                {
                  text: "Remove",
                  style: "destructive",
                  onPress: () =>
                    void disconnect({ accountId: account._id }).catch(failed),
                },
              ])
            }
          />
        </>
      )}
    </View>
  );
}
