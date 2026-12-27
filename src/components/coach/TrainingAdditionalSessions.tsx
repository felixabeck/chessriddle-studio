import { Badge, Group, Stack, Text } from "@mantine/core";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingSessionNote } from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { readNotebookRows } from "@/utils/coach/notebook";
import { TRAINING_LIST_PAGE_SIZE } from "@/utils/coach/training";
import { entryActivityLabel } from "@/utils/coach/trainingActivity";
import type { CalendarDate } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import { CoachWrittenMark } from "./CoachWrittenMark";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { RangeState } from "./TrainingPeriodDays";

/** What a session was: its activity and game, or the first line of what the player wrote. */
function sessionTitle(t: ReturnType<typeof useTranslation>["t"], note: TrainingSessionNote) {
  const activity = entryActivityLabel(t, note);
  const text = note.text.trim().split("\n")[0];
  return (
    [activity, note.subject].filter(Boolean).join(": ") ||
    text ||
    note.materialTitle ||
    t("Coach.Training.Day.LoggedSession")
  );
}

/** The day's training beside the plan: every session that counts toward no task. */
export function TrainingAdditionalSessions({
  day,
  reloadKey,
  onEdit,
  onDelete,
  onStoreFatal,
}: {
  day: CalendarDate;
  reloadKey: number;
  onEdit: (note: TrainingSessionNote) => void;
  onDelete: (note: TrainingSessionNote) => void;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<TrainingSessionNote[] | null>(null);
  const [error, setError] = useState<NotebookError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let current = true;
    void attempt;
    readNotebookRows(
      (offset) =>
        tauri.notebookListSessionNotes({
          startDate: day,
          endDate: day,
          limit: TRAINING_LIST_PAGE_SIZE,
          offset,
        }),
      (page) => page.notes,
      TRAINING_LIST_PAGE_SIZE,
      0,
      (page) => page.total,
      () => current,
    )
      .then((read) => {
        if (!read) return;
        setError(null);
        // Oldest first, as the day went.
        setSessions(read.rows.filter((note) => note.taskId === null).reverse());
      })
      .catch((cause: unknown) => {
        if (!current) return;
        const code = notebookErrorCode(cause);
        if (code === "cancelled") return;
        if (isNotebookStoreFatalError(code)) onStoreFatal(code);
        else setError(code);
      });
    return () => {
      current = false;
    };
  }, [day, reloadKey, attempt, onStoreFatal]);

  return (
    <Stack gap={4} data-testid="training-day-additional">
      <Text size="xs" fw={600} c="dimmed" tt="uppercase">
        {t("Coach.Training.Day.Additional")}
      </Text>
      <RangeState
        error={error}
        loading={sessions === null && error === null}
        onRetry={retry}
        testId="training-day-additional"
      />
      {!error &&
        sessions?.map((note) => (
          <Group
            key={note.id}
            gap="xs"
            wrap="nowrap"
            align="flex-start"
            className={classes.dayTaskRow}
            data-testid="training-additional-row"
          >
            <Plus size="1.25rem" strokeWidth={2} aria-hidden className={classes.additionalMark} />
            <Group gap={6} wrap="wrap" className={classes.dayTaskBody}>
              <Text size="sm" fw={500}>
                {note.coachWritten && <CoachWrittenMark testId="training-additional-coach" />}
                {sessionTitle(t, note)}
              </Text>
              {[
                t("Coach.Training.Week.Minutes", { minutes: note.minutes }),
                note.areaName ?? t("Coach.Training.Week.WithoutArea"),
                note.exercises
                  ? t("Coach.Training.Day.Exercises", { number: note.exercises })
                  : null,
              ]
                .filter((item): item is string => item !== null)
                .map((item) => (
                  <Badge key={item} size="sm" variant="light" color="gray">
                    {item}
                  </Badge>
                ))}
            </Group>
            <div className={classes.notebookCardActions}>
              <IconAction
                variant="subtle"
                size="sm"
                label={t("Coach.Notebook.Action.Edit")}
                onClick={() => onEdit(note)}
                data-testid="training-additional-edit"
              >
                <Pencil size="0.875rem" strokeWidth={2} aria-hidden />
              </IconAction>
              <IconAction
                variant="subtle"
                color="danger"
                size="sm"
                label={t("Common.Delete")}
                onClick={() => onDelete(note)}
                data-testid="training-additional-delete"
              >
                <Trash2 size="0.875rem" strokeWidth={2} aria-hidden />
              </IconAction>
            </div>
          </Group>
        ))}
    </Stack>
  );
}
