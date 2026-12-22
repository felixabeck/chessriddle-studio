import { Button, Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import CatalogDownloadCard from "@/components/common/CatalogDownloadCard";
import { ExternalLink } from "@/components/common/ExternalLink";
import { runUnlessCancelled } from "@/components/files/notifyError";
import { formatBytes } from "@/utils/format";
import {
  installSpeechEntry,
  removeSpeechEntry,
  type SpeechCatalogEntry,
  speechProgressId,
  type SpeechVoiceEntry,
} from "@/utils/coach/speechCatalog";

/** A language's name in the app's language: "German" for "de". */
export function languageName(language: string, uiLanguage: string): string {
  try {
    return new Intl.DisplayNames([uiLanguage], { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}

/** A voice as the player chooses it: "Norman, male". */
export function voiceName(t: TFunction, voice: Pick<SpeechVoiceEntry, "name" | "gender">): string {
  switch (voice.gender) {
    case "male":
      return t("CoachVoice.VoiceName.Male", { name: voice.name });
    case "female":
      return t("CoachVoice.VoiceName.Female", { name: voice.name });
    case undefined:
      return voice.name;
  }
}

/**
 * One download of the Coach voice (the speech program, a voice or the speech recognizer) with its
 * size, its credit and Install; an installed one can be removed.
 */
export function SpeechEntryCard({
  entry,
  installed,
  onChanged,
}: {
  entry: SpeechCatalogEntry;
  installed: boolean;
  /** Called after an install or a removal, to read the installed list again. */
  onChanged: () => Promise<unknown>;
}) {
  const { t, i18n } = useTranslation();
  const [removing, setRemoving] = useState(false);
  const title =
    entry.kind === "helper"
      ? t("CoachVoice.Download.Helper")
      : entry.kind === "recognizer"
        ? t("CoachVoice.Download.Recognizer")
        : t("CoachVoice.Download.Voice", {
            language: languageName(entry.language, i18n.language),
            name: voiceName(t, entry),
          });
  const description =
    entry.kind === "helper"
      ? t("CoachVoice.Download.HelperDescription")
      : entry.kind === "recognizer"
        ? t("CoachVoice.Download.RecognizerDescription")
        : t("CoachVoice.Download.VoiceDescription");
  const credit =
    entry.kind === "helper" ? null : (
      <Text size="xs" c="dimmed">
        {t("CoachVoice.Download.Credit", { author: entry.credit.author })}{" "}
        <ExternalLink href={entry.credit.license.url} size="xs">
          {entry.credit.license.name}
        </ExternalLink>
      </Text>
    );
  return (
    <div data-testid="speech-entry-card" data-speech-entry={entry.id}>
      <CatalogDownloadCard
        item={{ title, description }}
        kindLabel={t("CoachVoice.Download.Kind")}
        stats={[{ label: t("Common.Size"), value: formatBytes(entry.size) }]}
        credit={credit}
        extra={
          installed ? (
            <Button
              size="compact-xs"
              variant="subtle"
              color="danger"
              loading={removing}
              onClick={() => {
                setRemoving(true);
                void runUnlessCancelled(
                  t("Common.Error"),
                  async () => {
                    await removeSpeechEntry(entry);
                    await onChanged();
                  },
                  "files",
                ).finally(() => setRemoving(false));
              }}
            >
              {t("Common.Remove")}
            </Button>
          ) : undefined
        }
        progressId={speechProgressId(entry)}
        initInstalled={installed}
        archive={{
          run: async () => {
            await installSpeechEntry(entry);
            await onChanged();
          },
        }}
        errorDomain="files"
      />
    </div>
  );
}
