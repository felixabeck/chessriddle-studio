import {
  Alert,
  Button,
  Chip,
  Group,
  Loader,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
} from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingActivity, TrainingTask } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { DialogSaveAlert } from "@/components/common/DialogSaveAlert";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  CALENDAR_DEFAULT_REPEAT_WEEKS,
  CALENDAR_MAX_REPEAT_SPAN_DAYS,
  CALENDAR_MAX_TASK_GAMES,
  CALENDAR_MAX_TASK_MINUTES,
  CALENDAR_MAX_TITLE_CHARS,
  formatWeekdayShort,
  type TaskDraftErrors,
  validateTaskDraft,
} from "@/utils/coach/calendar";
import { activityLabel, TRAINING_ACTIVITIES } from "@/utils/coach/trainingActivity";
import { addCalendarDays, type CalendarDate, weekdayOfCalendarDate } from "@/utils/coach/week";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { StrictCalendarDateInput } from "./StrictCalendarDateInput";
import { editBaseOf, isEditConflict } from "./editBase";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { useTrainingMaterialOptions } from "./useTrainingMaterialOptions";

/** What the dialog opens with: a new task on a day (with a typed title), or a task to edit. */
export type TaskDialogTarget =
  | { mode: "create"; day: CalendarDate; title: string }
  | { mode: "edit"; task: TrainingTask };

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

const gamesRangeError = (t: TFunction) =>
  t("Coach.Training.Task.Validation.GamesOutOfRange", { min: 1, max: CALENDAR_MAX_TASK_GAMES });

/** A task field's check result as text, like the other Training dialogs' field formatters. */
function formatTaskFieldError(
  t: TFunction,
  errors: TaskDraftErrors,
  field: keyof TaskDraftErrors,
): string | undefined {
  switch (errors[field]) {
    case undefined:
      return undefined;
    case "required":
      return t("Coach.Notebook.Validation.TitleRequired");
    case "tooLong":
      return field === "title"
        ? t("Coach.Notebook.Validation.TitleTooLong", { max: CALENDAR_MAX_TITLE_CHARS })
        : t("Coach.Training.Task.Validation.RepeatTooLong", {
            weeks: Math.floor((CALENDAR_MAX_REPEAT_SPAN_DAYS + 1) / 7),
          });
    case "invalid":
      if (field === "games") return gamesRangeError(t);
      return field === "minutes"
        ? t("Coach.Training.Validation.WholeNumber")
        : t("Coach.Training.Validation.DateInvalid");
    case "outOfRange":
      return field === "games"
        ? gamesRangeError(t)
        : t("Coach.Training.Validation.MinutesOutOfRange", {
            min: 1,
            max: CALENDAR_MAX_TASK_MINUTES,
          });
    case "noWeekday":
      return t("Coach.Training.Task.Validation.NoWeekday");
    case "untilInvalid":
      return t("Coach.Training.Task.Validation.UntilInvalid");
    case "noDayInRange":
      return t("Coach.Training.Task.Validation.NoDayInRange");
  }
}

