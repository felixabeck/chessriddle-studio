import { Alert, Anchor, Button, Card, Group, Stack, Text, TextInput, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { AlertCircle } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError } from "@/bindings";
import { usePersonalCoachSend } from "@/components/assistant/usePersonalCoachSend";
import { useAiModelSelection } from "@/components/panels/coach/AiModelSelection";
import {
  assistantDockModeAtom,
  assistantPanelOpenAtom,
  personalCoachOnAtom,
} from "@/state/coachAvailability";
import { personalDraftAtom } from "@/state/personalCoach";
import {
  buildStartingPlanSuggestion,
  type StartingPlanSuggestion,
  TRAINING_SUGGESTION_MAX_HOURS,
  TRAINING_SUGGESTION_MIN_HOURS,
} from "@/utils/coach/training";
import classes from "./CoachPage.module.css";
import { formatTrainingErrorMessage } from "./trainingErrors";

/**
 * "Plan it with the Coach": opens the Coach in the side panel and sends the starting question
 * into the current conversation through the panel's own send. When a question cannot be sent
 * yet (no model chosen, or the chosen connection lacks the player's agreement), the question
 * waits in the composer, where the panel shows what is missing.
 */
function PlanWithCoachButton({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const selection = useAiModelSelection();
  const { ready, running, send } = usePersonalCoachSend(selection);
  const setDockMode = useSetAtom(assistantDockModeAtom);
  const setDockOpen = useSetAtom(assistantPanelOpenAtom);
  const [draft, setDraft] = useAtom(personalDraftAtom);

  return (
    <Button
      variant="filled"
      disabled={disabled || running}
      onClick={() => {
        const question = t("Coach.Training.Setup.CoachMessage");
        setDockMode("coach");
        setDockOpen(true);
        if (ready) {
          send(question);
        } else if (draft.trim() === "") {
          setDraft(question);
        }
      }}
      data-testid="training-setup-plan-with-coach"
    >
      {t("Coach.Training.Setup.PlanWithCoach")}
    </Button>
  );
}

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
  const navigate = useNavigate();
  const personalCoachOn = useAtomValue(personalCoachOnAtom);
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
                {t("Coach.Training.Setup.ChoiceIntro")}
              </Text>
            </Stack>

            <Group gap="sm" wrap="wrap">
              {personalCoachOn && <PlanWithCoachButton disabled={dismissing} />}
              <Button
                variant={personalCoachOn ? "default" : "filled"}
                disabled={dismissing}
                onClick={() => {
                  setHoursError(null);
                  setStep("hours");
                }}
                data-testid="training-setup-template"
              >
                {t("Coach.Training.Setup.StartFromTemplate")}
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

            {!personalCoachOn && (
              <Text size="sm" c="dimmed" data-testid="training-setup-coach-hint">
                {t("Coach.Training.Setup.CoachHint")}{" "}
                <Anchor
                  component="button"
                  type="button"
                  size="sm"
                  onClick={() => void navigate({ to: "/settings", search: { category: "coach" } })}
                  data-testid="training-setup-coach-settings"
                >
                  {t("Coach.Training.Setup.OpenAiSettings")}
                </Anchor>
              </Text>
            )}
          </>
        ) : (
          <>
            <Stack gap={4}>
              <Title order={2} size="h4">
                {t("Coach.Training.Setup.HoursTitle")}
              </Title>
              <Text size="sm" c="dimmed">
                {t("Coach.Training.Setup.TemplateHint")}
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
                data-testid="training-setup-use-template"
              >
                {t("Coach.Training.Setup.UseTemplate")}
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
