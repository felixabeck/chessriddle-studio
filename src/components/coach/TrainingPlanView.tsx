import { Alert, Button, Card, Divider, Group, Loader, Stack, Text, Title } from "@mantine/core";
import { AlertCircle, Pencil } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingPlan } from "@/bindings";
import { Emoji } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import { activityLabel, areaLook } from "@/utils/coach/trainingActivity";
import classes from "./CoachPage.module.css";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { formatWeekdayName } from "./trainingFormat";

export function TrainingPlanView({
  plan,
  loading,
  loadError,
  onRetry,
  onStartPlan,
  onEditPlan,
}: {
  plan: TrainingPlan | null;
  loading: boolean;
  loadError: NotebookError | null;
  onRetry: () => void;
  onStartPlan: () => void;
  onEditPlan: () => void;
}) {
  const { t } = useTranslation();

  if (loadError) {
    return (
      <Alert
        color="danger"
        variant="light"
        icon={<AlertCircle size="1rem" />}
        data-testid="training-plan-error"
      >
        <Group justify="space-between" align="center" gap="sm" wrap="wrap">
          <Text size="sm">{formatTrainingErrorMessage(t, loadError, "plan")}</Text>
          <Button size="xs" variant="default" onClick={onRetry} data-testid="training-plan-retry">
            {t("Common.Retry")}
          </Button>
        </Group>
      </Alert>
    );
  }

  if (loading) {
    return (
      <Group justify="center" py="lg" data-testid="training-plan-loading">
        <Loader size="sm" />
      </Group>
    );
  }

  if (!plan) {
    return (
      <Card
        withBorder
        radius="lg"
        padding="lg"
        className={classes.card}
        data-testid="training-plan-empty"
      >
        <Stack gap="sm">
          <Title order={2} size="h4">
            {t("Coach.Training.Plan.EmptyTitle")}
          </Title>
          <Text size="sm" c="dimmed">
            {t("Coach.Training.Plan.EmptyBody")}
          </Text>
          <div>
            <Button
              variant="default"
              onClick={onStartPlan}
              data-testid="training-plan-start-button"
            >
              {t("Coach.Training.Plan.StartPlan")}
            </Button>
          </div>
        </Stack>
      </Card>
    );
  }

  return (
    <Card
      withBorder
      radius="lg"
      padding="lg"
      className={classes.card}
      data-testid="training-plan-card"
    >
      <Stack gap="md">
        <div className={classes.sectionHeading}>
          <Title order={2} size="h4">
            {t("Coach.Training.Plan.Title")}
          </Title>
          <Button
            size="xs"
            variant="default"
            leftSection={<Pencil size="0.875rem" strokeWidth={2} aria-hidden />}
            onClick={onEditPlan}
            data-testid="training-plan-edit-button"
          >
            {t("Coach.Notebook.Action.Edit")}
          </Button>
        </div>

        {plan.goal.trim().length > 0 && (
          <Stack gap={4}>
            <Text size="xs" fw={600} c="dimmed">
              {t("Coach.Training.PlanDialog.GoalLabel")}
            </Text>
            <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {plan.goal}
            </Text>
          </Stack>
        )}

        {plan.note.trim().length > 0 && (
          <Stack gap={4}>
            <Text size="xs" fw={600} c="dimmed">
              {t("Coach.Training.PlanDialog.NoteLabel")}
            </Text>
            <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {plan.note}
            </Text>
          </Stack>
        )}

        <Text size="xs" c="dimmed">
          {t("Coach.Training.Plan.WeekStartsOn", {
            weekday: formatWeekdayName(t, plan.firstWeekday),
          })}
        </Text>

        {plan.areas.length > 0 && (
          <>
            <Divider />
            <Stack gap="xs">
              <Text size="sm" fw={600}>
                {t("Coach.Training.PlanDialog.AreasHeading")}
              </Text>
              <Stack gap={6}>
                {plan.areas.map((area, index) => (
                  <Group
                    key={area.id}
                    justify="space-between"
                    align="baseline"
                    gap="sm"
                    wrap="wrap"
                    data-testid="training-plan-area-item"
                  >
                    <Text size="sm" style={{ overflowWrap: "anywhere" }}>
                      <span className={classes.weekMeterIcon}>
                        <Emoji glyph={emojiOf(areaLook(area, index).icon)} />
                      </span>
                      {area.name}
                      {area.activities.length > 0 && (
                        <Text span size="xs" c="dimmed">
                          {` · ${area.activities.map((one) => activityLabel(t, one)).join(", ")}`}
                        </Text>
                      )}
                    </Text>
                    {area.weeklyTargetMinutes !== null && (
                      <Text size="xs" c="dimmed" className={classes.tabular}>
                        {t("Coach.Training.Plan.MinutesPerWeek", {
                          minutes: area.weeklyTargetMinutes,
                        })}
                      </Text>
                    )}
                  </Group>
                ))}
              </Stack>
            </Stack>
          </>
        )}

        {plan.weeklyQuestions.length > 0 && (
          <>
            <Divider />
            <Stack gap="xs">
              <Text size="sm" fw={600}>
                {t("Coach.Training.PlanDialog.WeeklyQuestionsHeading")}
              </Text>
              <Stack gap={4}>
                {plan.weeklyQuestions.map((q) => (
                  <Text key={q.id} size="sm" style={{ overflowWrap: "anywhere" }}>
                    {q.text}
                  </Text>
                ))}
              </Stack>
            </Stack>
          </>
        )}

        {plan.monthlyQuestions.length > 0 && (
          <>
            <Divider />
            <Stack gap="xs">
              <Text size="sm" fw={600}>
                {t("Coach.Training.PlanDialog.MonthlyQuestionsHeading")}
              </Text>
              <Stack gap={4}>
                {plan.monthlyQuestions.map((q) => (
                  <Text key={q.id} size="sm" style={{ overflowWrap: "anywhere" }}>
                    {q.text}
                  </Text>
                ))}
              </Stack>
            </Stack>
          </>
        )}
      </Stack>
    </Card>
  );
}
