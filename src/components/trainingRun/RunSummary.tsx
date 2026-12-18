import {
  Badge,
  Button,
  Group,
  SegmentedControl,
  Stack,
  Text,
  Textarea,
  Title,
} from "@mantine/core";
import { useAtomValue, useStore } from "jotai";
import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { RunFeedback, RunFeel, TrainingRun } from "@/bindings";
import TrainingError from "@/components/chessriddle/TrainingError";
import { useWebsitePage } from "@/components/chessriddle/useWebsitePage";
import ChoiceRow from "@/components/common/ChoiceRow";
import { EmojiLabel } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import { assistantAvailableAtom } from "@/state/coachAvailability";
import { startPersonalCoachWork } from "@/state/dockMode";
import { trainingRuns as runs, type TrainingRunTab } from "@/state/trainingRun";
import { formatClockInput } from "@/utils/clock";
import { phaseTallies, runSeconds } from "@/utils/trainingRun";
import RunProblem, { StartProblem } from "./RunProblem";
import { RunPanel } from "./RunSetup";
import { originLabel, PHASE_GLYPHS, phaseLabel } from "./runLabels";
import classes from "./TrainingRun.module.css";

const RATINGS = ["tactic", "positional", "visualization", "evaluation"] as const;
const RATING_GLYPHS: Record<(typeof RATINGS)[number], string> = {
  tactic: emojiOf("tactics"),
  positional: emojiOf("positional"),
  visualization: emojiOf("visualization"),
  evaluation: emojiOf("evaluation"),
};
/** The server's bound on the comment. */
const MAX_COMMENT = 2000;

