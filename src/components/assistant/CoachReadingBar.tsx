import { Select } from "@mantine/core";
import { useAtom, useStore as useAtomStore } from "jotai";
import { Pause, Play, SkipForward, Square } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import { coachVoicesAtom, coachVoiceSpeedAtom } from "@/state/atoms";
import { COACH_VOICE_SPEED } from "@/state/preferenceSchemas";
import {
  type CoachReading,
  pauseReading,
  resumeReading,
  skipParagraph,
  stopReading,
} from "./coachReading";
import { voiceName } from "./SpeechEntryCard";

/** Esc closes an open list; only the next one stops the reading. */
function keepEscapeInList(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Escape" && event.currentTarget.getAttribute("aria-expanded") === "true")
    event.stopPropagation();
}

/**
 * The controls of the answer being read aloud, above the composer: they stay in reach wherever the
 * transcript is scrolled to. The speed is the Coach voice's setting and applies at once.
 */
export function CoachReadingBar({
  reading,
  onVoice,
}: {
  reading: CoachReading;
  /** Another voice was chosen: reads the answer again in it, or offers its download. */
  onVoice: () => void;
}) {
  const { t, i18n } = useTranslation();
  const store = useAtomStore();
  const [speed, setSpeed] = useAtom(coachVoiceSpeedAtom);
  const [voices, setVoices] = useAtom(coachVoicesAtom);
  const { voice } = reading;
  const factor = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 });
  // A speed set in the settings may lie between the offered ones.
  const speeds = [...new Set<number>([...COACH_VOICE_SPEED.offered, speed])].sort((a, b) => a - b);

  return (
    <div className={coachClasses.readingBar} data-testid="coach-reading-bar">
      {reading.status === "paused" ? (
        <IconAction
          variant="light"
          label={t("CoachVoice.Resume")}
          onClick={() => resumeReading(store)}
          data-testid="coach-read-aloud-resume"
        >
          <Play size="1rem" />
        </IconAction>
      ) : (
        <IconAction
          variant="light"
          label={t("CoachVoice.Pause")}
          pending={reading.status === "preparing"}
          onClick={() => pauseReading(store)}
          data-testid="coach-read-aloud-pause"
        >
          <Pause size="1rem" />
        </IconAction>
      )}
      <IconAction
        variant="subtle"
        label={t("CoachVoice.Skip")}
        disabled={reading.status === "preparing"}
        onClick={() => skipParagraph(store)}
      >
        <SkipForward size="1rem" />
      </IconAction>
      <Select
        size="xs"
        className={coachClasses.readingSpeed}
        aria-label={t("Settings.Coach.VoiceSpeed")}
        allowDeselect={false}
        value={String(speed)}
        data={speeds.map((value) => ({
          value: String(value),
          label: `${factor.format(value / 100)}×`,
        }))}
        onChange={(value) => value !== null && setSpeed(Number(value))}
        onKeyDown={keepEscapeInList}
      />
      {voice && voice.all.length > 1 && (
        <Select
          size="xs"
          className={coachClasses.readingVoice}
          aria-label={t("Settings.Coach.Voice")}
          allowDeselect={false}
          value={voice.id}
          data={voice.all.map((entry) => ({ value: entry.id, label: voiceName(t, entry) }))}
          onChange={(id) => {
            if (id === null || id === voice.id) return;
            setVoices({ ...voices, [voice.language]: id });
            onVoice();
          }}
          onKeyDown={keepEscapeInList}
        />
      )}
      <IconAction
        className={coachClasses.readingStop}
        variant="subtle"
        label={t("CoachVoice.Stop")}
        onClick={() => stopReading(store)}
        data-testid="coach-read-aloud-stop"
      >
        <Square size="1rem" />
      </IconAction>
    </div>
  );
}
