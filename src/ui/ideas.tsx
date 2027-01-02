import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import * as WebBrowser from "expo-web-browser";
import { router } from "expo-router";
import { useRef, useState, type ComponentRef, type RefObject } from "react";
import { Pressable, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { KeyboardAwareScrollView, type KeyboardAwareScrollViewRef } from "react-native-keyboard-controller";
import { ASK, KIND_LABEL, MAX_PRODUCTS, openRequests, shortCount, type AgentKind } from "@shared/agent";
import { PLATFORM_LABEL } from "@shared/platforms";
import { api } from "../../convex/_generated/api";
import { useGround } from "@/lib/hooks";
import { PAD, useColors } from "@/theme";
import { Button } from "./button";
import { Chips } from "./chips";
import { CopyButton } from "./copy-button";
import { ask } from "./dialog";
import { Field } from "./field";
import { PlatformLogo } from "./platform-logo";
import { Body, Display, Num, Small, Strong, Word } from "./text";

type Overview = NonNullable<FunctionReturnType<typeof api.agent.overview>>;
type Product = Overview["products"][number];
type Trend = Product["trends"][number];
type AgentPost = Overview["posts"][number];

const message = (error: unknown) => (error instanceof Error ? (/Uncaught Error: ([^\n]+)/.exec(error.message)?.[1] ?? "Something went wrong. Try again.") : "Something went wrong. Try again.");

/** Runs a request and shows the server's reason when it refuses. */
async function attempt(work: Promise<unknown>): Promise<boolean> {
  try {
    await work;
    return true;
  } catch (error) {
    ask(message(error));
    return false;
  }
}

function hostOf(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, "");
}

function AddProduct({ onAdded }: { onAdded: (id: string) => void }) {
  const add = useMutation(api.agent.addProduct);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!url.trim() || busy) return;
    setBusy(true);
    await attempt(
      add({ url }).then((id) => {
        setUrl("");
        onAdded(id);
      }),
    );
    setBusy(false);
  };
  return (
    <View style={{ gap: 12, alignItems: "flex-start" }}>
      <Field
        testID="product-url"
        accessibilityLabel="Website or app link"
        placeholder="Website or app link"
        value={url}
        onChangeText={setUrl}
        onSubmitEditing={() => void submit()}
        autoCapitalize="none"
        autoCorrect={false}
        inputMode="url"
        returnKeyType="go"
        style={{ alignSelf: "stretch" }}
      />
      <Button testID="add-product" variant="primary" label={ASK.add} disabled={busy || !url.trim()} onPress={() => void submit()} />
    </View>
  );
}

