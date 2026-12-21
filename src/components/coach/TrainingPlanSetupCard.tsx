import {
  Alert,
  Anchor,
  Button,
  Card,
  Group,
  Radio,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue, useStore } from "jotai";
import { AlertCircle } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError } from "@/bindings";
import { assistantAvailableAtom } from "@/state/coachAvailability";
import { startPersonalCoachWork } from "@/state/dockMode";
import { personalRunningTurnAtom } from "@/state/personalCoach";
import {
  buildStartingPlanSuggestion,
  isValidSuggestionHours,
  type StartingPlanSuggestion,
  TRAINING_RATING_BANDS,
  TRAINING_SUGGESTION_MAX_HOURS,
  TRAINING_SUGGESTION_MIN_HOURS,
  type TrainingRatingBand,
  trainingRatingBandLabel,
} from "@/utils/coach/training";
import classes from "./CoachPage.module.css";
import { formatTrainingErrorMessage } from "./trainingErrors";

/**
 * "Plan it with the Coach": opens the Coach in the side panel with the starting question, through
 * the same start procedure as the reviews (step 8, R3.3): a conversation with messages first asks
 * whether to start a new one, and while the Coach cannot send yet the question waits in an empty
 * composer, where the panel shows what is missing.
 */
function PlanWithCoachButton({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const atoms = useStore();
  const running = useAtomValue(personalRunningTurnAtom) !== null;

  return (
    <Button
      variant="filled"
      disabled={disabled || running}
      onClick={() =>
        startPersonalCoachWork(atoms, {
          kind: "planWithCoach",
          question: t("Coach.Training.Setup.CoachMessage"),
        })
      }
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
  const coachUsable = useAtomValue(assistantAvailableAtom);
  const [step, setStep] = useState<"choice" | "template">("choice");
  const [hoursText, setHoursText] = useState("5");
  const [hoursError, setHoursError] = useState<string | null>(null);
  // No band is chosen in advance: a wrong default would split the week silently.
  const [ratingBand, setRatingBand] = useState<TrainingRatingBand | null>(null);
  const [ratingError, setRatingError] = useState<string | null>(null);

  const handleBuildSuggestion = () => {
    const trimmed = hoursText.trim();
    const hours = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
    // Both errors show at once, so one click names everything that is missing.
    setHoursError(
      isValidSuggestionHours(hours)
        ? null
        : t("Coach.Training.Setup.HoursError", {
            min: TRAINING_SUGGESTION_MIN_HOURS,
            max: TRAINING_SUGGESTION_MAX_HOURS,
          }),
    );
    setRatingError(ratingBand ? null : t("Coach.Training.Setup.RatingError"));
    const suggestion = ratingBand ? buildStartingPlanSuggestion(hours, ratingBand, t) : null;
    if (suggestion) {
      onSuggestionReady(suggestion);
    }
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

        {step === "choice" ? (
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
              {coachUsable && <PlanWithCoachButton disabled={dismissing} />}
              <Button
                variant={coachUsable ? "default" : "filled"}
                disabled={dismissing}
                onClick={() => {
                  setHoursError(null);
                  setRatingError(null);
                  setStep("template");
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

            {!coachUsable && (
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
                {t("Coach.Training.Setup.TemplateTitle")}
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

            <Radio.Group
              label={t("Coach.Training.Setup.RatingLabel")}
              description={t("Coach.Training.Setup.RatingHint")}
              value={ratingBand ?? ""}
              onChange={(value) => {
                setRatingBand(TRAINING_RATING_BANDS.find((band) => band === value) ?? null);
                setRatingError(null);
              }}
              error={ratingError ?? undefined}
              data-testid="training-setup-rating"
            >
              <Stack gap="xs" mt="xs">
                {TRAINING_RATING_BANDS.map((band) => (
                  <Radio
                    key={band}
                    value={band}
                    label={trainingRatingBandLabel(band, t)}
                    data-testid={`training-setup-rating-${band}`}
                  />
                ))}
              </Stack>
            </Radio.Group>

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
                  setRatingError(null);
                  setStep("choice");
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
