import { Alert, Badge, Button, Card, Group, Loader, Stack, Text, Title } from "@mantine/core";
import { AlertCircle, ChevronLeft, ChevronRight, Pencil, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  NotebookError,
  TrainingMinutesSummary,
  TrainingPlan,
  TrainingSessionNote,
} from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { TRAINING_LIST_PAGE_SIZE } from "@/utils/coach/training";
import { type CalendarDate, shiftWeek, weekOfDate } from "@/utils/coach/week";
import { CoachMeter } from "./CoachMarks";
import classes from "./CoachPage.module.css";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { TrainingDeleteConfirmModal } from "./TrainingDeleteConfirmModal";
import { formatTrainingErrorMessage } from "./trainingErrors";

type LoadedWeekData = {
  rangeKey: string;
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
}: {
  plan: TrainingPlan | null;
  planLoading: boolean;
  planError: NotebookError | null;
  onRetryPlan: () => void;
  today: CalendarDate;
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
  onEditSession: (note: TrainingSessionNote) => void;
}) {
  const { t } = useTranslation();
  const [weekOffset, setWeekOffset] = useState(0);
  const [localReload, setLocalReload] = useState(0);

  const [loaded, setLoaded] = useState<LoadedWeekData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [weekError, setWeekError] = useState<NotebookError | null>(null);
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

  const fetchWeek = useCallback(
    async (offset: number, append: boolean) => {
      if (planLoading) return;
      const token = ++requestTokenRef.current;
      const key = rangeKey;
      setWeekError(null);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoaded(null);
        setLoading(true);
      }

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
          const [summary, listResult] = await Promise.all([
            tauri.notebookTrainingMinutesSummary({
              startDate: weekRange.startDate,
              endDate: weekRange.endDate,
            }),
            tauri.notebookListSessionNotes({
              startDate: weekRange.startDate,
              endDate: weekRange.endDate,
              limit: TRAINING_LIST_PAGE_SIZE,
              offset: 0,
            }),
          ]);
          if (!mountedRef.current || requestTokenRef.current !== token) return;
          setLoaded({
            rangeKey: key,
            summary,
            notes: listResult.notes,
            total: listResult.total,
          });
        }
        setWeekError(null);
      } catch (error) {
        if (!mountedRef.current || requestTokenRef.current !== token) return;
        const code = notebookErrorCode(error);
        if (code === "cancelled") return;
        if (isNotebookStoreFatalError(code)) {
          onStoreFatal(code);
          setWeekError(null);
        } else {
          setWeekError(code);
        }
      } finally {
        if (mountedRef.current && requestTokenRef.current === token) {
          setLoading(false);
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
  const summary = currentData?.summary ?? null;
  const notes = currentData?.notes ?? [];
  const totalNotes = currentData?.total ?? 0;

  const { areaRows, rowScale, targetSum, totalScale } = useMemo(() => {
    const minutesByArea = new Map<string, number>();
    for (const item of summary?.byArea ?? []) {
      minutesByArea.set(item.areaId, item.minutes);
    }

    const rows = (plan?.areas ?? []).map((area) => ({
      id: area.id,
      name: area.name,
      logged: minutesByArea.get(area.id) ?? 0,
      target: area.weeklyTargetMinutes,
    }));

    let maxRow = summary?.withoutAreaMinutes ?? 0;
    let sumTargets = 0;
    let anyTarget = false;
    for (const row of rows) {
      if (row.logged > maxRow) maxRow = row.logged;
      if (row.target !== null) {
        anyTarget = true;
        sumTargets += row.target;
        if (row.target > maxRow) maxRow = row.target;
      }
    }

    const computedTargetSum = anyTarget ? sumTargets : null;
    const totalMinutes = summary?.totalMinutes ?? 0;
    const computedTotalScale = Math.max(totalMinutes, computedTargetSum ?? 0);

    return {
      areaRows: rows,
      rowScale: maxRow,
      targetSum: computedTargetSum,
      totalScale: computedTotalScale,
    };
  }, [plan?.areas, summary]);

  const activeError = planError ?? weekError;
  const activeErrorMessage = activeError
    ? formatTrainingErrorMessage(t, activeError, "sessionNotes")
    : null;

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
          {`${weekRange.startDate} – ${weekRange.endDate}`}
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

      {(planLoading || (loading && !summary)) && !activeError && (
        <Group justify="center" py="lg" data-testid="training-week-loading">
          <Loader size="sm" />
        </Group>
      )}

      {!activeError && summary && (
        <>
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
                  {t("Coach.Training.Tab.Week")}
                </Title>
                <Text
                  size="xs"
                  c="dimmed"
                  className={classes.tabular}
                  data-testid="training-week-session-count"
                >
                  {t("Coach.Training.Week.SessionCount", { count: summary.sessionCount })}
                </Text>
              </div>

              {(areaRows.length > 0 || summary.withoutAreaMinutes > 0) && (
                <div className={classes.weekMeters} data-testid="training-week-area-rows">
                  {areaRows.map((row) => {
                    const hasTarget = row.target !== null;
                    const fraction = rowScale > 0 && row.logged > 0 ? row.logged / rowScale : null;
                    const reference =
                      row.target !== null && rowScale > 0 ? row.target / rowScale : null;
                    const valueText = hasTarget
                      ? t("Coach.Training.Week.Minutes", {
                          minutes: `${row.logged} / ${row.target}`,
                        })
                      : t("Coach.Training.Week.Minutes", { minutes: row.logged });
                    return (
                      <div
                        key={row.id}
                        className={classes.weekMeterRow}
                        data-testid={`training-week-area-${row.id}`}
                      >
                        <span className={classes.weekMeterLabel}>{row.name}</span>
                        <CoachMeter
                          tone="neutral"
                          track={hasTarget}
                          fraction={fraction}
                          reference={reference}
                          value={valueText}
                          muted={row.logged === 0}
                        />
                      </div>
                    );
                  })}

                  {summary.withoutAreaMinutes > 0 && (
                    <div className={classes.weekMeterRow} data-testid="training-week-without-area">
                      <span className={classes.weekMeterLabel}>
                        {t("Coach.Training.Week.WithoutArea")}
                      </span>
                      <CoachMeter
                        tone="neutral"
                        fraction={rowScale > 0 ? summary.withoutAreaMinutes / rowScale : null}
                        value={t("Coach.Training.Week.Minutes", {
                          minutes: summary.withoutAreaMinutes,
                        })}
                      />
                    </div>
                  )}
                </div>
              )}

              <div className={classes.weekTotalRow} data-testid="training-week-total">
                <span className={classes.weekMeterLabel}>
                  {t("Board.Database.StatsTable.Total")}
                </span>
                <CoachMeter
                  tone="neutral"
                  track={targetSum !== null}
                  fraction={
                    totalScale > 0 && summary.totalMinutes > 0
                      ? summary.totalMinutes / totalScale
                      : null
                  }
                  reference={targetSum !== null && totalScale > 0 ? targetSum / totalScale : null}
                  value={
                    targetSum !== null
                      ? t("Coach.Training.Week.Minutes", {
                          minutes: `${summary.totalMinutes} / ${targetSum}`,
                        })
                      : t("Coach.Training.Week.Minutes", { minutes: summary.totalMinutes })
                  }
                  muted={summary.totalMinutes === 0}
                />
              </div>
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
                            {note.date}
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
                        </Group>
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
        </>
      )}

      <TrainingDeleteConfirmModal
        target={deleteTarget}
        onClearTarget={() => setDeleteTarget(null)}
        title={t("Coach.Training.SessionDialog.DeleteTitle")}
        confirmMessage={t("Coach.Training.SessionDialog.DeleteConfirm")}
        fullKind="sessionNotes"
        dialogTestId="training-session-delete-dialog"
        confirmTestId="training-session-confirm-delete"
        onDelete={(note) => tauri.notebookDeleteSessionNote(note.id)}
        onDeleted={() => setLocalReload((n) => n + 1)}
        onStoreFatal={onStoreFatal}
      />
    </Stack>
  );
}