function SourcePost({ post, first }: { post: Trend["posts"][number]; first: boolean }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open on ${PLATFORM_LABEL[post.platform]}: ${post.text}`}
      onPress={() => void WebBrowser.openBrowserAsync(post.url)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingVertical: 8, borderTopWidth: first ? 0 : 1, borderTopColor: c.border, opacity: pressed ? 0.6 : 1 })}
    >
      <PlatformLogo platform={post.platform} size={16} />
      <View style={{ flex: 1 }}>
        <Body size={14} numberOfLines={2}>
          {post.text}
        </Body>
        {post.author || post.views !== undefined ? (
          <Small numberOfLines={1}>
            {post.author ? `@${post.author.replace(/^@/, "")}` : null}
            {post.author && post.views !== undefined ? " · " : null}
            {post.views !== undefined ? (
              <>
                <Num tone="meta">{shortCount(post.views)}</Num> views
              </>
            ) : null}
          </Small>
        ) : null}
      </View>
    </Pressable>
  );
}

type ViewRef = ComponentRef<typeof View>;

/** The button that made the last request, so the panel that answers it never covers it. */
type Pressed = RefObject<ViewRef | null>;

/** Asks for one kind of post, and says so in place. Pressing it again offers to take the request back. */
function RequestButton({ label, kind, product, trend, request, pressed }: { label: string; kind: AgentKind; product: Product; trend: Trend; request: AgentPost | undefined; pressed: Pressed }) {
  const self = useRef<ViewRef>(null);
  const make = useMutation(api.agent.make);
  const dismiss = useMutation(api.agent.dismiss);
  const [sending, setSending] = useState(false);
  // Keeps its width under the shorter word, so the button beside it stays put.
  const [width, setWidth] = useState(0);
  const requested = sending || request !== undefined;
  const press = async () => {
    if (sending) return;
    if (request) {
      ask("Cancel this request?", undefined, [
        { text: "Keep", style: "cancel" },
        { text: "Cancel request", style: "destructive", onPress: () => void attempt(dismiss({ agentPostId: request._id })) },
      ]);
      return;
    }
    pressed.current = self.current;
    setSending(true);
    await attempt(make({ productId: product._id, trendId: trend._id, kind }));
    setSending(false);
  };
  return (
    <View ref={self} collapsable={false} onLayout={(event) => (requested ? undefined : setWidth(event.nativeEvent.layout.width))} style={requested ? { minWidth: width } : undefined}>
      <Button
        testID={`make-${kind}-${trend._id}`}
        variant={requested ? "ghost" : "grey"}
        label={requested ? ASK.tapped : label}
        accessibilityLabel={requested ? `${label}, ${ASK.tapped}` : label}
        onPress={() => void press()}
      />
    </View>
  );
}

function TrendCard({ product, trend, requests, pressed }: { product: Product; trend: Trend; requests: AgentPost[]; pressed: Pressed }) {
  const c = useColors();
  const request = (kind: AgentKind) => requests.find((post) => post.kind === kind);
  return (
    <View testID={`trend-${trend._id}`} style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: 24, gap: 10 }}>
      <Display size={22}>{trend.title}</Display>
      <Body>{trend.angle}</Body>
      <View>
        {trend.posts.map((post, index) => (
          <SourcePost key={post.url} post={post} first={index === 0} />
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <RequestButton label="Make images" kind="images" product={product} trend={trend} request={request("images")} pressed={pressed} />
        <RequestButton label="Write posts" kind="text" product={product} trend={trend} request={request("text")} pressed={pressed} />
      </View>
    </View>
  );
}

function MadePost({ post, title, first }: { post: AgentPost; title: string; first: boolean }) {
  const c = useColors();
  const dismiss = useMutation(api.agent.dismiss);
  const ready = post.state === "ready" && post.draftId !== null;
  const failed = post.state === "failed";
  const state = post.state === "making" ? ASK.post : failed ? (post.error ?? "Failed") : "Draft ready";
  const words = (
    <View style={{ flex: 1, gap: 2 }}>
      <Strong numberOfLines={1}>{title}</Strong>
      <Small>{post.state === "making" ? `${KIND_LABEL[post.kind]} · ${ASK.post}` : KIND_LABEL[post.kind]}</Small>
      {failed ? (
        <Body size={14} tone="danger">
          {state}
        </Body>
      ) : null}
    </View>
  );
  const row = { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, paddingVertical: 10, borderTopWidth: first ? 0 : 1, borderTopColor: c.border } as const;
  if (!ready) {
    const label = failed ? "Dismiss" : "Cancel";
    return (
      <View testID={`made-${post._id}`} style={row}>
        {words}
        <Button testID={`dismiss-${post._id}`} label={label} accessibilityLabel={`${label} ${title}`} onPress={() => void attempt(dismiss({ agentPostId: post._id }))} />
      </View>
    );
  }
  return (
    <Pressable
      testID={`made-${post._id}`}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${state}`}
      onPress={() => router.push({ pathname: "/draft/[id]", params: { id: post.draftId! } })}
      style={({ pressed }) => ({ ...row, opacity: pressed ? 0.6 : 1 })}
    >
      {words}
      <Word tone="info">{state}</Word>
    </Pressable>
  );
}

