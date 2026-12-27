import type { WidgetTaskHandlerProps } from "react-native-android-widget";
import type { Colors } from "@/theme";
import { loadPicture, loadSnapshot, type HomeSnapshot } from "./snapshot";
import {
  GoalsWidget,
  InboxWidget,
  LatestPostWidget,
  MixWidget,
  PlatformsWidget,
  PulseWidget,
  SetupWidget,
  THEMES,
  ViewsWidget,
} from "./widgets";

/** Names match `widgets[].name` in app.config.ts. */
export const HOME_WIDGETS = ["Views", "Mix", "Pulse", "Platforms", "Goals", "Inbox", "LatestPost"] as const;

const RENDERERS = {
  Views: ViewsWidget,
  Mix: MixWidget,
  Pulse: PulseWidget,
  Platforms: PlatformsWidget,
  Goals: GoalsWidget,
  Inbox: InboxWidget,
} as const;

function draw(name: string, size: { width: number; height: number }, snapshot: HomeSnapshot | null, picture: string | null, c: Colors) {
  if (snapshot === null) return <SetupWidget {...size} c={c} />;
  if (name === "LatestPost") return <LatestPostWidget {...size} c={c} snapshot={snapshot} picture={picture} />;
  const Widget = RENDERERS[name as keyof typeof RENDERERS] ?? ViewsWidget;
  return <Widget {...size} c={c} snapshot={snapshot} />;
}

/** Both themes at once: Android keeps the two and switches with the phone, also while the app is closed. */
export function renderHomeWidget(name: string, { width, height }: { width: number; height: number }, snapshot: HomeSnapshot | null, picture: string | null) {
  const size = { width, height };
  return { light: draw(name, size, snapshot, picture, THEMES.light), dark: draw(name, size, snapshot, picture, THEMES.dark) };
}

/** Runs headless when Android adds, resizes or refreshes a widget (every 30 minutes). */
export async function widgetTaskHandler(props: WidgetTaskHandlerProps) {
  const { widgetInfo } = props;
  switch (props.widgetAction) {
    case "WIDGET_ADDED":
    case "WIDGET_UPDATE":
    case "WIDGET_RESIZED": {
      const snapshot = await loadSnapshot();
      props.renderWidget(renderHomeWidget(widgetInfo.widgetName, widgetInfo, snapshot, await loadPicture(snapshot)));
      break;
    }
    default:
      break;
  }
}
