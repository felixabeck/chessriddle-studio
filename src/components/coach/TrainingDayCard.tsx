import {
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  MessageSquare,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CalendarEvent, NotebookError, TrainingSessionNote, TrainingTask } from "@/bindings";
import { activityLabel } from "@/utils/coach/trainingActivity";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  CALENDAR_MAX_TITLE_CHARS,
  eventsByDay,
  isCommentTooLong,
  dayTraining,
} from "@/utils/coach/calendar";
import { charCount } from "@/utils/coach/charCount";
import { TRAINING_MAX_SESSION_MINUTES } from "@/utils/coach/training";
import { addCalendarDays, type CalendarDate, weekOfDate } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import { CoachWrittenMark } from "./CoachWrittenMark";
import {
  formatCalendarDate,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
} from "./coachPageState";
import { editBaseOf, isEditConflict } from "./editBase";
import { TaskStartButton, TodayTrainingProvider, TrainingDueRows } from "./TrainingDueRows";
import { TrainingCountSessionDialog } from "./TrainingCountSessionDialog";
import { TrainingAdditionalSessions, useAdditionalSessions } from "./TrainingAdditionalSessions";
import { TrainingEventLine } from "./TrainingEventLine";
import { RangeState } from "./TrainingPeriodDays";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { useCalendarRange } from "./useCalendarRange";
import { useHeldAnswer, withNeighbourWeeks } from "./useRangeRead";

/**
 * The selected day on top of the Calendar view (rows 43, 44): its dates, what was planned (its tasks
 * with a tick and a comment each), what was trained beside the plan, and one field to add a task by
 * typing its title. Today's card is the Today
 * view (#21): what is due now with Start above the tasks, and a Start on each open task a trainer
 * can open; a task shows its activity and the minutes logged toward it. Ticking a task without an
 * activity asks whether training Studio logged on its day belongs to it.
 *
 * It reads the day's week with the weeks beside it, so stepping from day to day changes the card in
 * one frame. For a day further away the card keeps the day before, inert, until the new one is read.
 */