export default function RunSummary({
  id,
  state,
  run,
}: {
  id: string;
  state: TrainingRunTab;
  run: TrainingRun;
}) {
  const { t, i18n } = useTranslation();
  const website = useWebsitePage();
  const atoms = useStore();
  const coachUsable = useAtomValue(assistantAvailableAtom);
  const { origin } = run;
  const tallies = phaseTallies(run);
  const sum = (of: (tally: (typeof tallies)[number]) => number) =>
    tallies.reduce((total, tally) => total + of(tally), 0);
  const correct = sum((tally) => tally.correct);
  const total = sum((tally) => tally.total);
  const skipped = sum((tally) => tally.skipped);
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent" });
  const share = (right: number, of: number) =>
    of === 0 ? "–" : `${percent.format(right / of)} (${right} / ${of})`;
  const names = {
    tactic: t("Training.Tactics"),
    positional: t("Training.Positional"),
    visualization: t("TrainingRun.Visualization"),
    evaluation: t("Training.Evaluation.Mode"),
  };
  const ratings = RATINGS.flatMap((rating) => {
    const before = run.ratingsBefore?.[rating] ?? null;
    const after = run.ratingsAfter?.[rating] ?? null;
    return before === null || after === null
      ? []
      : [{ rating, after: Math.round(after), change: Math.round(after) - Math.round(before) }];
  });
  const askCoach = () => {
    if (state.coachSession)
      startPersonalCoachWork(atoms, {
        kind: "practiceFeedback",
        practiceSession: state.coachSession,
        question: t("PersonalCoach.PracticeFeedback.FirstMessage"),
      });
  };
  const again = () =>
    void runs.start(
      id,
      origin.kind === "plan"
        ? { kind: "plan", planId: origin.planId, minutes: origin.minutes }
        : { kind: "quickstart", choice: origin.choice },
    );
  return (
    <RunPanel view="summary">
      <div>
        <Group gap="xs">
          <Title order={3}>
            <EmojiLabel glyph={emojiOf("trainingSession")} label={t("TrainingRun.Summary")} />
          </Title>
          <Badge
            color={run.status === "completed" ? "success" : "gray"}
            data-training-run-status={run.status}
          >
            {run.status === "completed" ? t("TrainingRun.Completed") : t("TrainingRun.EndedEarly")}
          </Badge>
        </Group>
        <Text size="sm" c="dimmed">
          {originLabel(origin, t)}
        </Text>
      </div>
      {state.endedElsewhere && (
        <Text size="sm" c="warning" role="status">
          {t("TrainingRun.EndedElsewhere")}
        </Text>
      )}
      <dl className={classes.figures}>
        <div>
          <dt>
            <EmojiLabel glyph={emojiOf("accuracy")} label={t("TrainingRun.Accuracy")} />
          </dt>
          <dd data-training-run-accuracy>{share(correct, total)}</dd>
        </div>
        {tallies.length > 1 &&
          tallies.map((tally) => (
            <div key={tally.phase} className={classes.part}>
              <dt>
                <EmojiLabel glyph={PHASE_GLYPHS[tally.phase]} label={phaseLabel(tally.phase, t)} />
              </dt>
              <dd data-training-run-phase-accuracy={tally.phase}>
                {share(tally.correct, tally.total)}
              </dd>
            </div>
          ))}
        {skipped > 0 && (
          <div>
            <dt>{t("TrainingRun.Skipped")}</dt>
            <dd>{skipped}</dd>
          </div>
        )}
        <div>
          <dt>
            <EmojiLabel glyph={emojiOf("solveTime")} label={t("Coordinates.Time")} />
          </dt>
          <dd>{formatClockInput(runSeconds(run))}</dd>
        </div>
      </dl>
      {ratings.length > 0 && (
        <div>
          <Text size="sm" fw={600}>
            <EmojiLabel glyph={emojiOf("ratingChanges")} label={t("TrainingRun.Ratings")} />
          </Text>
          <dl className={classes.ratings}>
            {ratings.map(({ rating, after, change }) => (
              <div key={rating}>
                <dt>
                  <EmojiLabel glyph={RATING_GLYPHS[rating]} label={names[rating]} />
                </dt>
                <dd data-training-run-rating={rating}>
                  {after}{" "}
                  <span
                    className={classes.change}
                    data-change={change > 0 ? "up" : change < 0 ? "down" : undefined}
                  >
                    ({change > 0 ? "+" : ""}
                    {change})
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {coachUsable && state.coachSession && (
        <Button variant="light" data-training-run-coach-feedback onClick={askCoach}>
          {t("Training.CoachFeedback")}
        </Button>
      )}
      <StartProblem state={state} />
      <Group gap="xs" grow>
        <Button loading={state.starting} onClick={again}>
          {t("Coordinates.TrainAgain")}
        </Button>
        <Button variant="default" disabled={state.starting} onClick={() => runs.close(id)}>
          {t("TrainingRun.New")}
        </Button>
      </Group>
      {origin.kind === "plan" ? (
        <div>
          <Text size="sm">{t("TrainingRun.AdjustPlan")}</Text>
          <Button
            mt={4}
            size="xs"
            variant="default"
            rightSection={<ExternalLink size={14} />}
            loading={website.pending}
            onClick={() => website.open({ page: "trainingPlan", planId: origin.planId })}
          >
            {t("TrainingRun.EditPlan")}
          </Button>
          {website.error && <TrainingError id={id} error={website.error} />}
        </div>
      ) : (
        <Feedback key={run.id} id={id} state={state} run={run} />
      )}
    </RunPanel>
  );
}

/** As on the website, every answer starts in the middle. */
const ALL_RIGHT: RunFeedback = {
  difficulty: "right",
  variety: "right",
  warmupLength: "right",
  mainLength: "right",
  cooldownLength: "right",
  comment: "",
};

/** The website's short, optional form; its answers make later Quickstarts fit better. */
function Feedback({ id, state, run }: { id: string; state: TrainingRunTab; run: TrainingRun }) {
  const { t } = useTranslation();
  const [answers, setAnswers] = useState(ALL_RIGHT);
  if (run.hasFeedback)
    return (
      <Text size="sm" role="status" data-training-run-thanks>
        {t("TrainingRun.Feedback.Thanks")}
      </Text>
    );
  const length = {
    low: t("TrainingRun.Feedback.TooShort"),
    high: t("TrainingRun.Feedback.TooLong"),
  };
  const questions = [
    {
      field: "difficulty",
      label: t("Training.Settings.Difficulty"),
      low: t("TrainingRun.Feedback.TooEasy"),
      high: t("TrainingRun.Feedback.TooHard"),
    },
    {
      field: "variety",
      label: t("TrainingRun.Feedback.Variety"),
      low: t("TrainingRun.Feedback.TooRepetitive"),
      high: t("TrainingRun.Feedback.TooVaried"),
    },
    { field: "warmupLength", label: t("TrainingRun.Feedback.WarmupLength"), ...length },
    { field: "mainLength", label: t("TrainingRun.Feedback.MainLength"), ...length },
    { field: "cooldownLength", label: t("TrainingRun.Feedback.CooldownLength"), ...length },
  ] as const;
  return (
    <Stack gap="xs" data-training-run-feedback>
      <Text size="sm" fw={600}>
        <EmojiLabel glyph={emojiOf("sessionFeedback")} label={t("TrainingRun.Feedback.Title")} />
      </Text>
      {questions.map(({ field, label, low, high }) => (
        <ChoiceRow key={field} label={label}>
          <SegmentedControl
            fullWidth
            size="xs"
            value={answers[field]}
            onChange={(value) => setAnswers({ ...answers, [field]: value as RunFeel })}
            data={[
              { value: "low", label: low },
              { value: "right", label: t("TrainingRun.Feedback.JustRight") },
              { value: "high", label: high },
            ]}
          />
        </ChoiceRow>
      ))}
      <Textarea
        label={t("TrainingRun.Feedback.Comment")}
        autosize
        minRows={2}
        maxLength={MAX_COMMENT}
        value={answers.comment}
        onChange={(event) => setAnswers({ ...answers, comment: event.currentTarget.value })}
      />
      {state.feedbackError && (
        <RunProblem title={t("TrainingRun.Feedback.Failed")} error={state.feedbackError} />
      )}
      <Button
        variant="default"
        loading={state.feedbackSending}
        onClick={() => void runs.sendFeedback(id, answers)}
      >
        {t("TrainingRun.Feedback.Send")}
      </Button>
    </Stack>
  );
}
