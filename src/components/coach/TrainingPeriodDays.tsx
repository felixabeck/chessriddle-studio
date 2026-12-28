import {
  Alert,
  Button,
  Card,
  Group,
  Loader,
  Stack,
  Text,
  Title,
  UnstyledButton,
} from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { type CSSProperties, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { CalendarRange, NotebookError, TrainingArea } from "@/bindings";
import {
  eventsByDay,
  formatWeekdayShort,
  monthGridWeeks,
  dayParts,
  dayTraining,
  type DayTraining,
  trainingByDay,
} from "@/utils/coach/calendar";
import { areaLook } from "@/utils/coach/trainingActivity";
import { addCalendarDays, type CalendarDate, type CalendarDateRange } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import { formatCalendarDate, type NotebookStoreFatalState } from "./coachPageState";
import { EventKindBadge } from "./TrainingEventLine";
import {
  dayButtonText,
  dayMinutesText,
  dayPartAreas,
  DayPartsStack,
  dayScale,
} from "./TrainingDayParts";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { dayNumber, formatMonth } from "./trainingFormat";
import { TrainingMinutesRows } from "./TrainingMinutesRows";
import { TrainingWeekChart } from "./TrainingWeekChart";
import { useCalendarRange } from "./useCalendarRange";
import { useHeldAnswer, withNeighbourWeeks } from "./useRangeRead";

/** How many dates a month cell names before "+n". */
const MONTH_CELL_EVENTS = 2;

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
  summaries: Map<CalendarDate, DayTraining>;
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
    const summaries = trainingByDay(range);
    return { events, summaries };
  }, [range, first, last]);
}

/** The seven days of a week, planned beside trained; a click selects one. */
export function TrainingWeekDays({
  week,
  areas,
  today,
  selectedDay,
  onSelectDay,
  reloadKey,
  onStoreFatal,
}: {
  week: CalendarDateRange;
  /** The plan's areas in its order, which gives each its colour; `null` until the plan is read. */
  areas: readonly TrainingArea[] | null;
  today: CalendarDate;
  selectedDay: CalendarDate;
  onSelectDay: (day: CalendarDate) => void;
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { startDate, endDate } = week;
  const around = useMemo(() => withNeighbourWeeks({ startDate, endDate }), [startDate, endDate]);
  const { range, loading, error, retry } = useCalendarRange({
    start: startDate,
    end: endDate,
    around,
    reloadKey,
    onStoreFatal,
  });
  const read = useMemo(
    () => (range ? { week: { startDate, endDate }, range } : null),
    [range, startDate, endDate],
  );
  const { shown, held } = useHeldAnswer(read, loading);
  const shownWeek = shown?.week ?? week;
  const maps = useDayMaps(shown?.range ?? null, shownWeek.startDate, shownWeek.endDate);
  const weekDays = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addCalendarDays(shownWeek.startDate, i)),
    [shownWeek.startDate],
  );

  if (!maps) {
    return (
      <RangeState error={error} loading={loading} onRetry={retry} testId="training-week-days" />
    );
  }

  return (
    <Stack gap="xs" inert={held}>
      {error && (
        <RangeState error={error} loading={false} onRetry={retry} testId="training-week-days" />
      )}
      <TrainingWeekChart
        days={weekDays.map((day) => ({
          day,
          training: maps.summaries.get(day) ?? dayTraining([], []),
          events: maps.events.get(day) ?? [],
        }))}
        areas={areas}
        today={today}
        selectedDay={selectedDay}
        onSelectDay={onSelectDay}
      />
    </Stack>
  );
}

/**
 * A month as a grid from the plan's first weekday, and below it the minutes per area. Each day has
 * its number, the task mark, up to two dates and its minutes, and fills from the bottom in the
 * areas' colours on one scale of minutes for the whole grid; the grey level behind is the plan.
 */
