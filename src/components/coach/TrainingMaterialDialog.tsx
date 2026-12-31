import { Autocomplete, Button, Group, Select, Stack, Textarea, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  NotebookError,
  TrainingArea,
  TrainingMaterial,
  TrainingMaterialStatus,
} from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { DialogSaveAlert } from "@/components/common/DialogSaveAlert";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { useMaterialFileErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode, notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  hasTrainingMaterialDraftErrors,
  TRAINING_MAX_MATERIAL_GROUP_CHARS,
  TRAINING_MAX_MATERIAL_KIND_CHARS,
  TRAINING_MAX_MATERIAL_LOCATION_CHARS,
  TRAINING_MAX_MATERIAL_TITLE_CHARS,
  type TrainingMaterialDraftErrors,
  type TrainingMaterialFieldError,
  validateTrainingMaterialDraft,
} from "@/utils/coach/training";
import { editBaseOf, isEditConflict } from "./editBase";
import { MaterialFileChoice, useMaterialFileChoice } from "./MaterialFileChoice";
import { MaterialStatusSelect } from "./MaterialStatusSelect";
import { formatTrainingErrorMessage } from "./trainingErrors";

function formatMaterialFieldError(
  t: ReturnType<typeof useTranslation>["t"],
  code: TrainingMaterialFieldError | undefined,
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "titleRequired":
      return t("Coach.Notebook.Validation.TitleRequired");
    case "titleTooLong":
      return t("Coach.Notebook.Validation.TitleTooLong", {
        max: TRAINING_MAX_MATERIAL_TITLE_CHARS,
      });
    case "titleControlChars":
    case "kindControlChars":
    case "groupControlChars":
    case "locationControlChars":
      return t("Coach.Notebook.Validation.SingleLineOnly");
    case "kindTooLong":
      return t("Coach.Training.Validation.KindTooLong", { max: TRAINING_MAX_MATERIAL_KIND_CHARS });
    case "groupTooLong":
      return t("Coach.Training.Validation.KindTooLong", { max: TRAINING_MAX_MATERIAL_GROUP_CHARS });
    case "locationTooLong":
      return t("Coach.Training.Validation.LocationTooLong", {
        max: TRAINING_MAX_MATERIAL_LOCATION_CHARS,
      });
    case "noteTooLarge":
      return t("Coach.Training.Validation.TextTooLong");
    case "noteInvalid":
      return t("Coach.Notebook.Validation.BodyInvalid");
  }
}

/** A title from a file's name: without its ending and within the title's bound. */
function titleFromFileName(name: string): string {
  return name
    .replace(/\.[^.]+$/, "")
    .trim()
    .slice(0, TRAINING_MAX_MATERIAL_TITLE_CHARS);
}

