import { Select, Text } from "@mantine/core";
import { ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { useTranslation } from "react-i18next";
import IconAction from "@/components/common/IconAction";
import { trainingSettings, VOICE_SPEEDS } from "@/state/chessRiddleTrainingSettings";
import type { TrainingVoice } from "./useTrainingVoice";
import classes from "./TrainingVoiceControls.module.css";

/** Turns the voice on or off, in the card's header. */
export function TrainingVoiceSwitch({
  voice,
  disabled,
}: {
  voice: TrainingVoice;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <IconAction
      label={voice.enabled ? t("Training.Voice.TurnOff") : t("Training.Voice.TurnOn")}
      pressed={voice.enabled}
      variant={voice.enabled ? "light" : "subtle"}
      disabled={disabled}
      onClick={voice.toggle}
    >
      {voice.enabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
    </IconAction>
  );
}

/** What the voice reads next, how fast, and why it does not, under the card's header. */
export default function TrainingVoiceControls({ voice }: { voice: TrainingVoice }) {
  const { t, i18n } = useTranslation();
  const factor = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 });
  return (
    <div className={classes.controls} data-training-voice>
      <IconAction
        label={t("Training.Voice.Previous")}
        variant="subtle"
        disabled={voice.index === 0}
        onClick={() => voice.goTo(voice.index - 1)}
      >
        <ChevronLeft size={18} />
      </IconAction>
      <IconAction
        label={voice.playing ? t("Training.Voice.Pause") : t("Training.Voice.Play")}
        variant="light"
        onClick={voice.togglePlaying}
      >
        {voice.playing ? <Pause size={18} /> : <Play size={18} />}
      </IconAction>
      <IconAction
        label={t("Training.Voice.Next")}
        variant="subtle"
        disabled={voice.index >= voice.count}
        onClick={() => voice.goTo(voice.index + 1)}
      >
        <ChevronRight size={18} />
      </IconAction>
      <Select
        size="xs"
        className={classes.speed}
        aria-label={t("Training.Voice.Speed")}
        allowDeselect={false}
        value={String(voice.speed)}
        data={VOICE_SPEEDS.offered.map((speed) => ({
          value: String(speed),
          label: `${factor.format(speed / 100)}×`,
        }))}
        onChange={(speed) =>
          speed !== null && trainingSettings.change({ voiceSpeed: Number(speed) })
        }
      />
      {voice.failed ? (
        <Text size="sm" c="warning" role="alert">
          {voice.failed === "download"
            ? t("Training.Voice.DownloadFailed")
            : t("Training.Voice.Failed")}
        </Text>
      ) : (
        voice.englishFallback && (
          <Text size="sm" c="dimmed">
            {t("Training.Voice.English")}
          </Text>
        )
      )}
    </div>
  );
}
