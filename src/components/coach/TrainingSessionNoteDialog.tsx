import {
  Alert,
  Button,
  Group,
  Loader,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingSessionNote } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  TRAINING_MAX_SESSION_MINUTES,
  TRAINING_MIN_SESSION_MINUTES,
  type TrainingSessionNoteDraftErrors,
  type TrainingSessionNoteFieldError,
  validateTrainingSessionNoteDraft,
} from "@/utils/coach/training";
import type { CalendarDate } from "@/utils/coach/week";
import { StrictCalendarDateInput } from "./StrictCalendarDateInput";
import { editBaseOf, isEditConflict } from "./editBase";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { useTrainingMaterialOptions } from "./useTrainingMaterialOptions";

function formatSessionFieldError(
  t: ReturnType<typeof useTranslation>["t"],
  code: TrainingSessionNoteFieldError | undefined,
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "dateInvalid":
      return t("Coach.Training.Validation.DateInvalid");
    case "minutesRequired":
      return t("Coach.Training.Validation.MinutesRequired");
    case "minutesInvalid":
      return t("Coach.Training.Validation.WholeNumber");
    case "minutesOutOfRange":
      return t("Coach.Training.Validation.MinutesOutOfRange", {
        min: TRAINING_MIN_SESSION_MINUTES,
        max: TRAINING_MAX_SESSION_MINUTES,
      });
    case "textTooLarge":
      return t("Coach.Training.Validation.TextTooLong");
    case "textInvalid":
      return t("Coach.Notebook.Validation.BodyInvalid");
  }
}

