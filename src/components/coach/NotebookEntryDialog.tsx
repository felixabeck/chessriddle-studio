import {
  Alert,
  Autocomplete,
  Button,
  Group,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { AlertCircle, ArrowUpDown, X } from "lucide-react";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BoardOrientation, NotebookEntry, NotebookEntryKind, NotebookError } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { IconAction } from "@/components/common/IconAction";
import { MiniBoard } from "@/components/common/MiniBoard";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { coachEnabledAtom } from "@/state/coachAvailability";
import {
  formatLessonLine,
  hasNotebookDraftErrors,
  NOTEBOOK_MAX_GROUP_CHARS,
  NOTEBOOK_MAX_LINE_MOVE_CHARS,
  NOTEBOOK_MAX_LINE_MOVES,
  NOTEBOOK_MAX_POSITION_FEN_CHARS,
  NOTEBOOK_MAX_SOURCE_CHARS,
  NOTEBOOK_MAX_TITLE_CHARS,
  type NotebookDraftErrors,
  type NotebookFieldError,
  prepareNotebookDraft,
  validateLessonPosition,
} from "@/utils/coach/notebook";
import classes from "./CoachPage.module.css";
import { LessonPicture } from "./LessonPicture";
import { NotebookKindDescription, notebookKindDescriptionId } from "./NotebookKindDescription";
import { SideToMoveControl } from "./SideToMoveControl";

const CHOOSABLE_KINDS: readonly NotebookEntryKind[] = ["principle", "lesson", "note"];

export type NotebookDialogInitialDraft = {
  positionFen: string;
  orientation: BoardOrientation;
  lineText: string;
  source: string;
};

