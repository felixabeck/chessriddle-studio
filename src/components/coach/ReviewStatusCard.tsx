import { Alert, Button, Card, Group, Paper, Select, Stack, Text, Title } from "@mantine/core";
import { AlertCircle, Pause, Play, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SwitchRow } from "@/components/common/SwitchRow";
import type {
  BackgroundReviewPhase,
  BackgroundReviewState,
} from "@/state/atoms/backgroundReviewState";
import type {
  BackgroundReviewSettings,
  BackgroundReviewStrength,
} from "@/state/backgroundReviewSettings";
import { reviewStrengthOptions } from "@/components/settings/reviewStrengthOptions";
import classes from "./CoachPage.module.css";

interface ReviewStatusCardProps {
  state: BackgroundReviewState;
  settings: BackgroundReviewSettings;
  paused: boolean;
  onChangeSettings: (next: BackgroundReviewSettings) => void;
  onTogglePause: () => void;
  onResumeFromError: () => void;
  onOpenEngines: () => void;
}

/** Whether the automatic review cannot go on until the player does something. */
export function isReviewProblem(phase: BackgroundReviewPhase): boolean {
  return (
    phase === "noEngine" ||
    phase === "engineFailed" ||
    phase === "storeUnavailable" ||
    phase === "startFailed"
  );
}

function statusDescription(
  t: ReturnType<typeof useTranslation>["t"],
  state: BackgroundReviewState,
): string {
  switch (state.phase) {
    case "notStarted":
      return t("Coach.Status.Phase.NotStarted");
    case "off":
      return t("Coach.Status.Phase.Off");
    case "idle":
      return t("Coach.Status.Phase.Idle");
    case "noEngine":
      return t("Coach.Status.Phase.NoEngine");
    case "paused":
      return t("Coach.Status.Phase.Paused");
    case "waitingForUserReport":
      return t("Coach.Status.Phase.WaitingForUserReport");
    case "lookingForGames":
      return t("Coach.Status.Phase.LookingForGames");
    case "reviewing":
      if (state.currentGame) {
        const players = `${state.currentGame.white} – ${state.currentGame.black}`;
        const progress = `${state.currentGame.completedInPass + 1}/${state.currentGame.totalInPass}`;
        return state.currentGame.date
          ? t("Coach.Status.Phase.ReviewingGameDated", {
              players,
              date: state.currentGame.date,
              progress,
            })
          : t("Coach.Status.Phase.ReviewingGame", { players, progress });
      }
      return t("Coach.Status.Phase.Reviewing");
    case "engineFailed":
      return t("Coach.Status.Phase.EngineFailed");
    case "storeUnavailable":
      return t("Coach.Status.Phase.StoreUnavailable");
    case "startFailed":
      return t("Coach.Status.Phase.StartFailed");
  }
}

export function ReviewStatusCard({
  state,
  settings,
  paused,
  onChangeSettings,
  onTogglePause,
  onResumeFromError,
  onOpenEngines,
}: ReviewStatusCardProps) {
  const { t } = useTranslation();
  const showNoEngineNotice = state.phase === "noEngine";
  // Also with automatic review off: a requested review runs then, and can be paused.
  const canPauseOrResume =
    state.phase !== "off" &&
    state.phase !== "noEngine" &&
    state.phase !== "storeUnavailable" &&
    state.phase !== "startFailed";

  return (
    <Card withBorder radius="lg" p="md" className={`${classes.card} wrap-anywhere`}>
      <Stack gap="md">
        <div className={classes.sectionHeading}>
          <Title order={2} size="h4">
            {t("Coach.Status.Title")}
          </Title>
          {state.phase === "engineFailed" ? (
            <Button
              size="xs"
              variant="filled"
              leftSection={<Play size="0.875rem" />}
              onClick={onResumeFromError}
            >
              {t("Coach.Status.Resume")}
            </Button>
          ) : (
            canPauseOrResume && (
              <Button
                size="xs"
                variant="default"
                leftSection={paused ? <Play size="0.875rem" /> : <Pause size="0.875rem" />}
                onClick={onTogglePause}
              >
                {paused ? t("Coach.Status.Resume") : t("Coach.Status.Pause")}
              </Button>
            )
          )}
        </div>

        <Paper variant="inset" p="sm" radius="md">
          <Stack gap="xs">
            <Text size="sm" fw={500} data-testid="coach-review-status-text">
              {statusDescription(t, state)}
            </Text>
            <Group gap="lg" wrap="wrap">
              <Text size="sm" c="dimmed" className={classes.tabular}>
                {t("Coach.Status.ReviewedCount", { count: state.reviewedCount })}
              </Text>
              <Text size="sm" c="dimmed" className={classes.tabular}>
                {t("Coach.Status.FailedCount", { count: state.failedCount })}
              </Text>
            </Group>
          </Stack>
        </Paper>

        {showNoEngineNotice && (
          <Alert color="warning" variant="light" icon={<TriangleAlert size="1rem" />}>
            <Group justify="space-between" gap="sm" wrap="wrap">
              <Text size="sm" style={{ flex: "1 1 12rem" }}>
                {t("Coach.Status.NoEngineNotice")}
              </Text>
              <Button size="xs" variant="default" onClick={onOpenEngines}>
                {t("Coach.Status.OpenEngines")}
              </Button>
            </Group>
          </Alert>
        )}

        {state.phase === "engineFailed" && (
          <Alert color="danger" variant="light" icon={<AlertCircle size="1rem" />}>
            <Text size="sm">{t("Coach.Status.EngineFailedNotice")}</Text>
          </Alert>
        )}

        <Stack gap="sm">
          <SwitchRow
            label={t("Settings.BackgroundReview.Enabled")}
            description={t("Settings.BackgroundReview.Enabled.Desc")}
            checked={settings.enabled}
            onChange={(enabled) => onChangeSettings({ ...settings, enabled })}
          />
          <SwitchRow
            label={t("Settings.BackgroundReview.IncludeOlder")}
            description={t("Settings.BackgroundReview.IncludeOlder.Desc")}
            checked={settings.includeOlderGames}
            onChange={(includeOlderGames) => onChangeSettings({ ...settings, includeOlderGames })}
          />
          <Select
            label={t("Settings.BackgroundReview.Strength")}
            description={t("Settings.BackgroundReview.Strength.Desc")}
            allowDeselect={false}
            data={reviewStrengthOptions(t)}
            value={settings.strength}
            onChange={(strength) =>
              strength &&
              onChangeSettings({ ...settings, strength: strength as BackgroundReviewStrength })
            }
          />
        </Stack>
      </Stack>
    </Card>
  );
}
