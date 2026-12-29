import { Group, Stack, Text } from "@mantine/core";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { Volume2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import type { PersonalAnswerMessage } from "@/state/personalCoach";
import {
  coachReadingAtom,
  coachReadingProblemAtom,
  readAnswer,
  settleSpeechDownloads,
  stopReading,
} from "./coachReading";
import { voiceInputAtom } from "./coachVoiceInput";
import { SpeechDownloads } from "./SpeechDownloads";
import { languageName } from "./SpeechEntryRow";

/**
 * Reading one completed answer aloud (O8): the speaker button starts it, and stops it while it
 * reads; it is off while a question is dictated: a reading would end that or talk into
 * the microphone. The other controls are in
 * `CoachReadingBar`. Why it cannot read shows here: no voice for the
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
  const dictating = useAtomValue(voiceInputAtom).kind !== "idle";
  const mine = reading?.messageId === message.id;
  const myProblem = problem?.messageId === message.id ? problem.problem : null;
  const start = () => void readAnswer(store, message, question, i18n.language);

  return (
    // Lined up with the answer's text, like its status line.
    <Stack gap={4} className={coachClasses.status} data-testid="coach-read-aloud">
      <Group gap={2}>
        <IconAction
          size="sm"
          variant={mine ? "light" : "subtle"}
          label={mine ? t("CoachVoice.Stop") : t("CoachVoice.Read")}
          disabled={dictating}
          onClick={mine ? () => stopReading(store) : start}
          data-testid="coach-read-aloud-start"
        >
          <Volume2 size="0.9rem" />
        </IconAction>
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
        <SpeechDownloads
          label={t("CoachVoice.NeedsDownload")}
          entries={myProblem.entries}
          onReady={() => settleSpeechDownloads(store)}
          testId="coach-read-aloud-downloads"
        />
      )}
    </Stack>
  );
}
