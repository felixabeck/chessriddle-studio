import { Alert, Badge, Button, Card, Group, Loader, Stack, Text, Title } from "@mantine/core";
import { useAtom, useSetAtom } from "jotai";
import { AlertCircle, ChevronLeft, ChevronRight, Pencil, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  NotebookError,
  TrainingMinutesSummary,
  TrainingPlan,
  TrainingSessionNote,
} from "@/bindings";
import { automaticEntryLine } from "@/utils/coach/trainingActivity";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { areaLook } from "@/utils/coach/trainingActivity";
import { readNotebookRows } from "@/utils/coach/notebook";
import { TRAINING_LIST_PAGE_SIZE } from "@/utils/coach/training";
import {
  type CalendarDate,
  type CalendarDateRange,
  shiftWeek,
  weekOfDate,
} from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import { CoachWrittenMark } from "./CoachWrittenMark";
import {
  coachTrainingSnapshotAtom,
  coachTrainingWeekOffsetAtom,
  formatCalendarDate,
  formatCalendarDateRange,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
} from "./coachPageState";
import { TrainingAutoLogSwitch } from "./TrainingAutoLogSwitch";
import { TrainingDeleteConfirmModal } from "./TrainingDeleteConfirmModal";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { TrainingMinutesRows } from "./TrainingMinutesRows";
import { useHeldAnswer } from "./useRangeRead";
import { weekSentence } from "./weekSentence";

type LoadedWeekData = {
  rangeKey: string;
  endDate: CalendarDate;
  summary: TrainingMinutesSummary;
  notes: TrainingSessionNote[];
  total: number;
};

