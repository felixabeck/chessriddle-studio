import { Alert, Button, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { AccountError } from "@/bindings";
import type { TFunction } from "i18next";
import { chessRiddleTrainingSessions as sessions } from "@/state/chessRiddleTraining";

export function trainingErrorMessage(error: AccountError, t: TFunction): string {
  const messages: Record<AccountError, string> = {
    noMatch: t("Training.Error.NoMatch"),
    notConnected: t("Training.Error.NotConnected"),
    authentication: t("Training.Error.Reconnect"),
    invalidGrant: t("Training.Error.Reconnect"),
    dailyLimit: t("Training.Error.DailyLimit"),
    updateRequired: t("Training.Error.UpdateRequired"),
    rateLimited: t("Training.Error.RateLimited"),
    engineTimeout: t("Training.Error.EngineTimeout"),
    evaluationPending: t("Training.Error.EvaluationPending"),
    evaluationUnverifiable: t("Training.Error.EvaluationUnverifiable"),
    engineBusy: t("Training.Error.EngineBusy"),
    engineUnavailable: t("Training.Error.EngineUnavailable"),
    submissionInProgress: t("Training.Error.SubmissionInProgress"),
    network: t("Training.Error.Network"),
    unavailable: t("Training.Error.Unavailable"),
    busy: t("Training.Error.Busy"),
    invalidRequest: t("Training.Error.InvalidRequest"),
    server: t("Training.Error.Server"),
    storage: t("Training.Error.Server"),
    invalidLink: t("Training.Error.Server"),
    browser: t("Training.Error.Browser"),
    alreadyConnected: t("Training.Error.Server"),
    goldRequired: t("TrainingRun.Gold"),
    notFound: t("TrainingRun.NotFound"),
    // Only a sign-in ends like this, and it shows no error.
    cancelled: t("Training.Error.Server"),
  };
  return messages[error];
}

export default function TrainingError({ id, error }: { id: string; error: AccountError }) {
  const { t } = useTranslation();
  return (
    <Alert color="warning" role="alert">
      <Stack gap="sm">
        <Text>{trainingErrorMessage(error, t)}</Text>
        {error === "dailyLimit" && (
          <Button onClick={() => void sessions.openUpgrade(id)}>{t("Training.Upgrade")}</Button>
        )}
      </Stack>
    </Alert>
  );
}
