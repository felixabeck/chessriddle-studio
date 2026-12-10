import { Alert, Button, Card, Group, Paper, Stack, Text, Title } from "@mantine/core";
import { useAtom } from "jotai";
import { AlertCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { SwitchRow } from "@/components/common/SwitchRow";
import { type CoachWritesPreference, coachWritesAtom, DEFAULT_COACH_WRITES } from "@/state/atoms";
import classes from "./CoachPage.module.css";

/** The stored switches of a readable preference, without the unreadable mark. */
function writes(preference: CoachWritesPreference): CoachWritesPreference {
  return {
    version: 3,
    gameNotes: preference.gameNotes,
    gameComments: preference.gameComments,
    training: preference.training,
  };
}

/**
 * What the Coach may write on its own: game notes (area 1), its comments and variations in
 * stored games (area 2) and the training side: the plan, the calendar, the training log, reviews
 * and material details (area 3). Every change it makes is listed under its answer and can be
 * undone there.
 */
export function WriteAccessCard() {
  const { t } = useTranslation();
  const [preference, setPreference] = useAtom(coachWritesAtom);
  return (
    <Card
      withBorder
      radius="lg"
      p="md"
      className={`${classes.card} wrap-anywhere`}
      data-testid="coach-write-access-card"
    >
      <Stack gap="md">
        <div className={classes.sectionHeading}>
          <Title order={2} size="h4">
            {t("Coach.WriteAccess.Title")}
          </Title>
        </div>
        <Text size="sm" c="dimmed">
          {t("Coach.WriteAccess.Intro")}
        </Text>
        {preference.unreadable && (
          <Alert
            color="warning"
            variant="light"
            icon={<AlertCircle size="1rem" />}
            data-testid="coach-write-access-unreadable"
          >
            <Group justify="space-between" gap="sm" wrap="wrap">
              <Text size="sm">{t("Coach.WriteAccess.Unreadable")}</Text>
              <Button
                size="xs"
                variant="default"
                onClick={() => setPreference(DEFAULT_COACH_WRITES)}
              >
                {t("Coach.WriteAccess.Reset")}
              </Button>
            </Group>
          </Alert>
        )}
        <Paper variant="inset" p="sm" radius="md">
          <SwitchRow
            className={classes.sourceRow}
            data-testid="coach-write-access-game-notes"
            label={t("Coach.WriteAccess.GameNotes")}
            description={t("Coach.WriteAccess.GameNotesHint")}
            checked={preference.gameNotes}
            disabled={preference.unreadable}
            onChange={(on) => setPreference({ ...writes(preference), gameNotes: on })}
          />
          <SwitchRow
            className={classes.sourceRow}
            data-testid="coach-write-access-game-comments"
            label={t("Coach.WriteAccess.GameComments")}
            description={t("Coach.WriteAccess.GameCommentsHint")}
            checked={preference.gameComments}
            disabled={preference.unreadable}
            onChange={(on) => setPreference({ ...writes(preference), gameComments: on })}
          />
          <SwitchRow
            className={classes.sourceRow}
            data-testid="coach-write-access-training"
            label={t("Coach.WriteAccess.Training")}
            description={t("Coach.WriteAccess.TrainingHint")}
            checked={preference.training}
            disabled={preference.unreadable}
            onChange={(on) => setPreference({ ...writes(preference), training: on })}
          />
        </Paper>
      </Stack>
    </Card>
  );
}