export function TrainingDayCard({
  day,
  today,
  firstWeekday,
  onSelectDay,
  reloadKey,
  onChanged,
  onStoreFatal,
  onEditTask,
  onDeleteTask,
  onEditSession,
  onDeleteSession,
  onMoreTask,
  onAddEvent,
  onEditEvent,
}: {
  day: CalendarDate;
  today: CalendarDate;
  firstWeekday: number;
  onSelectDay: (day: CalendarDate) => void;
  reloadKey: number;
  onChanged: () => void;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
  onEditTask: (task: TrainingTask) => void;
  onDeleteTask: (task: TrainingTask) => void;
  onEditSession: (note: TrainingSessionNote) => void;
  onDeleteSession: (note: TrainingSessionNote) => void;
  onMoreTask: (day: CalendarDate, title: string) => void;
  onAddEvent: (day: CalendarDate) => void;
  /** `day` is the appearance the player opened: a weekly date has one per week. */
  onEditEvent: (event: CalendarEvent, day: CalendarDate) => void;
}) {
  const { t, i18n } = useTranslation();
  const handleError = useCallback(
    (cause: unknown): NotebookError | null => {
      const code = notebookErrorCode(cause);
      if (code === "cancelled") return null;
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal(code);
        return null;
      }
      return code;
    },
    [onStoreFatal],
  );

  const around = useMemo(
    () => withNeighbourWeeks(weekOfDate(day, firstWeekday)),
    [day, firstWeekday],
  );
  const { range, loading, error, retry, update } = useCalendarRange({
    start: day,
    end: day,
    around,
    reloadKey,
    onStoreFatal,
  });
  const additional = useAdditionalSessions({ day, around, reloadKey, onStoreFatal });
  const { sessions, error: sessionsError } = additional;
  const read = useMemo(
    () => (range ? { day, range, sessions, sessionsError } : null),
    [day, range, sessions, sessionsError],
  );
  // The day before gives way once the new day's sessions are known too, or it would change twice.
  const sessionsPending = sessions === null && sessionsError === null && additional.loading;
  const complete = useHeldAnswer(
    sessionsPending ? null : read,
    error === null && (sessionsPending || (range === null && loading)),
  );
  /** What the card draws. With no day to keep, the new one shows before its sessions are known. */
  const shown = complete.shown ?? read;
  /** The day on the card: the selected one, or for a moment the one before it. */
  const shownDay = shown?.day ?? day;
  const tasks = shown?.range.tasks.filter(({ date }) => date === shownDay) ?? [];
  const dayEvents = shown ? (eventsByDay(shown.range, shownDay, shownDay).get(shownDay) ?? []) : [];
  const summary = dayTraining(
    tasks,
    shown?.range.trained.filter(({ date }) => date === shownDay) ?? [],
  );

  /** The task without an activity the player ticked last, while its question is open. */
  const [counting, setCounting] = useState<TrainingTask | null>(null);
  const closeCounting = useCallback(() => setCounting(null), []);
  useEffect(() => closeCounting, [day, closeCounting]);

  /** Puts a task the store answered into the list without reading the day again. */
  const replaceTask = useCallback(
    (next: TrainingTask) => {
      update((range) => ({
        ...range,
        tasks: range.tasks.map((task) => (task.id === next.id ? next : task)),
      }));
    },
    [update],
  );

  return (
    <Card
      withBorder
      radius="lg"
      padding="md"
      className={classes.card}
      data-testid="training-day-card"
    >
      <Stack gap="sm">
        <div className={classes.sectionHeading}>
          <Group gap="xs" wrap="nowrap">
            <IconAction
              variant="default"
              size="sm"
              label={t("Coach.Training.Day.Previous")}
              onClick={() => onSelectDay(addCalendarDays(day, -1))}
              data-testid="training-day-prev"
            >
              <ChevronLeft size="1rem" strokeWidth={2} aria-hidden />
            </IconAction>
            <Title order={2} size="h4" className={classes.tabular} data-testid="training-day-title">
              {formatCalendarDate(shownDay, i18n?.language)}
            </Title>
            <IconAction
              variant="default"
              size="sm"
              label={t("Coach.Training.Day.Next")}
              onClick={() => onSelectDay(addCalendarDays(day, 1))}
              data-testid="training-day-next"
            >
              <ChevronRight size="1rem" strokeWidth={2} aria-hidden />
            </IconAction>
            {shownDay !== today && (
              <Button
                size="xs"
                variant="subtle"
                onClick={() => onSelectDay(today)}
                data-testid="training-day-today"
              >
                {t("Coach.Training.Day.Today")}
              </Button>
            )}
          </Group>
          {(summary.total > 0 || summary.trainedMinutes > 0) && (
            <Text
              size="xs"
              c="dimmed"
              className={classes.tabular}
              data-testid="training-day-summary"
            >
              {[
                summary.total > 0 &&
                  t("Coach.Training.Day.Summary", { done: summary.done, total: summary.total }),
                (summary.trainedMinutes > 0 || summary.plannedMinutes > 0) &&
                  t("Coach.Training.Day.Trained", { minutes: summary.trainedMinutes }),
                summary.plannedMinutes > 0 &&
                  t("Coach.Training.Day.PlannedMinutes", { minutes: summary.plannedMinutes }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          )}
        </div>

        <RangeState
          error={error}
          loading={loading && !shown}
          onRetry={retry}
          testId="training-day"
        />

        <WithTodayTraining isToday={shownDay === today} onStoreFatal={onStoreFatal}>
          {shown && (
            <Stack gap="sm" inert={complete.held} data-testid="training-day-content">
              <TrainingDueRows />
              {dayEvents.length > 0 && (
                <Stack gap={6} data-testid="training-day-events">
                  {dayEvents.map(({ event, firstDay, lastDay }) => (
                    <TrainingEventLine
                      key={`${event.id}-${firstDay}`}
                      event={event}
                      firstDay={firstDay}
                      lastDay={lastDay}
                      onEdit={() => onEditEvent(event, firstDay)}
                    />
                  ))}
                </Stack>
              )}

              {tasks.length === 0 && dayEvents.length === 0 && summary.additionalMinutes === 0 && (
                <Text size="sm" c="dimmed" data-testid="training-day-empty">
                  {t("Coach.Training.Day.Empty")}
                </Text>
              )}

              {tasks.length > 0 && (
                <Stack gap={4} data-testid="training-day-tasks">
                  <Text size="xs" fw={600} c="dimmed" tt="uppercase">
                    {t("Coach.Training.Week.LegendPlanned")}
                  </Text>
                  {tasks.map((task) => (
                    <TrainingTaskRow
                      key={task.id}
                      task={task}
                      past={shownDay < today}
                      onStored={replaceTask}
                      onChanged={onChanged}
                      onDoneStored={(changed) =>
                        setCounting(changed.done && changed.activity === null ? changed : null)
                      }
                      onError={handleError}
                      onEdit={() => onEditTask(task)}
                      onDelete={() => onDeleteTask(task)}
                    />
                  ))}
                </Stack>
              )}

              {summary.additionalMinutes > 0 && (
                <TrainingAdditionalSessions
                  sessions={shown.sessions}
                  loading={additional.loading && !complete.held}
                  error={shown.sessionsError}
                  onRetry={additional.retry}
                  onEdit={onEditSession}
                  onDelete={onDeleteSession}
                />
              )}

              <QuickAddTask
                key={shownDay}
                day={shownDay}
                onAdded={onChanged}
                onError={handleError}
                onMore={(title) => onMoreTask(shownDay, title)}
                onAddEvent={() => onAddEvent(shownDay)}
              />
            </Stack>
          )}
        </WithTodayTraining>
      </Stack>
      <TrainingCountSessionDialog
        task={counting}
        onDone={closeCounting}
        onLinked={onChanged}
        onError={handleError}
      />
    </Card>
  );
}

/**
 * Today's training (#21) around the day's content. The Library and the lessons are first read when
 * today is shown, and then stay read, so coming back to today shows what is due at once.
 */
function WithTodayTraining({
  isToday,
  onStoreFatal,
  children,
}: {
  isToday: boolean;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
  children: ReactNode;
}) {
  const [todayShown, setTodayShown] = useState(isToday);
  if (isToday && !todayShown) setTodayShown(true);
  if (!isToday && !todayShown) return <>{children}</>;
  return (
    <TodayTrainingProvider isToday={isToday} onStoreFatal={onStoreFatal}>
      {children}
    </TodayTrainingProvider>
  );
}

/**
 * The minutes a task took that the player ticked by hand: its planned ones until they say another
 * number. A session Studio logged for a task has minutes of its own, so such a task has no field.
 */
function TaskMinutes({
  task,
  onStored,
  onChanged,
  onError,
}: {
  task: TrainingTask;
  onStored: (task: TrainingTask) => void;
  onChanged: () => void;
  onError: (cause: unknown) => NotebookError | null;
}) {
  const { t } = useTranslation();
  const shown = task.doneMinutes ?? task.minutes;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const save = async () => {
    if (draft === null || saving) return;
    const minutes = Number(draft);
    const valid =
      Number.isInteger(minutes) && minutes >= 1 && minutes <= TRAINING_MAX_SESSION_MINUTES;
    if (!valid || minutes === shown) {
      setDraft(null);
      return;
    }
    setSaving(true);
    try {
      const stored = await tauri.notebookSetTaskDone(task.id, true, minutes);
      if (mountedRef.current) setDraft(null);
      onStored(stored);
      onChanged();
    } catch (cause) {
      if (!mountedRef.current) return;
      const code = onError(cause);
      if (code) {
        const text = formatTrainingErrorMessage(t, code, "tasks");
        notifications.show({ color: "danger", message: text });
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  if (draft === null) {
    return (
      <Button
        size="compact-xs"
        variant="subtle"
        color="gray"
        className={classes.tabular}
        aria-label={t("Coach.Training.Task.ChangeMinutes", { title: task.title })}
        data-tooltip={t("Coach.Training.Task.ChangeMinutes", { title: task.title })}
        onClick={() => setDraft(shown === null ? "" : String(shown))}
        data-testid="training-task-minutes"
      >
        {shown === null
          ? t("Coach.Training.Task.AddMinutes")
          : t("Coach.Training.Task.Took", { minutes: shown })}
      </Button>
    );
  }
  return (
    <TextInput
      size="xs"
      w="4.5rem"
      inputMode="numeric"
      value={draft}
      autoFocus
      disabled={saving}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.currentTarget.value.replace(/\D/g, ""))}
      onBlur={() => void save()}
      onKeyDown={(event) => {
        if (event.key === "Enter") void save();
        if (event.key === "Escape") {
          event.stopPropagation();
          setDraft(null);
        }
      }}
      aria-label={t("Coach.Training.Task.ChangeMinutes", { title: task.title })}
      data-testid="training-task-minutes-input"
    />
  );
}

/**
 * One task: a tick that writes at once, the title with its minutes, area, trainer and logged
 * minutes, on today's card a Start, and a comment that
 * opens as a text field in place. A second click on the tick while the first is being written
 * waits for it; the newest answer the store gives sets the box, and a failure puts back what is
 * stored.
 */
function TrainingTaskRow({
  task,
  past,
  onStored,
  onChanged,
  onDoneStored,
  onError,
  onEdit,
  onDelete,
}: {
  task: TrainingTask;
  /** The day is over: a task still open reads "not done". */
  past: boolean;
  onStored: (task: TrainingTask) => void;
  onChanged: () => void;
  /** The player's tick or untick is stored. */
  onDoneStored: (task: TrainingTask) => void;
  onError: (cause: unknown) => NotebookError | null;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [shownDone, setShownDone] = useState(task.done);
  const wantedRef = useRef(task.done);
  const storedRef = useRef(task.done);
  const writingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (writingRef.current) return;
    storedRef.current = task.done;
    wantedRef.current = task.done;
    setShownDone(task.done);
  }, [task.done]);

  /**
   * Sends the newest wish once per round; a click during a round starts one more round after it.
   * The store's answer is what is shown at the end, whatever was asked.
   */
  const writeTick = async () => {
    writingRef.current = true;
    try {
      // The newest answer of a round that a later click overtook, so a failing later round
      // still leaves the day and its views with what is stored.
      let lastStored: TrainingTask | null = null;
      for (;;) {
        const wanted = wantedRef.current;
        let stored: TrainingTask;
        try {
          stored = await tauri.notebookSetTaskDone(task.id, wanted, null);
        } catch (cause) {
          wantedRef.current = storedRef.current;
          // The views around the day hear of an earlier stored round even when the row is gone.
          if (lastStored) {
            onStored(lastStored);
            onChanged();
          }
          if (!mountedRef.current) return;
          setShownDone(storedRef.current);
          const code = onError(cause);
          if (code) {
            const text = formatTrainingErrorMessage(t, code, "tasks");
            notifications.show({ color: "danger", message: text });
          }
          return;
        }
        storedRef.current = stored.done;
        lastStored = stored;
        if (wantedRef.current !== wanted) continue;
        wantedRef.current = stored.done;
        onStored(stored);
        onChanged();
        if (mountedRef.current) {
          setShownDone(stored.done);
          onDoneStored(stored);
        }
        return;
      }
    } finally {
      writingRef.current = false;
    }
  };

  const toggle = (done: boolean) => {
    wantedRef.current = done;
    setShownDone(done);
    if (!writingRef.current) void writeTick();
  };

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.comment);
  const [saving, setSaving] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  // The task as the comment field opened it (f-20261211-10): a Coach addition stored after that is
  // refused, not replaced, and the next save after a refusal replaces it on purpose.
  const commentBaseRef = useRef(task.updatedAt);
  const replaceCommentRef = useRef(false);

  const openComment = () => {
    setDraft(task.comment);
    setCommentError(null);
    commentBaseRef.current = task.updatedAt;
    replaceCommentRef.current = false;
    setEditing(true);
  };

  const saveComment = async () => {
    if (saving) return;
    if (draft === task.comment) {
      setEditing(false);
      return;
    }
    if (isCommentTooLong(draft)) {
      setCommentError(t("Coach.Training.Validation.TextTooLong"));
      return;
    }
    setSaving(true);
    setCommentError(null);
    try {
      const stored = await tauri.notebookSetTaskComment(
        task.id,
        draft,
        editBaseOf(commentBaseRef.current, replaceCommentRef.current),
      );
      // Also when the row is gone: the days read ahead keep the comment for coming back.
      onStored(stored);
      if (!mountedRef.current) return;
      setEditing(false);
    } catch (cause) {
      if (!mountedRef.current) return;
      const code = onError(cause);
      if (code && isEditConflict(code)) {
        // Keep the draft for a deliberate replace, and reload so the row (and Escape) shows the
        // comment as stored now.
        replaceCommentRef.current = true;
        onChanged();
      }
      if (code) setCommentError(formatTrainingErrorMessage(t, code, "tasks"));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const details = [
    task.minutes !== null ? t("Coach.Training.Week.Minutes", { minutes: task.minutes }) : null,
    task.activity ? activityLabel(t, task.activity) : null,
    task.areaName,
    task.materialTitle,
  ].filter((item): item is string => Boolean(item));
  // The real minutes of the sessions attached to the task (#21): "8 of 20 min", or "8 min".
  const progress =
    task.loggedMinutes === null
      ? null
      : task.minutes === null
        ? t("Coach.Training.Task.Logged", { logged: task.loggedMinutes })
        : t("Coach.Training.Task.Progress", { logged: task.loggedMinutes, planned: task.minutes });

  return (
    <div
      className={classes.dayTaskRow}
      data-testid="training-task-row"
      data-done={shownDone ? "true" : "false"}
    >
      <Group gap="xs" wrap="nowrap" align="flex-start">
        <Checkbox
          checked={shownDone}
          onChange={(event) => toggle(event.currentTarget.checked)}
          aria-label={t("Coach.Training.Day.MarkDone", { title: task.title })}
          mt={2}
          data-testid="training-task-done"
        />
        <div className={classes.dayTaskBody}>
          <Group gap={6} wrap="wrap">
            <Text
              size="sm"
              fw={500}
              td={shownDone ? "line-through" : undefined}
              c={shownDone ? "dimmed" : undefined}
            >
              {task.coachWritten && <CoachWrittenMark testId="training-task-coach" />}
              {task.title}
            </Text>
            {details.map((item, index) => (
              <Badge key={`${index}-${item}`} size="sm" variant="light" color="gray">
                {item}
              </Badge>
            ))}
            {progress && (
              <Text
                size="xs"
                c="dimmed"
                className={classes.tabular}
                data-testid="training-task-progress"
              >
                {progress}
              </Text>
            )}
            {task.loggedMinutes === null && shownDone && task.done && (
              <TaskMinutes
                task={task}
                onStored={onStored}
                onChanged={onChanged}
                onError={onError}
              />
            )}
            {past && !shownDone && (
              <Text size="xs" c="dimmed" data-testid="training-task-not-done">
                {t("Coach.Training.Task.NotDone")}
              </Text>
            )}
            {task.activity && !shownDone && (
              <TaskStartButton activity={task.activity} title={task.title} />
            )}
          </Group>
          {editing ? (
            <Stack gap={4} mt={4}>
              <Textarea
                value={draft}
                onChange={(event) => setDraft(event.currentTarget.value)}
                onBlur={() => void saveComment()}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setDraft(task.comment);
                    setCommentError(null);
                    setEditing(false);
                  } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    void saveComment();
                  }
                }}
                placeholder={t("Coach.Training.Day.CommentPlaceholder")}
                aria-label={t("Coach.Training.Day.Comment")}
                autosize
                minRows={1}
                maxRows={6}
                autoFocus
                disabled={saving}
                error={commentError ?? undefined}
                data-testid="training-task-comment-input"
              />
            </Stack>
          ) : (
            task.comment.trim().length > 0 && (
              <Text
                size="sm"
                c="dimmed"
                className={classes.dayTaskComment}
                onClick={openComment}
                data-testid="training-task-comment"
              >
                {task.comment}
              </Text>
            )
          )}
        </div>
        <div className={classes.notebookCardActions}>
          {!editing && (
            <IconAction
              variant="subtle"
              size="sm"
              label={t("Coach.Training.Day.Comment")}
              onClick={openComment}
              data-testid="training-task-comment-open"
            >
              <MessageSquare size="0.875rem" strokeWidth={2} aria-hidden />
            </IconAction>
          )}
          <IconAction
            variant="subtle"
            size="sm"
            label={t("Coach.Notebook.Action.Edit")}
            onClick={onEdit}
            data-testid="training-task-edit"
          >
            <Pencil size="0.875rem" strokeWidth={2} aria-hidden />
          </IconAction>
          <IconAction
            variant="subtle"
            color="danger"
            size="sm"
            label={t("Common.Delete")}
            onClick={onDelete}
            data-testid="training-task-delete"
          >
            <Trash2 size="0.875rem" strokeWidth={2} aria-hidden />
          </IconAction>
        </div>
      </Group>
    </div>
  );
}

