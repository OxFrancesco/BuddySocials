import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import * as Linking from "expo-linking";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Image, Pressable, ScrollView, TextInput, View } from "react-native";
import { KeyboardAwareScrollView, KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  MAX_COVER_BYTES,
  MAX_DRAFT_MEDIA,
  MAX_DRAFT_TEXT,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  TEXT_LIMIT,
  YOUTUBE_TITLE_LIMIT,
  YOUTUBE_VISIBILITIES,
  YOUTUBE_VISIBILITY,
  isHiddenVideo,
  postingIssues,
  textForPlatform,
  youtubeTitle,
  type DraftMediaInfo,
  type DraftMediaKind,
  type YoutubeVisibility,
} from "@shared/drafts";
import { MAX_NOTES, PIECE_LOSS, STAGES, STAGE_LABEL, type Stage } from "@shared/library";
import { PLATFORM_LABEL, type Platform } from "@shared/platforms";
import { NO_EDIT, downloadImage, formatDuration, isEdited, renderImage, sizeOf, uploadFile, type ImageEdit, type LocalImage } from "@/lib/media";
import { useWide } from "@/lib/hooks";
import { Bar } from "@/ui/bar";
import { Button } from "@/ui/button";
import { Chips } from "@/ui/chips";
import { ask } from "@/ui/dialog";
import { Field } from "@/ui/field";
import { Fill } from "@/ui/fill";
import { Icon } from "@/ui/icon";
import { MediaEditor } from "@/ui/media-editor";
import { Face, arch } from "@/ui/picture";
import { PlatformLogo } from "@/ui/platform-logo";
import { Body, Num, Small, Strong, Word } from "@/ui/text";
import { PAD, TOUCH, corner, font, useColors } from "@/theme";

type Piece = { stage: Stage; notes: string };

/** A file as the server recorded it. */
type Media = {
  storageId: string;
  kind: DraftMediaKind;
  mimeType: string;
  byteSize: number;
  filename?: string;
};

type Picked = { uri: string; kind: DraftMediaKind; mimeType: string; filename?: string; duration: number | null };

/** One attachment on screen, from the moment it is picked. Only `ready` tiles are part of the draft. */
type Tile = {
  key: string;
  kind: DraftMediaKind;
  state: "uploading" | "failed" | "ready";
  preview: string | null;
  progress: number;
  duration: number | null;
  picked?: Picked;
  media?: Media;
  original?: LocalImage;
  edit: ImageEdit;
};

type CoverState = {
  storageId: string;
  preview: string | null;
};

type CopyTab = "core" | Platform;

const VISIBILITY_LABEL: Record<YoutubeVisibility, string> = { public: "Public", unlisted: "Unlisted", private: "Private" };

/** Four pictures, or three and the two buttons, fit on the cover screen in one row. */
const SHOT = { width: 76, height: 104 } as const;

class Refusal extends Error {}

function sentence(cause: unknown, fallback: string): string {
  const match = cause instanceof Error ? /Uncaught Error: ([^\n]+)/.exec(cause.message) : null;
  if (cause instanceof Refusal) return cause.message;
  return match?.[1]?.trim() || fallback;
}

function tooBig(kind: DraftMediaKind): string {
  return kind === "image" ? "Images can be up to 20 MB." : "Videos can be up to 200 MB. Trim it or export it smaller.";
}

function saved(tiles: readonly Tile[]): Media[] {
  return tiles.flatMap((tile) => (tile.state === "ready" && tile.media ? [tile.media] : []));
}

function normalizeOverrides(map: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(map)) {
    if (value.trim().length > 0) out[key] = value;
  }
  return out;
}

function snapshot(
  title: string,
  text: string,
  platformText: Record<string, string>,
  youtubeVisibility: YoutubeVisibility,
  accountIds: readonly string[],
  media: readonly Media[],
  coverId: string | null,
): string {
  const cleanOverrides = Object.entries(normalizeOverrides(platformText)).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([title.trim(), text, cleanOverrides, youtubeVisibility, [...accountIds].sort(), media.map((item) => item.storageId), coverId]);
}

