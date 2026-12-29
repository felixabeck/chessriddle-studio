import { Button, Card, Group, SegmentedControl, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useAtom, useSetAtom } from "jotai";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CalendarEvent,
  NotebookError,
  TaskDeleteScope,
  TrainingArea,
  TrainingPlan,
  TrainingSessionNote,
  TrainingTask,
} from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { monthsBetween, weeksBetween } from "@/utils/coach/calendar";
import { type CalendarDate, monthOfDate, shiftMonth, weekOfDate } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import {
  coachTaskCommentEditsAtom,
  coachTrainingCalendarDayRequestAtom,
  coachTrainingMonthOffsetAtom,
  coachTrainingOffsetsTodayAtom,
  coachTrainingPeriodKindAtom,
  coachTrainingSelectedDayAtom,
  coachTrainingSnapshotAtom,
  coachTrainingWeekOffsetAtom,
  formatCalendarDate,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
  withTaskCommentEdit,
} from "./coachPageState";
import { TrainingDayCard } from "./TrainingDayCard";
import { TrainingDeleteConfirmModal } from "./TrainingDeleteConfirmModal";
import { type EventDialogTarget, TrainingEventDialog } from "./TrainingEventDialog";
import { formatMonth } from "./trainingFormat";
import { TrainingMonthGrid, TrainingWeekDays } from "./TrainingPeriodDays";
import { type TaskDialogTarget, TrainingTaskDialog } from "./TrainingTaskDialog";
import { TrainingThisWeekView } from "./TrainingThisWeekView";
import { formatTrainingErrorMessage } from "./trainingErrors";

const NO_AREAS: TrainingArea[] = [];

/**
 * Training's Calendar view (step 20, rows 43, 44, 46): one day on top with its dates and tasks,
 * and below it the week (with its minutes against the plan and its session notes) or the month.
 * Selecting a day in another week or month moves the period below to it.
 */
