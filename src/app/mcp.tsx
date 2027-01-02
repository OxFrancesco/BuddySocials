import { useUser } from "@clerk/expo";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { AI_LOGO, CHATGPT_LINK, claudeCodeCommand, claudeLink, mcpUrl } from "@shared/mcp";
import { convexUrl } from "@/lib/config";
import { Bar } from "@/ui/bar";
import { Button } from "@/ui/button";
import { ask } from "@/ui/dialog";
import { ArchEyes } from "@/ui/eyes";
import { arch } from "@/ui/picture";
import { Row } from "@/ui/row";
import { Body, Num } from "@/ui/text";
import { PAD, corner, useColors } from "@/theme";

type App = keyof typeof AI_LOGO;

const url = mcpUrl(convexUrl ?? "");
const CHATGPT_STEPS = [
  "Open chatgpt.com/plugins in your browser, not the ChatGPT app.",
  "Tap the plus button and choose \"Add custom MCP server\".",
  "Name it BuddySocials and paste the copied Server URL.",
  "Accept the risk warning, tap \"Create as a plugin\", and sign in to BuddySocials.",
];

function Logo({ app, size }: { app: App; size: number }) {
  const c = useColors();
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d={AI_LOGO[app].path} fill={AI_LOGO[app].color ?? c.fg} />
    </Svg>
  );
}

/** Someone in the line: another app, as tall as it is given. */
function Neighbour({ app, height }: { app: App; height: number }) {
  const c = useColors();
  return (
    <View style={{ ...arch(72), height, backgroundColor: c.accent, alignItems: "center", paddingTop: 24 }}>
      <Logo app={app} size={30} />
    </View>
  );
}

/** Copies, and says so for a moment in the button itself. */
function CopyButton({ label, text, testID }: { label: string; text: string; testID: string }) {
  const [copied, setCopied] = useState(false);
  // Keeps its size under the shorter word, so nothing around it moves.
  const [size, setSize] = useState({ width: 0, height: 0 });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <View onLayout={(event) => (copied ? undefined : setSize(event.nativeEvent.layout))} style={{ maxWidth: "100%", ...(copied ? { minWidth: size.width, minHeight: size.height } : {}) }}>
      <Button
        testID={testID}
        icon="copy"
        label={copied ? "Copied" : label}
        onPress={() => {
          void Clipboard.setStringAsync(text).then(() => {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setCopied(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 1800);
          });
        }}
      />
    </View>
  );
}

/** Puts BuddySocials in the person's own AI app, through its MCP server. */
export default function AddMcp() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress;
  const [open, setOpen] = useState<"chatgpt" | "custom" | null>(null);

  // The address is on the clipboard first, so it is there to paste wherever the page ends up.
  const visit = (link: string) =>
    void Clipboard.setStringAsync(url)
      .then(() => WebBrowser.openBrowserAsync(link))
      .catch(() => ask("Your browser didn't open, so open it and paste the copied address."));
  const toggle = (app: "chatgpt" | "custom") => setOpen((current) => (current === app ? null : app));

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <Bar title="Add MCP" back="back" backTestID="mcp-back" onBack={() => (router.canGoBack() ? router.back() : router.replace("/settings"))} />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: PAD, paddingBottom: insets.bottom + 24 }}>
        <View
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "center", gap: 6, paddingTop: 12, borderBottomWidth: 1, borderBottomColor: c.border }}
        >
          <Neighbour app="claude" height={112} />
          <ArchEyes width={104} height={152} />
          <Neighbour app="chatgpt" height={96} />
        </View>

        <Row first testID="mcp-claude" leading={<Logo app="claude" size={22} />} label="Claude" opens onPress={() => visit(claudeLink(url))} />

        <Row testID="mcp-chatgpt" leading={<Logo app="chatgpt" size={22} />} label="ChatGPT" expanded={open === "chatgpt"} onPress={() => toggle("chatgpt")} />
        {open === "chatgpt" ? (
          <View style={{ gap: 12, paddingLeft: 36, paddingBottom: 16 }}>
            {CHATGPT_STEPS.map((step, index) => (
              <View key={step} style={{ flexDirection: "row", gap: 10 }}>
                <Num size={15} tone="meta">{index + 1}</Num>
                <Body style={{ flex: 1 }}>{step}</Body>
              </View>
            ))}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <CopyButton testID="mcp-copy-chatgpt" label="Copy Server Address" text={url} />
              <Button testID="mcp-open-chatgpt" label="Open ChatGPT" onPress={() => visit(CHATGPT_LINK)} />
            </View>
          </View>
        ) : null}

        <Row testID="mcp-custom" leading={<Logo app="mcp" size={22} />} label="Custom Agent" expanded={open === "custom"} onPress={() => toggle("custom")} />
        {open === "custom" ? (
          <View style={{ gap: 12, paddingLeft: 36, paddingBottom: 16 }}>
            <View style={[{ backgroundColor: c.muted, padding: 12 }, corner]}>
              <Num testID="mcp-address" selectable>{url}</Num>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <CopyButton testID="mcp-copy-address" label="Copy Server Address" text={url} />
              <CopyButton testID="mcp-copy-command" label="Copy Claude Code Command" text={claudeCodeCommand(url)} />
            </View>
          </View>
        ) : null}

        {email ? (
          <Body tone="soft" style={{ paddingTop: 16, borderTopWidth: 1, borderTopColor: c.border }}>
            Sign in with {email}, or BuddySocials won't find your account.
          </Body>
        ) : null}
      </ScrollView>
    </View>
  );
}