export function TrainingMaterialDialog({
  opened,
  mode,
  material,
  kinds,
  sources,
  series: knownSeries,
  areas,
  canChooseFile,
  onClose,
  onSaved,
}: {
  opened: boolean;
  mode: "create" | "edit";
  material: TrainingMaterial | null;
  kinds: string[];
  /** The sources and series in use, offered while typing. */
  sources: string[];
  series: string[];
  areas: TrainingArea[];
  /** Whether a new material can take a file: the Coach is usable and the files' store is open. */
  canChooseFile: boolean;
  onClose: () => void;
  onSaved: (saved: TrainingMaterial) => void;
}) {
  const { t } = useTranslation();

  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("");
  const [areaId, setAreaId] = useState<string | null>(null);
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [source, setSource] = useState("");
  const [series, setSeries] = useState("");
  const [status, setStatus] = useState<TrainingMaterialStatus | null>(null);
  const [fieldErrors, setFieldErrors] = useState<TrainingMaterialDraftErrors>({});
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  // The `updatedAt` of the material the form was filled from (see `editBaseOf`).
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<number | null>(null);
  const [replaceChange, setReplaceChange] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const fileErrors = useMaterialFileErrorMessages();
  const withFile = mode === "create" && canChooseFile;
  const fileChoice = useMaterialFileChoice(opened && withFile, (file) => {
    if (title.trim() !== "") return;
    setTitle(titleFromFileName(file.name));
    setFieldErrors((prev) => ({ ...prev, title: undefined }));
  });

  const { changed, markFilled } = useFilledDraft(
    JSON.stringify([title, kind, areaId, location, note, source, series, status]),
  );
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed: changed || fileChoice.chosen !== null,
    onClose,
    testId: "training-material-discard",
  });

  const openedRef = useRef(opened);
  openedRef.current = opened;

  useEffect(() => {
    if (!opened) return;
    if (mode === "edit" && material) {
      setTitle(material.title);
      setKind(material.kind ?? "");
      setAreaId(material.areaId ?? null);
      setLocation(material.location ?? "");
      setNote(material.note);
      setSource(material.source ?? "");
      setSeries(material.series ?? "");
      setStatus(material.status);
    } else {
      setTitle("");
      setKind("");
      setAreaId(null);
      setLocation("");
      setNote("");
      setSource("");
      setSeries("");
      setStatus("library");
    }
    setFieldErrors({});
    setSubmitError(null);
    setLoadedUpdatedAt(mode === "edit" && material ? material.updatedAt : null);
    setReplaceChange(false);
    setSubmitting(false);
    markFilled();
  }, [opened, mode, material, markFilled]);

  /** Attaches the chosen file to the material just saved; a failure leaves the material without. */
  const attachChosen = async (saved: TrainingMaterial, choice: string) => {
    try {
      await tauri.coachAttachChosenMaterialFile(saved.id, choice);
    } catch (error) {
      const code = coachErrorCode(error);
      if (code === "cancelled") return;
      notifications.show({
        color: "danger",
        message: t("Coach.Training.Materials.File.NotAttached", {
          title: saved.title,
          reason: fileErrors[code],
        }),
      });
    }
  };

  const handleSubmit = async () => {
    const errors = validateTrainingMaterialDraft({
      title,
      kind,
      location,
      note,
      source,
      series,
    });
    setFieldErrors(errors);
    setSubmitError(null);
    if (hasTrainingMaterialDraftErrors(errors)) {
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        title: title.trim(),
        kind: kind.trim() || null,
        areaId: areaId || null,
        location: location.trim() || null,
        note,
        source: source.trim() || null,
        series: series.trim() || null,
        status,
      };
      const saved =
        mode === "edit" && material
          ? await tauri.notebookUpdateMaterial(
              { id: material.id, ...payload },
              editBaseOf(loadedUpdatedAt, replaceChange),
            )
          : await tauri.notebookCreateMaterial(payload);
      if (withFile && fileChoice.chosen) await attachChosen(saved, fileChoice.chosen.choice);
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
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        pending={submitting}
        title={
          mode === "edit"
            ? t("Coach.Training.MaterialDialog.EditTitle")
            : t("Coach.Training.MaterialDialog.CreateTitle")
        }
        size="md"
        centered
      >
        <Stack gap="sm" data-testid="training-material-dialog">
          {withFile && <MaterialFileChoice choice={fileChoice} disabled={submitting} />}

          <TextInput
            label={t("Coach.Training.MaterialDialog.TitleLabel")}
            value={title}
            onChange={(event) => {
              setTitle(event.currentTarget.value);
              if (fieldErrors.title) {
                setFieldErrors((prev) => ({ ...prev, title: undefined }));
              }
            }}
            error={formatMaterialFieldError(t, fieldErrors.title)}
            required
            disabled={submitting}
            data-testid="training-material-title-input"
          />

          {/* The app's own suggestion lists: the names in use are offered, a new one is typed. */}
          {(
            [
              {
                field: "kind",
                label: t("Coach.Training.MaterialDialog.KindLabel"),
                placeholder: t("Coach.Training.MaterialDialog.KindPlaceholder"),
                data: kinds,
                value: kind,
                setValue: setKind,
              },
              {
                field: "source",
                label: t("Coach.Training.MaterialDialog.SourceLabel"),
                placeholder: t("Coach.Training.MaterialDialog.SourcePlaceholder"),
                data: sources,
                value: source,
                setValue: setSource,
              },
              {
                field: "series",
                label: t("Coach.Training.MaterialDialog.SeriesLabel"),
                placeholder: t("Coach.Training.MaterialDialog.SeriesPlaceholder"),
                data: knownSeries,
                value: series,
                setValue: setSeries,
              },
            ] as const
          ).map(({ field, label, placeholder, data, value, setValue }) => (
            <Autocomplete
              key={field}
              label={label}
              placeholder={placeholder}
              data={data}
              value={value}
              onChange={(next) => {
                setValue(next);
                if (fieldErrors[field]) {
                  setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
                }
              }}
              error={formatMaterialFieldError(t, fieldErrors[field])}
              disabled={submitting}
              data-testid={`training-material-${field}-input`}
            />
          ))}

          <MaterialStatusSelect
            label={t("Coach.Training.MaterialDialog.StatusLabel")}
            value={status}
            onChange={setStatus}
            disabled={submitting}
            data-testid="training-material-status-input"
          />

          {areas.length > 0 && (
            <Select
              label={t("Coach.Training.MaterialDialog.AreaLabel")}
              placeholder={t("Coach.Training.MaterialDialog.AreaPlaceholder")}
              value={areaId}
              onChange={(value) => setAreaId(value)}
              data={areas.map((area) => ({ value: area.id, label: area.name }))}
              clearable
              disabled={submitting}
              data-testid="training-material-area-select"
            />
          )}

          <TextInput
            label={t("Coach.Training.MaterialDialog.LocationLabel")}
            placeholder={t("Coach.Training.MaterialDialog.LocationPlaceholder")}
            value={location}
            onChange={(event) => {
              setLocation(event.currentTarget.value);
              if (fieldErrors.location) {
                setFieldErrors((prev) => ({ ...prev, location: undefined }));
              }
            }}
            error={formatMaterialFieldError(t, fieldErrors.location)}
            disabled={submitting}
            data-testid="training-material-location-input"
          />

          <Textarea
            label={t("Coach.Training.MaterialDialog.NoteLabel")}
            value={note}
            onChange={(event) => {
              setNote(event.currentTarget.value);
              if (fieldErrors.note) {
                setFieldErrors((prev) => ({ ...prev, note: undefined }));
              }
            }}
            error={formatMaterialFieldError(t, fieldErrors.note)}
            autosize
            minRows={2}
            maxRows={5}
            disabled={submitting}
            data-testid="training-material-note-input"
          />

          {submitError && (
            <DialogSaveAlert testId="training-material-dialog-error">
              {formatTrainingErrorMessage(t, submitError, "materials")}
            </DialogSaveAlert>
          )}
          <Group justify="flex-end" gap="sm" mt="xs">
            <Button variant="default" onClick={requestClose} disabled={submitting}>
              {t("Common.Cancel")}
            </Button>
            <Button
              variant="filled"
              loading={submitting}
              disabled={fileChoice.reading}
              onClick={() => void handleSubmit()}
              data-testid="training-material-save-button"
            >
              {t("Common.Save")}
            </Button>
          </Group>
        </Stack>
      </AppModal>
      {question}
    </>
  );
}
