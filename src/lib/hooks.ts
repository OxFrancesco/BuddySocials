import { useEffect, useState } from "react";
import { useSafeAreaFrame, useSafeAreaInsets } from "react-native-safe-area-context";
import { dayKey } from "@shared/format";
import { WIDE } from "@/theme";

/** Today's UTC day key, refreshed when the day rolls over. */
export function useToday(): string {
  const [today, setToday] = useState(() => dayKey(Date.now()));
  useEffect(() => {
    const now = Date.now();
    const nextMidnight = Date.parse(`${dayKey(now)}T00:00:00.000Z`) + 86_400_000;
    const timer = setTimeout(() => setToday(dayKey(Date.now())), nextMidnight - now + 1000);
    return () => clearTimeout(timer);
  }, [today]);
  return today;
}

/** Wall clock rounded to the hour so time-bounded queries keep a stable cache key. */
export function useHour(): number {
  const [hour, setHour] = useState(() => Math.floor(Date.now() / 3_600_000) * 3_600_000);
  useEffect(() => {
    const timer = setTimeout(() => setHour(Math.floor(Date.now() / 3_600_000) * 3_600_000), hour + 3_600_000 - Date.now() + 1000);
    return () => clearTimeout(timer);
  }, [hour]);
  return hour;
}

/** Ticks every minute for relative timestamps. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * What a tab's page has to leave free at its bottom. Closed, the tab bar already stands on the phone's own bar. Open, the
 * tabs are on the side and the page runs under the taskbar.
 */
export function useGround(): number {
  const insets = useSafeAreaInsets();
  return useWide() ? insets.bottom : 0;
}

/** The app's own width. Turned sideways, Android's buttons take a strip of the window, and that strip isn't ours. */
export function useAppWidth(): number {
  return useSafeAreaFrame().width;
}

export function useWide(): boolean {
  return useAppWidth() >= WIDE;
}