function formatWhen(timestamp: number): string {
  const date = new Date(timestamp);
  const month = date.toLocaleString("en-US", { month: "short" });
  const day = date.getDate();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${month} ${day} at ${hh}:${mm}`;
}

function tomorrowAt(hour: number): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
}

export default function DraftEditor() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const navigation = useNavigation();
  const c = useColors();
  const wide = useWide();
  const insets = useSafeAreaInsets();
  const [footer, setFooter] = useState(0);
  const convex = useConvex();
  const drafts = useQuery(api.drafts.list, {});
  const accounts = useQuery(api.accounts.list, {});
  const save = useMutation(api.drafts.save);
  const remove = useMutation(api.drafts.remove);
  const publish = useMutation(api.drafts.publish);
  const schedule = useMutation(api.drafts.schedule);
  const cancelSchedule = useMutation(api.drafts.cancelSchedule);
  const updateYouTubePost = useAction(api.publish.updateYouTubePost);
  const generateUploadUrl = useMutation(api.drafts.generateUploadUrl);
  const attach = useMutation(api.media.attach);

  const [draftId, setDraftId] = useState<Id<"drafts"> | null>(id === "new" ? null : (id as Id<"drafts">));
  const existing = draftId === null ? undefined : drafts?.find((draft) => draft._id === draftId);

  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [platformText, setPlatformText] = useState<Record<string, string>>({});
  const [copyTab, setCopyTab] = useState<CopyTab>("core");
  const [youtubeVisibility, setYoutubeVisibility] = useState<YoutubeVisibility>(YOUTUBE_VISIBILITY);
  const [accountIds, setAccountIds] = useState<Id<"accounts">[]>([]);
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [cover, setCover] = useState<CoverState | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [editing, setEditing] = useState<{ key: string; loadError: string | null } | null>(null);
  const nextKey = useRef(0);
  const [savedAs, setSavedAs] = useState<string | null>(null);
  /** Only for a piece of the content library: where it stands and its notes, and what both were when last saved. */
  const [piece, setPiece] = useState<Piece | null>(null);
  const [pieceSaved, setPieceSaved] = useState<Piece | null>(null);
  const [base, setBase] = useState<{ title: string | null; platformText: Record<string, string> } | null>(null);
  const [loaded, setLoaded] = useState(draftId === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (loaded || !existing) return;
    const ids = existing.targets.map((target) => target.accountId);
    const items: Tile[] = existing.media.map((item) => ({
      key: item.storageId,
      kind: item.kind,
      state: "ready",
      preview: item.url,
      progress: 1,
      duration: null,
      media: {
        storageId: item.storageId,
        kind: item.kind,
        mimeType: item.mimeType,
        byteSize: item.byteSize,
        ...(item.filename ? { filename: item.filename } : {}),
      },
      edit: NO_EDIT,
    }));
    const loadedTitle = existing.title ?? "";
    const loadedOverrides = existing.platformText ?? {};
    const loadedVis = existing.youtubeVisibility ?? YOUTUBE_VISIBILITY;
    const loadedCover = existing.cover ? { storageId: existing.cover.storageId, preview: existing.cover.url } : null;
    setTitle(loadedTitle);
    setText(existing.text);
    setPlatformText(loadedOverrides);
    setYoutubeVisibility(loadedVis);
    setAccountIds(ids);
    setTiles(items);
    setCover(loadedCover);
    const loadedPiece = existing.piece ? { stage: existing.piece.stage, notes: existing.piece.notes } : null;
    setPiece(loadedPiece);
    setPieceSaved(loadedPiece);
    setBase(loadedPiece ? { title: existing.title, platformText: loadedOverrides } : null);
    setSavedAs(snapshot(loadedTitle, existing.text, loadedOverrides, loadedVis, ids, saved(items), loadedCover?.storageId ?? null));
    setLoaded(true);
  }, [existing, loaded]);

  const media = saved(tiles);
  const hasVideo = tiles.some((tile) => tile.kind === "video");
  const uploading = tiles.some((tile) => tile.state === "uploading") || coverBusy;
  const checked: DraftMediaInfo[] = tiles.flatMap((tile) => (tile.state === "failed" ? [] : [tile.media ?? { kind: tile.kind }]));
  const dirty = snapshot(title, text, platformText, youtubeVisibility, accountIds, media, cover?.storageId ?? null) !== savedAs || piece?.stage !== pieceSaved?.stage || piece?.notes !== pieceSaved?.notes;
  const status = existing?.status ?? "draft";
  const sending = status === "publishing";
  const done = status === "published";
  const locked = sending || done;

  const targetOf = (accountId: string) => existing?.targets.find((target) => target.accountId === accountId);
  const selected = (accounts ?? []).filter((account) => accountIds.includes(account._id));
  const selectedPlatforms = [...new Set(selected.map((account) => account.platform))];
  const hasYouTube = selectedPlatforms.includes("youtube");
  const remaining = selected.filter((account) => targetOf(account._id)?.state !== "published");
  const choosable = (accounts ?? []).filter((account) => targetOf(account._id)?.state !== "published");
  const results = (existing?.targets ?? []).filter((target) => target.state !== null);
  const failed = results.some((target) => target.state === "failed");

  useEffect(() => {
    if (copyTab !== "core" && !selectedPlatforms.includes(copyTab)) {
      setCopyTab("core");
    }
  }, [copyTab, selectedPlatforms]);

  const cleanOverrides = normalizeOverrides(platformText);
  const issuesByAccount = remaining.map((account) => {
    const target = targetOf(account._id);
    const issues =
      !dirty && target
        ? target.issues
        : postingIssues(account, text, checked, { permissions: false, platformText: cleanOverrides, title });
    return { handle: account.handle, issues };
  });
  const issueLines = [...new Set(issuesByAccount.flatMap((entry) => entry.issues))].map((issue) => {
    const handles = issuesByAccount.filter((entry) => entry.issues.includes(issue)).map((entry) => entry.handle);
    return handles.length === remaining.length ? issue : `${handles.join(", ")}: ${issue}`;
  });

  const activeText = copyTab === "core" ? text : (platformText[copyTab] ?? "");
  const effectiveActiveText = copyTab === "core" ? text : textForPlatform(text, copyTab, platformText);
  const length = [...effectiveActiveText.trim()].length;
  const limits =
    copyTab === "core"
      ? remaining.flatMap((account) => (cleanOverrides[account.platform] ? [] : (TEXT_LIMIT[account.platform] ?? [])))
      : TEXT_LIMIT[copyTab] !== undefined
        ? [TEXT_LIMIT[copyTab]!]
        : [];
  const limit = limits.length > 0 ? Math.min(...limits) : null;

  const blank = title.trim().length === 0 && text.trim().length === 0 && media.length === 0 && accountIds.length === 0;
  const canSave = loaded && !busy && !locked && !uploading && dirty && !(draftId === null && blank);
  const canPublish = loaded && !busy && !locked && !uploading && remaining.length > 0 && issueLines.length === 0;
  const slots = MAX_DRAFT_MEDIA - tiles.length;

  async function persist(): Promise<Id<"drafts"> | null> {
    if (!dirty && draftId !== null) return draftId;
    try {
      const savedId = await save({
        ...(draftId ? { draftId } : {}),
        title: title.trim() || null,
        text,
        platformText: Object.keys(cleanOverrides).length > 0 ? cleanOverrides : null,
        youtubeVisibility,
        accountIds,
        media,
        cover: cover ? cover.storageId : null,
        // The page edits pieces too. With what was here when it opened, the server keeps what changed there meanwhile.
        ...(base ? { base: { ...base, ...pieceSaved } } : {}),
        ...(piece && piece.stage !== pieceSaved?.stage ? { stage: piece.stage } : {}),
        ...(piece && piece.notes !== pieceSaved?.notes ? { notes: piece.notes } : {}),
      });
      setPieceSaved(piece);
      if (base) setBase({ title: title.trim() || null, platformText: cleanOverrides });
      setSavedAs(snapshot(title, text, cleanOverrides, youtubeVisibility, accountIds, media, cover?.storageId ?? null));
      setDraftId(savedId);
      return savedId;
    } catch (cause) {
      setError(sentence(cause, "Couldn't save. Try again."));
      return null;
    }
  }

  async function saveAndClose() {
    setError(null);
    setBusy(true);
    const savedId = await persist();
    setBusy(false);
    if (savedId) router.back();
  }

  async function send(target: Id<"drafts">, onlyAccountIds?: Id<"accounts">[]) {
    setError(null);
    setBusy(true);
    try {
      await publish({ draftId: target, ...(onlyAccountIds ? { accountIds: onlyAccountIds } : {}) });
    } catch (cause) {
      setError(sentence(cause, "Couldn't publish. Try again."));
    } finally {
      setBusy(false);
    }
  }

  /**
   * A piece's page can change its title and texts while it is open here. What goes out has to be what is on the screen, so
   * when they differ the screen takes the new ones and nothing is sent. Answers the saved draft, or null.
   */
  async function asShown(savedId: Id<"drafts">) {
    const fresh = (await convex.query(api.drafts.list, {})).find((draft) => draft._id === savedId);
    if (!fresh) return null;
    const texts = fresh.platformText;
    const platforms = new Set([...Object.keys(texts), ...Object.keys(cleanOverrides)]);
    if (!fresh.piece || ((fresh.title ?? "").trim() === title.trim() && [...platforms].every((platform) => (texts[platform] ?? "") === (cleanOverrides[platform] ?? "")))) return fresh;
    setLoaded(false);
    // A dialog, because the error line can be far below the button that was pressed.
    ask("This was changed on its page.", "Look it over, then try again.");
    return null;
  }

  async function scheduleAt(at: number) {
    setError(null);
    setBusy(true);
    const savedId = await persist();
    if (!savedId) {
      setBusy(false);
      return;
    }
    try {
      if (!(await asShown(savedId))) return;
      await schedule({ draftId: savedId, at });
      setShowSchedule(false);
    } catch (cause) {
      setError(sentence(cause, "Couldn't schedule. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function clearSchedule() {
    if (!draftId) return;
    setError(null);
    setBusy(true);
    try {
      await cancelSchedule({ draftId });
    } catch (cause) {
      setError(sentence(cause, "Couldn't cancel the schedule."));
    } finally {
      setBusy(false);
    }
  }

  async function makeYouTubePublic(accountId: Id<"accounts">, videoId: string) {
    setError(null);
    setBusy(true);
    try {
      await updateYouTubePost({ accountId, videoId, visibility: "public" });
      ask("YouTube video is now public.");
    } catch (cause) {
      setError(sentence(cause, "Couldn't update YouTube visibility."));
    } finally {
      setBusy(false);
    }
  }

  async function confirmPublish() {
    setError(null);
    setBusy(true);
    const savedId = await persist();
    const fresh = savedId ? await asShown(savedId) : null;
    setBusy(false);
    if (!savedId || !fresh) return;
    const pending = fresh.targets.filter((target) => target.state !== "published");
    if (pending.length === 0 || pending.some((target) => target.issues.length > 0)) return;
    ask(`Post to ${pending.map((target) => target.handle).join(", ")}?`, undefined, [
      { text: "Cancel", style: "cancel" },
      { text: "Publish", style: "primary", onPress: () => void send(savedId) },
    ]);
  }

  function confirmDelete() {
    if (draftId === null) return;
    ask("Delete this draft?", existing?.piece ? PIECE_LOSS : undefined, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          // It stays open when the server refuses, such as when its scheduled time came while this was being asked. On a slow
          // connection the person may have closed it by then, and the page under it must stay.
          setError(null);
          setBusy(true);
          void remove({ draftId, ...(existing?.piece ? { withPiece: true } : {}) }).then(
            () => {
              if (navigation.isFocused()) router.back();
            },
            (cause) => {
              setBusy(false);
              setError(sentence(cause, "Couldn't delete the draft. Try again."));
            },
          );
        },
      },
    ]);
  }

  function patch(key: string, change: Partial<Tile>) {
    setTiles((current) => current.map((tile) => (tile.key === key ? { ...tile, ...change } : tile)));
  }

  async function upload(uri: string, kind: DraftMediaKind, mimeType: string, filename: string | undefined, onProgress?: (fraction: number) => void) {
    if (sizeOf(uri) > (kind === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES)) throw new Refusal(tooBig(kind));
    const storageId = await uploadFile(uri, mimeType, await generateUploadUrl({}), onProgress);
    const record = await attach({ storageId, ...(filename ? { filename } : {}) });
    const item: Media = {
      storageId: record.storageId,
      kind: record.kind,
      mimeType: record.mimeType,
      byteSize: record.byteSize,
      ...(record.filename ? { filename: record.filename } : {}),
    };
    return item;
  }

  async function pickCover() {
    setError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: false,
        quality: 1,
      });
      if (result.canceled || !result.assets[0]) return;
      setCoverBusy(true);
      const rendered = await renderImage({ uri: result.assets[0].uri });
      if (sizeOf(rendered.uri) > MAX_COVER_BYTES) {
        throw new Refusal("A cover can be up to 2 MB.");
      }
      const uploaded = await upload(rendered.uri, "image", "image/jpeg", "cover.jpg");
      setCover({ storageId: uploaded.storageId, preview: rendered.uri });
    } catch (cause) {
      setError(sentence(cause, "Couldn't set that cover. Try again."));
    } finally {
      setCoverBusy(false);
    }
  }

  async function start(key: string, picked: Picked) {
    patch(key, { state: "uploading", progress: 0 });
    try {
      let { uri, mimeType, filename } = picked;
      let original: LocalImage | undefined;
      if (picked.kind === "image") {
        original = await renderImage(picked);
        uri = original.uri;
        mimeType = "image/jpeg";
        if (filename) filename = `${filename.replace(/\.[^.]+$/, "")}.jpg`;
        patch(key, { original, preview: uri });
      }
      const item = await upload(uri, picked.kind, mimeType, filename, (fraction) => patch(key, { progress: fraction }));
      patch(key, { state: "ready", media: item, kind: item.kind, progress: 1 });
    } catch (cause) {
      patch(key, { state: "failed" });
      setError(sentence(cause, `Couldn't add that ${picked.kind}. Try again.`));
    }
  }

  async function add(from: "library" | "photo" | "video") {
    setError(null);
    if (slots <= 0) return;
    let result: ImagePicker.ImagePickerResult;
    try {
      if (from === "library") {
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ["images", "videos"],
          allowsMultipleSelection: true,
          selectionLimit: slots,
          quality: 1,
        });
      } else {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          setError("Allow camera access in Settings to take a photo or video here.");
          return;
        }
        result = await ImagePicker.launchCameraAsync({ mediaTypes: from === "photo" ? ["images"] : ["videos"], quality: 1 });
      }
    } catch {
      setError(from === "library" ? "Couldn't open your library. Try again." : "Couldn't open the camera. Try again.");
      return;
    }
    if (result.canceled) return;
    const added: { key: string; picked: Picked }[] = [];
    for (const asset of result.assets.slice(0, slots)) {
      const kind: DraftMediaKind = asset.type === "video" || asset.mimeType?.startsWith("video/") ? "video" : "image";
      if (kind === "video" && (asset.fileSize ?? 0) > MAX_VIDEO_BYTES) {
        setError(tooBig("video"));
        continue;
      }
      const picked: Picked = {
        uri: asset.uri,
        kind,
        mimeType: asset.mimeType ?? (kind === "video" ? "video/mp4" : "image/jpeg"),
        ...(asset.fileName ? { filename: asset.fileName } : {}),
        duration: kind === "video" ? (asset.duration ?? null) : null,
      };
      added.push({ key: `picked-${nextKey.current++}`, picked });
    }
    setTiles((current) => [
      ...current,
      ...added.map(({ key, picked }): Tile => ({
        key,
        kind: picked.kind,
        state: "uploading",
        preview: picked.kind === "image" ? picked.uri : null,
        progress: 0,
        duration: picked.duration,
        picked,
        edit: NO_EDIT,
      })),
    ]);
    for (const { key, picked } of added) await start(key, picked);
  }

  function openCamera() {
    ask("Camera", undefined, [
      { text: "Take photo", onPress: () => void add("photo") },
      { text: "Record video", onPress: () => void add("video") },
      { text: "Cancel", style: "cancel" },
    ]);
  }

  async function openEditor(tile: Tile) {
    setError(null);
    setEditing({ key: tile.key, loadError: null });
    if (tile.original || !tile.media || !tile.preview) return;
    try {
      const original = await renderImage({ uri: await downloadImage(tile.preview, tile.media.storageId) });
      patch(tile.key, { original });
    } catch {
      setEditing((current) => (current?.key === tile.key ? { key: tile.key, loadError: "Couldn't open that image. Try again." } : current));
    }
  }

  async function applyEdit(key: string, edit: ImageEdit): Promise<string | null> {
    const tile = tiles.find((other) => other.key === key);
    if (!tile?.original) return "Couldn't open that image. Try again.";
    try {
      const rendered = isEdited(edit) ? await renderImage(tile.original, edit) : tile.original;
      const item = await upload(rendered.uri, "image", "image/jpeg", tile.media?.filename);
      patch(key, { media: item, preview: rendered.uri, edit });
      setEditing(null);
      return null;
    } catch (cause) {
      return sentence(cause, "Couldn't save the edit. Try again.");
    }
  }

  const edited = editing ? tiles.find((tile) => tile.key === editing.key) : undefined;

  function toggle(accountId: Id<"accounts">) {
    void Haptics.selectionAsync();
    setAccountIds((current) => (current.includes(accountId) ? current.filter((other) => other !== accountId) : [...current, accountId]));
  }

  function updateActiveText(next: string) {
    if (copyTab === "core") {
      setText(next);
    } else {
      setPlatformText((current) => ({ ...current, [copyTab]: next }));
    }
  }

  const scheduled = existing?.scheduledFor ?? null;
  const previews = selected.map((account) => {
    const resolved = textForPlatform(text, account.platform, cleanOverrides).trim();
    const yt = account.platform === "youtube" ? youtubeTitle(resolved, media[0]?.filename, title) : null;
    const pictures = tiles.filter((tile) => tile.kind === "image" && tile.preview);
    const shown = pictures.length > 0 ? pictures.map((tile) => tile.preview!) : cover?.preview ? [cover.preview] : [];
    return (
      <View key={account._id} testID={`preview-${account.platform}`} style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Face name={account.handle} size={32} />
          <View style={{ flex: 1 }}>
            <Strong numberOfLines={1}>{account.handle}</Strong>
            {account.platform === "youtube" ? <Small>{VISIBILITY_LABEL[youtubeVisibility]}</Small> : null}
          </View>
          <PlatformLogo platform={account.platform} size={18} />
        </View>
        {yt ? <Strong size={16}>{yt}</Strong> : null}
        <Body tone={resolved ? "fg" : "meta"}>{resolved || "(No text)"}</Body>
        {shown.length > 0 ? (
          <View style={[{ flexDirection: "row", gap: 4, height: 220, overflow: "hidden" }, corner]}>
            {shown.slice(0, 3).map((uri) => (
              <Image key={uri} source={{ uri }} resizeMode="cover" style={{ flex: 1, height: "100%" }} />
            ))}
          </View>
        ) : null}
      </View>
    );
  });

  const form = (
    <KeyboardAwareScrollView
      bottomOffset={footer + 16}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingTop: 12, paddingBottom: 32 + (done ? insets.bottom : 0), paddingHorizontal: PAD, gap: 20 }}
    >
      {tiles.length > 0 || !locked ? (
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            {tiles.map((tile, index) => {
              const name = `${tile.kind === "video" ? "Video" : "Image"} ${index + 1}`;
              const editable = !locked && tile.kind === "image" && tile.state === "ready";
              const retry = tile.state === "failed" && tile.picked ? tile.picked : null;
              const tileStatus =
                tile.state === "failed" ? "Retry" : tile.state === "uploading" ? (tile.progress > 0 ? `${Math.round(tile.progress * 100)}%` : "Uploading") : null;
              const picture = tile.kind === "image" ? tile.preview : (cover?.preview ?? null);
              const note = tileStatus ?? (tile.duration ? formatDuration(tile.duration) : null);
              return (
                <View key={tile.key} style={SHOT}>
                  <Pressable
                    testID={retry ? `draft-media-retry-${index}` : `draft-media-edit-${index}`}
                    accessibilityRole="button"
                    accessibilityLabel={retry ? `${name} failed. Try again` : editable ? `Edit ${name}` : tileStatus ? `${name}, ${tileStatus}` : name}
                    disabled={!retry && !editable}
                    onPress={() => (retry ? void start(tile.key, retry) : void openEditor(tile))}
                    style={({ pressed }) => ({ ...arch(SHOT.width), height: SHOT.height, overflow: "hidden", backgroundColor: c.accent, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.7 : 1 })}
                  >
                    {picture ? (
                      <Image testID={`draft-media-${index}`} source={{ uri: picture }} resizeMode="cover" style={{ position: "absolute", width: SHOT.width, height: SHOT.height, opacity: tile.state === "ready" ? 1 : 0.45 }} />
                    ) : (
                      <View testID={`draft-media-${index}`}>
                        <Icon name={tile.kind === "video" ? "camera" : "image"} color={c.soft} />
                      </View>
                    )}
                    {note ? (
                      <View style={{ position: "absolute", left: 6, bottom: 6, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: tile.state === "failed" ? c.danger : "rgba(0,0,0,0.62)" }}>
                        <Num testID={`draft-media-status-${index}`} size={12} maxFontSizeMultiplier={1.2} style={{ color: tile.state === "failed" ? c.onDanger : "#FFFFFF" }}>
                          {note}
                        </Num>
                      </View>
                    ) : editable ? (
                      <View testID={`draft-media-pencil-${index}`} style={{ position: "absolute", left: 6, bottom: 6, padding: 4, borderRadius: 6, backgroundColor: "rgba(0,0,0,0.62)" }}>
                        <Icon name="pencil" size={14} color="#FFFFFF" />
                      </View>
                    ) : null}
                  </Pressable>
                  {locked || tile.state === "uploading" ? null : (
                    <Pressable
                      testID={`draft-media-remove-${index}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${name}`}
                      onPress={() => setTiles((current) => current.filter((other) => other.key !== tile.key))}
                      style={{ position: "absolute", top: -10, right: -10, width: TOUCH, height: TOUCH, alignItems: "center", justifyContent: "center" }}
                    >
                      <View style={{ width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: c.fg }}>
                        <Icon name="cross" size={14} color={c.bg} />
                      </View>
                    </Pressable>
                  )}
                </View>
              );
            })}
            {locked || slots <= 0 ? null : (
              <View style={{ height: SHOT.height, justifyContent: "space-between" }}>
                <MediaButton testID="draft-add-media" icon="image" label="Add media" disabled={uploading} onPress={() => void add("library")} />
                <MediaButton testID="draft-camera" icon="camera" label="Camera" disabled={uploading} onPress={openCamera} />
              </View>
            )}
          </View>
          {tiles.length > 0 ? (
            <Num testID="draft-media-count" tone="meta">
              {tiles.length}/{MAX_DRAFT_MEDIA}
            </Num>
          ) : null}
          {hasVideo && (cover || !locked) ? (
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              {cover?.preview ? <Image source={{ uri: cover.preview }} style={[{ width: 44, height: 44 }, corner]} resizeMode="cover" /> : null}
              {cover ? (
                <Body tone="soft" size={14} style={{ flexShrink: 1 }}>
                  Video cover (YouTube + Reel)
                </Body>
              ) : null}
              {locked ? null : (
                <Button testID="draft-cover" icon="image" label={coverBusy ? "Uploading…" : cover ? "Change cover" : "Add cover"} disabled={uploading} onPress={() => void pickCover()} />
              )}
              {cover && !locked ? <Button testID="draft-cover-remove" variant="ghost" label="Remove" accessibilityLabel="Remove cover" onPress={() => setCover(null)} /> : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {accounts === undefined ? null : accounts.length === 0 ? (
        <View style={{ alignItems: "flex-start" }}>
          <Button testID="draft-connect" label="Connect an account" onPress={() => router.push("/add-account")} />
        </View>
      ) : choosable.length > 0 ? (
        <View accessibilityLabel="Accounts" style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, marginHorizontal: -4 }}>
          {choosable.map((account) => {
            const active = accountIds.includes(account._id);
            return (
              <Pressable
                key={account._id}
                testID={`draft-account-${account._id}`}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: active, disabled: locked }}
                accessibilityLabel={`${PLATFORM_LABEL[account.platform]}, ${account.handle}`}
                disabled={locked}
                onPress={() => toggle(account._id)}
                style={{ minHeight: TOUCH, maxWidth: "100%", paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 8 }}
              >
                <Fill on={active} />
                <PlatformLogo platform={account.platform} size={16} tint={active ? c.fg : c.soft} />
                <Body numberOfLines={1} tone={active ? "fg" : "soft"} style={{ flexShrink: 1, fontFamily: font.medium }}>
                  {account.handle}
                </Body>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {hasYouTube ? (
        <View style={{ gap: 6 }}>
          <Field
            testID="draft-youtube-title"
            accessibilityLabel="Video title"
            value={title}
            onChangeText={setTitle}
            editable={!locked}
            maxLength={YOUTUBE_TITLE_LIMIT * 2}
            placeholder="Video title (defaults to first line)"
          />
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <View style={{ flex: 1 }} pointerEvents={locked ? "none" : "auto"}>
              <Chips
                label="YouTube visibility"
                testIDPrefix="draft-visibility"
                options={YOUTUBE_VISIBILITIES.map((value) => ({ value, label: VISIBILITY_LABEL[value] }))}
                value={youtubeVisibility}
                onChange={setYoutubeVisibility}
              />
            </View>
            <Num tone={[...title.trim()].length > YOUTUBE_TITLE_LIMIT ? "danger" : "meta"}>
              {[...title.trim()].length}/{YOUTUBE_TITLE_LIMIT}
            </Num>
          </View>
        </View>
      ) : null}

      <View style={{ gap: 4 }}>
        {selectedPlatforms.length > 0 ? (
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap" }}>
            <View style={{ flexGrow: 1, flexShrink: 1 }}>
              <Chips
                label="Text for"
                testIDPrefix="draft-copy"
                options={(["core", ...selectedPlatforms] as CopyTab[]).map((tab) => ({
                  value: tab,
                  label: tab === "core" ? "Core" : cleanOverrides[tab] ? `${PLATFORM_LABEL[tab]}, tailored` : PLATFORM_LABEL[tab],
                  ...(tab === "core" ? {} : { icon: (tint: string) => <PlatformLogo platform={tab} size={17} tint={tint} />, ...(cleanOverrides[tab] ? { note: "tailored" } : {}) }),
                }))}
                value={copyTab}
                onChange={setCopyTab}
              />
            </View>
            {copyTab !== "core" && cleanOverrides[copyTab] && !locked ? (
              <Button
                testID="draft-use-core"
                variant="ghost"
                label="Use core"
                onPress={() =>
                  setPlatformText((current) => {
                    const next = { ...current };
                    delete next[copyTab];
                    return next;
                  })
                }
              />
            ) : null}
          </View>
        ) : null}

        {loaded ? (
          <TextInput
            testID="draft-text"
            accessibilityLabel="Post text"
            value={activeText}
            onChangeText={updateActiveText}
            editable={!locked}
            autoFocus={draftId === null}
            multiline
            maxLength={MAX_DRAFT_TEXT}
            placeholder={copyTab === "core" ? "Write your post" : `Override for ${PLATFORM_LABEL[copyTab]} (blank uses core post)`}
            placeholderTextColor={c.meta}
            selectionColor={c.coral}
            cursorColor={c.fg}
            textAlignVertical="top"
            style={{ fontFamily: font.regular, fontSize: 18, lineHeight: 26, color: c.fg, minHeight: 120, paddingVertical: 6, paddingHorizontal: 0 }}
          />
        ) : null}
        {limit !== null ? (
          <Num testID="draft-count" tone={length > limit ? "danger" : "meta"} style={{ alignSelf: "flex-end" }}>
            {length}/{limit}
          </Num>
        ) : null}
        {loaded && piece ? (
          <View style={{ gap: 8 }}>
            <Strong>Status</Strong>
            {/* Released isn't a choice here: such a piece leaves Drafts, and only its page could bring it back. */}
            <Chips label="Status" testIDPrefix="piece-stage" options={STAGES.filter((stage) => stage !== "released").map((stage) => ({ value: stage, label: STAGE_LABEL[stage] }))} value={piece.stage} onChange={(stage) => (locked ? undefined : setPiece({ ...piece, stage }))} />
            <Strong>Notes</Strong>
            <Field testID="piece-notes" accessibilityLabel="Notes" value={piece.notes} onChangeText={(notes) => setPiece({ ...piece, notes })} editable={!locked} multiline scrollEnabled={false} maxLength={MAX_NOTES} textAlignVertical="top" />
          </View>
        ) : null}
        {issueLines.length > 0 ? (
          <View testID="draft-issues" style={{ gap: 4 }}>
            {issueLines.map((line) => (
              <Body key={line} size={14} tone="danger">
                {line}
              </Body>
            ))}
          </View>
        ) : null}
      </View>

      {results.length > 0 ? (
        <View>
          {results.map((target, index) => (
            <View key={target.accountId} testID={`draft-result-${target.accountId}`} style={{ minHeight: 52, paddingVertical: 6, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, borderTopWidth: index === 0 ? 0 : 1, borderTopColor: c.border }}>
              <PlatformLogo platform={target.platform} size={16} />
              {/* With two buttons after it, the name keeps its line and they move under it. */}
              <View style={{ flex: 1, minWidth: 130 }}>
                <Body numberOfLines={1}>{target.handle}</Body>
                {target.state === "failed" ? (
                  <Body size={14} tone="danger">
                    {target.error ?? "Couldn't publish."}
                  </Body>
                ) : null}
              </View>
              {isHiddenVideo(target, { youtubeVisibility }) ? (
                <Button label="Make public" disabled={busy} onPress={() => void makeYouTubePublic(target.accountId, target.platformPostId!)} />
              ) : null}
              {target.state === "published" && target.permalink ? (
                <Button testID={`draft-link-${target.accountId}`} variant="ghost" icon="open" label="View post" accessibilityLabel={`View the post on ${target.handle}`} onPress={() => void Linking.openURL(target.permalink!)} />
              ) : target.state === "failed" && draftId ? (
                <Button label="Retry" disabled={busy} onPress={() => void send(draftId, [target.accountId])} />
              ) : (
                <Word tone={target.state === "published" ? "good" : "working"}>{target.state === "published" ? "Published" : "Publishing"}</Word>
              )}
            </View>
          ))}
        </View>
      ) : null}

      {error ? (
        <Body testID="draft-error" tone="danger" accessibilityLiveRegion="polite">
          {error}
        </Body>
      ) : null}

      {selected.length > 0 && !wide ? (
        <View style={{ gap: 16, alignItems: "stretch" }}>
          <Button
            testID="draft-preview"
            variant="ghost"
            label={showPreview ? "Hide previews" : `Preview across ${selected.length} account${selected.length === 1 ? "" : "s"}`}
            style={{ alignSelf: "flex-start", marginLeft: -10 }}
            onPress={() => setShowPreview((prev) => !prev)}
          />
          {showPreview ? <View style={{ gap: 28 }}>{previews}</View> : null}
        </View>
      ) : null}
    </KeyboardAwareScrollView>
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar back="cross" backTestID="close-draft" onBack={() => router.back()}>
        {done ? null : <Button testID="save-draft" variant="ghost" label="Save" disabled={!canSave} onPress={() => void saveAndClose()} />}
        {draftId !== null && !sending ? <Button testID="delete-draft" variant="ghost" label="Delete" disabled={busy} onPress={confirmDelete} /> : null}
      </Bar>
      <View style={{ flex: 1, flexDirection: "row" }}>
        <View style={{ flex: 1 }}>{form}</View>
        {wide && previews.length > 0 ? (
          <View style={{ flex: 1, borderLeftWidth: 1, borderLeftColor: c.border }}>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: PAD, gap: 28, paddingBottom: 32 }}>
              {previews}
            </ScrollView>
          </View>
        ) : null}
      </View>
      {done ? null : (
        // Schedule and Publish ride on top of the keyboard, so they are always one tap away.
        <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
          <View onLayout={(event) => setFooter(event.nativeEvent.layout.height)} style={{ gap: 8, paddingHorizontal: PAD, paddingTop: 10, paddingBottom: 12 + insets.bottom, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.bg }}>
            {showSchedule && !locked ? (
              <View accessibilityLabel="Publish automatically" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {(
                  [
                    ["In 1 hour", () => Date.now() + 3_600_000],
                    ["In 3 hours", () => Date.now() + 3 * 3_600_000],
                    ["Tomorrow 09:00", () => tomorrowAt(9)],
                    ["Tomorrow 18:00", () => tomorrowAt(18)],
                  ] as const
                ).map(([label, at], index) => (
                  <Button key={label} oneLine testID={`schedule-${index}`} label={label} disabled={busy} style={{ flexGrow: 1, flexBasis: wide ? 120 : "45%" }} onPress={() => void scheduleAt(at())} />
                ))}
              </View>
            ) : null}
            {scheduled ? (
              <View testID="draft-scheduled" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 8 }}>
                  <Strong>Scheduled</Strong>
                  <Num size={14}>{formatWhen(scheduled)}</Num>
                </View>
                <Button testID="cancel-schedule" variant="ghost" label="Cancel" accessibilityLabel="Cancel the schedule" disabled={busy} onPress={() => void clearSchedule()} />
              </View>
            ) : null}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <Button oneLine testID="schedule-draft" icon="clock" label="Schedule" disabled={!canPublish} style={wide ? { minWidth: 150 } : { flex: 1 }} onPress={() => setShowSchedule((prev) => !prev)} />
              <Button oneLine testID="publish-draft" variant="primary" label={failed ? "Try again" : "Publish"} disabled={!canPublish} style={wide ? { minWidth: 150 } : { flex: 1 }} onPress={() => void confirmPublish()} />
            </View>
          </View>
        </KeyboardStickyView>
      )}
      {editing && edited ? (
        <MediaEditor
          key={editing.key}
          source={edited.original ?? null}
          loadError={editing.loadError}
          initial={edited.edit}
          onCancel={() => setEditing(null)}
          onDone={(edit) => applyEdit(editing.key, edit)}
        />
      ) : null}
    </View>
  );
}

/** Two of these stand on top of each other at the end of the row of pictures. */
function MediaButton({ icon, label, disabled, onPress, testID }: { icon: "image" | "camera"; label: string; disabled: boolean; onPress: () => void; testID: string }) {
  const c = useColors();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => [{ width: 48, height: 48, alignItems: "center", justifyContent: "center", backgroundColor: c.secondary, opacity: disabled ? 0.5 : pressed ? 0.7 : 1 }, corner]}
    >
      <Icon name={icon} color={c.soft} />
    </Pressable>
  );
}
