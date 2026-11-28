import {
  Alert,
  Button,
  Group,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookEntry, NotebookEntryKind, NotebookError } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  hasNotebookDraftErrors,
  NOTEBOOK_MAX_GROUP_CHARS,
  NOTEBOOK_MAX_SOURCE_CHARS,
  NOTEBOOK_MAX_TITLE_CHARS,
  type NotebookDraftErrors,
  type NotebookFieldError,
  validateNotebookDraft,
} from "@/utils/coach/notebook";

export function formatNotebookFieldError(
  t: ReturnType<typeof useTranslation>["t"],
  code: NotebookFieldError | undefined,
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "titleRequired":
      return t("Coach.Notebook.Validation.TitleRequired");
    case "titleTooLong":
      return t("Coach.Notebook.Validation.TitleTooLong", { max: NOTEBOOK_MAX_TITLE_CHARS });
    case "titleControlChars":
      return t("Coach.Notebook.Validation.SingleLineOnly");
    case "bodyTooLarge":
      return t("Coach.Notebook.Validation.BodyTooLarge");
    case "bodyControlChars":
      return t("Coach.Notebook.Validation.BodyInvalid");
    case "groupTooLong":
      return t("Coach.Notebook.Validation.GroupTooLong", { max: NOTEBOOK_MAX_GROUP_CHARS });
    case "groupControlChars":
      return t("Coach.Notebook.Validation.SingleLineOnly");
    case "sourceTooLong":
      return t("Coach.Notebook.Validation.SourceTooLong", { max: NOTEBOOK_MAX_SOURCE_CHARS });
    case "sourceControlChars":
      return t("Coach.Notebook.Validation.SingleLineOnly");
  }
}

export function formatNotebookErrorMessage(
  t: ReturnType<typeof useTranslation>["t"],
  code: NotebookError,
): string {
  switch (code) {
    case "unavailable":
      return t("Coach.Notebook.Error.Unavailable");
    case "damaged":
      return t("Coach.Notebook.Error.Damaged");
    case "tooNew":
      return t("Coach.Notebook.Error.TooNew");
    case "invalidInput":
      return t("Coach.Notebook.Error.InvalidInput");
    case "notFound":
      return t("Coach.Notebook.Error.NotFound");
    case "full":
      return t("Coach.Notebook.Error.Full");
    case "focusLimit":
      return t("Coach.Notebook.Error.FocusLimit");
    case "storage":
      return t("Coach.Notebook.Error.Storage");
    case "writeFailed":
      return t("Coach.Notebook.Error.WriteFailed");
    case "cancelled":
      return t("Coach.Notebook.Error.Cancelled");
  }
}