function ProductIdeas({ product, posts, pressed }: { product: Product; posts: AgentPost[]; pressed: Pressed }) {
  const actions = useRef<ViewRef>(null);
  const search = useMutation(api.agent.findTrends);
  const remove = useMutation(api.agent.removeProduct);
  const again = useMutation(api.agent.addProduct);
  const name = product.name ?? hostOf(product.url);
  const confirmRemove = () =>
    ask(`Remove ${name}?`, "Its ideas will be removed. Saved drafts stay in Drafts.", [
      { text: "Keep", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => void attempt(remove({ productId: product._id })) },
    ]);
  const reading = product.status === "reading";
  const searching = !reading && product.searchingSince !== null;
  // A request made on a trend shows on that trend's own button, so nothing moves when it is pressed.
  const open = posts.filter((post) => post.state === "making");
  const listed = posts.filter((post) => post.state !== "making" || !product.trends.some((trend) => trend._id === post.trendId));
  const problem = product.status === "failed" ? product.error : product.trendsError;
  return (
    <View style={{ gap: 20 }}>
      {product.summary ? <Body tone="soft">{product.summary}</Body> : null}
      {listed.length > 0 ? (
        <View>
          {listed.map((post, index) => (
            <MadePost key={post._id} first={index === 0} post={post} title={product.trends.find((trend) => trend._id === post.trendId)?.title ?? name} />
          ))}
        </View>
      ) : null}
      {reading ? <Strong testID="agent-waiting">{ASK.product}</Strong> : null}
      {problem && !reading && !searching ? <Body tone="danger">{problem}</Body> : null}
      {product.trends.map((trend) => (
        <TrendCard key={trend._id} product={product} trend={trend} requests={open.filter((post) => post.trendId === trend._id)} pressed={pressed} />
      ))}
      <View ref={actions} collapsable={false} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {reading ? null : (
          <Button
            testID="find-trends"
            label={product.status === "failed" ? "Try again" : searching ? ASK.trends : ASK.again}
            disabled={searching}
            onPress={() => {
              pressed.current = actions.current;
              void attempt(product.status === "failed" ? again({ url: product.url }) : search({ productId: product._id }));
            }}
          />
        )}
        <Button testID="remove-product" variant="ghost" label="Remove" accessibilityLabel={`Remove ${name}`} onPress={confirmRemove} />
      </View>
    </View>
  );
}

/** Requests wait until the person's own agent is told about them, so this gives them the words to paste. It stands under the list, where it pushes nothing away. */
function AskAgent({ onShown }: { onShown: (top: number) => void }) {
  const self = useRef<ViewRef>(null);
  const c = useColors();
  const ground = useGround();
  return (
    <Animated.View ref={self} testID="ask-agent" entering={FadeIn.duration(180)} onLayout={() => self.current?.measureInWindow((_x, top) => onShown(top))} style={{ gap: 8, paddingHorizontal: PAD, paddingTop: 12, paddingBottom: 12 + ground, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.bg }}>
      <Body>{ASK.hint}</Body>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <CopyButton testID="copy-prompt" label={ASK.copy} text={ASK.prompt} />
        <Button testID="ideas-add-mcp" variant="ghost" label="Add MCP" onPress={() => router.push("/mcp")} />
      </View>
    </Animated.View>
  );
}

/** What the person's agent found and made. A finished post opens as a draft, where it is approved, scheduled or deleted. */
export function Ideas({ visible }: { visible: boolean }) {
  const ground = useGround();
  const data = useQuery(api.agent.overview, visible ? {} : "skip");
  const [chosen, setChosen] = useState<string | null>(null);
  const list = useRef<KeyboardAwareScrollViewRef>(null);
  const offset = useRef(0);
  const pressed = useRef<ViewRef>(null);
  /** Scrolls only as far as the panel would cover the button that was just pressed. */
  const uncover = (top: number) =>
    pressed.current?.measureInWindow((_x, y, _width, height) => {
      const covered = y + height + 12 - top;
      if (covered > 0) list.current?.scrollTo({ y: offset.current + covered, animated: true });
    });
  if (!visible || !data) return null;
  const product = data.products.find((item) => item._id === chosen) ?? data.products[0] ?? null;
  const adding = product === null || chosen === "new";
  const waiting = openRequests(data).length > 0;
  return (
    <>
      <KeyboardAwareScrollView ref={list} testID="ideas" onScroll={(event) => void (offset.current = event.nativeEvent.contentOffset.y)} scrollEventThrottle={16} bottomOffset={24} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: waiting ? 24 : 48 + ground, gap: 16, width: "100%", maxWidth: 600 }}>
        {data.products.length > 0 ? (
          <Chips
            scroll
            bleed={PAD}
            label="Product"
            testIDPrefix="product"
            options={[
              ...data.products.map((item) => ({ value: item._id as string, label: item.name ?? hostOf(item.url) })),
              ...(data.products.length < MAX_PRODUCTS ? [{ value: "new", label: "Add" }] : []),
            ]}
            value={adding ? "new" : product._id}
            onChange={setChosen}
          />
        ) : null}
        {adding ? (
          <AddProduct onAdded={setChosen} />
        ) : (
          <ProductIdeas key={product._id} product={product} posts={data.posts.filter((post) => post.productId === product._id)} pressed={pressed} />
        )}
      </KeyboardAwareScrollView>
      {waiting ? <AskAgent onShown={uncover} /> : null}
    </>
  );
}
