import { Alert, Button, Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { CalendarRange, NotebookError } from "@/bindings";
import {
  eventsByDay,
  formatWeekdayShort,
  monthGridWeeks,
  summarizeTasks,
  tasksByDay,
} from "@/utils/coach/calendar";
import { addCalendarDays, type CalendarDate, type CalendarDateRange } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import { formatCalendarDate, type NotebookStoreFatalState } from "./coachPageState";
import { EventKindBadge } from "./TrainingEventLine";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { useCalendarRange } from "./useCalendarRange";

/** How many dates a month cell names before "+n". */
const MONTH_CELL_EVENTS = 2;

function dayNumber(day: CalendarDate): string {
  return String(Number(day.slice(8, 10)));
}

/** The loading and error states of a calendar read, shared by the day card and the period views. */
export function RangeState({
  error,
  loading,
  onRetry,
  testId,
}: {
  error: ReturnType<typeof useCalendarRange>["error"];
  loading: boolean;
  onRetry: () => void;
  testId: string;
}) {
  const { t } = useTranslation();
  if (error) {
    return (
      <Alert
        color="danger"
        variant="light"
        icon={<AlertCircle size="1rem" />}
        data-testid={`${testId}-error`}
      >
        <Group justify="space-between" align="center" gap="sm" wrap="wrap">
          <Text size="sm">{formatTrainingErrorMessage(t, error, "tasks")}</Text>
          <Button size="xs" variant="default" onClick={onRetry}>
            {t("Common.Retry")}
          </Button>
        </Group>
      </Alert>
    );
  }
  if (loading) {
    return (
      <Group justify="center" py="sm" data-testid={`${testId}-loading`}>
        <Loader size="sm" />
      </Group>
    );
  }
  return null;
}

function TaskMark({
  summaries,
  day,
}: {
  summaries: Map<CalendarDate, ReturnType<typeof summarizeTasks>>;
  day: CalendarDate;
}) {
  const summary = summaries.get(day);
  if (!summary || summary.total === 0) return null;
  return (
    <Text
      size="xs"
      c={summary.done === summary.total ? undefined : "dimmed"}
      fw={summary.done === summary.total ? 600 : undefined}
      className={classes.tabular}
      data-testid="training-period-task-mark"
    >
      {`${summary.done}/${summary.total}`}
    </Text>
  );
}

function useDayMaps(range: CalendarRange | null, first: CalendarDate, last: CalendarDate) {
  return useMemo(() => {
    if (!range) return null;
    const events = eventsByDay(range, first, last);
    const summaries = new Map<CalendarDate, ReturnType<typeof summarizeTasks>>();
    for (const [day, tasks] of tasksByDay(range.tasks)) summaries.set(day, summarizeTasks(tasks));
    return { events, summaries };
  }, [range, first, last]);
}

/** The seven days of a week as rows: dates, tasks done of all, minutes done; a click selects. */
export function TrainingWeekDays({
  week,
  today,
  selectedDay,
  onSelectDay,
  reloadKey,
  onStoreFatal,
}: {
  week: CalendarDateRange;
  today: CalendarDate;
  selectedDay: CalendarDate;
  onSelectDay: (day: CalendarDate) => void;
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { t, i18n } = useTranslation();
  const { range, loading, error, retry } = useCalendarRange({
    start: week.startDate,
    end: week.endDate,
    reloadKey,
    onStoreFatal,
  });
  const maps = useDayMaps(range, week.startDate, week.endDate);
  const weekDays = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addCalendarDays(week.startDate, i)),
    [week.startDate],
  );

  if (!maps) {
    return (
      <RangeState error={error} loading={loading} onRetry={retry} testId="training-week-days" />
    );
  }

  return (
    <Stack gap={2} data-testid="training-week-days">
      {error && (
        <RangeState error={error} loading={false} onRetry={retry} testId="training-week-days" />
      )}
      {weekDays.map((day) => {
        const events = maps.events.get(day) ?? [];
        const summary = maps.summaries.get(day);
        return (
          <UnstyledButton
            key={day}
            className={classes.weekDayRow}
            data-selected={day === selectedDay ? "true" : undefined}
            data-today={day === today ? "true" : undefined}
            onClick={() => onSelectDay(day)}
            aria-label={formatCalendarDate(day, i18n?.language)}
            data-testid="training-week-day"
          >
            <Text size="sm" fw={600} className={`${classes.tabular} ${classes.weekDayLabel}`}>
              {`${formatWeekdayShort(day, i18n?.language)} ${dayNumber(day)}`}
            </Text>
            <Group gap={4} wrap="wrap" className={classes.dayTaskBody}>
              {events.map(({ event, firstDay }) => (
                <EventKindBadge key={`${event.id}-${firstDay}`} kind={event.kind}>
                  {event.startTime ? `${event.startTime} ${event.title}` : event.title}
                </EventKindBadge>
              ))}
            </Group>
            {summary && summary.doneMinutes > 0 && (
              <Text size="xs" c="dimmed" className={classes.tabular}>
                {t("Coach.Training.Week.Minutes", { minutes: summary.doneMinutes })}
              </Text>
            )}
            <TaskMark summaries={maps.summaries} day={day} />
          </UnstyledButton>
        );
      })}
    </Stack>
  );
}

