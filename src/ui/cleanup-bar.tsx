import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { View } from "react-native";
import { api } from "../../convex/_generated/api";
import { bytesLabel } from "@shared/format";
import { Button } from "./button";
import { Chips } from "./chips";
import { Body } from "./text";

/** Unused uploads: when they are deleted, how much is waiting, and a button to delete them now. `onlyWithFiles` hides it until something waits. */
export function CleanupBar({ onlyWithFiles = false }: { onlyWithFiles?: boolean }) {
  const cleanup = useQuery(api.media.cleanup, {});
  const setCleanup = useMutation(api.media.setCleanup);
  const cleanupNow = useMutation(api.media.cleanupNow);
  const [busy, setBusy] = useState(false);
  if (!cleanup || (onlyWithFiles && cleanup.files === 0)) return null;

  const options = [...cleanup.options.map((days) => ({ value: days, label: days === 1 ? "1 day" : `${days} days` })), { value: 0, label: "By hand" }];
  const waiting =
    cleanup.files === 0
      ? "No unused files."
      : `${cleanup.files}${cleanup.more ? "+" : ""} unused ${cleanup.files === 1 ? "file" : "files"}, ${bytesLabel(cleanup.bytes)}.`;

  return (
    <View testID="cleanup-bar" style={{ gap: 4, paddingTop: 28 }}>
      <Body>Delete unused images and videos after</Body>
      <Chips
        label="Delete after"
        testIDPrefix="cleanup-after"
        options={options}
        value={cleanup.afterDays ?? 0}
        onChange={(days) => void setCleanup({ afterDays: days === 0 ? null : days })}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 }}>
        <Body testID="cleanup-waiting" tone="soft" style={{ flex: 1 }}>
          {waiting}
        </Body>
        {cleanup.files > 0 ? (
          <Button
            testID="cleanup-now"
            label="Delete now"
            disabled={busy}
            onPress={() => {
              setBusy(true);
              void cleanupNow({}).finally(() => setBusy(false));
            }}
          />
        ) : null}
      </View>
    </View>
  );
}
