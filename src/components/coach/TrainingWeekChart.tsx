import { Group, Stack, Text, UnstyledButton } from "@mantine/core";
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { TrainingArea } from "@/bindings";
import {
  type DayEvent,
  dayParts,
  type DayTraining,
  formatWeekdayShort,
} from "@/utils/coach/calendar";
import type { CalendarDate } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import {
  dayButtonText,
  dayMinutesText,
  dayPartAreas,
  DayPartsStack,
  dayScale,
} from "./TrainingDayParts";
import { EventKindBadge } from "./TrainingEventLine";
import { dayNumber } from "./trainingFormat";

export type WeekChartDay = { day: CalendarDate; training: DayTraining; events: DayEvent[] };

/**
 * The seven days of a week as columns: the plan as a wide grey column, and in front of it what was
 * trained, in the areas' colours and striped where it was not planned. The minutes and the ticks
 * stand below each column as text, the minutes per area in its hint; the days' dates stand under
 * the chart. A click selects the day.
 */
export function TrainingWeekChart({
  days,
  areas,
  today,
  selectedDay,
  onSelectDay,
}: {
  days: WeekChartDay[];
  areas: readonly TrainingArea[] | null;
  today: CalendarDate;
  selectedDay: CalendarDate;
  onSelectDay: (day: CalendarDate) => void;
}) {
  const { t, i18n } = useTranslation();
  const partAreas = dayPartAreas(areas);
  const scale = dayScale(days.map(({ training }) => training));
  const height = (minutes: number) => `${(minutes / scale) * 100}%`;
  const withEvents = days.filter(({ events }) => events.length > 0);

  return (
    <Stack gap="sm" data-testid="training-week-days">
      <div className={classes.weekChart}>
        {days.map(({ day, training }) => {
          const { done, total, plannedMinutes, trainedMinutes } = training;
          return (
            <UnstyledButton
              key={day}
              className={classes.weekColumn}
              data-selected={day === selectedDay ? "true" : undefined}
              data-today={day === today ? "true" : undefined}
              onClick={() => onSelectDay(day)}
              {...dayButtonText(t, i18n?.language, day, training, areas)}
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
                {trainedMinutes > 0 && (
                  <span
                    className={classes.weekBarTrained}
                    style={{ height: height(trainedMinutes) }}
                    data-testid="training-week-trained"
                  >
                    <DayPartsStack parts={dayParts(training.trained, partAreas)} />
                  </span>
                )}
              </span>
              <Text size="xs" fw={600} className={classes.weekColumnDay}>
                {`${formatWeekdayShort(day, i18n?.language)} ${dayNumber(day)}`}
              </Text>
              <Text size="xs" c="dimmed" className={classes.tabular}>
                {dayMinutesText(t, training) ?? "–"}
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
