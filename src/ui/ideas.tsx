import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import * as WebBrowser from "expo-web-browser";
import { router } from "expo-router";
import { useState } from "react";
import { Alert, Pressable, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { KIND_LABEL, MAX_PRODUCTS, settleOverview, shortCount, type AgentKind } from "@shared/agent";
import { PLATFORM_LABEL } from "@shared/platforms";
import { api } from "../../convex/_generated/api";
import { useNow } from "@/lib/hooks";
import { color, font } from "@/theme";
import { Button } from "./button";
import { Chips } from "./chips";
import { PlatformLogo } from "./platform-logo";
import { Body, Display, Label } from "./text";

type Overview = ReturnType<typeof settleOverview<NonNullable<FunctionReturnType<typeof api.agent.overview>>>>;
type Product = Overview["products"][number];
type Trend = Product["trends"][number];
type AgentPost = Overview["posts"][number];

const message = (error: unknown) => (error instanceof Error ? (/Uncaught Error: ([^\n]+)/.exec(error.message)?.[1] ?? "Something went wrong. Try again.") : "Something went wrong. Try again.");

/** Runs a request and shows the server's reason when it refuses. */
async function ask(work: Promise<unknown>): Promise<boolean> {
  try {
    await work;
    return true;
  } catch (error) {
    Alert.alert(message(error));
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
    await ask(
      add({ url }).then((id) => {
        setUrl("");
        onAdded(id);
      }),
    );
    setBusy(false);
  };
  return (
    <View style={{ gap: 12 }}>
      <TextInput
        testID="product-url"
        accessibilityLabel="Website or app link"
        placeholder="Website or app link"
        placeholderTextColor={color.faint}
        value={url}
        onChangeText={setUrl}
        onSubmitEditing={() => void submit()}
        autoCapitalize="none"
        autoCorrect={false}
        inputMode="url"
        returnKeyType="go"
        style={{ height: 48, borderWidth: 2, borderColor: color.fg, paddingHorizontal: 12, color: color.fg, fontFamily: font.mono, fontSize: 14 }}
      />
      <Button testID="add-product" variant="primary" label={busy ? "Adding" : "Find ideas"} disabled={busy || !url.trim()} onPress={() => void submit()} style={{ alignSelf: "flex-start" }} />
    </View>
  );
}

function SourcePost({ post }: { post: Trend["posts"][number] }) {
  const facts = [post.author ? `@${post.author.replace(/^@/, "")}` : null, post.views !== undefined ? `${shortCount(post.views)} views` : null].filter(Boolean).join(" · ");
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open on ${PLATFORM_LABEL[post.platform]}: ${post.text}`}
      onPress={() => void WebBrowser.openBrowserAsync(post.url)}
      style={({ pressed }) => ({ flexDirection: "row", gap: 10, paddingVertical: 10, borderTopWidth: 1, borderTopColor: color.line, opacity: pressed ? 0.6 : 1 })}
    >
      <View style={{ paddingTop: 3 }}>
        <PlatformLogo platform={post.platform} size={14} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Body numberOfLines={2} style={{ fontSize: 12, lineHeight: 18 }}>
          {post.text}
        </Body>
        {facts ? <Label tone="faint">{facts}</Label> : null}
      </View>
    </Pressable>
  );
}

function TrendCard({ product, trend, making }: { product: Product; trend: Trend; making: AgentKind[] }) {
  const make = useMutation(api.agent.make);
  const [asked, setAsked] = useState<AgentKind | null>(null);
  const start = async (kind: AgentKind) => {
    setAsked(kind);
    await ask(make({ productId: product._id, trendId: trend._id, kind }));
    setAsked(null);
  };
  const busy = (kind: AgentKind) => asked === kind || making.includes(kind);
  return (
    <View testID={`trend-${trend._id}`} style={{ borderWidth: 2, borderColor: color.line, padding: 16, gap: 12 }}>
      <Display size={22}>{trend.title}</Display>
      <Body style={{ fontSize: 13, lineHeight: 20 }}>{trend.angle}</Body>
      <View>
        {trend.posts.map((post) => (
          <SourcePost key={post.url} post={post} />
        ))}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        <Button testID={`make-images-${trend._id}`} size="sm" label={busy("images") ? "Making" : "Make images"} disabled={busy("images")} onPress={() => void start("images")} />
        <Button testID={`make-text-${trend._id}`} size="sm" label={busy("text") ? "Writing" : "Write posts"} disabled={busy("text")} onPress={() => void start("text")} />
      </View>
    </View>
  );
}

function MadePost({ post, title }: { post: AgentPost; title: string }) {
  const dismiss = useMutation(api.agent.dismiss);
  const ready = post.state === "ready" && post.draftId !== null;
  const state = post.state === "making" ? "Making post" : post.state === "failed" ? (post.error ?? "Failed") : "Draft ready";
  return (
    <Pressable
      testID={`made-${post._id}`}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${state}`}
      disabled={post.state === "making"}
      onPress={() => (ready ? router.push({ pathname: "/draft/[id]", params: { id: post.draftId! } }) : void ask(dismiss({ agentPostId: post._id })))}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: color.line, opacity: pressed ? 0.6 : 1 })}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Body numberOfLines={1} style={{ fontSize: 13, lineHeight: 19 }}>
          {title}
        </Body>
        <Label tone={ready ? "coral" : "dim"}>{`${KIND_LABEL[post.kind]} · ${state}`}</Label>
      </View>
      {post.state === "failed" ? <Label tone="fg">Dismiss</Label> : null}
    </Pressable>
  );
}

