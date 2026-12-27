import { Button, Paper, Progress, Text } from "@mantine/core";
import { Flag, Pause } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TrainingRun } from "@/bindings";
import ConfirmModal from "@/components/common/ConfirmModal";
import { EmojiLabel } from "@/components/common/Emoji";
import { trainingRuns as runs, type TrainingRunTab } from "@/state/trainingRun";
import { formatClockInput } from "@/utils/clock";
import { currentSection } from "@/utils/trainingRun";
import RunProblem from "./RunProblem";
import { PHASE_GLYPHS, phaseLabel } from "./runLabels";
import classes from "./TrainingRun.module.css";

const CLOCK_INTERVAL_MS = 500;

/** The session's progress above every exercise: its phase, its time, and the two ways out. */
export default function RunBar({
  id,
  state,
  run,
}: {
  id: string;
  state: TrainingRunTab;
  run: TrainingRun;
}) {
  const { t } = useTranslation();
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    const interval = setInterval(() => setNow(performance.now()), CLOCK_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);
  const { pointer, clock, saving, ending, saveError, endError } = state;
  const phase = currentSection(run, pointer)?.phase ?? "main";
  const elapsed = Math.max(0, (now - clock.startedAt) / 1000);
  const total = run.totalMinutes * 60;
  const busy = saving || ending;
  return (
    <Paper withBorder className={classes.bar} data-training-run-bar>
      <div className={classes.barRow}>
        <Text fw={600} size="sm" data-training-run-phase={phase}>
          <EmojiLabel glyph={PHASE_GLYPHS[phase]} label={phaseLabel(phase, t)} />
        </Text>
        <Text size="sm" c="dimmed" className={classes.clock} data-training-run-clock>
          {t("TrainingRun.Elapsed", {
            elapsed: formatClockInput(elapsed),
            total: formatClockInput(total),
          })}
        </Text>
        <div className={classes.barActions}>
          <Button
            variant="default"
            size="xs"
            leftSection={<Pause size={14} />}
            disabled={busy}
            onClick={() => void runs.pause(id)}
          >
            {t("TrainingRun.Pause")}
          </Button>
          <Button
            variant="default"
            size="xs"
            leftSection={<Flag size={14} />}
            disabled={busy}
            onClick={() => setConfirmEnd(true)}
          >
            {t("TrainingRun.End")}
          </Button>
        </div>
      </div>
      <Progress value={Math.min(100, (elapsed / total) * 100)} size="sm" aria-hidden />
      {saveError && (
        <RunProblem
          title={t("TrainingRun.NotSaved")}
          error={saveError}
          onRetry={() => void runs.retry(id)}
        >
          <Button size="xs" variant="default" onClick={() => void runs.giveUp(id, "pause")}>
            {t("TrainingRun.PauseWithout")}
          </Button>
          <Button size="xs" variant="default" onClick={() => void runs.giveUp(id, "end")}>
            {t("TrainingRun.EndWithout")}
          </Button>
        </RunProblem>
      )}
      {endError && (
        <RunProblem
          title={t("TrainingRun.NotEnded")}
          error={endError}
          onRetry={() => void runs.retry(id)}
        />
      )}
      <ConfirmModal
        opened={confirmEnd}
        onClose={() => setConfirmEnd(false)}
        onConfirm={() => void runs.end(id)}
        title={t("TrainingRun.EndTitle")}
        description={t("TrainingRun.EndMessage")}
        confirmLabel={t("TrainingRun.End")}
        irreversible={false}
      />
    </Paper>
  );
}