/** A month as a grid from the plan's first weekday: day number, up to two dates, the task mark. */
export function TrainingMonthGrid({
  month,
  firstWeekday,
  today,
  selectedDay,
  onSelectDay,
  reloadKey,
  onStoreFatal,
  onStateChange,
}: {
  month: CalendarDateRange;
  firstWeekday: number;
  today: CalendarDate;
  selectedDay: CalendarDate;
  onSelectDay: (day: CalendarDate) => void;
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
  /** Reports the month's read, for the Coach's page context. */
  onStateChange?: (state: { loading: boolean; error: NotebookError | null }) => void;
}) {
  const { t, i18n } = useTranslation();
  const weeks = useMemo(() => monthGridWeeks(month, firstWeekday), [month, firstWeekday]);
  const first = weeks[0][0];
  const last = weeks[weeks.length - 1][6];
  const { range, loading, error, retry } = useCalendarRange({
    start: first,
    end: last,
    reloadKey,
    onStoreFatal,
  });
  const maps = useDayMaps(range, first, last);
  useEffect(() => {
    onStateChange?.({ loading: loading && !maps, error });
  }, [error, loading, maps, onStateChange]);

  if (!maps) {
    return <RangeState error={error} loading={loading} onRetry={retry} testId="training-month" />;
  }

  return (
    <Stack gap="xs">
      {error && (
        <RangeState error={error} loading={false} onRetry={retry} testId="training-month" />
      )}
      <div className={classes.monthGrid} data-testid="training-month-grid">
        {weeks[0].map((day) => (
          <Text key={`head-${day}`} size="xs" c="dimmed" ta="center" className={classes.monthHead}>
            {formatWeekdayShort(day, i18n?.language)}
          </Text>
        ))}
        {weeks.flat().map((day) => {
          const events = maps.events.get(day) ?? [];
          const outside = day < month.startDate || day > month.endDate;
          return (
            <UnstyledButton
              key={day}
              className={classes.monthCell}
              data-outside={outside ? "true" : undefined}
              data-selected={day === selectedDay ? "true" : undefined}
              data-today={day === today ? "true" : undefined}
              onClick={() => onSelectDay(day)}
              aria-label={formatCalendarDate(day, i18n?.language)}
              data-testid="training-month-day"
              data-day={day}
            >
              <Group justify="space-between" gap={2} wrap="nowrap">
                <Text size="xs" fw={600} className={classes.tabular}>
                  {dayNumber(day)}
                </Text>
                <TaskMark summaries={maps.summaries} day={day} />
              </Group>
              <Stack gap={2}>
                {events.slice(0, MONTH_CELL_EVENTS).map(({ event, firstDay }) => (
                  <EventKindBadge
                    key={`${event.id}-${firstDay}`}
                    kind={event.kind}
                    size="xs"
                    className={classes.monthEvent}
                    testId="training-month-event"
                  >
                    {event.title}
                  </EventKindBadge>
                ))}
                {events.length > MONTH_CELL_EVENTS && (
                  <Text size="xs" c="dimmed">
                    {t("Coach.Training.Month.More", { count: events.length - MONTH_CELL_EVENTS })}
                  </Text>
                )}
              </Stack>
            </UnstyledButton>
          );
        })}
      </div>
    </Stack>
  );
}
