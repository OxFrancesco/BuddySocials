import { useMutation } from "convex/react";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Pressable, TextInput, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { relativeTime } from "@shared/format";
import { PLATFORM_LABEL, type Platform } from "@shared/platforms";
import { PAD, useColors } from "@/theme";
import { Button } from "./button";
import { Field } from "./field";
import { Face } from "./picture";
import { PlatformLogo } from "./platform-logo";
import { useAccountHandles } from "./byline";
import { Body, Num, Small, Strong } from "./text";

/** The tab bar's height above the phone's own bottom inset; the reply bar sits on top of it. */
const TABS_HEIGHT = 53;

export type CommentItem = {
  _id: Id<"comments">;
  postId: Id<"posts">;
  accountId: Id<"accounts">;
  platform: Platform;
  authorName: string;
  authorHandle: string | null;
  text: string;
  publishedAt: number;
  likeCount: number | null;
  state: "open" | "replied" | "done";
  reply: { text: string; at: number; status: "sending" | "sent" | "failed"; error?: string } | null;
  postTitle: string | null;
};

function author(comment: CommentItem) {
  return comment.authorHandle ? `@${comment.authorHandle.replace(/^@/, "")}` : comment.authorName;
}

export function CommentRow({
  comment,
  now,
  selected,
  showPost,
  onSelect,
}: {
  comment: CommentItem;
  now: number;
  selected: boolean;
  showPost: boolean;
  onSelect: () => void;
}) {
  const c = useColors();
  const handle = useAccountHandles().get(comment.accountId);
  const failed = comment.reply?.status === "failed";
  // The lighter grey is too faint on the fill of the selected comment.
  const quiet = selected ? "soft" : "meta";
  return (
    <Pressable
      testID={`comment-${comment._id}`}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onSelect}
      style={{
        flexDirection: "row",
        gap: 12,
        paddingVertical: 14,
        paddingHorizontal: PAD,
        marginHorizontal: -PAD,
        backgroundColor: selected ? c.accent : "transparent",
        opacity: comment.state === "done" ? 0.6 : 1,
      }}
    >
      <View style={{ position: "absolute", left: PAD, right: PAD, bottom: 0, height: 1, backgroundColor: c.border }} />
      <Face name={comment.authorHandle ?? comment.authorName} />
      <View style={{ flex: 1, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 8 }}>
          <Strong size={13} numberOfLines={1} style={{ flexShrink: 1 }}>
            {author(comment)}
          </Strong>
          <PlatformLogo platform={comment.platform} size={13} tint={c.soft} />
          {handle ? (
            <Small tone={quiet} numberOfLines={1} style={{ flexShrink: 1 }}>
              {handle}
            </Small>
          ) : null}
          <Num tone={quiet}>{relativeTime(comment.publishedAt, now)}</Num>
        </View>
        <Body size={16}>{comment.text}</Body>
        {showPost && comment.postTitle ? <Small tone={quiet} numberOfLines={1}>On: {comment.postTitle}</Small> : null}
        {comment.reply ? (
          <View style={{ borderLeftWidth: 2, borderLeftColor: c.border, paddingLeft: 12, marginTop: 6, gap: 2 }}>
            <Small tone={failed ? "danger" : quiet}>
              {comment.reply.status === "sending"
                ? "Sending"
                : failed
                  ? `Not sent · ${comment.reply.error ?? "try again"}`
                  : `You replied · ${relativeTime(comment.reply.at, now)}`}
            </Small>
            <Body tone="soft">{comment.reply.text}</Body>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

type Writing = { text?: string; error?: string; sending?: boolean };

/**
 * Replies being written, kept by comment for as long as the page is open. Syncing, folding the phone or looking at
 * another comment never touches them, and each one can only go to the comment it was written for.
 */
export function useReplies() {
  const reply = useMutation(api.comments.reply);
  const [writing, setWriting] = useState<Readonly<Record<string, Writing>>>({});
  const change = (id: string, next: Writing) => setWriting((all) => ({ ...all, [id]: { ...all[id], ...next } }));
  const forget = (id: string) =>
    setWriting((all) => {
      const { [id]: _, ...rest } = all;
      return rest;
    });
  /** A reply that failed to go out comes back to be sent again. */
  const textOf = (comment: CommentItem) => writing[comment._id]?.text ?? (comment.reply?.status === "failed" ? comment.reply.text : "");

  return {
    textOf,
    errorOf: (id: string) => writing[id]?.error ?? null,
    isSending: (id: string) => writing[id]?.sending === true,
    /** True once someone typed something for this comment that hasn't been sent. */
    isWriting: (id: string) => (writing[id]?.text ?? "").trim() !== "",
    type: (id: string, text: string) => change(id, { text, error: undefined }),
    forget,
    async send(comment: CommentItem): Promise<boolean> {
      const id = comment._id;
      const text = textOf(comment);
      change(id, { sending: true, error: undefined });
      try {
        await reply({ commentId: id, text });
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        // Words added while it was on its way weren't sent, so they stay.
        setWriting((all) => {
          const { [id]: sent, ...rest } = all;
          return sent?.text === undefined || sent.text === text ? rest : { ...rest, [id]: { text: sent.text } };
        });
        return true;
      } catch (cause) {
        change(id, { sending: false, error: cause instanceof Error ? cause.message.replace(/^.*Uncaught Error: /, "").split("\n")[0]! : "Reply failed." });
        return false;
      }
    },
  };
}

/** Sticks to the keyboard and writes to the one comment it names. Beside a list it stays, so there it has no `onClose`. */
export function ReplyBar({
  comment, replies, onType, onDone, onSent, onClose, aboveTabs = false, autoFocus = true,
}: {
  comment: CommentItem | null;
  replies: ReturnType<typeof useReplies>;
  onType?: () => void;
  /** After "Mark done" or "Reopen". */
  onDone?: () => void;
  onSent?: (id: Id<"comments">) => void;
  onClose?: () => void;
  aboveTabs?: boolean;
  autoFocus?: boolean;
}) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const setDone = useMutation(api.comments.setDone);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    if (!comment || !autoFocus) return;
    const timer = setTimeout(() => input.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, [comment?._id]);

  if (!comment) return null;
  const text = replies.textOf(comment);
  const error = replies.errorOf(comment._id);
  const canToggleDone = comment.reply === null || comment.reply.status === "failed";
  const isDone = comment.state === "done";
  const bottom = Math.max(6, insets.bottom);

  return (
    // What lies under the bar while the keyboard is closed (the tabs, or the phone's own bar) is hidden behind the open keyboard.
    <KeyboardStickyView offset={{ closed: 0, opened: aboveTabs ? TABS_HEIGHT + bottom : bottom }}>
      <View style={{ borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.bg, paddingHorizontal: PAD, paddingTop: 4, paddingBottom: aboveTabs ? 12 : 12 + bottom, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Small testID="replying-to" size={14} tone="soft" numberOfLines={1} style={{ flex: 1 }}>
            Replying to {author(comment)} on {PLATFORM_LABEL[comment.platform]}
          </Small>
          {canToggleDone ? (
            <Button
              testID="mark-done"
              variant="ghost"
              label={isDone ? "Reopen" : "Mark done"}
              onPress={() => {
                void setDone({ commentId: comment._id, done: !isDone });
                replies.forget(comment._id);
                onDone?.();
              }}
            />
          ) : null}
          {onClose ? <Button testID="close-reply" variant="ghost" icon="cross" iconOnly label="Close" onPress={onClose} /> : null}
        </View>
        {error ? (
          <Body size={14} tone="danger">
            {error}
          </Body>
        ) : null}
        <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
          <Field
            ref={input}
            testID="reply-input"
            accessibilityLabel="Write a reply"
            value={text}
            onChangeText={(next) => {
              replies.type(comment._id, next);
              onType?.();
            }}
            placeholder="Write a reply"
            multiline
            maxLength={2000}
            style={{ flex: 1, maxHeight: 120 }}
          />
          <Button
            testID="send-reply"
            variant="primary"
            icon="send"
            iconOnly
            label="Send"
            onPress={() => void replies.send(comment).then((sent) => (sent ? onSent?.(comment._id) : undefined))}
            disabled={text.trim().length === 0 || replies.isSending(comment._id)}
          />
        </View>
      </View>
    </KeyboardStickyView>
  );
}
