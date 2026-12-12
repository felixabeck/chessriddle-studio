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
import type { Color } from "chessops";
import { AlertCircle, X } from "lucide-react";
import { useAtomValue } from "jotai";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BoardOrientation, NotebookEntry, NotebookEntryKind, NotebookError } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { cacheStoredScoresheetPhotos } from "@/state/scoresheetPhotos";
import { turnFromFen } from "@/utils/chessops";
import {
  formatLessonLine,
  hasNotebookDraftErrors,
  NOTEBOOK_MAX_GROUP_CHARS,
  NOTEBOOK_MAX_LINE_MOVE_CHARS,
  NOTEBOOK_MAX_LINE_MOVES,
  NOTEBOOK_MAX_POSITION_FEN_CHARS,
  NOTEBOOK_MAX_SOURCE_CHARS,
  NOTEBOOK_MAX_TITLE_CHARS,
  NOTEBOOK_MAX_WHEN_TO_USE_CHARS,
  type NotebookDraftErrors,
  type NotebookFieldError,
  prepareNotebookDraft,
  validateLessonPosition,
} from "@/utils/coach/notebook";
import { boardPresetFen } from "@/components/boards/freeBoardEdits";
import { LessonBoardPreview } from "./LessonBoardPreview";
import { LessonPicture, type LessonPictureView } from "./LessonPicture";
import { LessonPositionSetup } from "./LessonPositionSetup";
import { NotebookKindDescription, notebookKindDescriptionId } from "./NotebookKindDescription";
import { editBaseOf, isEditConflict } from "./editBase";
import { useStoredPicture } from "./useStoredPicture";

const CHOOSABLE_KINDS = ["principle", "lesson", "note"] as const;

