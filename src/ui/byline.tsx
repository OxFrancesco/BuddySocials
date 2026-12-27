import { useQuery } from "convex/react";
import { useMemo } from "react";
import { View } from "react-native";
import { api } from "../../convex/_generated/api";
import type { Platform } from "@shared/platforms";
import { compact } from "@shared/format";
import { BOXED_TEXT, useColors } from "@/theme";
import { Icon, type IconName } from "./icon";
import { PlatformLogo } from "./platform-logo";
import { Num, Small, Strong } from "./text";

/** Handles keyed by account, only for platforms with more than one account. With one, the logo already says whose it is. */
export function useAccountHandles(): ReadonlyMap<string, string> {
  const accounts = useQuery(api.accounts.list, {});
  return useMemo(() => {
    const perPlatform = new Map<string, number>();
    for (const account of accounts ?? []) perPlatform.set(account.platform, (perPlatform.get(account.platform) ?? 0) + 1);
    return new Map(
      (accounts ?? []).filter((account) => (perPlatform.get(account.platform) ?? 0) > 1).map((account) => [account._id as string, account.handle]),
    );
  }, [accounts]);
}

/** Platform logo, then the account when it's ambiguous, then how long ago. */
export function Byline({ platform, accountId, name, age, updated }: { platform: Platform; accountId?: string; /** Who wrote it, before the logo. */ name?: string; age?: string; updated?: string }) {
  const c = useColors();
  const handles = useAccountHandles();
  const handle = accountId ? handles.get(accountId) : undefined;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 8 }}>
      {name ? (
        <Strong size={13} numberOfLines={1} maxFontSizeMultiplier={BOXED_TEXT} style={{ flexShrink: 1 }}>
          {name}
        </Strong>
      ) : null}
      <PlatformLogo platform={platform} size={14} tint={c.soft} />
      {handle ? (
        <Small numberOfLines={1} style={{ flexShrink: 1 }}>
          {handle}
        </Small>
      ) : null}
      {age ? <Num tone="meta">{age}</Num> : null}
      {updated ? (
        <Small>
          updated <Num tone="meta">{updated}</Num>
        </Small>
      ) : null}
    </View>
  );
}

type Counts = { views: number | null; likes: number | null; comments: number | null; shares: number | null };
const COUNTS: { name: keyof Counts; icon?: IconName }[] = [{ name: "views" }, { name: "likes", icon: "heart" }, { name: "comments", icon: "comment" }, { name: "shares", icon: "share" }];

/** A post's numbers on one line. What doesn't fit moves to the next line and never runs out of the column. */
export function PostCounts({ post }: { post: Counts }) {
  const c = useColors();
  const shown = COUNTS.flatMap(({ name, icon }) => {
    const value = post[name];
    return typeof value === "number" && value > 0 ? [{ name, icon, value }] : [];
  });
  if (shown.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 8, rowGap: 2 }}>
      {shown.map(({ name, icon, value }) => (
        <View key={name} accessible accessibilityLabel={`${compact(value)} ${name}`} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
          {icon ? <Icon name={icon} size={13} color={c.meta} /> : null}
          <Num>{compact(value)}</Num>
          {icon ? null : <Small>{name}</Small>}
        </View>
      ))}
    </View>
  );
}