export function TrainingThisWeekView({
  plan,
  planLoading,
  planError,
  onRetryPlan,
  today,
  reloadKey,
  onStoreFatal,
  onEditSession,
  onSessionDeleted,
  renderDays,
  selectedDay = null,
}: {
  plan: TrainingPlan | null;
  planLoading: boolean;
  planError: NotebookError | null;
  onRetryPlan: () => void;
  today: CalendarDate;
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
  onEditSession: (note: TrainingSessionNote) => void;
  onSessionDeleted?: () => void;
  /** The Calendar view's day rows for the shown week, drawn under the week's arrows (step 20). */
  renderDays?: (week: CalendarDateRange) => ReactNode;
  /** The day the Calendar view shows on top, for the Coach's page context. */
  selectedDay?: CalendarDate | null;
}) {
  const { t, i18n } = useTranslation();
  const [weekOffset, setWeekOffset] = useAtom(coachTrainingWeekOffsetAtom);
  const setTrainingSnapshot = useSetAtom(coachTrainingSnapshotAtom);
  const [localReload, setLocalReload] = useState(0);

  const [loaded, setLoaded] = useState<LoadedWeekData | null>(null);
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  /** The week whose read ended last; a week just selected reads as loading in its first frame. */
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failure, setFailure] = useState<{ rangeKey: string; error: NotebookError } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TrainingSessionNote | null>(null);

  const requestTokenRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestTokenRef.current += 1;
    };
  }, []);

  const firstWeekday = plan?.firstWeekday ?? 1;
  const weekRange = useMemo(
    () => shiftWeek(weekOfDate(today, firstWeekday), weekOffset),
    [today, firstWeekday, weekOffset],
  );
  const rangeKey = `${weekRange.startDate}..${weekRange.endDate}`;
  const loading = settledKey !== rangeKey;
  const weekError = failure?.rangeKey === rangeKey ? failure.error : null;

  const fetchWeek = useCallback(
    async (offset: number, append: boolean) => {
      if (planLoading) return;
      const token = ++requestTokenRef.current;
      const key = rangeKey;
      setFailure(null);
      // A reload of the week on screen keeps it until the new figures replace it, and reads as
      // many notes as it shows, so the view neither blinks nor shrinks (2026-12-10).
      const shown = loadedRef.current?.rangeKey === key ? loadedRef.current.notes.length : 0;
      if (append) {
        setLoadingMore(true);
      } else {
        setSettledKey(null);
      }
      const isCurrent = () => mountedRef.current && requestTokenRef.current === token;

      try {
        if (append) {
          const listResult = await tauri.notebookListSessionNotes({
            startDate: weekRange.startDate,
            endDate: weekRange.endDate,
            limit: TRAINING_LIST_PAGE_SIZE,
            offset,
          });
          if (!mountedRef.current || requestTokenRef.current !== token) return;
          setLoaded((prev) =>
            prev && prev.rangeKey === key
              ? {
                  ...prev,
                  notes: [...prev.notes, ...listResult.notes],
                  total: listResult.total,
                }
              : prev,
          );
        } else {
          const [summary, read] = await Promise.all([
            tauri.notebookTrainingMinutesSummary({
              startDate: weekRange.startDate,
              endDate: weekRange.endDate,
            }),
            readNotebookRows(
              (from) =>
                tauri.notebookListSessionNotes({
                  startDate: weekRange.startDate,
                  endDate: weekRange.endDate,
                  limit: TRAINING_LIST_PAGE_SIZE,
                  offset: from,
                }),
              (page) => page.notes,
              TRAINING_LIST_PAGE_SIZE,
              0,
              shown,
              isCurrent,
            ),
          ]);
          if (!read || !isCurrent()) return;
          setLoaded({
            rangeKey: key,
            endDate: weekRange.endDate,
            summary,
            notes: read.rows,
            total: read.result.total,
          });
        }
        setFailure(null);
      } catch (error) {
        if (!mountedRef.current || requestTokenRef.current !== token) return;
        const code = notebookErrorCode(error);
        if (code === "cancelled") return;
        if (isNotebookStoreFatalError(code)) {
          onStoreFatal(code);
          setFailure(null);
        } else {
          setFailure({ rangeKey: key, error: code });
        }
      } finally {
        if (mountedRef.current && requestTokenRef.current === token) {
          setSettledKey(key);
          setLoadingMore(false);
        }
      }
    },
    [onStoreFatal, planLoading, rangeKey, weekRange.endDate, weekRange.startDate],
  );

  useEffect(() => {
    void fetchWeek(0, false);
  }, [fetchWeek, reloadKey, localReload]);

  const currentData = loaded?.rangeKey === rangeKey ? loaded : null;
  const { shown, held } = useHeldAnswer(currentData, loading);
  const summary = shown?.summary ?? null;
  const notes = shown?.notes ?? [];
  const totalNotes = shown?.total ?? 0;

  const areaRows = useMemo(() => {
    const minutesByArea = new Map<string, number>();
    for (const item of summary?.byArea ?? []) {
      minutesByArea.set(item.areaId, item.minutes);
    }

    return (plan?.areas ?? []).map((area, index) => ({
      key: area.id,
      name: area.name,
      logged: minutesByArea.get(area.id) ?? 0,
      target: area.weeklyTargetMinutes,
      look: areaLook(area, index),
      testId: `training-week-area-${area.id}`,
    }));
  }, [plan?.areas, summary]);

  const activeError = planError ?? weekError;
  const activeErrorMessage = activeError
    ? formatTrainingErrorMessage(t, activeError, "sessionNotes")
    : null;

  useEffect(() => {
    setTrainingSnapshot({
      period: { startDate: weekRange.startDate, endDate: weekRange.endDate },
      periodKind: "week",
      day: selectedDay,
      loading: planLoading || (loading && !currentData),
      error: activeError,
      storeFatal: null,
    });
  }, [
    activeError,
    currentData,
    loading,
    planLoading,
    selectedDay,
    setTrainingSnapshot,
    weekRange.endDate,
    weekRange.startDate,
  ]);

  return (
    <Stack gap="md" data-testid="training-week-view">
      <div className={classes.weekNav}>
        <IconAction
          variant="default"
          size="sm"
          label={t("Coach.Training.Week.Previous")}
          onClick={() => setWeekOffset((n) => n - 1)}
          data-testid="training-week-prev"
        >
          <ChevronLeft size="1rem" strokeWidth={2} aria-hidden />
        </IconAction>
        <Text size="sm" fw={600} className={classes.tabular} data-testid="training-week-range">
          {formatCalendarDateRange(weekRange.startDate, weekRange.endDate, i18n?.language)}
        </Text>
        <IconAction
          variant="default"
          size="sm"
          label={t("Coach.Training.Week.Next")}
          onClick={() => setWeekOffset((n) => n + 1)}
          data-testid="training-week-next"
        >
          <ChevronRight size="1rem" strokeWidth={2} aria-hidden />
        </IconAction>
      </div>

      {renderDays?.(weekRange)}

      {activeErrorMessage && (
        <Alert
          color="danger"
          variant="light"
          icon={<AlertCircle size="1rem" />}
          data-testid="training-week-error"
        >
          <Group justify="space-between" align="center" gap="sm" wrap="wrap">
            <Text size="sm">{activeErrorMessage}</Text>
            <Button
              size="xs"
              variant="default"
              onClick={() => {
                if (planError) {
                  onRetryPlan();
                } else {
                  setLocalReload((n) => n + 1);
                }
              }}
              data-testid="training-week-retry"
            >
              {t("Common.Retry")}
            </Button>
          </Group>
        </Alert>
      )}

      {(planLoading || loading) && !summary && !activeError && (
        <Group justify="center" py="lg" data-testid="training-week-loading">
          <Loader size="sm" />
        </Group>
      )}

      {!activeError && summary && shown && (
        <Stack gap="md" inert={held}>
          <Card
            withBorder
            radius="lg"
            padding="md"
            className={classes.card}
            data-testid="training-week-summary"
          >
            <Stack gap="sm">
              <div className={classes.sectionHeading}>
                <Title order={2} size="h4">
                  {t("Coach.Training.Period.Week")}
                </Title>
                <Text
                  size="xs"
                  c="dimmed"
                  className={classes.tabular}
                  data-testid="training-week-counts"
                >
                  {t("Coach.Training.Week.SessionCount", { count: summary.sessionCount })}
                  {/* Ticked tasks add minutes but are not sessions, so they are counted apart
                      and the count never contradicts an empty session list (2026-12-21). */}
                  {summary.doneTaskCount > 0 &&
                    ` · ${t("Coach.Training.Week.DoneTaskCount", { count: summary.doneTaskCount })}`}
                </Text>
              </div>

              <Text size="sm" data-testid="training-week-sentence">
                {weekSentence(t, areaRows, summary.totalMinutes, shown.endDate < today)}
              </Text>

              <TrainingMinutesRows
                areas={areaRows}
                withoutAreaMinutes={summary.withoutAreaMinutes}
                totalMinutes={summary.totalMinutes}
                areaRowsTestId="training-week-area-rows"
                withoutAreaTestId="training-week-without-area"
                totalTestId="training-week-total"
              />
              <TrainingAutoLogSwitch reloadKey={reloadKey} onStoreFatal={onStoreFatal} />
            </Stack>
          </Card>

          {notes.length === 0 ? (
            <Card
              withBorder
              radius="lg"
              padding="md"
              className={classes.card}
              data-testid="training-week-empty-notes"
            >
              <Text size="sm" c="dimmed">
                {t("Coach.Training.Week.EmptyNotes")}
              </Text>
            </Card>
          ) : (
            <Stack gap="sm" data-testid="training-week-notes-list">
              {notes.map((note) => (
                <Card
                  key={note.id}
                  withBorder
                  radius="lg"
                  padding="md"
                  className={classes.card}
                  data-testid="training-session-note-card"
                >
                  <Stack gap="xs">
                    <div className={classes.notebookCardHeader}>
                      <div className={classes.notebookCardTitleBlock}>
                        <Group gap="xs" wrap="wrap">
                          <Text size="sm" fw={600} className={classes.tabular}>
                            {note.coachWritten && (
                              <CoachWrittenMark testId="training-session-note-coach" />
                            )}
                            {formatCalendarDate(note.date, i18n?.language)}
                          </Text>
                          <Badge size="sm" variant="light" color="gray" className={classes.tabular}>
                            {t("Coach.Training.Week.Minutes", { minutes: note.minutes })}
                          </Badge>
                          {note.areaName && (
                            <Badge size="sm" variant="light" color="gray">
                              {note.areaName}
                            </Badge>
                          )}
                          {note.materialTitle && (
                            <Badge size="sm" variant="light" color="gray">
                              {note.materialTitle}
                            </Badge>
                          )}
                          {note.taskTitle && (
                            <Badge
                              size="sm"
                              variant="light"
                              color="gray"
                              data-testid="training-session-note-task"
                            >
                              {t("Coach.Training.Session.Task", { title: note.taskTitle })}
                            </Badge>
                          )}
                        </Group>
                        {note.source && (
                          <Text size="xs" c="dimmed" data-testid="training-session-note-source">
                            {automaticEntryLine(t, note)}
                          </Text>
                        )}
                      </div>

                      <div className={classes.notebookCardActions}>
                        <IconAction
                          variant="subtle"
                          size="sm"
                          label={t("Coach.Notebook.Action.Edit")}
                          onClick={() => onEditSession(note)}
                          data-testid="training-session-note-edit"
                        >
                          <Pencil size="0.875rem" strokeWidth={2} aria-hidden />
                        </IconAction>
                        <IconAction
                          variant="subtle"
                          color="danger"
                          size="sm"
                          label={t("Common.Delete")}
                          onClick={() => setDeleteTarget(note)}
                          data-testid="training-session-note-delete"
                        >
                          <Trash2 size="0.875rem" strokeWidth={2} aria-hidden />
                        </IconAction>
                      </div>
                    </div>

                    {note.text.trim().length > 0 && (
                      <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                        {note.text}
                      </Text>
                    )}
                  </Stack>
                </Card>
              ))}

              {notes.length < totalNotes && (
                <Group justify="center">
                  <Button
                    variant="default"
                    size="sm"
                    loading={loadingMore}
                    disabled={loading || loadingMore || weekError !== null}
                    onClick={() => void fetchWeek(notes.length, true)}
                    data-testid="training-week-load-more"
                  >
                    {t("Coach.Notebook.Action.LoadMore")}
                  </Button>
                </Group>
              )}
            </Stack>
          )}
        </Stack>
      )}

      <TrainingDeleteConfirmModal
        target={deleteTarget}
        onClearTarget={() => setDeleteTarget(null)}
        title={t("Coach.Training.SessionDialog.DeleteTitle")}
        confirmMessage={t("Coach.Training.SessionDialog.DeleteConfirm")}
        dialogTestId="training-session-delete-dialog"
        confirmTestId="training-session-confirm-delete"
        onDelete={(note) => tauri.notebookDeleteSessionNote(note.id)}
        onDeleted={() => {
          setLocalReload((n) => n + 1);
          onSessionDeleted?.();
        }}
        onStoreFatal={onStoreFatal}
      />
    </Stack>
  );
}
