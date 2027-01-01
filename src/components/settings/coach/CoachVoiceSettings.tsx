import { Alert, Button, Group, Loader, Stack, Text } from "@mantine/core";
import { useAtom, useAtomValue, useStore as useAtomStore } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import useSWRImmutable from "swr/immutable";
import { CoachVoiceOffer } from "@/components/assistant/CoachVoiceOffer";
import { useInstalledSpeech } from "@/components/assistant/SpeechDownloads";
import { offerVoice, speechCatalog } from "@/components/assistant/coachReading";
import { languageName, SpeechEntryRow, voiceChoice } from "@/components/assistant/SpeechEntryRow";
import { coachReadAloudAtom, coachVoicesAtom } from "@/state/atoms";
import type { CoachReadAloud } from "@/state/preferenceSchemas";
import {
  helperFor,
  isInstalled,
  type SpeechCatalogEntry,
  voiceFor,
  voicesOf,
} from "@/utils/coach/speechCatalog";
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

/** Why the signed voice list is missing. */
function CatalogProblem({ error }: { error: unknown }) {
  const { t } = useTranslation();
  return t(
    error instanceof CatalogVerificationError
      ? "CoachVoice.CatalogUnverified"
      : "CoachVoice.CatalogUnavailable",
  );
}

/**
 * Who reads aloud, for each language with more than one voice; one that is not installed takes over
 * after its download.
 */
export function CoachVoiceSelect() {
  const { t, i18n } = useTranslation();
  const { data: catalog, error } = useSWRImmutable("speech_catalog", speechCatalog);
  const installed = useInstalledSpeech();
  const chosen = useAtomValue(coachVoicesAtom);
  const store = useAtomStore();
  // Plain text: the downloads below raise the alert for the same list.
  if (error)
    return (
      <Text size="xs" c="dimmed">
        <CatalogProblem error={error} />
      </Text>
    );
  if (installed.error)
    return (
      <Text size="xs" c="dimmed">
        {t("CoachVoice.InstalledUnavailable")}
      </Text>
    );
  if (!catalog || !installed.data)
    return (
      <Group role="status" gap="xs">
        <Loader size="sm" />
      </Group>
    );
  const installedVoices = installed.data;
  const languages = new Set(
    catalog.flatMap((entry) => (entry.kind === "voice" ? [entry.language.split("-")[0]] : [])),
  );
  return (
    <Stack gap="xs">
      {[...languages].flatMap((language) => {
        const voices = voicesOf(catalog, language);
        const current = voiceFor(
          voices,
          language,
          i18n.language,
          chosen[language],
          installedVoices,
        );
        if (!current || voices.length < 2) return [];
        return (
          <SettingsSelect
            key={language}
            aria-label={`${t("Settings.Coach.Voice")}: ${languageName(language, i18n.language)}`}
            label={languageName(language, i18n.language)}
            data={[...new Set(voices.map((voice) => voice.language))].map((region) => ({
              group: languageName(region, i18n.language),
              items: voices
                .filter((voice) => voice.language === region)
                .map((voice) => ({
                  value: voice.id,
                  label: voiceChoice(t, voice, isInstalled(voice, installedVoices), i18n.language),
                })),
            }))}
            allowDeselect={false}
            value={current.id}
            onChange={(id) => {
              const voice = voices.find((entry) => entry.id === id);
              if (voice) offerVoice(store, { language, voice, current });
            }}
          />
        );
      })}
      <CoachVoiceOffer />
    </Stack>
  );
}

/**
 * The Coach voice's downloads, one line each: the speech program for this system, the speech
 * recognizer and the installed voices; the other voices on request.
 */
export function CoachVoiceDownloads() {
  const { t } = useTranslation();
  const { data: catalog, error } = useSWRImmutable("speech_catalog", speechCatalog);
  const installed = useInstalledSpeech();
  const [showAll, setShowAll] = useState(false);

  if (error) {
    return (
      <Alert color="warning" role="alert">
        <CatalogProblem error={error} />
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
  const present = installed.data;
  const voices = catalog.filter((entry) => entry.kind === "voice");
  const more = voices.filter((voice) => !isInstalled(voice, present));
  const row = (entry: SpeechCatalogEntry) => (
    <SpeechEntryRow
      key={entry.id}
      entry={entry}
      installed={isInstalled(entry, present)}
      onChanged={() => installed.mutate()}
    />
  );
  return (
    <div data-testid="coach-voice-downloads" data-full-width>
      {helper ? (
        row(helper)
      ) : (
        <Text size="xs" c="dimmed">
          {t("CoachVoice.NoHelperForSystem")}
        </Text>
      )}
      {catalog.filter((entry) => entry.kind === "recognizer").map(row)}
      {voices.filter((voice) => isInstalled(voice, present)).map(row)}
      {showAll && more.map(row)}
      {!showAll && more.length > 0 && (
        <Button size="compact-xs" variant="subtle" mt={6} onClick={() => setShowAll(true)}>
          {t("CoachVoice.MoreVoices", { total: more.length })}
        </Button>
      )}
    </div>
  );
}
