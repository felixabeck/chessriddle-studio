import { Group, Stack, Text, UnstyledButton } from "@mantine/core";
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import { type DayEvent, type DayTraining, formatWeekdayShort } from "@/utils/coach/calendar";
import type { CalendarDate } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import { formatCalendarDate } from "./coachPageState";
import { EventKindBadge } from "./TrainingEventLine";
import { dayNumber } from "./trainingFormat";

export type WeekChartDay = { day: CalendarDate; training: DayTraining; events: DayEvent[] };

/**
 * The seven days of a week as columns: what was planned as an outline, what was done on it filled,
 * and training beside the plan on top in another shade. The minutes and the ticks stand below each
 * column as text; the days' dates stand under the chart. A click selects the day.
 */
export function TrainingWeekChart({
  days,
  today,
  selectedDay,
  onSelectDay,
}: {
  days: WeekChartDay[];
  today: CalendarDate;
  selectedDay: CalendarDate;
  onSelectDay: (day: CalendarDate) => void;
}) {
  const { t, i18n } = useTranslation();
  const scale = Math.max(
    1,
    ...days.map(({ training }) => Math.max(training.plannedMinutes, training.trainedMinutes)),
  );
  const height = (minutes: number) => `${(minutes / scale) * 100}%`;
  const withEvents = days.filter(({ events }) => events.length > 0);

  return (
    <Stack gap="sm" data-testid="training-week-days">
      <div className={classes.weekChart}>
        {days.map(({ day, training }) => {
          const { done, total, plannedMinutes, doneMinutes, additionalMinutes, trainedMinutes } =
            training;
          return (
            <UnstyledButton
              key={day}
              className={classes.weekColumn}
              data-selected={day === selectedDay ? "true" : undefined}
              data-today={day === today ? "true" : undefined}
              onClick={() => onSelectDay(day)}
              aria-label={t("Coach.Training.Week.DaySummary", {
                day: formatCalendarDate(day, i18n?.language),
                trained: trainedMinutes,
                planned: plannedMinutes,
                done,
                total,
              })}
              data-testid="training-week-day"
              data-day={day}
            >
              <span className={classes.weekBar} aria-hidden="true">
                {plannedMinutes > 0 && (
                  <span
                    className={classes.weekBarPlanned}
                    style={{ height: height(plannedMinutes) }}
                    data-testid="training-week-planned"
                  />
                )}
                {doneMinutes > 0 && (
                  <span
                    className={classes.weekBarDone}
                    style={{ height: height(doneMinutes) }}
                    data-testid="training-week-done"
                  />
                )}
                {additionalMinutes > 0 && (
                  <span
                    className={classes.weekBarAdditional}
                    style={{ height: height(additionalMinutes), bottom: height(doneMinutes) }}
                    data-testid="training-week-additional"
                  />
                )}
              </span>
              <Text size="xs" fw={600} className={classes.weekColumnDay}>
                {`${formatWeekdayShort(day, i18n?.language)} ${dayNumber(day)}`}
              </Text>
              <Text size="xs" c="dimmed" className={classes.tabular}>
                {trainedMinutes > 0
                  ? t("Coach.Training.Week.Minutes", { minutes: trainedMinutes })
                  : "–"}
              </Text>
              <span className={classes.weekColumnTasks} data-testid="training-period-task-mark">
                {total > 0 && (
                  <>
                    {done === total && <Check size="0.75rem" strokeWidth={3} aria-hidden />}
                    {`${done}/${total}`}
                  </>
                )}
              </span>
            </UnstyledButton>
          );
        })}
      </div>

      <Group gap="md" justify="center" className={classes.weekLegend}>
        <span data-kind="planned">{t("Coach.Training.Week.LegendPlanned")}</span>
        <span data-kind="done">{t("Coach.Training.Week.LegendDone")}</span>
        <span data-kind="additional">{t("Coach.Training.Day.Additional")}</span>
      </Group>

      {withEvents.length > 0 && (
        <Group gap={6} justify="center" data-testid="training-week-events">
          {withEvents.flatMap(({ day, events }) =>
            events.map(({ event, firstDay }) => (
              <EventKindBadge key={`${day}-${event.id}-${firstDay}`} kind={event.kind}>
                {[
                  `${formatWeekdayShort(day, i18n?.language)} ${dayNumber(day)}`,
                  event.startTime,
                  event.title,
                ]
                  .filter(Boolean)
                  .join(" ")}
              </EventKindBadge>
            )),
          )}
        </Group>
      )}
    </Stack>
  );
}
