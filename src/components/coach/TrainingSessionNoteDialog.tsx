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
import { DateInput } from "@mantine/dates";
import { AlertCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  NotebookError,
  TrainingArea,
  TrainingMaterial,
  TrainingSessionNote,
} from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  TRAINING_LIST_PAGE_SIZE,
  TRAINING_MAX_SESSION_MINUTES,
  TRAINING_MIN_SESSION_MINUTES,
  type TrainingSessionNoteDraftErrors,
  type TrainingSessionNoteFieldError,
  validateTrainingSessionNoteDraft,
} from "@/utils/coach/training";
import { type CalendarDate, isValidCalendarDate } from "@/utils/coach/week";
import { formatTrainingErrorMessage } from "./trainingErrors";

function strictCalendarDateParser(input: string): string | null {
  const trimmed = input.trim();
  return isValidCalendarDate(trimmed) ? trimmed : null;
}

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
  const [submitting, setSubmitting] = useState(false);

  const [areas, setAreas] = useState<TrainingArea[]>([]);
  const [materials, setMaterials] = useState<TrainingMaterial[]>([]);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [optionsLoaded, setOptionsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<NotebookError | null>(null);

  const loadTokenRef = useRef(0);
  const openedRef = useRef(opened);
  openedRef.current = opened;

  useEffect(() => {
    return () => {
      openedRef.current = false;
      loadTokenRef.current += 1;
    };
  }, []);

  const editMaterialId = mode === "edit" ? (note?.materialId ?? null) : null;

  const loadOptions = useCallback(async () => {
    const token = ++loadTokenRef.current;
    setLoadingOptions(true);
    setOptionsLoaded(false);
    setLoadError(null);

    try {
      const includeFinished = editMaterialId !== null;
      const collected: TrainingMaterial[] = [];
      let loadedAreas: TrainingArea[] = [];
      let offset = 0;

      for (;;) {
        const page = await tauri.notebookListMaterials({
          includeFinished,
          limit: TRAINING_LIST_PAGE_SIZE,
          offset,
        });
        if (!openedRef.current || loadTokenRef.current !== token) return;
        loadedAreas = page.areas;
        collected.push(...page.materials);
        offset += page.materials.length;
        if (offset >= page.total || page.materials.length === 0) {
          break;
        }
      }

      if (!openedRef.current || loadTokenRef.current !== token) return;
      const visibleMaterials = collected.filter(
        (item) => !item.finished || (editMaterialId !== null && item.id === editMaterialId),
      );
      setAreas(loadedAreas);
      setMaterials(visibleMaterials);
      setOptionsLoaded(true);
      setLoadError(null);
    } catch (error) {
      if (!openedRef.current || loadTokenRef.current !== token) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      setLoadError(code);
      setOptionsLoaded(false);
    } finally {
      if (openedRef.current && loadTokenRef.current === token) {
        setLoadingOptions(false);
      }
    }
  }, [editMaterialId]);

  useEffect(() => {
    if (!opened) {
      loadTokenRef.current += 1;
      return;
    }
    if (mode === "edit" && note) {
      setDate(note.date);
      setMinutesText(String(note.minutes));
      setAreaId(note.areaId ?? null);
      setMaterialId(note.materialId ?? null);
      setText(note.text);
    } else {
      setDate(today);
      setMinutesText("");
      setAreaId(null);
      setMaterialId(null);
      setText("");
    }
    setFieldErrors({});
    setSubmitError(null);
    setSubmitting(false);
    void loadOptions();
  }, [opened, mode, note, today, loadOptions]);

  const areaOptions = useMemo(
    () => areas.map((area) => ({ value: area.id, label: area.name })),
    [areas],
  );
  const materialOptions = useMemo(
    () => materials.map((item) => ({ value: item.id, label: item.title })),
    [materials],
  );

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
          ? await tauri.notebookUpdateSessionNote({ id: note.id, ...payload })
          : await tauri.notebookCreateSessionNote(payload);
      if (!openedRef.current) return;
      onSaved(saved);
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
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
                onClick={() => void loadOptions()}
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

            <DateInput
              label={t("Common.Date")}
              valueFormat="YYYY-MM-DD"
              dateParser={strictCalendarDateParser}
              value={isValidCalendarDate(date) ? date : null}
              onChange={(next) => {
                setDate(next ?? "");
                if (fieldErrors.date) {
                  setFieldErrors((prev) => ({ ...prev, date: undefined }));
                }
              }}
              onInput={(event) => {
                setDate(event.currentTarget.value);
                if (fieldErrors.date) {
                  setFieldErrors((prev) => ({ ...prev, date: undefined }));
                }
              }}
              fixOnBlur={false}
              error={formatSessionFieldError(t, fieldErrors.date)}
              required
              disabled={submitting}
              data-testid="training-session-date-input"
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
