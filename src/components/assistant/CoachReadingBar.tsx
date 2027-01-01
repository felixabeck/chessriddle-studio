import { Select } from "@mantine/core";
import { useAtom, useStore as useAtomStore } from "jotai";
import { Pause, Play, SkipForward, Square } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import { coachVoiceSpeedAtom } from "@/state/atoms";
import { COACH_VOICE_SPEED } from "@/state/preferenceSchemas";
import {
  type CoachReading,
  offerVoice,
  pauseReading,
  resumeReading,
  skipParagraph,
  stopReading,
} from "./coachReading";
import { isInstalled } from "@/utils/coach/speechCatalog";
import { useInstalledSpeech } from "./SpeechDownloads";
import { voiceChoice } from "./SpeechEntryRow";

/**
 * Esc closes an open list; only the next one stops the reading. Mantine's `Select` sets no
 * `aria-expanded`; its field carries `data-expanded` while the list is open.
 */
function keepEscapeInList(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key === "Escape" && event.currentTarget.getAttribute("data-expanded") === "true")
    event.stopPropagation();
}

/**
 * The controls of the answer being read aloud, above the composer: they stay in reach wherever the
 * transcript is scrolled to. The speed is the Coach voice's setting and applies at once.
 */
export function CoachReadingBar({ reading }: { reading: CoachReading }) {
  const { t, i18n } = useTranslation();
  const store = useAtomStore();
  const [speed, setSpeed] = useAtom(coachVoiceSpeedAtom);
  const installed = useInstalledSpeech();
  const { voice } = reading;
  const current = voice?.all.find((entry) => entry.id === voice.id);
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
      {voice && current && voice.all.length > 1 && (
        <Select
          size="xs"
          className={coachClasses.readingVoice}
          aria-label={t("Settings.Coach.Voice")}
          allowDeselect={false}
          value={voice.id}
          comboboxProps={{ width: "max-content", position: "top-start" }}
          data={voice.all.map((entry) => ({
            value: entry.id,
            // Without the list of installed voices no voice claims to need a download.
            label: voiceChoice(
              t,
              entry,
              !installed.data || isInstalled(entry, installed.data),
              i18n.language,
            ),
          }))}
          onChange={(id) => {
            const picked = voice.all.find((entry) => entry.id === id);
            if (picked) offerVoice(store, { language: voice.language, voice: picked, current });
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
