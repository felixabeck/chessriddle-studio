import { Button, Divider, Paper } from "@mantine/core";
import { ArrowRight, Eye, Lightbulb, Send, SkipForward } from "lucide-react";
import { useTranslation } from "react-i18next";
import IconAction from "@/components/common/IconAction";
import classes from "./TrainingActionDock.module.css";

/**
 * The website's action dock: hint and solution as round helpers on the left, the primary action
 * on the right — Submit while solving, Next after the verdict. Until a mixed puzzle's type is
 * guessed in the Variation Tree card, the helpers wait.
 */
export default function TrainingActionDock({
  solving,
  offersHint = true,
  canHint,
  hintPending,
  canSubmit,
  submitLabel,
  next,
  nextLabel,
  nextDisabled = false,
  retry,
  onSkip,
  skipped = false,
  onHint,
  onShowSolution,
  onSubmit,
  onNext,
  onRetry,
  awaitsType = false,
}: {
  solving: boolean;
  /** An evaluation puzzle has no move a hint could point at. */
  offersHint?: boolean;
  canHint: boolean;
  hintPending: boolean;
  canSubmit: boolean;
  submitLabel: string;
  next: boolean;
  nextLabel: string;
  nextDisabled?: boolean;
  retry: boolean;
  /** A training session goes on without this exercise, for which there is no puzzle. */
  onSkip?: () => void;
  skipped?: boolean;
  onHint: () => void;
  onShowSolution: () => void;
  onSubmit: () => void;
  onNext: () => void;
  onRetry: () => void;
  /** A mixed puzzle before its type is guessed. */
  awaitsType?: boolean;
}) {
  const { t } = useTranslation();
  if (!solving && !next && !retry && !onSkip) return null;
  return (
    <Paper withBorder className={classes.dock} data-training-actions>
      {solving && (
        <>
          {/* Hint and Show solution wait for a mixed puzzle's type, as on the website. */}
          {!awaitsType && (
            <>
              {offersHint && (
                <IconAction
                  variant="default"
                  size="xl"
                  radius="xl"
                  label={t("Training.Hint")}
                  disabled={!canHint}
                  pending={hintPending}
                  onClick={onHint}
                >
                  <Lightbulb size={18} />
                </IconAction>
              )}
              <IconAction
                variant="default"
                size="xl"
                radius="xl"
                label={t("Training.ShowSolution")}
                onClick={onShowSolution}
              >
                <Eye size={18} />
              </IconAction>
              <Divider orientation="vertical" className={classes.divider} />
            </>
          )}
          <Button
            className={classes.primary}
            size="md"
            radius="xl"
            leftSection={<Send size={16} />}
            disabled={!canSubmit}
            onClick={onSubmit}
          >
            {submitLabel}
          </Button>
        </>
      )}
      {retry && (
        <Button
          className={classes.primary}
          // The way on is the primary action, and the one Enter takes.
          variant={onSkip || next ? "default" : undefined}
          disabled={skipped}
          size="md"
          radius="xl"
          onClick={onRetry}
        >
          {t("Training.Retry")}
        </Button>
      )}
      {onSkip && (
        <Button
          className={classes.primary}
          size="md"
          radius="xl"
          rightSection={<SkipForward size={16} />}
          disabled={skipped}
          onClick={onSkip}
        >
          {t("TrainingRun.Skip")}
        </Button>
      )}
      {next && (
        <Button
          className={classes.primary}
          size="md"
          radius="xl"
          rightSection={<ArrowRight size={16} />}
          disabled={nextDisabled}
          onClick={onNext}
          data-autofocus
        >
          {nextLabel}
        </Button>
      )}
    </Paper>
  );
}