export function TrainingTaskDialog({
  target,
  onClose,
  onSaved,
  onStoreFatal,
}: {
  target: TaskDialogTarget | null;
  onClose: () => void;
  onSaved: (tasks: TrainingTask[]) => void;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { t, i18n } = useTranslation();
  const fieldError = (errors: TaskDraftErrors, field: keyof TaskDraftErrors) =>
    formatTaskFieldError(t, errors, field);
  const opened = target !== null;

  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [minutesText, setMinutesText] = useState("");
  const [areaId, setAreaId] = useState<string | null>(null);
  const [materialId, setMaterialId] = useState<string | null>(null);
  const [activity, setActivity] = useState<TrainingActivity | null>(null);
  const [gamesText, setGamesText] = useState("");
  const [repeat, setRepeat] = useState(false);
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [until, setUntil] = useState("");
  const [errors, setErrors] = useState<TaskDraftErrors>({});
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  // Whether the next save replaces a change made since the form was filled (see `editBaseOf`).
  const [replaceChange, setReplaceChange] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const { changed, markFilled } = useFilledDraft(
    JSON.stringify([
      title,
      date,
      minutesText,
      areaId,
      materialId,
      activity,
      gamesText,
      repeat,
      weekdays,
      until,
    ]),
  );
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed,
    onClose,
    testId: "training-task-discard",
  });

  const openedRef = useRef(opened);
  openedRef.current = opened;
  useEffect(() => {
    return () => {
      openedRef.current = false;
    };
  }, []);

  const editTask = target?.mode === "edit" ? target.task : null;
  const options = useTrainingMaterialOptions({
    opened,
    keepMaterialId: editTask?.materialId ?? null,
  });

  useEffect(() => {
    if (!target) return;
    if (target.mode === "edit") {
      setTitle(target.task.title);
      setDate(target.task.date);
      setMinutesText(target.task.minutes === null ? "" : String(target.task.minutes));
      setAreaId(target.task.areaId ?? null);
      setMaterialId(target.task.materialId ?? null);
      setActivity(target.task.activity ?? null);
      setGamesText(target.task.games === null ? "" : String(target.task.games));
    } else {
      setTitle(target.title);
      setDate(target.day);
      setMinutesText("");
      setAreaId(null);
      setMaterialId(null);
      setActivity(null);
      setGamesText("");
      setWeekdays([weekdayOfCalendarDate(target.day)]);
      setUntil(addCalendarDays(target.day, CALENDAR_DEFAULT_REPEAT_WEEKS * 7 - 1));
    }
    setRepeat(false);
    setErrors({});
    setSubmitError(null);
    setReplaceChange(false);
    setSubmitting(false);
    markFilled();
  }, [target, markFilled]);

  const handleSubmit = async () => {
    if (!target || !options.loaded || options.error) return;
    const checked = validateTaskDraft({
      title,
      date,
      minutesText,
      gamesText: activity === "onlineGames" ? gamesText : "",
      repeat: target.mode === "create" && repeat ? { weekdays, until } : null,
    });
    setErrors(checked.errors);
    setSubmitError(null);
    if (checked.hasErrors) return;

    setSubmitting(true);
    try {
      const fields = {
        date: date.trim(),
        title: title.trim(),
        minutes: checked.minutes,
        areaId: areaId || null,
        materialId: materialId || null,
        activity,
        games: checked.games,
      };
      const saved =
        target.mode === "edit"
          ? [
              await tauri.notebookUpdateTask(
                { id: target.task.id, ...fields },
                // The form was filled from `target.task` when the target was set.
                editBaseOf(target.task.updatedAt, replaceChange),
              ),
            ]
          : await tauri.notebookCreateTasks({
              ...fields,
              repeat: repeat ? { weekdays: [...weekdays].sort(), until } : null,
            });
      if (!openedRef.current) return;
      onSaved(saved);
    } catch (cause) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(cause);
      if (code === "cancelled") return;
      if (isEditConflict(code)) setReplaceChange(true);
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal(code);
        onClose();
        return;
      }
      setSubmitError(code);
    } finally {
      if (openedRef.current) setSubmitting(false);
    }
  };

  const clear = (field: keyof TaskDraftErrors) => {
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        pending={submitting}
        title={editTask ? t("Coach.Training.Task.EditTitle") : t("Coach.Training.Task.AddTitle")}
        size="md"
        centered
      >
        <Stack gap="sm" data-testid="training-task-dialog">
          {options.error && (
            <Alert color="danger" variant="light" icon={<AlertCircle size="1rem" />}>
              <Group justify="space-between" align="center" gap="sm" wrap="wrap">
                <Text size="sm">{formatTrainingErrorMessage(t, options.error, "tasks")}</Text>
                <Button size="xs" variant="default" onClick={options.reload}>
                  {t("Common.Retry")}
                </Button>
              </Group>
            </Alert>
          )}
          {options.loading && !options.error && (
            <Group justify="center" py="md">
              <Loader size="sm" />
            </Group>
          )}
          {options.loaded && !options.error && (
            <>
              <TextInput
                label={t("Coach.Training.Task.TitleLabel")}
                value={title}
                onChange={(event) => {
                  setTitle(event.currentTarget.value);
                  clear("title");
                }}
                error={fieldError(errors, "title")}
                required
                data-autofocus
                disabled={submitting}
                data-testid="training-task-title-input"
              />
              <Group grow align="flex-start">
                <StrictCalendarDateInput
                  label={t("Common.Date")}
                  value={date}
                  onChange={(next) => {
                    setDate(next);
                    clear("date");
                  }}
                  error={fieldError(errors, "date")}
                  required
                  disabled={submitting}
                  testId="training-task-date-input"
                />
                <TextInput
                  label={t("Coach.Training.SessionDialog.MinutesLabel")}
                  placeholder={t("Coach.Training.Optional")}
                  inputMode="numeric"
                  value={minutesText}
                  onChange={(event) => {
                    setMinutesText(event.currentTarget.value);
                    clear("minutes");
                  }}
                  error={fieldError(errors, "minutes")}
                  disabled={submitting}
                  data-testid="training-task-minutes-input"
                />
              </Group>
              {options.areaOptions.length > 0 && (
                <Select
                  label={t("Coach.Training.MaterialDialog.AreaLabel")}
                  placeholder={t("Coach.Training.MaterialDialog.AreaPlaceholder")}
                  value={areaId}
                  onChange={setAreaId}
                  data={options.areaOptions}
                  clearable
                  disabled={submitting}
                  data-testid="training-task-area-select"
                />
              )}
              {options.materialOptions.length > 0 && (
                <Select
                  label={t("Coach.Training.SessionDialog.MaterialLabel")}
                  placeholder={t("Coach.Training.Optional")}
                  value={materialId}
                  onChange={setMaterialId}
                  data={options.materialOptions}
                  searchable
                  nothingFoundMessage={t("Common.NoResults")}
                  clearable
                  disabled={submitting}
                  data-testid="training-task-material-select"
                />
              )}
              <Select
                label={t("Coach.Training.Task.ActivityLabel")}
                placeholder={t("Coach.Training.Optional")}
                description={t("Coach.Training.Task.ActivityHint")}
                value={activity}
                onChange={(next) =>
                  setActivity(TRAINING_ACTIVITIES.find((item) => item === next) ?? null)
                }
                data={TRAINING_ACTIVITIES.map((item) => ({
                  value: item,
                  label: activityLabel(t, item),
                }))}
                clearable
                disabled={submitting}
                data-testid="training-task-activity-select"
              />
              {activity === "onlineGames" && (
                <TextInput
                  label={t("Coach.Training.Task.GamesLabel")}
                  placeholder={t("Coach.Training.Optional")}
                  description={t("Coach.Training.Task.GamesHint")}
                  inputMode="numeric"
                  value={gamesText}
                  onChange={(event) => {
                    setGamesText(event.currentTarget.value);
                    clear("games");
                  }}
                  error={fieldError(errors, "games")}
                  disabled={submitting}
                  data-testid="training-task-games-input"
                />
              )}
              {!editTask && (
                <Stack gap="xs">
                  <Switch
                    label={t("Coach.Training.Task.Repeat")}
                    checked={repeat}
                    onChange={(event) => {
                      setRepeat(event.currentTarget.checked);
                      clear("repeat");
                    }}
                    disabled={submitting}
                    data-testid="training-task-repeat-switch"
                  />
                  {repeat && (
                    <>
                      <Chip.Group
                        multiple
                        value={weekdays.map(String)}
                        onChange={(values) => {
                          setWeekdays(values.map(Number));
                          clear("repeat");
                        }}
                      >
                        <Group gap={6} data-testid="training-task-weekdays">
                          {WEEKDAYS.map((weekday) => (
                            <Chip
                              key={weekday}
                              value={String(weekday)}
                              size="xs"
                              disabled={submitting}
                            >
                              {/* 2024-01-01 is a Monday: ISO weekday n falls on 2024-01-0n. */}
                              {formatWeekdayShort(`2024-01-0${weekday}`, i18n?.language)}
                            </Chip>
                          ))}
                        </Group>
                      </Chip.Group>
                      <StrictCalendarDateInput
                        label={t("Coach.Training.Task.Until")}
                        value={until}
                        onChange={(next) => {
                          setUntil(next);
                          clear("repeat");
                        }}
                        error={fieldError(errors, "repeat")}
                        required
                        disabled={submitting}
                        testId="training-task-until-input"
                      />
                    </>
                  )}
                </Stack>
              )}
            </>
          )}
          {submitError && (
            <DialogSaveAlert testId="training-task-dialog-error">
              {formatTrainingErrorMessage(t, submitError, "tasks")}
            </DialogSaveAlert>
          )}
          <Group justify="flex-end" gap="sm" mt="xs">
            <Button variant="default" onClick={requestClose} disabled={submitting}>
              {t("Common.Cancel")}
            </Button>
            {options.loaded && !options.error && (
              <Button
                variant="filled"
                loading={submitting}
                onClick={() => void handleSubmit()}
                data-testid="training-task-save-button"
              >
                {t("Common.Save")}
              </Button>
            )}
          </Group>
        </Stack>
      </AppModal>
      {question}
    </>
  );
}