export function TrainingMonthGrid({
  month,
  areas,
  firstWeekday,
  today,
  selectedDay,
  onSelectDay,
  reloadKey,
  onStoreFatal,
  onStateChange,
}: {
  month: CalendarDateRange;
  areas: readonly TrainingArea[] | null;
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
  const read = useMemo(() => (range ? { month, weeks, range } : null), [month, weeks, range]);
  const { shown, held } = useHeldAnswer(read, loading);
  const shownMonth = shown?.month ?? month;
  const shownWeeks = shown?.weeks ?? weeks;
  const maps = useDayMaps(
    shown?.range ?? null,
    shownWeeks[0][0],
    shownWeeks[shownWeeks.length - 1][6],
  );
  // The Coach's page context hears of the month asked for, not of the one held on screen.
  const waiting = loading && range === null;
  useEffect(() => {
    onStateChange?.({ loading: waiting, error });
  }, [error, waiting, onStateChange]);

  if (!maps) {
    return <RangeState error={error} loading={loading} onRetry={retry} testId="training-month" />;
  }

  const partAreas = dayPartAreas(areas);
  const scale = dayScale(maps.summaries.values());
  const share = (minutes: number) => ({ "--day-share": minutes / scale }) as CSSProperties;

  return (
    <Stack gap="md" inert={held}>
      <Card withBorder radius="lg" padding="xs" className={classes.card}>
        <Stack gap="xs">
          {error && (
            <RangeState error={error} loading={false} onRetry={retry} testId="training-month" />
          )}
          <div className={classes.monthGrid} data-testid="training-month-grid">
            {shownWeeks[0].map((day) => (
              <Text
                key={`head-${day}`}
                size="xs"
                c="dimmed"
                ta="center"
                className={classes.monthHead}
              >
                {formatWeekdayShort(day, i18n?.language)}
              </Text>
            ))}
            {shownWeeks.flat().map((day) => {
              const events = maps.events.get(day) ?? [];
              const outside = day < shownMonth.startDate || day > shownMonth.endDate;
              const training = maps.summaries.get(day) ?? dayTraining([], []);
              const minutes = dayMinutesText(t, training);
              // The month shows areas and minutes; what was additional is told in the hint.
              const parts = dayParts(
                training.trained.map((row) => ({ ...row, additionalMinutes: 0 })),
                partAreas,
              );
              return (
                <UnstyledButton
                  key={day}
                  className={classes.monthCell}
                  data-outside={outside ? "true" : undefined}
                  data-selected={day === selectedDay ? "true" : undefined}
                  data-today={day === today ? "true" : undefined}
                  onClick={() => onSelectDay(day)}
                  {...(minutes || training.total > 0
                    ? dayButtonText(t, i18n?.language, day, training, areas)
                    : { "aria-label": formatCalendarDate(day, i18n?.language) })}
                  data-testid="training-month-day"
                  data-day={day}
                >
                  {training.plannedMinutes > 0 && (
                    <span
                      className={classes.monthPlanned}
                      style={share(training.plannedMinutes)}
                      aria-hidden="true"
                      data-testid="training-month-planned"
                    />
                  )}
                  {training.trainedMinutes > 0 && (
                    <span
                      className={classes.monthTrained}
                      style={share(training.trainedMinutes)}
                      aria-hidden="true"
                      data-testid="training-month-trained"
                    >
                      <DayPartsStack parts={parts} />
                    </span>
                  )}
                  <Group justify="space-between" gap="0 2px">
                    <Text size="xs" fw={600} className={classes.tabular}>
                      {dayNumber(day)}
                    </Text>
                    <TaskMark summaries={maps.summaries} day={day} />
                  </Group>
                  {minutes && (
                    <Text
                      size="xs"
                      className={classes.tabular}
                      data-testid="training-month-minutes"
                    >
                      {minutes}
                    </Text>
                  )}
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
                        {t("Coach.Training.Month.More", {
                          count: events.length - MONTH_CELL_EVENTS,
                        })}
                      </Text>
                    )}
                  </Stack>
                </UnstyledButton>
              );
            })}
          </div>
          <Group justify="center" className={classes.weekLegend}>
            <span data-kind="planned">{t("Coach.Training.Week.LegendPlanned")}</span>
          </Group>
        </Stack>
      </Card>
      {areas && <MonthMinutes month={shownMonth} areas={areas} range={shown?.range ?? null} />}
    </Stack>
  );
}

/** The month's minutes per area, like the week's; targets are weekly, so the month shows none. */
function MonthMinutes({
  month,
  areas,
  range,
}: {
  month: CalendarDateRange;
  areas: readonly TrainingArea[];
  range: CalendarRange | null;
}) {
  const { i18n } = useTranslation();
  // The grid also reads the days of other months it shows.
  const trained = (range?.trained ?? []).filter(
    ({ date }) => date >= month.startDate && date <= month.endDate,
  );
  const minutesOf = (rows: typeof trained) => rows.reduce((sum, { minutes }) => sum + minutes, 0);
  return (
    <Card
      withBorder
      radius="lg"
      padding="md"
      className={classes.card}
      data-testid="training-month-summary"
    >
      <Stack gap="sm">
        <Title order={2} size="h4">
          {formatMonth(month.startDate, i18n?.language)}
        </Title>
        <TrainingMinutesRows
          areas={areas.map((area, index) => ({
            key: area.id,
            name: area.name,
            logged: minutesOf(trained.filter(({ areaId }) => areaId === area.id)),
            target: null,
            look: areaLook(area, index),
            testId: `training-month-area-${area.id}`,
          }))}
          withoutAreaMinutes={minutesOf(trained.filter(({ areaId }) => areaId === null))}
          totalMinutes={minutesOf(trained)}
          totalTestId="training-month-total"
        />
      </Stack>
    </Card>
  );
}
