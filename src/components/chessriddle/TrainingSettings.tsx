import { Button, Group, Input, Select, Slider, Stack, Switch, Text } from "@mantine/core";
import { useAtom, useAtomValue } from "jotai";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import { askPuzzleNoteAtom } from "@/state/atoms";
import {
  chessRiddleTrainingSessions as sessions,
  trainingFetchMode,
} from "@/state/chessRiddleTraining";
import {
  POSITIONAL_PERCENTAGE,
  trainingSettings as settings,
} from "@/state/chessRiddleTrainingSettings";
import { assistantAvailableAtom } from "@/state/coachAvailability";
import { difficultyOptions } from "./trainingLabels";
import MotifPicker from "./MotifPicker";
import TrainingError from "./TrainingError";
import { useTrainingSession } from "./useTrainingSession";

export default function TrainingSettings({
  id,
  opened,
  onClose,
}: {
  id: string;
  opened: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const state = useSyncExternalStore(settings.subscribe, settings.get);
  const training = useTrainingSession(id);
  const coachUsable = useAtomValue(assistantAvailableAtom);
  const [askNote, setAskNote] = useAtom(askPuzzleNoteAtom);
  // The controls follow the fetch's mode: the motif for Tactics, the share for Mixed. Mistakes
  // keep the controls they had before the modes existed (the tactics filters, no share).
  const mode = trainingFetchMode(training.source, training.mode);
  const { values } = state;
  // The slider moves freely; the account is written once it is released.
  const [shareDraft, setShareDraft] = useState(values.positionalPercentage);
  useEffect(() => setShareDraft(values.positionalPercentage), [values.positionalPercentage]);
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent" });
  // A new difficulty, motif or positional share loads a fitting puzzle at once, as on the website.
  const reload = () => {
    const session = sessions.get(id);
    if (session?.source === "tactics" && session.phase !== "submitting") void sessions.next(id);
  };
  const disabled = state.status !== "ready" || state.reconciling;
  const durations = [...new Set([60, 180, 300, 600, values.timerDuration])].sort((a, b) => a - b);
  const difficulties = difficultyOptions(t);
  return (
    <AppModal opened={opened} onClose={onClose} title={t("Training.Settings.Title")}>
      <Stack gap="sm">
        {/* A training session's exercise brings its own filters. */}
        {!training.exercise && (
          <>
            <Select
              label={t("Training.Settings.Difficulty")}
              value={String(values.difficulty)}
              data={difficulties}
              leftSection={
                <span aria-hidden>
                  {difficulties.find((option) => option.value === String(values.difficulty))?.glyph}
                </span>
              }
              renderOption={({ option }) => (
                <Group gap="xs">
                  <span aria-hidden>
                    {difficulties.find((item) => item.value === option.value)?.glyph}
                  </span>
                  {option.label}
                </Group>
              )}
              disabled={disabled}
              onChange={(value) => {
                if (value !== null && Number(value) !== values.difficulty) {
                  settings.change({ difficulty: Number(value) });
                  reload();
                }
              }}
            />
            <MotifPicker
              motifs={state.motifs}
              value={values.motif && state.motifs.includes(values.motif) ? values.motif : null}
              disabled={disabled || !!state.motifError || mode !== "tactic"}
              onChange={(motif) => {
                if (motif === values.motif) return;
                settings.change({ motif });
                reload();
              }}
            />
            {/* The website filters only tactics by motif. */}
            {mode !== "tactic" && (
              <Text size="xs" c="dimmed" data-training-motif-tactics-only>
                {t("Training.Settings.MotifTacticsOnly")}
              </Text>
            )}
            {mode === "mixed" && (
              <Input.Wrapper label={t("Training.Settings.PositionalPercentage")}>
                <Slider
                  thumbLabel={t("Training.Settings.PositionalPercentage")}
                  min={POSITIONAL_PERCENTAGE.min}
                  max={POSITIONAL_PERCENTAGE.max}
                  step={POSITIONAL_PERCENTAGE.step}
                  value={shareDraft}
                  disabled={disabled}
                  label={(value) => percent.format(value / 100)}
                  marks={[
                    POSITIONAL_PERCENTAGE.min,
                    (POSITIONAL_PERCENTAGE.min + POSITIONAL_PERCENTAGE.max) / 2,
                    POSITIONAL_PERCENTAGE.max,
                  ].map((value) => ({
                    value,
                    label: percent.format(value / 100),
                  }))}
                  onChange={setShareDraft}
                  onChangeEnd={(value) => {
                    if (value === values.positionalPercentage) return;
                    settings.change({ positionalPercentage: value });
                    reload();
                  }}
                  mb="lg"
                  data-training-positional-share
                />
              </Input.Wrapper>
            )}
            {state.motifError && (
              <>
                <TrainingError id={id} error={state.motifError} />
                <Button variant="default" onClick={() => void settings.retryMotifs()}>
                  {t("Training.Retry")}
                </Button>
              </>
            )}
          </>
        )}
        <Switch
          label={t("Training.Settings.ShowSolutionLength")}
          checked={values.showMoveCounter}
          disabled={disabled}
          onChange={(event) => settings.change({ showMoveCounter: event.currentTarget.checked })}
        />
        <Switch
          label={t("Training.Settings.ShowMoves")}
          description={t("Training.Settings.ShowMovesDescription")}
          checked={values.showMoves}
          disabled={disabled}
          onChange={(event) => settings.change({ showMoves: event.currentTarget.checked })}
        />
        <Switch
          label={t("Training.Settings.ShowTimer")}
          checked={values.showTimer}
          disabled={disabled}
          onChange={(event) => settings.change({ showTimer: event.currentTarget.checked })}
        />
        <Select
          label={t("Training.Settings.TimerMode")}
          value={values.timerMode}
          data={[
            { value: "up", label: t("Training.Settings.Up") },
            { value: "down", label: t("Training.Settings.Down") },
          ]}
          disabled={disabled}
          onChange={(value) => {
            if (value) settings.change({ timerMode: value });
          }}
        />
        {values.timerMode === "down" && (
          <Select
            label={t("Training.Settings.Duration")}
            value={String(values.timerDuration)}
            data={durations.map((seconds) => ({
              value: String(seconds),
              label:
                seconds % 60 === 0
                  ? t("Training.Settings.Minutes", { minutes: seconds / 60 })
                  : t("Training.Settings.Seconds", { seconds }),
            }))}
            disabled={disabled}
            onChange={(value) => {
              if (value) settings.change({ timerDuration: Number(value) });
            }}
          />
        )}
        {/* Kept in Studio, not with the account: only Studio has the notes. */}
        {coachUsable && (
          <Switch
            label={t("Training.Settings.AskNote")}
            description={t("Training.Settings.AskNoteDescription")}
            checked={askNote}
            onChange={(event) => setAskNote(event.currentTarget.checked)}
            data-training-ask-note
          />
        )}
        {!training.exercise && (
          <Text size="sm" c="dimmed">
            {t("Training.Settings.ReloadNotice")}
          </Text>
        )}
        {state.saveError && <TrainingError id={id} error={state.saveError} />}
        {state.error && (
          <>
            <TrainingError id={id} error={state.error} />
            <Button onClick={() => void settings.load(true)}>{t("Training.Retry")}</Button>
          </>
        )}
      </Stack>
    </AppModal>
  );
}