export type NotebookDialogCreateOrigin = {
  sourceId: string | null;
  contentId: string | null;
  rowNumberHint: number | null;
  originLabel: string | null;
  originWhite: string | null;
};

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
    case "whenToUseRequired":
      return t("Coach.Notebook.Validation.WhenToUseRequired");
    case "whenToUseTooLong":
      return t("Coach.Notebook.Validation.WhenToUseTooLong", {
        max: NOTEBOOK_MAX_WHEN_TO_USE_CHARS,
      });
    case "whenToUseControlChars":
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
    case "gameNotRestored":
      return t("Coach.Notebook.Error.GameNotRestored");
    case "conflict":
      return t("Coach.Notebook.Error.Conflict");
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
  getCreateOrigin,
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
  getCreateOrigin?: () => Promise<NotebookDialogCreateOrigin | null>;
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
  const [whenToUse, setWhenToUse] = useState("");
  const [inFocus, setInFocus] = useState(false);
  const [positionFen, setPositionFen] = useState("");
  const [orientation, setOrientation] = useState<BoardOrientation>("white");
  const [lineText, setLineText] = useState("");
  const [fieldErrors, setFieldErrors] = useState<NotebookDraftErrors>({});
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  // The `updatedAt` of the entry the form was filled from, and whether the next save replaces a
  // change made since then (see `editBaseOf`).
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<number | null>(null);
  const [replaceChange, setReplaceChange] = useState(false);
  const [pictureSaveFailed, setPictureSaveFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // The lesson's picture: `pictureId` is the reference that is saved and changes only on Remove or
  // when a new picture is stored on Save; `newPicture` is one pasted or chosen and not stored yet.
  const [pictureId, setPictureId] = useState<string | null>(null);
  const [newPicture, setNewPicture] = useState<string | null>(null);
  // The side to move the player chose while the field holds no FEN (see `SideToMoveControl`).
  const [chosenSide, setChosenSide] = useState<Color>("white");
  const [setUpOpen, setSetUpOpen] = useState(false);

  useEffect(() => {
    if (!opened) return;
    if (mode === "edit" && entry) {
      setKind(entry.kind);
      setTitle(entry.title);
      setBody(entry.body);
      setGroup(entry.group ?? "");
      setSource(entry.source ?? "");
      setWhenToUse(entry.whenToUse ?? "");
      setInFocus(entry.inFocus);
      setPositionFen(entry.positionFen ?? "");
      setOrientation(entry.orientation ?? "white");
      setPictureId(entry.pictureId);
      setChosenSide(turnFromFen(entry.positionFen ?? "") ?? "white");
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
      setWhenToUse("");
      setInFocus(false);
      setPositionFen(initialDraft?.positionFen ?? "");
      setOrientation(initialDraft?.orientation ?? "white");
      setLineText(initialDraft?.lineText ?? "");
      setPictureId(null);
      setChosenSide(turnFromFen(initialDraft?.positionFen ?? "") ?? "white");
    }
    setNewPicture(null);
    setSetUpOpen(false);
    setFieldErrors({});
    setSubmitError(null);
    setLoadedUpdatedAt(mode === "edit" && entry ? entry.updatedAt : null);
    setReplaceChange(false);
    setPictureSaveFailed(false);
    setSubmitting(false);
  }, [opened, mode, entry, initialKind, initialDraft]);

  const effectiveKind = mode === "edit" && entry ? entry.kind : kind;
  const canToggleFocus = effectiveKind === "principle" && !(mode === "edit" && entry?.archived);
  const isLesson = effectiveKind === "lesson";
  const isProcedure = effectiveKind === "procedure";

  const positionPreview = useMemo(
    () => (isLesson ? validateLessonPosition(positionFen) : null),
    [isLesson, positionFen],
  );

  const storedPicture = useStoredPicture(
    isLesson && newPicture === null ? pictureId : null,
    opened,
  );
  const pictureView: LessonPictureView =
    newPicture !== null
      ? { status: "new", dataUrl: newPicture }
      : pictureId === null
        ? { status: "none" }
        : storedPicture.state.status === "idle"
          ? { status: "loading" }
          : storedPicture.state;
  const pictureDataUrl =
    pictureView.status === "new" || pictureView.status === "ok" ? pictureView.dataUrl : null;
  const sideToMove: Color = turnFromFen(positionFen) ?? chosenSide;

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

  const removePicture = useCallback(() => {
    setPictureId(null);
    setNewPicture(null);
  }, []);

  const handleSubmit = async () => {
    const prepared = prepareNotebookDraft({
      kind: effectiveKind,
      title,
      body,
      group,
      source,
      whenToUse: isProcedure ? whenToUse : undefined,
      positionFen: isLesson ? positionFen : undefined,
      lineText: isLesson ? lineText : undefined,
    });
    setFieldErrors(prepared.errors);
    setSubmitError(null);
    setPictureSaveFailed(false);
    if (hasNotebookDraftErrors(prepared.errors)) {
      return;
    }

    const normalizedPositionFen = isLesson ? prepared.positionFen : null;
    const normalizedOrientation: BoardOrientation | null =
      normalizedPositionFen !== null ? orientation : null;
    const normalizedLineSan = normalizedPositionFen !== null ? prepared.lineSan : [];

    setSubmitting(true);
    // A new picture is stored first; its id is kept even if the notebook write fails, so Save
    // again does not store it twice. Every store failure saves nothing and says so.
    let savedPictureId = isLesson ? pictureId : null;
    if (isLesson && newPicture !== null) {
      try {
        const [storedId] = await tauri.scoresheetStorePhotos([newPicture]);
        if (!storedId) throw new Error("the photo store answered no id");
        cacheStoredScoresheetPhotos([storedId], [newPicture]);
        setPictureId(storedId);
        setNewPicture(null);
        savedPictureId = storedId;
      } catch {
        setPictureSaveFailed(true);
        setSubmitting(false);
        return;
      }
    }
    try {
      const createdOrigin = mode === "create" && getCreateOrigin ? await getCreateOrigin() : null;
      const payload = {
        title: title.trim(),
        body,
        group: group.trim() || null,
        source: source.trim() || null,
        inFocus: canToggleFocus ? inFocus : false,
        positionFen: normalizedPositionFen,
        orientation: normalizedOrientation,
        lineSan: normalizedLineSan,
        whenToUse: isProcedure ? whenToUse.trim() : null,
        sourceId: createdOrigin?.sourceId ?? entry?.sourceId ?? null,
        contentId: createdOrigin?.contentId ?? entry?.contentId ?? null,
        rowNumberHint: createdOrigin?.rowNumberHint ?? entry?.rowNumberHint ?? null,
        originLabel: createdOrigin?.originLabel ?? entry?.originLabel ?? null,
        originWhite: createdOrigin?.originWhite ?? entry?.originWhite ?? null,
      };
      const saved =
        mode === "edit" && entry
          ? await tauri.notebookUpdateEntry(
              { id: entry.id, ...payload, pictureId: savedPictureId },
              editBaseOf(loadedUpdatedAt, replaceChange),
            )
          : await tauri.notebookCreateEntry({
              kind: effectiveKind,
              ...payload,
              pictureId: savedPictureId,
            });
      onSaved(saved);
    } catch (error) {
      const code = notebookErrorCode(error);
      if (isEditConflict(code)) setReplaceChange(true);
      if (code !== "cancelled") {
        setSubmitError(code);
      }
    } finally {
      setSubmitting(false);
    }
  };

  // The small board while the position is valid, and the controls that apply to every lesson.
  const boardBlock = (
    <LessonBoardPreview
      fen={positionFen}
      validation={positionPreview}
      orientation={orientation}
      onFenChange={(fen) => writePositionField(fen)}
      flip={
        positionPreview?.status === "ok"
          ? {
              onFlip: () => setOrientation((prev) => (prev === "white" ? "black" : "white")),
              disabled: submitting,
            }
          : null
      }
      sideToMoveDisabled={submitting}
      sideChoice={{
        side: chosenSide,
        onChange: setChosenSide,
        withoutFen: pictureView.status !== "none",
      }}
      setUp={{ onOpen: () => setSetUpOpen(true), disabled: submitting }}
      testIdPrefix="notebook-dialog"
    />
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
        {pictureSaveFailed && (
          <Alert
            color="danger"
            variant="light"
            icon={<AlertCircle size="1rem" />}
            data-testid="notebook-dialog-picture-save-error"
          >
            <Text size="sm">{t("Coach.Notebook.Picture.SaveFailed")}</Text>
          </Alert>
        )}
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
            aria-describedby={
              kind === "procedure"
                ? undefined
                : notebookKindDescriptionId(kindDescriptionIdPrefix, kind)
            }
          />
        )}

        {mode === "create" && kind !== "procedure" && (
          <NotebookKindDescription
            kinds={lockKind ? [kind] : CHOOSABLE_KINDS}
            active={kind}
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

        {isProcedure && (
          <TextInput
            label={t("Coach.Notebook.Dialog.WhenToUseLabel")}
            description={t("Coach.Notebook.Dialog.WhenToUseHint")}
            placeholder={t("Coach.Notebook.Dialog.WhenToUsePlaceholder")}
            value={whenToUse}
            onChange={(event) => {
              setWhenToUse(event.currentTarget.value);
              if (fieldErrors.whenToUse) {
                setFieldErrors((prev) => ({ ...prev, whenToUse: undefined }));
              }
            }}
            error={formatNotebookFieldError(t, fieldErrors.whenToUse)}
            disabled={submitting}
            required
            data-testid="notebook-dialog-when-to-use"
          />
        )}

        {isLesson && (
          <Stack gap="xs">
            {opened ? (
              <LessonPicture
                board={boardBlock}
                picture={pictureView}
                coachEnabled={coachEnabled}
                hasPosition={positionPreview?.status === "ok"}
                positionFen={positionFen}
                orientation={orientation}
                sideToMove={sideToMove}
                saving={submitting}
                pasteBlocked={setUpOpen}
                onPictureTaken={setNewPicture}
                onRemovePicture={removePicture}
                onRetryPicture={storedPicture.retry}
                onRead={writePositionField}
                onRestore={writePositionField}
                onCloseDialog={onClose}
              />
            ) : (
              boardBlock
            )}
            <LessonPositionSetup
              opened={setUpOpen}
              initialFen={
                positionPreview?.status === "ok"
                  ? positionPreview.fen
                  : boardPresetFen("start", sideToMove)
              }
              initialOrientation={orientation}
              picture={pictureDataUrl}
              onApply={(fen, nextOrientation) => {
                writePositionField(fen, nextOrientation);
                setChosenSide(turnFromFen(fen) ?? chosenSide);
                setSetUpOpen(false);
              }}
              onClose={() => setSetUpOpen(false)}
            />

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
