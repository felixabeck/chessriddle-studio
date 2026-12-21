import { Group, Stack, Text } from "@mantine/core";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { Pause, Play, SkipForward, Square, Volume2 } from "lucide-react";
import useSWR from "swr";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import { tauri } from "@/platform/tauri";
import type { PersonalAnswerMessage } from "@/state/personalCoach";
import { isInstalled } from "@/utils/coach/speechCatalog";
import {
  coachReadingAtom,
  coachReadingProblemAtom,
  pauseReading,
  readAnswer,
  resumeReading,
  skipParagraph,
  stopReading,
} from "./coachReading";
import { languageName, SpeechEntryCard } from "./SpeechEntryCard";

/** The installed speech downloads, shared by every card and answer. */
export function useInstalledSpeech() {
  return useSWR("speech_installed", () => tauri.speechInstalled());
}

/**
 * Reading one completed answer aloud (O8): the speaker button starts it; while it reads, pause or
 * resume, skip to the next paragraph and stop. Why it cannot read shows here: no voice for the
 * answer's language, or the downloads it needs first.
 */
export function CoachReadAloud({
  message,
  question,
}: {
  message: PersonalAnswerMessage;
  /** The question the answer is for: its language counts when the answer's cannot be told. */
  question: string | null;
}) {
  const { t, i18n } = useTranslation();
  const store = useAtomStore();
  const reading = useAtomValue(coachReadingAtom);
  const problem = useAtomValue(coachReadingProblemAtom);
  const installed = useInstalledSpeech();
  const mine = reading?.messageId === message.id ? reading : null;
  const myProblem = problem?.messageId === message.id ? problem.problem : null;
  const start = () => void readAnswer(store, message, question, i18n.language);

  return (
    // Lined up with the answer's text, like its status line.
    <Stack gap={4} className={coachClasses.status} data-testid="coach-read-aloud">
      <Group gap={2}>
        {!mine && (
          <IconAction
            size="sm"
            variant="subtle"
            label={t("CoachVoice.Read")}
            onClick={start}
            data-testid="coach-read-aloud-start"
          >
            <Volume2 size="0.9rem" />
          </IconAction>
        )}
        {mine && (
          <>
            {mine.status === "paused" ? (
              <IconAction
                size="sm"
                variant="subtle"
                label={t("CoachVoice.Resume")}
                onClick={() => resumeReading(store)}
              >
                <Play size="0.9rem" />
              </IconAction>
            ) : (
              <IconAction
                size="sm"
                variant="subtle"
                label={t("CoachVoice.Pause")}
                pending={mine.status === "preparing"}
                onClick={() => pauseReading(store)}
                data-testid="coach-read-aloud-pause"
              >
                <Pause size="0.9rem" />
              </IconAction>
            )}
            <IconAction
              size="sm"
              variant="subtle"
              label={t("CoachVoice.Skip")}
              disabled={mine.status === "preparing"}
              onClick={() => skipParagraph(store)}
            >
              <SkipForward size="0.9rem" />
            </IconAction>
            <IconAction
              size="sm"
              variant="subtle"
              label={t("CoachVoice.Stop")}
              onClick={() => stopReading(store)}
              data-testid="coach-read-aloud-stop"
            >
              <Square size="0.9rem" />
            </IconAction>
          </>
        )}
      </Group>
      {myProblem?.kind === "noVoice" && (
        <Text size="xs" c="dimmed" data-testid="coach-read-aloud-no-voice">
          {t("CoachVoice.NoVoice", {
            language: languageName(myProblem.language, i18n.language),
          })}
        </Text>
      )}
      {myProblem?.kind === "noHelper" && (
        <Text size="xs" c="dimmed" data-testid="coach-read-aloud-no-helper">
          {t("CoachVoice.NoHelperForSystem")}
        </Text>
      )}
      {myProblem?.kind === "failed" && (
        <Text size="xs" c="danger" data-testid="coach-read-aloud-failed">
          {t("CoachVoice.Failed", { reason: myProblem.message })}
        </Text>
      )}
      {myProblem?.kind === "needsDownload" && (
        <Stack gap="xs" data-testid="coach-read-aloud-downloads">
          <Text size="xs">{t("CoachVoice.NeedsDownload")}</Text>
          {myProblem.entries.map((entry) => (
            <SpeechEntryCard
              key={entry.id}
              entry={entry}
              installed={isInstalled(entry, installed.data ?? [])}
              onChanged={async () => {
                const now = await installed.mutate();
                // Everything there now: read the answer that asked for it.
                if (myProblem.entries.every((needed) => isInstalled(needed, now ?? []))) start();
              }}
            />
          ))}
        </Stack>
      )}
    </Stack>
  );
}