export function TrainingSessionNoteDialog({
  opened,
  mode,
  note,
  today,
  onClose,
  onSaved,
}: {
  opened: boolean;
  mode: "create" | "edit";
  note: TrainingSessionNote | null;
  today: CalendarDate;
  onClose: () => void;
  onSaved: (saved: TrainingSessionNote) => void;
}) {
  const { t } = useTranslation();

  const [date, setDate] = useState<string>(today);
  const [minutesText, setMinutesText] = useState("");
  const [areaId, setAreaId] = useState<string | null>(null);
  const [materialId, setMaterialId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [fieldErrors, setFieldErrors] = useState<TrainingSessionNoteDraftErrors>({});
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  // The `updatedAt` of the session note the form was filled from (see `editBaseOf`).
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<number | null>(null);
  const [replaceChange, setReplaceChange] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const openedRef = useRef(opened);
  openedRef.current = opened;
  // The date only seeds a new note when the dialog opens; a midnight change of `today` while the
  // dialog is open must not reset the draft.
  const todayRef = useRef(today);
  todayRef.current = today;
  useEffect(() => {
    return () => {
      openedRef.current = false;
    };
  }, []);

  const editMaterialId = mode === "edit" ? (note?.materialId ?? null) : null;
  const {
    areaOptions,
    materialOptions,
    loading: loadingOptions,
    loaded: optionsLoaded,
    error: loadError,
    reload: loadOptions,
  } = useTrainingMaterialOptions({ opened, keepMaterialId: editMaterialId });

  useEffect(() => {
    if (!opened) return;
    if (mode === "edit" && note) {
      setDate(note.date);
      setMinutesText(String(note.minutes));
      setAreaId(note.areaId ?? null);
      setMaterialId(note.materialId ?? null);
      setText(note.text);
    } else {
      setDate(todayRef.current);
      setMinutesText("");
      setAreaId(null);
      setMaterialId(null);
      setText("");
    }
    setFieldErrors({});
    setSubmitError(null);
    setLoadedUpdatedAt(mode === "edit" && note ? note.updatedAt : null);
    setReplaceChange(false);
    setSubmitting(false);
  }, [opened, mode, note]);

  const handleSubmit = async () => {
    if (!optionsLoaded || loadingOptions || loadError !== null) {
      return;
    }
    const prepared = validateTrainingSessionNoteDraft({ date, minutesText, text });
    setFieldErrors(prepared.errors);
    setSubmitError(null);
    if (prepared.hasErrors || prepared.parsedMinutes === null) {
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        date: date.trim(),
        minutes: prepared.parsedMinutes,
        areaId: areaId || null,
        materialId: materialId || null,
        text,
      };
      const saved =
        mode === "edit" && note
          ? await tauri.notebookUpdateSessionNote(
              // A session counts toward a task of its own day only: moved to another day, it
              // leaves its task (#21).
              { id: note.id, ...payload, taskId: payload.date === note.date ? note.taskId : null },
              editBaseOf(loadedUpdatedAt, replaceChange),
            )
          : await tauri.notebookCreateSessionNote(payload);
      if (!openedRef.current) return;
      onSaved(saved);
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
      if (isEditConflict(code)) setReplaceChange(true);
      if (code !== "cancelled") {
        setSubmitError(code);
      }
    } finally {
      if (openedRef.current) {
        setSubmitting(false);
      }
    }
  };

  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      pending={submitting}
      title={
        mode === "edit"
          ? t("Coach.Training.SessionDialog.EditTitle")
          : t("Coach.Training.Action.LogSession")
      }
      size="md"
      centered
    >
      <Stack gap="sm" data-testid="training-session-dialog">
        {loadError && (
          <Alert
            color="danger"
            variant="light"
            icon={<AlertCircle size="1rem" />}
            data-testid="training-session-dialog-load-error"
          >
            <Group justify="space-between" align="center" gap="sm" wrap="wrap">
              <Text size="sm">{formatTrainingErrorMessage(t, loadError, "sessionNotes")}</Text>
              <Button
                size="xs"
                variant="default"
                onClick={loadOptions}
                data-testid="training-session-dialog-retry"
              >
                {t("Common.Retry")}
              </Button>
            </Group>
          </Alert>
        )}

        {loadingOptions && !loadError && (
          <Group justify="center" py="md" data-testid="training-session-dialog-loading">
            <Loader size="sm" />
          </Group>
        )}

        {optionsLoaded && !loadError && (
          <>
            {submitError && (
              <Alert
                color="danger"
                variant="light"
                icon={<AlertCircle size="1rem" />}
                data-testid="training-session-dialog-error"
              >
                <Text size="sm">{formatTrainingErrorMessage(t, submitError, "sessionNotes")}</Text>
              </Alert>
            )}

            <StrictCalendarDateInput
              label={t("Common.Date")}
              value={date}
              onChange={(next) => {
                setDate(next);
                if (fieldErrors.date) {
                  setFieldErrors((prev) => ({ ...prev, date: undefined }));
                }
              }}
              error={formatSessionFieldError(t, fieldErrors.date)}
              required
              disabled={submitting}
              testId="training-session-date-input"
            />

            <TextInput
              label={t("Coach.Training.SessionDialog.MinutesLabel")}
              inputMode="numeric"
              value={minutesText}
              onChange={(event) => {
                setMinutesText(event.currentTarget.value);
                if (fieldErrors.minutes) {
                  setFieldErrors((prev) => ({ ...prev, minutes: undefined }));
                }
              }}
              error={formatSessionFieldError(t, fieldErrors.minutes)}
              required
              disabled={submitting}
              data-testid="training-session-minutes-input"
            />

            {areaOptions.length > 0 && (
              <Select
                label={t("Coach.Training.MaterialDialog.AreaLabel")}
                placeholder={t("Coach.Training.MaterialDialog.AreaPlaceholder")}
                value={areaId}
                onChange={(value) => setAreaId(value)}
                data={areaOptions}
                clearable
                disabled={submitting}
                data-testid="training-session-area-select"
              />
            )}

            {materialOptions.length > 0 && (
              <Select
                label={t("Coach.Training.SessionDialog.MaterialLabel")}
                placeholder={t("Coach.Training.Optional")}
                value={materialId}
                onChange={(value) => setMaterialId(value)}
                data={materialOptions}
                searchable
                nothingFoundMessage={t("Common.NoResults")}
                clearable
                disabled={submitting}
                data-testid="training-session-material-select"
              />
            )}

            <Textarea
              label={t("Coach.Training.MaterialDialog.NoteLabel")}
              value={text}
              onChange={(event) => {
                setText(event.currentTarget.value);
                if (fieldErrors.text) {
                  setFieldErrors((prev) => ({ ...prev, text: undefined }));
                }
              }}
              error={formatSessionFieldError(t, fieldErrors.text)}
              autosize
              minRows={2}
              maxRows={5}
              disabled={submitting}
              data-testid="training-session-text-input"
            />
          </>
        )}

        <Group justify="flex-end" gap="sm" mt="xs">
          <Button variant="default" onClick={onClose} disabled={submitting}>
            {t("Common.Cancel")}
          </Button>
          {optionsLoaded && !loadError && (
            <Button
              variant="filled"
              loading={submitting}
              onClick={() => void handleSubmit()}
              data-testid="training-session-save-button"
            >
              {t("Common.Save")}
            </Button>
          )}
        </Group>
      </Stack>
    </AppModal>
  );
}