export function TrainingCalendarView({
  plan,
  planLoading,
  planError,
  onRetryPlan,
  today,
  reloadKey,
  onChanged,
  onStoreFatal,
  onEditSession,
  onSessionDeleted,
}: {
  plan: TrainingPlan | null;
  planLoading: boolean;
  planError: NotebookError | null;
  onRetryPlan: () => void;
  today: CalendarDate;
  reloadKey: number;
  /** A task or date changed: reload what shows them and the review offers. */
  onChanged: () => void;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
  onEditSession: (note: TrainingSessionNote) => void;
  onSessionDeleted?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const firstWeekday = plan?.firstWeekday ?? 1;
  // Unknown while the plan is read or could not be, unlike a training without a plan.
  const areas = plan?.areas ?? (planLoading || planError ? null : NO_AREAS);
  const [selected, setSelected] = useAtom(coachTrainingSelectedDayAtom);
  const [periodKind, setPeriodKind] = useAtom(coachTrainingPeriodKindAtom);
  const setWeekOffset = useSetAtom(coachTrainingWeekOffsetAtom);
  const [monthOffset, setMonthOffset] = useAtom(coachTrainingMonthOffsetAtom);
  const setOffsetsToday = useSetAtom(coachTrainingOffsetsTodayAtom);
  const setTrainingSnapshot = useSetAtom(coachTrainingSnapshotAtom);
  const day = selected ?? today;

  const [taskDialog, setTaskDialog] = useState<TaskDialogTarget | null>(null);
  const [eventDialog, setEventDialog] = useState<EventDialogTarget | null>(null);
  const [deleteTask, setDeleteTask] = useState<TrainingTask | null>(null);
  const [deleteSession, setDeleteSession] = useState<TrainingSessionNote | null>(null);
  const [deleteEvent, setDeleteEvent] = useState<{
    event: CalendarEvent;
    day: CalendarDate;
  } | null>(null);
  const [exporting, setExporting] = useState(false);

  const shownMonth = useMemo(
    () => shiftMonth(monthOfDate(today), monthOffset),
    [today, monthOffset],
  );

  const selectDay = useCallback(
    (next: CalendarDate) => {
      setSelected(next === today ? null : next);
      setWeekOffset(
        weeksBetween(
          weekOfDate(today, firstWeekday).startDate,
          weekOfDate(next, firstWeekday).startDate,
        ),
      );
      setMonthOffset(monthsBetween(today, next));
      // These offsets count from this `today`; a later re-anchor must not shift them again.
      setOffsetsToday(today);
    },
    [firstWeekday, setMonthOffset, setOffsetsToday, setSelected, setWeekOffset, today],
  );

  // "Show in calendar" from a tasks proposal: taken once the plan's first weekday is known.
  const [dayRequest, setDayRequest] = useAtom(coachTrainingCalendarDayRequestAtom);
  useEffect(() => {
    if (!dayRequest || planLoading) return;
    setDayRequest(null);
    selectDay(dayRequest);
  }, [dayRequest, planLoading, selectDay, setDayRequest]);

  // The month writes the Coach's page context while it shows; the week view writes its own.
  const [monthState, setMonthState] = useState<{
    loading: boolean;
    error: NotebookError | null;
  }>({ loading: true, error: null });
  useEffect(() => {
    if (periodKind !== "month") return;
    setTrainingSnapshot({
      period: { startDate: shownMonth.startDate, endDate: shownMonth.endDate },
      periodKind: "month",
      day,
      loading: planLoading || monthState.loading,
      error: planError ?? monthState.error,
      storeFatal: null,
    });
  }, [
    day,
    monthState,
    periodKind,
    planError,
    planLoading,
    setTrainingSnapshot,
    shownMonth.endDate,
    shownMonth.startDate,
  ]);

  const setCommentEdits = useSetAtom(coachTaskCommentEditsAtom);
  const removeTask = async (task: TrainingTask, scope: TaskDeleteScope) => {
    await tauri.notebookDeleteTask(task.id, scope);
    setCommentEdits((edits) => withTaskCommentEdit(edits, task.id, null));
  };

  const exportCalendar = async () => {
    setExporting(true);
    try {
      await tauri.notebookExportCalendar();
    } catch (cause) {
      const code = notebookErrorCode(cause);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal(code);
        return;
      }
      const text = formatTrainingErrorMessage(t, code, "events");
      notifications.show({ color: "danger", message: text });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Stack gap="md" data-testid="training-calendar-view">
      <TrainingDayCard
        day={day}
        today={today}
        firstWeekday={firstWeekday}
        onSelectDay={selectDay}
        reloadKey={reloadKey}
        onChanged={onChanged}
        onStoreFatal={onStoreFatal}
        onEditTask={(task) => setTaskDialog({ mode: "edit", task })}
        onDeleteTask={setDeleteTask}
        onEditSession={onEditSession}
        onDeleteSession={setDeleteSession}
        onMoreTask={(taskDay, title) => setTaskDialog({ mode: "create", day: taskDay, title })}
        onAddEvent={(eventDay) => setEventDialog({ mode: "create", day: eventDay })}
        onEditEvent={(event, eventDay) => setEventDialog({ mode: "edit", event, day: eventDay })}
      />

      <SegmentedControl
        className={classes.periodSwitch}
        value={periodKind}
        onChange={(value) => setPeriodKind(value === "month" ? "month" : "week")}
        data={[
          { value: "week", label: t("Coach.Training.Period.Week") },
          { value: "month", label: t("Coach.Training.Period.Month") },
        ]}
        data-testid="training-period-switch"
      />

      {periodKind === "week" ? (
        <TrainingThisWeekView
          plan={plan}
          planLoading={planLoading}
          planError={planError}
          onRetryPlan={onRetryPlan}
          today={today}
          reloadKey={reloadKey}
          onStoreFatal={onStoreFatal}
          onEditSession={onEditSession}
          onSessionDeleted={onSessionDeleted}
          selectedDay={day}
          renderDays={(week) => (
            <Card withBorder radius="lg" padding="xs" className={classes.card}>
              <TrainingWeekDays
                week={week}
                areas={areas}
                today={today}
                selectedDay={day}
                onSelectDay={selectDay}
                reloadKey={reloadKey}
                onStoreFatal={onStoreFatal}
              />
            </Card>
          )}
        />
      ) : (
        <Stack gap="md" data-testid="training-month-view">
          <Group justify="space-between" wrap="wrap" gap="sm">
            <div className={classes.weekNav}>
              <IconAction
                variant="default"
                size="sm"
                label={t("Coach.Training.Month.Previous")}
                onClick={() => setMonthOffset((n) => n - 1)}
                data-testid="training-month-prev"
              >
                <ChevronLeft size="1rem" strokeWidth={2} aria-hidden />
              </IconAction>
              <Text size="sm" fw={600} data-testid="training-month-title">
                {formatMonth(shownMonth.startDate, i18n?.language)}
              </Text>
              <IconAction
                variant="default"
                size="sm"
                label={t("Coach.Training.Month.Next")}
                onClick={() => setMonthOffset((n) => n + 1)}
                data-testid="training-month-next"
              >
                <ChevronRight size="1rem" strokeWidth={2} aria-hidden />
              </IconAction>
            </div>
            <Button
              variant="default"
              size="xs"
              leftSection={<Download size="0.875rem" strokeWidth={2} aria-hidden />}
              loading={exporting}
              onClick={() => void exportCalendar()}
              data-testid="training-calendar-export"
            >
              {t("Coach.Training.Month.Export")}
            </Button>
          </Group>
          <TrainingMonthGrid
            month={shownMonth}
            areas={areas}
            firstWeekday={firstWeekday}
            today={today}
            selectedDay={day}
            onSelectDay={selectDay}
            reloadKey={reloadKey}
            onStoreFatal={onStoreFatal}
            onStateChange={setMonthState}
          />
        </Stack>
      )}

      <TrainingTaskDialog
        target={taskDialog}
        onClose={() => setTaskDialog(null)}
        onSaved={() => {
          setTaskDialog(null);
          onChanged();
        }}
        onStoreFatal={onStoreFatal}
      />
      <TrainingEventDialog
        target={eventDialog}
        onClose={() => setEventDialog(null)}
        onSaved={() => {
          setEventDialog(null);
          onChanged();
        }}
        onDelete={(event, eventDay) => {
          setEventDialog(null);
          setDeleteEvent({ event, day: eventDay });
        }}
        onStoreFatal={onStoreFatal}
      />
      <TrainingDeleteConfirmModal
        target={deleteTask}
        onClearTarget={() => setDeleteTask(null)}
        title={t("Coach.Training.Task.DeleteTitle")}
        confirmMessage={
          deleteTask?.seriesId
            ? t("Coach.Training.Task.DeleteRepeatConfirm")
            : t("Coach.Training.Task.DeleteConfirm")
        }
        dialogTestId="training-task-delete-dialog"
        confirmTestId="training-task-confirm-delete"
        onDelete={(task) => removeTask(task, "one")}
        alternative={
          deleteTask?.seriesId
            ? {
                label: t("Coach.Training.Task.DeleteFollowing"),
                testId: "training-task-confirm-delete-following",
                onDelete: (task) => removeTask(task, "thisAndLater"),
              }
            : null
        }
        fullKind="tasks"
        onDeleted={onChanged}
        onStoreFatal={onStoreFatal}
      />
      <TrainingDeleteConfirmModal
        target={deleteSession}
        onClearTarget={() => setDeleteSession(null)}
        title={t("Coach.Training.SessionDialog.DeleteTitle")}
        confirmMessage={t("Coach.Training.SessionDialog.DeleteConfirm")}
        dialogTestId="training-additional-delete-dialog"
        confirmTestId="training-additional-confirm-delete"
        onDelete={(note) => tauri.notebookDeleteSessionNote(note.id)}
        fullKind="sessionNotes"
        onDeleted={onChanged}
        onStoreFatal={onStoreFatal}
      />
      <TrainingDeleteConfirmModal
        target={deleteEvent}
        onClearTarget={() => setDeleteEvent(null)}
        title={t("Coach.Training.Event.DeleteTitle")}
        confirmMessage={
          deleteEvent?.event.repeatWeekly
            ? t("Coach.Training.Event.DeleteRepeatConfirm", {
                day: formatCalendarDate(deleteEvent.day, i18n?.language),
              })
            : t("Coach.Training.Event.DeleteConfirm")
        }
        dialogTestId="training-event-delete-dialog"
        confirmTestId="training-event-confirm-delete"
        confirmLabel={
          deleteEvent?.event.repeatWeekly ? t("Coach.Training.Event.DeleteAllWeeks") : undefined
        }
        onDelete={({ event }) => tauri.notebookDeleteEvent(event.id)}
        alternative={
          deleteEvent?.event.repeatWeekly
            ? {
                label: t("Coach.Training.Event.DeleteOnlyThisWeek"),
                testId: "training-event-confirm-skip-week",
                onDelete: ({ event, day: week }) => tauri.notebookSkipEventDay(event.id, week),
              }
            : null
        }
        fullKind="events"
        onDeleted={onChanged}
        onStoreFatal={onStoreFatal}
      />
    </Stack>
  );
}