function ProductIdeas({ product, posts }: { product: Product; posts: AgentPost[] }) {
  const search = useMutation(api.agent.findTrends);
  const remove = useMutation(api.agent.removeProduct);
  const again = useMutation(api.agent.addProduct);
  const name = product.name ?? hostOf(product.url);
  const confirmRemove = () =>
    Alert.alert(`Remove ${name}?`, "Its ideas will be removed. Saved drafts stay in Drafts.", [
      { text: "Keep", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => void ask(remove({ productId: product._id })) },
    ]);
  const waiting = product.status === "reading" ? "Reading the page" : product.searching ? "Finding popular posts" : null;
  const problem = product.status === "failed" ? product.error : product.trendsError;
  return (
    <View style={{ gap: 16 }}>
      {product.summary ? <Body>{product.summary}</Body> : null}
      {posts.length > 0 ? (
        <View>
          {posts.map((post) => (
            <MadePost key={post._id} post={post} title={product.trends.find((trend) => trend._id === post.trendId)?.title ?? name} />
          ))}
        </View>
      ) : null}
      {waiting ? (
        <Body testID="agent-waiting" tone="dim" accessibilityLiveRegion="polite">
          {waiting}
        </Body>
      ) : null}
      {problem && !waiting ? <Body tone="coral">{problem}</Body> : null}
      {product.trends.map((trend) => (
        <TrendCard key={trend._id} product={product} trend={trend} making={posts.filter((post) => post.trendId === trend._id && post.state === "making").map((post) => post.kind)} />
      ))}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
        {waiting ? null : (
          <Button
            testID="find-trends"
            size="sm"
            variant="outline"
            label={product.status === "failed" ? "Try again" : "Refresh ideas"}
            onPress={() => void ask(product.status === "failed" ? again({ url: product.url }) : search({ productId: product._id }))}
          />
        )}
        <Button testID="remove-product" size="sm" variant="ghost" label="Remove" accessibilityLabel={`Remove ${name}`} onPress={confirmRemove} />
      </View>
    </View>
  );
}

/** What the marketing agent found and made. A finished post opens as a draft, where it is approved, scheduled or deleted. */
export function Ideas({ visible }: { visible: boolean }) {
  const now = useNow();
  const loaded = useQuery(api.agent.overview, visible ? {} : "skip");
  const data = loaded ? settleOverview(loaded, now) : null;
  const [chosen, setChosen] = useState<string | null>(null);
  if (!visible || !data) return null;
  const product = data.products.find((item) => item._id === chosen) ?? data.products[0] ?? null;
  const adding = product === null || chosen === "new";
  return (
    <KeyboardAwareScrollView testID="ideas" bottomOffset={24} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 120, gap: 16 }}>
      {data.products.length > 0 ? (
        <Chips
          scroll
          bleed={16}
          testIDPrefix="product"
          options={[
            ...data.products.map((item) => ({ value: item._id as string, label: item.name ?? hostOf(item.url) })),
            ...(data.products.length < MAX_PRODUCTS ? [{ value: "new", label: "Add" }] : []),
          ]}
          value={adding ? "new" : product._id}
          onChange={setChosen}
        />
      ) : null}
      {!data.available ? (
        <Body tone="dim">Ideas aren't available yet.</Body>
      ) : adding ? (
        <AddProduct onAdded={setChosen} />
      ) : (
        <ProductIdeas key={product._id} product={product} posts={data.posts.filter((post) => post.productId === product._id)} />
      )}
    </KeyboardAwareScrollView>
  );
}
