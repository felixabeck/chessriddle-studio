import { Alert, Group, Loader, Stack, Text } from "@mantine/core";
import { useAtom } from "jotai";
import { useTranslation } from "react-i18next";
import useSWRImmutable from "swr/immutable";
import { useInstalledSpeech } from "@/components/assistant/SpeechDownloads";
import { speechCatalog } from "@/components/assistant/coachReading";
import { SpeechEntryCard } from "@/components/assistant/SpeechEntryCard";
import { coachReadAloudAtom } from "@/state/atoms";
import type { CoachReadAloud } from "@/state/preferenceSchemas";
import { helperFor, isInstalled } from "@/utils/coach/speechCatalog";
import { CatalogVerificationError } from "@/utils/signedCatalog";
import SettingsSelect from "../SettingsSelect";

/** "Read answers aloud": never, when the question was asked by voice, always. */
export function CoachReadAloudSelect() {
  const { t } = useTranslation();
  const [value, setValue] = useAtom(coachReadAloudAtom);
  return (
    <SettingsSelect
      data={[
        { label: t("Settings.Coach.ReadAloud.Never"), value: "never" },
        { label: t("Settings.Coach.ReadAloud.Voice"), value: "voice" },
        { label: t("Settings.Coach.ReadAloud.Always"), value: "always" },
      ]}
      allowDeselect={false}
      value={value}
      onChange={(next) => setValue(next as CoachReadAloud)}
    />
  );
}

/**
 * The Coach voice's downloads: the speech program for this system, the speech recognizer and every
 * language's voice, each with its size, credit, Install and Remove.
 */
export function CoachVoiceDownloads() {
  const { t } = useTranslation();
  const { data: catalog, error } = useSWRImmutable("speech_catalog", speechCatalog);
  const installed = useInstalledSpeech();

  if (error) {
    return (
      <Alert color="warning" role="alert">
        {t(
          error instanceof CatalogVerificationError
            ? "CoachVoice.CatalogUnverified"
            : "CoachVoice.CatalogUnavailable",
        )}
      </Alert>
    );
  }
  if (installed.error) {
    return (
      <Alert color="warning" role="alert">
        {t("CoachVoice.InstalledUnavailable")}
      </Alert>
    );
  }
  if (!catalog || !installed.data) {
    return (
      <Group role="status" gap="xs">
        <Loader size="sm" />
      </Group>
    );
  }
  const helper = helperFor(catalog);
  const entries = [
    ...(helper ? [helper] : []),
    ...catalog.filter((entry) => entry.kind === "recognizer"),
    ...catalog.filter((entry) => entry.kind === "voice"),
  ];
  return (
    <Stack gap="xs" data-testid="coach-voice-downloads">
      {!helper && (
        <Text size="xs" c="dimmed">
          {t("CoachVoice.NoHelperForSystem")}
        </Text>
      )}
      {entries.map((entry) => (
        <SpeechEntryCard
          key={entry.id}
          entry={entry}
          installed={isInstalled(entry, installed.data ?? [])}
          onChanged={() => installed.mutate()}
        />
      ))}
    </Stack>
  );
}
