import { Button, Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "@/components/common/ExternalLink";
import ProgressButton from "@/components/common/ProgressButton";
import { runUnlessCancelled } from "@/components/files/notifyError";
import { cancelDownloadJob, useDownloadJob } from "@/hooks/downloadJobs";
import { formatBytes } from "@/utils/format";
import {
  installSpeechEntry,
  removeSpeechEntry,
  type SpeechCatalogEntry,
  speechProgressId,
  type SpeechVoiceEntry,
} from "@/utils/coach/speechCatalog";
import classes from "./SpeechEntryRow.module.css";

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

/** A voice in a list to choose from; one that is not `installed` names its download's size. */
export function voiceChoice(
  t: TFunction,
  voice: SpeechVoiceEntry,
  installed: boolean,
  uiLanguage: string,
): string {
  const name = voiceName(t, voice);
  return installed ? name : `${name} · ${formatBytes(voice.size, uiLanguage, 0)}`;
}

/** Install with its progress and cancel, as wide as its label until it runs. */
export function SpeechInstallButton({
  entry,
  busy,
  onInstall,
}: {
  entry: SpeechCatalogEntry;
  busy: boolean;
  onInstall: () => void;
}) {
  const { t } = useTranslation();
  const progressId = speechProgressId(entry);
  return (
    <ProgressButton
      id={progressId}
      compact
      labels={{
        action: t("Common.Install"),
        inProgress: t("Common.Downloading"),
        finalizing: t("Common.Extracting"),
      }}
      onClick={onInstall}
      onCancel={() => cancelDownloadJob(progressId, t("Common.Error"))}
      clearOnCancel={false}
      inProgress={busy}
      // The caller knows when its install has settled.
      setInProgress={() => {}}
    />
  );
}

/**
 * One download of the Coach voice (the speech program, a voice or the speech recognizer) on one
 * line: its name, size and credit, and Install or Remove.
 */
export function SpeechEntryRow({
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
  const [changing, setChanging] = useState(false);
  const hasJob = useDownloadJob(speechProgressId(entry));
  const title =
    entry.kind === "helper"
      ? t("CoachVoice.Download.Helper")
      : entry.kind === "recognizer"
        ? t("CoachVoice.Download.Recognizer")
        : t("CoachVoice.Download.Voice", {
            language: languageName(entry.language, i18n.language),
            name: voiceName(t, entry),
          });
  const change = (action: (entry: SpeechCatalogEntry) => Promise<void>) => {
    setChanging(true);
    void runUnlessCancelled(
      t("Common.Error"),
      async () => {
        await action(entry);
        await onChanged();
      },
      "files",
    ).finally(() => setChanging(false));
  };
  return (
    <div className={classes.row} data-testid="speech-entry-row" data-speech-entry={entry.id}>
      <div className={classes.name}>
        <Text size="sm">{title}</Text>
        <Text size="xs" c="dimmed">
          {formatBytes(entry.size, i18n.language, 0)}
          {entry.kind !== "helper" && (
            <>
              {" · "}
              {t("CoachVoice.Download.Credit", { author: entry.credit.author })}{" "}
              <ExternalLink href={entry.credit.license.url} size="xs" underline="always">
                {entry.credit.license.name}
              </ExternalLink>
            </>
          )}
        </Text>
      </div>
      <div className={classes.action}>
        {installed ? (
          <Button
            size="xs"
            variant="subtle"
            color="danger"
            loading={changing}
            aria-label={`${t("Common.Remove")}: ${title}`}
            onClick={() => change(removeSpeechEntry)}
          >
            {t("Common.Remove")}
          </Button>
        ) : (
          <SpeechInstallButton
            entry={entry}
            busy={changing || hasJob}
            onInstall={() => change(installSpeechEntry)}
          />
        )}
      </div>
    </div>
  );
}