export function formatNotebookFieldError(
  t: ReturnType<typeof useTranslation>["t"],
  code: NotebookFieldError | undefined,
  invalidMove?: string,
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
    case "positionTooLong":
      return t("Coach.Notebook.Validation.PositionTooLong", {
        max: NOTEBOOK_MAX_POSITION_FEN_CHARS,
      });
    case "positionInvalid":
      return t("Coach.Notebook.Validation.PositionInvalid");
    case "lineRequiresPosition":
      return t("Coach.Notebook.Validation.LineRequiresPosition");
    case "lineTooManyMoves":
      return t("Coach.Notebook.Validation.LineTooManyMoves", { max: NOTEBOOK_MAX_LINE_MOVES });
    case "lineMoveTooLong":
      return t("Coach.Notebook.Validation.LineMoveTooLong", {
        max: NOTEBOOK_MAX_LINE_MOVE_CHARS,
      });
    case "lineIllegalMove":
      return t("Coach.Notebook.Validation.LineIllegalMove", { move: invalidMove ?? "" });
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

/**
 * The notebook's reason for a failure on a screen without form fields (an import's check or
 * load): its text, except for `invalidInput`, whose text points at highlighted fields such a
 * screen does not have, so the screen's own sentence stands alone.
 */
export function formatNotebookFailureDetail(
  t: ReturnType<typeof useTranslation>["t"],
  code: NotebookError | null,
): string {
  return code && code !== "invalidInput" ? ` ${formatNotebookErrorMessage(t, code)}` : "";
}

export function NotebookEntryDialog({
  opened,
  mode,
  initialKind,
  lockKind = false,
  entry,
  initialDraft,
  groups,
  onClose,
  onSaved,
}: {
  opened: boolean;
  mode: "create" | "edit";
  initialKind: NotebookEntryKind;
  lockKind?: boolean;
  entry: NotebookEntry | null;
  initialDraft?: NotebookDialogInitialDraft;
  groups: string[];
  onClose: () => void;
  onSaved: (saved: NotebookEntry) => void;
}) {
  const { t } = useTranslation();
  const kindDescriptionIdPrefix = useId();
  const coachEnabled = useAtomValue(coachEnabledAtom);

  const [kind, setKind] = useState<NotebookEntryKind>(initialKind);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [group, setGroup] = useState("");
  const [source, setSource] = useState("");
  const [inFocus, setInFocus] = useState(false);
  const [positionFen, setPositionFen] = useState("");
  const [orientation, setOrientation] = useState<BoardOrientation>("white");
  const [lineText, setLineText] = useState("");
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
      setPositionFen(entry.positionFen ?? "");
      setOrientation(entry.orientation ?? "white");
      setLineText(
        entry.lineSan.length > 0
          ? entry.positionFen
            ? formatLessonLine(entry.positionFen, entry.lineSan)
            : entry.lineSan.join(" ")
          : "",
      );
    } else {
      setKind(initialKind);
      setTitle("");
      setBody("");
      setGroup("");
      setSource(initialDraft?.source ?? "");
      setInFocus(false);
      setPositionFen(initialDraft?.positionFen ?? "");
      setOrientation(initialDraft?.orientation ?? "white");
      setLineText(initialDraft?.lineText ?? "");
    }
    setFieldErrors({});
    setSubmitError(null);
    setSubmitting(false);
  }, [opened, mode, entry, initialKind, initialDraft]);

  const effectiveKind = mode === "edit" && entry ? entry.kind : kind;
  const canToggleFocus = effectiveKind === "principle" && !(mode === "edit" && entry?.archived);
  const isLesson = effectiveKind === "lesson";

  const positionPreview = useMemo(
    () => (isLesson ? validateLessonPosition(positionFen) : null),
    [isLesson, positionFen],
  );

  /**
   * Writes the position field from outside its text input (side to move, a reading, Undo), with
   * the orientation when one is given, and clears the position's field errors.
   */
  const writePositionField = useCallback((fen: string, nextOrientation?: BoardOrientation) => {
    setPositionFen(fen);
    if (nextOrientation) setOrientation(nextOrientation);
    setFieldErrors((prev) =>
      prev.positionFen || prev.line
        ? { ...prev, positionFen: undefined, line: undefined, invalidMove: undefined }
        : prev,
    );
  }, []);

  const handleSubmit = async () => {
    const prepared = prepareNotebookDraft({
      kind: effectiveKind,
      title,
      body,
      group,
      source,
      positionFen: isLesson ? positionFen : undefined,
      lineText: isLesson ? lineText : undefined,
    });
    setFieldErrors(prepared.errors);
    setSubmitError(null);
    if (hasNotebookDraftErrors(prepared.errors)) {
      return;
    }

    const normalizedPositionFen = isLesson ? prepared.positionFen : null;
    const normalizedOrientation: BoardOrientation | null =
      normalizedPositionFen !== null ? orientation : null;
    const normalizedLineSan = normalizedPositionFen !== null ? prepared.lineSan : [];

    setSubmitting(true);
    try {
      const payload = {
        title: title.trim(),
        body,
        group: group.trim() || null,
        source: source.trim() || null,
        inFocus: canToggleFocus ? inFocus : false,
        positionFen: normalizedPositionFen,
        orientation: normalizedOrientation,
        lineSan: normalizedLineSan,
      };
      const saved =
        mode === "edit" && entry
          ? await tauri.notebookUpdateEntry({ id: entry.id, ...payload })
          : await tauri.notebookCreateEntry({ kind: effectiveKind, ...payload });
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

  // The small board while the position is valid, and the controls that apply to every lesson.
  const boardBlock = (
    <div className={classes.notebookDialogPreviewRow}>
      {positionPreview?.status === "ok" && (
        <div
          className={classes.notebookDialogPreviewBoard}
          data-testid="notebook-dialog-board-preview"
        >
          <MiniBoard
            fen={positionPreview.fen}
            orientation={orientation}
            turnColor={positionPreview.position.turn}
            check={positionPreview.position.isCheck()}
          />
        </div>
      )}
      <Stack gap="xs" align="flex-start">
        <SideToMoveControl
          fen={positionFen}
          onChange={(fen) => writePositionField(fen)}
          disabled={submitting}
          testId="notebook-dialog-side-to-move"
        />
        {positionPreview?.status === "ok" && (
          <Button
            size="xs"
            variant="default"
            leftSection={<ArrowUpDown size="0.875rem" strokeWidth={2} aria-hidden />}
            onClick={() => setOrientation((prev) => (prev === "white" ? "black" : "white"))}
            disabled={submitting}
            data-testid="notebook-dialog-flip-board"
          >
            {t("Coach.Notebook.Dialog.FlipBoard")}
          </Button>
        )}
      </Stack>
    </div>
  );

  const modalTitle =
    mode === "edit"
      ? t("Coach.Notebook.Dialog.EditTitle")
      : lockKind && effectiveKind === "lesson"
        ? t("Coach.Notebook.Dialog.SaveLessonTitle")
        : t("Coach.Notebook.Dialog.CreateTitle");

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

        {mode === "create" && !lockKind && (
          <SegmentedControl
            fullWidth
            value={kind}
            onChange={(value) => {
              const nextKind: NotebookEntryKind =
                value === "lesson" ? "lesson" : value === "note" ? "note" : "principle";
              setKind(nextKind);
              if (nextKind !== "principle") {
                setInFocus(false);
              }
              if (nextKind !== "lesson") {
                setFieldErrors((prev) => ({
                  ...prev,
                  positionFen: undefined,
                  line: undefined,
                  invalidMove: undefined,
                }));
              }
            }}
            data={[
              { value: "principle", label: t("Coach.Notebook.Kind.Principle") },
              { value: "lesson", label: t("Coach.Notebook.Kind.Lesson") },
              { value: "note", label: t("Coach.Notebook.Kind.Note") },
            ]}
            disabled={submitting}
            aria-label={t("Coach.Notebook.Dialog.KindLabel")}
            aria-describedby={notebookKindDescriptionId(kindDescriptionIdPrefix, kind)}
          />
        )}

        {mode === "create" && (
          <NotebookKindDescription
            kinds={lockKind ? [effectiveKind] : CHOOSABLE_KINDS}
            active={effectiveKind}
            idPrefix={kindDescriptionIdPrefix}
            testId="notebook-dialog-kind-description"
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

        {isLesson && (
          <Stack gap="xs">
            {opened && coachEnabled ? (
              <LessonPicture
                board={boardBlock}
                positionFen={positionFen}
                orientation={orientation}
                saving={submitting}
                onRead={writePositionField}
                onRestore={writePositionField}
                onCloseDialog={onClose}
              />
            ) : (
              boardBlock
            )}

            <TextInput
              label={t("Coach.Notebook.Dialog.PositionLabel")}
              placeholder={t("Coach.Notebook.Dialog.PositionPlaceholder")}
              value={positionFen}
              onChange={(event) => {
                setPositionFen(event.currentTarget.value);
                if (fieldErrors.positionFen || fieldErrors.line) {
                  setFieldErrors((prev) => ({
                    ...prev,
                    positionFen: undefined,
                    line: undefined,
                    invalidMove: undefined,
                  }));
                }
              }}
              error={formatNotebookFieldError(t, fieldErrors.positionFen)}
              disabled={submitting}
              data-testid="notebook-dialog-position"
            />

            <TextInput
              label={t("Coach.Notebook.Dialog.LineLabel")}
              description={t("Coach.Notebook.Dialog.LineHint")}
              placeholder={t("Coach.Notebook.Dialog.LinePlaceholder")}
              value={lineText}
              onChange={(event) => {
                setLineText(event.currentTarget.value);
                if (fieldErrors.line) {
                  setFieldErrors((prev) => ({
                    ...prev,
                    line: undefined,
                    invalidMove: undefined,
                  }));
                }
              }}
              rightSection={
                lineText.trim().length > 0 ? (
                  <IconAction
                    variant="subtle"
                    color="gray"
                    size="sm"
                    label={t("Coach.Notebook.Dialog.ClearLine")}
                    onClick={() => {
                      setLineText("");
                      if (fieldErrors.line) {
                        setFieldErrors((prev) => ({
                          ...prev,
                          line: undefined,
                          invalidMove: undefined,
                        }));
                      }
                    }}
                    disabled={submitting}
                    data-testid="notebook-dialog-clear-line"
                  >
                    <X size="0.875rem" strokeWidth={2} aria-hidden />
                  </IconAction>
                ) : undefined
              }
              error={formatNotebookFieldError(t, fieldErrors.line, fieldErrors.invalidMove)}
              disabled={submitting}
              data-testid="notebook-dialog-line"
            />
          </Stack>
        )}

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

        {/* The app's own suggestion list: existing groups are offered, a new name is typed. */}
        <Autocomplete
          label={t("Coach.Notebook.Dialog.GroupLabel")}
          placeholder={t("Coach.Notebook.Dialog.GroupPlaceholder")}
          data={groups}
          value={group}
          onChange={(value) => {
            setGroup(value);
            if (fieldErrors.group) {
              setFieldErrors((prev) => ({ ...prev, group: undefined }));
            }
          }}
          error={formatNotebookFieldError(t, fieldErrors.group)}
          disabled={submitting}
          comboboxProps={{ withinPortal: true }}
          data-testid="notebook-dialog-group"
        />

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
