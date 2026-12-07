import { Button, Divider, Paper } from "@mantine/core";
import { ArrowRight, Eye, Lightbulb, Send } from "lucide-react";
import { useTranslation } from "react-i18next";
import IconAction from "@/components/common/IconAction";
import classes from "./TrainingActionDock.module.css";

/**
 * The website's action dock: hint and solution as round helpers on the left, the one primary
 * action on the right — Submit while solving, Next after the verdict.
 */
export default function TrainingActionDock({
  solving,
  canHint,
  hintPending,
  canSubmit,
  next,
  retry,
  onHint,
  onShowSolution,
  onSubmit,
  onNext,
  onRetry,
}: {
  solving: boolean;
  canHint: boolean;
  hintPending: boolean;
  canSubmit: boolean;
  next: boolean;
  retry: boolean;
  onHint: () => void;
  onShowSolution: () => void;
  onSubmit: () => void;
  onNext: () => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (!solving && !next && !retry) return null;
  return (
    <Paper withBorder className={classes.dock} data-training-actions>
      {solving && (
        <>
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
          <Button
            className={classes.primary}
            size="md"
            radius="xl"
            leftSection={<Send size={16} />}
            disabled={!canSubmit}
            onClick={onSubmit}
          >
            {t("Training.SubmitSolution")}
          </Button>
        </>
      )}
      {retry && (
        <Button className={classes.primary} size="md" radius="xl" onClick={onRetry}>
          {t("Training.Retry")}
        </Button>
      )}
      {next && (
        <Button
          className={classes.primary}
          size="md"
          radius="xl"
          rightSection={<ArrowRight size={16} />}
          onClick={onNext}
          data-autofocus
        >
          {t("Training.Next")}
        </Button>
      )}
    </Paper>
  );
}
