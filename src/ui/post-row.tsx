import { router } from "expo-router";
import { Pressable, View } from "react-native";
import type { PostSummary } from "../../convex/dashboard";
import { relativeTime } from "@shared/format";
import { useWide } from "@/lib/hooks";
import { useColors } from "@/theme";
import { Byline, PostCounts } from "./byline";
import { PostPicture, arch } from "./picture";
import { Body } from "./text";

export function PostRow({ post, now }: { post: PostSummary; now: number }) {
  const c = useColors();
  const wide = useWide();
  return (
    <Pressable
      testID={`post-${post._id}`}
      accessibilityRole="button"
      onPress={() => router.push({ pathname: "/post/[id]", params: { id: post._id } })}
      style={({ pressed }) => ({ flexGrow: 1, flexDirection: "row", gap: wide ? 10 : 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.border, opacity: pressed ? 0.65 : 1 })}
    >
      <PostPicture seed={post._id} url={post.thumbnailUrl} style={{ ...arch(52), height: 66 }} />
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Body numberOfLines={2}>{post.title ?? post.text ?? "Untitled"}</Body>
        <Byline platform={post.platform} accountId={post.accountId} age={relativeTime(post.publishedAt, now)} />
        <PostCounts post={post} />
      </View>
    </Pressable>
  );
}
