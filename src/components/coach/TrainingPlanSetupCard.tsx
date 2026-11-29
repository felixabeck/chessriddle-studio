import { Alert, Button, Card, Group, Stack, Text, TextInput, Title } from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError } from "@/bindings";
import {
  buildStartingPlanSuggestion,
  type StartingPlanSuggestion,
  TRAINING_SUGGESTION_MAX_HOURS,
  TRAINING_SUGGESTION_MIN_HOURS,
} from "@/utils/coach/training";
import classes from "./CoachPage.module.css";
import { formatTrainingErrorMessage } from "./trainingErrors";

export function TrainingPlanSetupCard({
  dismissing,
  dismissError,
  onOwnPlan,
  onSuggestionReady,
  onNotNow,
  onCancel,
}: {
  dismissing: boolean;
  dismissError: NotebookError | null;
  onOwnPlan: () => void;
  onSuggestionReady: (suggestion: StartingPlanSuggestion) => void;
  onNotNow?: () => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState<"question" | "hours">("question");
  const [hoursText, setHoursText] = useState("5");
  const [hoursError, setHoursError] = useState<string | null>(null);

  const handleBuildSuggestion = () => {
    const trimmed = hoursText.trim();
    if (!/^\d+$/.test(trimmed)) {
      setHoursError(
        t("Coach.Training.Setup.HoursError", {
          min: TRAINING_SUGGESTION_MIN_HOURS,
          max: TRAINING_SUGGESTION_MAX_HOURS,
        }),
      );
      return;
    }
    const parsed = Number(trimmed);
    const suggestion = buildStartingPlanSuggestion(parsed, t);
    if (!suggestion) {
      setHoursError(
        t("Coach.Training.Setup.HoursError", {
          min: TRAINING_SUGGESTION_MIN_HOURS,
          max: TRAINING_SUGGESTION_MAX_HOURS,
        }),
      );
      return;
    }
    setHoursError(null);
    onSuggestionReady(suggestion);
  };

  return (
    <Card
      withBorder
      radius="lg"
      padding="lg"
      className={classes.card}
      data-testid="training-setup-card"
    >
      <Stack gap="md">
        {dismissError && (
          <Alert
            color="danger"
            variant="light"
            icon={<AlertCircle size="1rem" />}
            data-testid="training-setup-dismiss-error"
          >
            <Text size="sm">{formatTrainingErrorMessage(t, dismissError, "plan")}</Text>
          </Alert>
        )}

        {step === "question" ? (
          <>
            <Stack gap={4}>
              <Title order={2} size="h4">
                {t("Coach.Training.Setup.Title")}
              </Title>
              <Text size="sm" c="dimmed">
                {t("Coach.Training.Setup.Intro")}
              </Text>
            </Stack>

            <Group gap="sm" wrap="wrap">
              <Button
                variant="filled"
                disabled={dismissing}
                onClick={() => {
                  setHoursError(null);
                  setStep("hours");
                }}
                data-testid="training-setup-suggest"
              >
                {t("Coach.Training.Setup.Suggest")}
              </Button>
              <Button
                variant="default"
                disabled={dismissing}
                onClick={onOwnPlan}
                data-testid="training-setup-own"
              >
                {t("Coach.Training.Setup.HavePlan")}
              </Button>
              {onNotNow ? (
                <Button
                  variant="subtle"
                  loading={dismissing}
                  onClick={onNotNow}
                  data-testid="training-setup-not-now"
                >
                  {t("Coach.Training.Setup.NotNow")}
                </Button>
              ) : (
                onCancel && (
                  <Button variant="subtle" onClick={onCancel} data-testid="training-setup-cancel">
                    {t("Common.Cancel")}
                  </Button>
                )
              )}
            </Group>
          </>
        ) : (
          <>
            <Stack gap={4}>
              <Title order={2} size="h4">
                {t("Coach.Training.Setup.HoursTitle")}
              </Title>
              <Text size="sm" c="dimmed">
                {t("Coach.Training.Setup.HoursHint")}
              </Text>
            </Stack>

            <TextInput
              style={{ maxWidth: "12rem" }}
              label={t("Coach.Training.Setup.HoursLabel")}
              inputMode="numeric"
              value={hoursText}
              onChange={(event) => {
                setHoursText(event.currentTarget.value);
                if (hoursError) setHoursError(null);
              }}
              error={hoursError ?? undefined}
              data-testid="training-setup-hours-input"
            />

            <Group gap="sm" wrap="wrap">
              <Button
                variant="filled"
                onClick={handleBuildSuggestion}
                data-testid="training-setup-build-suggestion"
              >
                {t("Coach.Training.Setup.BuildSuggestion")}
              </Button>
              <Button
                variant="default"
                onClick={() => {
                  setHoursError(null);
                  setStep("question");
                }}
                data-testid="training-setup-back"
              >
                {t("Common.Back")}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Card>
  );
}