export function NotebookEntryDialog({
  opened,
  mode,
  initialKind,
  entry,
  groups,
  onClose,
  onSaved,
}: {
  opened: boolean;
  mode: "create" | "edit";
  initialKind: NotebookEntryKind;
  entry: NotebookEntry | null;
  groups: string[];
  onClose: () => void;
  onSaved: (saved: NotebookEntry) => void;
}) {
  const { t } = useTranslation();
  const groupsListId = useId();

  const [kind, setKind] = useState<NotebookEntryKind>(initialKind);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [group, setGroup] = useState("");
  const [source, setSource] = useState("");
  const [inFocus, setInFocus] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<NotebookDraftErrors>({});
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!opened) return;
    if (mode === "edit" && entry) {
      setKind(entry.kind);
      setTitle(entry.title);
      setBody(entry.body);
      setGroup(entry.group ?? "");
      setSource(entry.source ?? "");
      setInFocus(entry.inFocus);
    } else {
      setKind(initialKind);
      setTitle("");
      setBody("");
      setGroup("");
      setSource("");
      setInFocus(false);
    }
    setFieldErrors({});
    setSubmitError(null);
    setSubmitting(false);
  }, [opened, mode, entry, initialKind]);

  const effectiveKind = mode === "edit" && entry ? entry.kind : kind;
  const canToggleFocus = effectiveKind === "principle" && !(mode === "edit" && entry?.archived);

  const handleSubmit = async () => {
    const errors = validateNotebookDraft({ title, body, group, source });
    setFieldErrors(errors);
    setSubmitError(null);
    if (hasNotebookDraftErrors(errors)) {
      return;
    }

    setSubmitting(true);
    try {
      const normalizedGroup = group.trim() || null;
      const normalizedSource = source.trim() || null;
      const saved =
        mode === "edit" && entry
          ? await tauri.notebookUpdateEntry({
              id: entry.id,
              title: title.trim(),
              body,
              group: normalizedGroup,
              source: normalizedSource,
              inFocus: canToggleFocus ? inFocus : false,
            })
          : await tauri.notebookCreateEntry({
              kind: effectiveKind,
              title: title.trim(),
              body,
              group: normalizedGroup,
              source: normalizedSource,
              inFocus: canToggleFocus ? inFocus : false,
            });
      onSaved(saved);
    } catch (error) {
      const code = notebookErrorCode(error);
      if (code !== "cancelled") {
        setSubmitError(code);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const modalTitle =
    mode === "edit" ? t("Coach.Notebook.Dialog.EditTitle") : t("Coach.Notebook.Dialog.CreateTitle");

  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      pending={submitting}
      title={modalTitle}
      size="lg"
      centered
    >
      <Stack gap="sm" data-testid="notebook-entry-dialog">
        {submitError && (
          <Alert
            color="danger"
            variant="light"
            icon={<AlertCircle size="1rem" />}
            data-testid="notebook-dialog-error"
          >
            <Text size="sm">{formatNotebookErrorMessage(t, submitError)}</Text>
          </Alert>
        )}

        {mode === "create" && (
          <SegmentedControl
            fullWidth
            value={kind}
            onChange={(value) => {
              const nextKind = value === "note" ? "note" : "principle";
              setKind(nextKind);
              if (nextKind !== "principle") {
                setInFocus(false);
              }
            }}
            data={[
              { value: "principle", label: t("Coach.Notebook.Kind.Principle") },
              { value: "note", label: t("Coach.Notebook.Kind.Note") },
            ]}
            disabled={submitting}
            aria-label={t("Coach.Notebook.Dialog.KindLabel")}
          />
        )}

        <TextInput
          label={t("Coach.Notebook.Dialog.TitleLabel")}
          placeholder={t("Coach.Notebook.Dialog.TitlePlaceholder")}
          value={title}
          onChange={(event) => {
            setTitle(event.currentTarget.value);
            if (fieldErrors.title) {
              setFieldErrors((prev) => ({ ...prev, title: undefined }));
            }
          }}
          error={formatNotebookFieldError(t, fieldErrors.title)}
          disabled={submitting}
          required
          data-testid="notebook-dialog-title"
        />

        <Textarea
          label={t("Coach.Notebook.Dialog.BodyLabel")}
          description={t("Coach.Notebook.Dialog.BodyHint")}
          placeholder={t("Coach.Notebook.Dialog.BodyPlaceholder")}
          value={body}
          onChange={(event) => {
            setBody(event.currentTarget.value);
            if (fieldErrors.body) {
              setFieldErrors((prev) => ({ ...prev, body: undefined }));
            }
          }}
          error={formatNotebookFieldError(t, fieldErrors.body)}
          disabled={submitting}
          autosize
          minRows={4}
          maxRows={12}
          data-testid="notebook-dialog-body"
        />

        <TextInput
          label={t("Coach.Notebook.Dialog.GroupLabel")}
          placeholder={t("Coach.Notebook.Dialog.GroupPlaceholder")}
          list={groups.length > 0 ? groupsListId : undefined}
          value={group}
          onChange={(event) => {
            setGroup(event.currentTarget.value);
            if (fieldErrors.group) {
              setFieldErrors((prev) => ({ ...prev, group: undefined }));
            }
          }}
          error={formatNotebookFieldError(t, fieldErrors.group)}
          disabled={submitting}
          data-testid="notebook-dialog-group"
        />
        {groups.length > 0 && (
          <datalist id={groupsListId}>
            {groups.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        )}

        <TextInput
          label={t("Coach.Notebook.Dialog.SourceLabel")}
          placeholder={t("Coach.Notebook.Dialog.SourcePlaceholder")}
          value={source}
          onChange={(event) => {
            setSource(event.currentTarget.value);
            if (fieldErrors.source) {
              setFieldErrors((prev) => ({ ...prev, source: undefined }));
            }
          }}
          error={formatNotebookFieldError(t, fieldErrors.source)}
          disabled={submitting}
          data-testid="notebook-dialog-source"
        />

        {canToggleFocus && (
          <Switch
            label={t("Coach.Notebook.Dialog.InFocusLabel")}
            description={t("Coach.Notebook.Dialog.InFocusHint")}
            checked={inFocus}
            onChange={(event) => setInFocus(event.currentTarget.checked)}
            disabled={submitting}
            data-testid="notebook-dialog-focus"
          />
        )}

        <Group justify="flex-end" gap="sm" mt="xs">
          <Button variant="default" onClick={onClose} disabled={submitting}>
            {t("Common.Cancel")}
          </Button>
          <Button
            onClick={() => void handleSubmit()}
            loading={submitting}
            data-testid="notebook-dialog-save"
          >
            {t("Common.Save")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
