import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AccountError } from "@/bindings";
import { trainingErrorMessage } from "@/components/chessriddle/TrainingError";
import type { TrainingRunTab } from "@/state/trainingRun";

/** A failed step of a training session: what it was, why, and what can be done. */
export default function RunProblem({
  title,
  error,
  onRetry,
  children,
}: {
  title?: string;
  error: AccountError;
  onRetry?: () => void;
  /** Further ways on, beside Retry. */
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Alert color="warning" role="alert" data-training-run-problem>
      <Stack gap="xs" align="flex-start">
        {title && (
          <Text size="sm" fw={600}>
            {title}
          </Text>
        )}
        <Text size="sm">{trainingErrorMessage(error, t)}</Text>
        <Group gap="xs">
          {onRetry && (
            <Button size="xs" onClick={onRetry}>
              {t("Common.Retry")}
            </Button>
          )}
          {children}
        </Group>
      </Stack>
    </Alert>
  );
}

/** Why a session did not start, in the setup and in the summary; nothing while there is no reason. */
export function StartProblem({ state }: { state: TrainingRunTab }) {
  const { t } = useTranslation();
  if (!state.startError) return null;
  if (!state.planChanged)
    return <RunProblem title={t("TrainingRun.NotStarted")} error={state.startError} />;
  return (
    <Text size="sm" c="warning" role="alert" data-training-run-plan-changed>
      {t("TrainingRun.PlanChanged")}
    </Text>
  );
}
