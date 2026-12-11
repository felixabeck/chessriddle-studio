import {
  Alert,
  Autocomplete,
  Button,
  Group,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingArea, TrainingMaterial } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  hasTrainingMaterialDraftErrors,
  TRAINING_MAX_MATERIAL_KIND_CHARS,
  TRAINING_MAX_MATERIAL_LOCATION_CHARS,
  TRAINING_MAX_MATERIAL_TITLE_CHARS,
  type TrainingMaterialDraftErrors,
  type TrainingMaterialFieldError,
  validateTrainingMaterialDraft,
} from "@/utils/coach/training";
import { editBaseOf, isEditConflict } from "./editBase";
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
    case "locationControlChars":
      return t("Coach.Notebook.Validation.SingleLineOnly");
    case "kindTooLong":
      return t("Coach.Training.Validation.KindTooLong", { max: TRAINING_MAX_MATERIAL_KIND_CHARS });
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

export function TrainingMaterialDialog({
  opened,
  mode,
  material,
  kinds,
  areas,
  onClose,
  onSaved,
}: {
  opened: boolean;
  mode: "create" | "edit";
  material: TrainingMaterial | null;
  kinds: string[];
  areas: TrainingArea[];
  onClose: () => void;
  onSaved: (saved: TrainingMaterial) => void;
}) {
  const { t } = useTranslation();

  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("");
  const [areaId, setAreaId] = useState<string | null>(null);
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [fieldErrors, setFieldErrors] = useState<TrainingMaterialDraftErrors>({});
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  // The `updatedAt` of the material the form was filled from (see `editBaseOf`).
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<number | null>(null);
  const [replaceChange, setReplaceChange] = useState(false);
  const [submitting, setSubmitting] = useState(false);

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
    } else {
      setTitle("");
      setKind("");
      setAreaId(null);
      setLocation("");
      setNote("");
    }
    setFieldErrors({});
    setSubmitError(null);
    setLoadedUpdatedAt(mode === "edit" && material ? material.updatedAt : null);
    setReplaceChange(false);
    setSubmitting(false);
  }, [opened, mode, material]);

  const handleSubmit = async () => {
    const errors = validateTrainingMaterialDraft({ title, kind, location, note });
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
      };
      const saved =
        mode === "edit" && material
          ? await tauri.notebookUpdateMaterial(
              { id: material.id, ...payload },
              editBaseOf(loadedUpdatedAt, replaceChange),
            )
          : await tauri.notebookCreateMaterial(payload);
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
          ? t("Coach.Training.MaterialDialog.EditTitle")
          : t("Coach.Training.MaterialDialog.CreateTitle")
      }
      size="md"
      centered
    >
      <Stack gap="sm" data-testid="training-material-dialog">
        {submitError && (
          <Alert
            color="danger"
            variant="light"
            icon={<AlertCircle size="1rem" />}
            data-testid="training-material-dialog-error"
          >
            <Text size="sm">{formatTrainingErrorMessage(t, submitError, "materials")}</Text>
          </Alert>
        )}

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

        {/* The app's own suggestion list: existing kinds are offered, a new kind is typed. */}
        <Autocomplete
          label={t("Coach.Training.MaterialDialog.KindLabel")}
          placeholder={t("Coach.Training.MaterialDialog.KindPlaceholder")}
          data={kinds}
          value={kind}
          onChange={(value) => {
            setKind(value);
            if (fieldErrors.kind) {
              setFieldErrors((prev) => ({ ...prev, kind: undefined }));
            }
          }}
          error={formatMaterialFieldError(t, fieldErrors.kind)}
          disabled={submitting}
          data-testid="training-material-kind-input"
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

        <Group justify="flex-end" gap="sm" mt="xs">
          <Button variant="default" onClick={onClose} disabled={submitting}>
            {t("Common.Cancel")}
          </Button>
          <Button
            variant="filled"
            loading={submitting}
            onClick={() => void handleSubmit()}
            data-testid="training-material-save-button"
          >
            {t("Common.Save")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
