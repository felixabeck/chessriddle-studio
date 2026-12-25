import { Button, Checkbox, Group, Stack, Text } from "@mantine/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingSessionNote, TrainingTask } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { tauri } from "@/platform/tauri";
import { TRAINING_LIST_PAGE_SIZE } from "@/utils/coach/training";
import { automaticEntryLine } from "@/utils/coach/trainingActivity";
import { editBaseOf, isEditConflict } from "./editBase";
import { formatTrainingErrorMessage } from "./trainingErrors";

/** The day's entries Studio logged by itself that count toward no task. */
async function unlinkedSessions(date: string): Promise<TrainingSessionNote[]> {
  const { notes } = await tauri.notebookListSessionNotes({
    startDate: date,
    endDate: date,
    limit: TRAINING_LIST_PAGE_SIZE,
    offset: 0,
  });
  return notes.filter((note) => note.source !== null && note.taskId === null);
}

/**
 * Asks, after the player ticked a task that names no trainer, whether training Studio logged on its
 * day belongs to it (f-20261224-49). Without the link the planned minutes and the logged ones both
 * count; Studio cannot tell whether it was the same training, so it never links by itself. `task` is
 * the task just ticked, `null` for none. Nothing opens for a day without such an entry, and "No"
 * leaves the task and the entries as they are.
 */
export function TrainingCountSessionDialog({
  task,
  onDone,
  onLinked,
  onError,
}: {
  task: TrainingTask | null;
  onDone: () => void;
  onLinked: () => void;
  onError: (cause: unknown) => NotebookError | null;
}) {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<TrainingSessionNote[]>([]);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  /** The task whose answer is still wanted: a late read or save of an earlier one is dropped. */
  const taskRef = useRef<TrainingTask | null>(null);

  const show = (found: TrainingSessionNote[]) => {
    setSessions(found);
    // One entry is the question itself; of several the player names the ones that belong.
    setChosen(new Set(found.length === 1 ? [found[0].id] : []));
  };

  /** Names a failure in the dialog; `null` for a cancelled call or a store the page took over. */
  const report = (cause: unknown) => {
    const code = onError(cause);
    setMessage(
      code &&
        (isEditConflict(code)
          ? t("Coach.Training.CountSession.Changed")
          : formatTrainingErrorMessage(t, code, "sessionNotes")),
    );
    return code;
  };

  const read = async (asked: TrainingTask) => {
    try {
      const found = await unlinkedSessions(asked.date);
      if (taskRef.current !== asked) return;
      show(found);
      if (found.length === 0) onDone();
    } catch (cause) {
      if (taskRef.current === asked && report(cause) === null) onDone();
    }
  };

  const ask = useEffectEvent((asked: TrainingTask | null) => {
    show([]);
    setMessage(null);
    setSaving(false);
    if (asked) void read(asked);
  });
  useEffect(() => {
    taskRef.current = task;
    ask(task);
    return () => {
      taskRef.current = null;
    };
  }, [task]);

  const link = async () => {
    const asked = taskRef.current;
    if (!asked || saving) return;
    setSaving(true);
    setMessage(null);
    let linked = false;
    try {
      for (const note of sessions.filter(({ id }) => chosen.has(id))) {
        await tauri.notebookUpdateSessionNote(
          {
            id: note.id,
            date: note.date,
            minutes: note.minutes,
            // The store fills in the task's area and material where the entry has none.
            areaId: note.areaId,
            materialId: note.materialId,
            text: note.text,
            taskId: asked.id,
          },
          editBaseOf(note.updatedAt, false),
        );
        linked = true;
      }
      if (taskRef.current === asked) onDone();
    } catch (cause) {
      if (taskRef.current === asked) {
        const code = report(cause);
        if (code === null) onDone();
        // The entry grew or changed meanwhile: the player answers again for what is stored now.
        else if (isEditConflict(code) || linked) await read(asked);
      }
    } finally {
      if (taskRef.current === asked) setSaving(false);
      if (linked) onLinked();
    }
  };

  return (
    <AppModal
      opened={task !== null && (sessions.length > 0 || message !== null)}
      onClose={onDone}
      pending={saving}
      title={t("Coach.Training.CountSession.Title")}
      size="sm"
      centered
    >
      <Stack gap="md" data-testid="training-count-session">
        {task && sessions.length > 0 && (
          <>
            <Text size="sm">
              {t("Coach.Training.CountSession.Question", { title: task.title })}
            </Text>
            <Stack gap="xs">
              {sessions.map((note) => {
                const line = `${automaticEntryLine(t, note)} · ${t("Coach.Training.Week.Minutes", { minutes: note.minutes })}`;
                return sessions.length === 1 ? (
                  <Text key={note.id} size="sm" fw={500}>
                    {line}
                  </Text>
                ) : (
                  <Checkbox
                    key={note.id}
                    label={line}
                    checked={chosen.has(note.id)}
                    disabled={saving}
                    onChange={(event) => {
                      const next = new Set(chosen);
                      if (event.currentTarget.checked) next.add(note.id);
                      else next.delete(note.id);
                      setChosen(next);
                    }}
                    data-testid="training-count-session-entry"
                  />
                );
              })}
            </Stack>
            <Text size="xs" c="dimmed">
              {t("Coach.Training.CountSession.Hint")}
            </Text>
          </>
        )}
        {message && (
          <Text size="sm" c="danger" role="alert">
            {message}
          </Text>
        )}
        <Group justify="flex-end" gap="sm">
          <Button
            variant="default"
            onClick={onDone}
            disabled={saving}
            data-testid="training-count-session-no"
          >
            {sessions.length > 0 ? t("Coach.Training.CountSession.No") : t("Common.Close")}
          </Button>
          {sessions.length > 0 && (
            <Button
              loading={saving}
              disabled={chosen.size === 0}
              onClick={() => void link()}
              data-testid="training-count-session-yes"
            >
              {t("Coach.Training.CountSession.Yes")}
            </Button>
          )}
        </Group>
      </Stack>
    </AppModal>
  );
}
