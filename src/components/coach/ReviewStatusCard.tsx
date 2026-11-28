import { Alert, Button, Card, Group, Paper, Stack, Switch, Text, Title } from "@mantine/core";
import { AlertCircle, Pause, Play, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BackgroundReviewState } from "@/state/atoms/backgroundReviewState";
import type { BackgroundReviewSettings } from "@/state/backgroundReviewSettings";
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
  const canPauseOrResume =
    settings.enabled &&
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
          <div className={classes.settingRow}>
            <div className={classes.settingLabel}>
              <Text size="sm" fw={500}>
                {t("Settings.BackgroundReview.Enabled")}
              </Text>
              <Text size="xs" c="dimmed">
                {t("Settings.BackgroundReview.Enabled.Desc")}
              </Text>
            </div>
            <Switch
              aria-label={t("Settings.BackgroundReview.Enabled")}
              onLabel={t("Common.On")}
              offLabel={t("Common.Off")}
              size="lg"
              checked={settings.enabled}
              onChange={(event) =>
                onChangeSettings({ ...settings, enabled: event.currentTarget.checked })
              }
            />
          </div>

          <div className={classes.settingRow}>
            <div className={classes.settingLabel}>
              <Text size="sm" fw={500}>
                {t("Settings.BackgroundReview.IncludeOlder")}
              </Text>
              <Text size="xs" c="dimmed">
                {t("Settings.BackgroundReview.IncludeOlder.Desc")}
              </Text>
            </div>
            <Switch
              aria-label={t("Settings.BackgroundReview.IncludeOlder")}
              onLabel={t("Common.On")}
              offLabel={t("Common.Off")}
              size="lg"
              checked={settings.includeOlderGames}
              onChange={(event) =>
                onChangeSettings({ ...settings, includeOlderGames: event.currentTarget.checked })
              }
            />
          </div>
        </Stack>
      </Stack>
    </Card>
  );
}