/** Type a title and press Enter: the task is added to the day. "More" opens the full dialog. */
function QuickAddTask({
  day,
  onAdded,
  onError,
  onMore,
  onAddEvent,
}: {
  day: CalendarDate;
  onAdded: () => void;
  onError: (cause: unknown) => NotebookError | null;
  onMore: (title: string) => void;
  onAddEvent: () => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const addingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const add = async () => {
    if (addingRef.current) return;
    const trimmed = title.trim();
    if (trimmed.length === 0) return;
    if (charCount(trimmed) > CALENDAR_MAX_TITLE_CHARS) {
      setMessage(t("Coach.Notebook.Validation.TitleTooLong", { max: CALENDAR_MAX_TITLE_CHARS }));
      return;
    }
    addingRef.current = true;
    setAdding(true);
    setMessage(null);
    try {
      await tauri.notebookCreateTasks({
        date: day,
        title: trimmed,
        minutes: null,
        areaId: null,
        materialId: null,
        repeat: null,
      });
      // Also when another day shows by now: the days read ahead need the new task.
      onAdded();
      if (!mountedRef.current) return;
      setTitle("");
    } catch (cause) {
      if (!mountedRef.current) return;
      const code = onError(cause);
      if (code) setMessage(formatTrainingErrorMessage(t, code, "tasks"));
    } finally {
      addingRef.current = false;
      if (mountedRef.current) setAdding(false);
    }
  };

  return (
    <Group gap="xs" wrap="nowrap" align="flex-start" data-testid="training-day-add">
      <TextInput
        className={classes.dayAddInput}
        value={title}
        onChange={(event) => {
          setTitle(event.currentTarget.value);
          if (message) setMessage(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void add();
          }
        }}
        placeholder={t("Coach.Training.Day.AddPlaceholder")}
        aria-label={t("Coach.Training.Day.AddPlaceholder")}
        leftSection={<Plus size="1rem" strokeWidth={2} aria-hidden />}
        readOnly={adding}
        error={message ?? undefined}
        data-testid="training-day-add-input"
      />
      <Button
        variant="default"
        onClick={() => onMore(title.trim())}
        disabled={adding}
        data-testid="training-day-add-more"
      >
        {t("Coach.Training.Day.More")}
      </Button>
      <Button
        variant="default"
        leftSection={<CalendarPlus size="1rem" strokeWidth={2} aria-hidden />}
        onClick={onAddEvent}
        disabled={adding}
        data-testid="training-day-add-event"
      >
        {t("Coach.Training.Action.AddEvent")}
      </Button>
    </Group>
  );
}
