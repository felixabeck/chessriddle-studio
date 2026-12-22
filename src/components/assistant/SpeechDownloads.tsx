import { Stack, Text } from "@mantine/core";
import useSWR from "swr";
import { tauri } from "@/platform/tauri";
import { isInstalled, type SpeechCatalogEntry } from "@/utils/coach/speechCatalog";
import { SpeechEntryRow } from "./SpeechEntryRow";

/** The installed speech downloads: one list for the settings, the answers and the reading bar. */
export function useInstalledSpeech() {
  return useSWR("speech_installed", () => tauri.speechInstalled());
}

/** What the Coach's voice needs first, each with its download; `onReady` runs once all is there. */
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
  const installed = useInstalledSpeech();
  return (
    <Stack gap={0} data-testid={testId}>
      <Text size="xs">{label}</Text>
      {entries.map((entry) => (
        <SpeechEntryRow
          key={entry.id}
          entry={entry}
          installed={isInstalled(entry, installed.data ?? [])}
          onChanged={async () => {
            const present = (await installed.mutate()) ?? [];
            if (entries.every((needed) => isInstalled(needed, present))) onReady();
          }}
        />
      ))}
    </Stack>
  );
}
