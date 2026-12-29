import { Stack, Text } from "@mantine/core";
import { useEffect, useEffectEvent } from "react";
import useSWR from "swr";
import type { SpeechArtefact } from "@/bindings";
import { warn } from "@/platform/native";
import { tauri } from "@/platform/tauri";
import { isInstalled, type SpeechCatalogEntry } from "@/utils/coach/speechCatalog";
import { SpeechEntryRow } from "./SpeechEntryRow";

/** The installed speech downloads: one list for the settings, the answers and the reading bar. */
export function useInstalledSpeech() {
  return useSWR("speech_installed", () => tauri.speechInstalled());
}

/**
 * What the Coach's voice needs first, each with its download. `onReady` runs once all is there while
 * this is shown, wherever it was installed: under another answer or in the settings too.
 */
export function SpeechDownloads({
  label,
  entries,
  onReady,
  testId,
}: {
  label: string;
  entries: readonly SpeechCatalogEntry[];
  onReady: () => void;
  testId: string;
}) {
  const { data: listed, mutate } = useInstalledSpeech();
  const settle = useEffectEvent((present: readonly SpeechArtefact[]) => {
    if (entries.every((entry) => isInstalled(entry, present))) onReady();
  });
  // The shared list only says when to look: it may be older than the check that found these entries
  // missing, and acting on it would ask for them again without end.
  useEffect(() => {
    let shown = true;
    tauri.speechInstalled().then(
      (present) => {
        if (shown) settle(present);
      },
      (error: unknown) => warn(`the installed speech downloads are not known: ${String(error)}`),
    );
    return () => {
      shown = false;
    };
  }, [listed]);
  return (
    <Stack gap={0} data-testid={testId}>
      <Text size="xs">{label}</Text>
      {entries.map((entry) => (
        <SpeechEntryRow
          key={entry.id}
          entry={entry}
          installed={isInstalled(entry, listed ?? [])}
          onChanged={() => mutate()}
        />
      ))}
    </Stack>
  );
}
