import { Button, Group, Loader, rem, Stack, Text } from "@mantine/core";
import type { Color } from "chessops";
import cx from "clsx";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { Clipboard, ImagePlus, Undo2, X } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { BoardOrientation, CoachError, ScoresheetPhoto } from "@/bindings";
import { AiModelButton, aiSelectionHint } from "@/components/panels/coach/AiModelSelection";
import { AiNoticeModal } from "@/components/panels/coach/AiNoticeModal";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import { usePictureErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { useTabCommands } from "@/components/tabs/TabCommands";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { pictureNoticeAcceptedAtom } from "@/state/coach";
import {
  assistantAvailableAtom,
  coachConnectionHandlesAtom,
  refreshAssistantAvailabilityAtom,
} from "@/state/coachAvailability";
import { requestSettingsNavigation } from "@/state/settingsNavigation";
import { isPictureShortcut } from "@/utils/textField";
import classes from "./CoachPage.module.css";
import { LESSON_DIALOG_BOARD_SIZE } from "./LessonBoardPreview";
import { PictureThumbnail } from "./PictureThumbnail";
import { usePositionReadUnsettled } from "./positionReads";
import { type SideChoice, usePictureRead } from "./usePictureRead";

/**
 * The lesson's picture as the dialog shows it: none, one pasted or chosen and not stored yet
 * (`new`), or the stored one by its state (see `useStoredPicture`).
 */
export type LessonPictureView =
  | { status: "none" }
  | { status: "new"; dataUrl: string }
  | { status: "loading" }
  | { status: "ok"; dataUrl: string }
  | { status: "missing" }
  | { status: "unreadable" }
  | { status: "failed"; error: CoachError };

/** A position the reading put into the dialog's field, with what the field held before. */
type ReadUndo = {
  readFen: string;
  previousFen: string;
  previousOrientation: BoardOrientation;
};

function shownDataUrl(picture: LessonPictureView): string | null {
  return picture.status === "new" || picture.status === "ok" ? picture.dataUrl : null;
}

/**
 * The lesson dialog's "Position from a picture" (Coach P1, kept with the lesson since
 * 2026-12-04). The dialog owns the picture and saves it with the lesson; this part takes a new one
 * (Paste and Choose, whenever the Coach switch is on, with or without a connection), shows it
 * beside the small board, says what to do next while the lesson has no position, removes it, and,
 * with a connection, reads its position with the side to move the player chose. Mounted only while
 * the dialog is open and the kind is Lesson, so unmounting it ends a running read.
 */
export function LessonPicture({
  board,
  picture,
  coachEnabled,
  hasPosition,
  positionFen,
  orientation,
  sideToMove,
  sideChoice,
  saving,
  pasteBlocked,
  onPictureTaken,
  onRemovePicture,
  onRetryPicture,
  onRead,
  onRestore,
  onLeaveDialog,
}: {
  /** The dialog's small board and its controls; the picture sits beside it for comparison. */
  board: ReactNode;
  picture: LessonPictureView;
  /** Paste and Choose need the Coach switch (the intake commands do); a stored picture shows. */
  coachEnabled: boolean;
  /** Whether the position field holds a valid position; the guidance line shows until it does. */
  hasPosition: boolean;
  positionFen: string;
  orientation: BoardOrientation;
  /** The side to move the dialog shows, sent with a reading. */
  sideToMove: Color;
  /** The player's last choice of the side; one made during a reading goes onto its answer. */
  sideChoice: SideChoice;
  /** True while the dialog saves: a running read is ended first. */
  saving: boolean;
  /** True while another window of the dialog is in front ("Set up position"): Ctrl/Cmd+V waits. */
  pasteBlocked: boolean;
  onPictureTaken: (dataUrl: string) => void;
  onRemovePicture: () => void;
  /** Reads the stored picture again after it could not be shown. */
  onRetryPicture: () => void;
  /** Puts a read position into the dialog's own position field and orientation. */
  onRead: (fen: string, orientation: BoardOrientation) => void;
  /** Puts back what the field held before the reading. */
  onRestore: (fen: string, orientation: BoardOrientation) => void;
  /** Closes the dialog, after its question about unsaved changes, and then runs `then`. */
  onLeaveDialog: (then: () => void) => void;
}) {
  const { t } = useTranslation();
  const errorMessages = usePictureErrorMessages();
  const hasConnection = useAtomValue(assistantAvailableAtom);
  const handles = useAtomValue(coachConnectionHandlesAtom);
  const refreshAvailability = useSetAtom(refreshAssistantAvailabilityAtom);
  const canRead = coachEnabled && hasConnection;

  useEffect(() => {
    if (coachEnabled) void refreshAvailability();
  }, [coachEnabled, refreshAvailability]);

  const [intakeBusy, setIntakeBusy] = useState(false);
  const [intakeError, setIntakeError] = useState<string | null>(null);
  const [largeOpen, setLargeOpen] = useState(false);
  // The reading's first-use notice: while it is open, Ctrl/Cmd+V pastes nothing.
  const [noticeOpen, setNoticeOpen] = useState(false);
  // Any read of this window holds the buttons until its command returns, also one ended by an
  // earlier close or kind switch, or one of the import's review (see `positionReads`).
  const windowReadUnsettled = usePositionReadUnsettled();

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  // Bumped by Remove picture, so a paste or choose still in flight cannot put a picture back.
  const intakeIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const takePicture = useCallback(
    async (load: () => Promise<ScoresheetPhoto>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      const intakeId = ++intakeIdRef.current;
      const isCurrent = () => mountedRef.current && intakeIdRef.current === intakeId;
      setIntakeBusy(true);
      setIntakeError(null);
      try {
        const next = await load();
        if (!isCurrent()) return;
        setLargeOpen(false);
        onPictureTaken(next.dataUrl);
      } catch (cause) {
        if (!isCurrent()) return;
        const code = coachErrorCode(cause);
        // A dismissed picker says nothing; any other failure keeps the earlier picture.
        if (code !== "cancelled") setIntakeError(errorMessages[code]);
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setIntakeBusy(false);
      }
    },
    [errorMessages, onPictureTaken],
  );

  const pastePicture = useCallback(
    () => takePicture(() => tauri.coachPastePicture()),
    [takePicture],
  );
  const choosePicture = useCallback(
    () => takePicture(() => tauri.coachChoosePicture()),
    [takePicture],
  );

  const removePicture = useCallback(() => {
    intakeIdRef.current += 1;
    setIntakeError(null);
    setLargeOpen(false);
    onRemovePicture();
  }, [onRemovePicture]);

  const held = intakeBusy || windowReadUnsettled;

  // Ctrl/Cmd+V outside a text field pastes a picture; inside a field the text paste stays.
  useEffect(() => {
    if (!coachEnabled || held || saving || pasteBlocked || largeOpen || noticeOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPictureShortcut(event)) return;
      event.preventDefault();
      void pastePicture();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [coachEnabled, held, saving, pasteBlocked, largeOpen, noticeOpen, pastePicture]);

  const dataUrl = shownDataUrl(picture);
  const hasPicture = picture.status !== "none";
  const removeButton = (
    <Button
      size="compact-sm"
      variant="subtle"
      color="gray"
      leftSection={<X size="0.875rem" aria-hidden />}
      onClick={removePicture}
      disabled={saving}
      data-testid="notebook-dialog-picture-remove"
    >
      {t("Coach.Notebook.Picture.Remove")}
    </Button>
  );
  const showReader = canRead && dataUrl !== null;
  // Only once the handle list is known, so the line never flashes during startup.
  const noConnectionKnown =
    coachEnabled && !hasConnection && handles !== null && handles.length === 0;

  return (
    <Stack gap="xs" data-testid="notebook-dialog-picture">
      {coachEnabled && (
        <Group gap="xs" wrap="wrap" align="center">
          <Text size="sm" fw={500}>
            {t("Coach.Notebook.Picture.Title")}
          </Text>
          <Button
            size="compact-sm"
            variant="default"
            leftSection={<Clipboard size="0.875rem" aria-hidden />}
            disabled={held || saving}
            onClick={() => void pastePicture()}
            data-testid="notebook-dialog-picture-paste"
          >
            {t("Coach.Notebook.Picture.Paste")}
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            leftSection={<ImagePlus size="0.875rem" aria-hidden />}
            disabled={held || saving}
            onClick={() => void choosePicture()}
            data-testid="notebook-dialog-picture-choose"
          >
            {t("Coach.Notebook.Picture.Choose")}
          </Button>
        </Group>
      )}
      {intakeError && (
        <Text size="sm" c="danger" role="alert" data-testid="notebook-dialog-picture-intake-error">
          {intakeError}
        </Text>
      )}

      {/* The picture is framed the board's size. Beside it, the board's controls move below both,
          because board, controls and picture do not fit side by side in the dialog. */}
      <div
        className={cx(
          classes.notebookDialogPreviewRow,
          (dataUrl || picture.status === "loading") && classes.notebookPictureRowWithPicture,
        )}
        style={{ "--picture-thumb-edge": rem(LESSON_DIALOG_BOARD_SIZE) } as CSSProperties}
      >
        {board}
        {dataUrl && (
          <PictureThumbnail
            src={dataUrl}
            alt={t("Coach.Notebook.Picture.Alt")}
            showLargerLabel={t("Coach.Notebook.Picture.ShowLarger")}
            open={largeOpen}
            onOpenChange={setLargeOpen}
            thumbnailTestId="notebook-dialog-picture-thumbnail"
            largeTestId="notebook-dialog-picture-large"
          />
        )}
        {picture.status === "loading" && (
          <div
            className={classes.notebookPicturePlaceholder}
            role="status"
            aria-label={t("Coach.Notebook.Picture.Loading")}
            data-testid="notebook-dialog-picture-loading"
          />
        )}
      </div>

      {picture.status === "missing" && (
        <Text size="sm" c="dimmed" data-testid="notebook-dialog-picture-missing">
          {t("Coach.Notebook.Picture.Missing")}
        </Text>
      )}
      {(picture.status === "unreadable" || picture.status === "failed") && (
        <Group gap="xs" wrap="wrap" data-testid="notebook-dialog-picture-load-failed">
          <Text size="sm" c="danger" role="alert">
            {t("Coach.Notebook.Picture.LoadFailed")}
          </Text>
          <Button size="compact-sm" variant="subtle" onClick={onRetryPicture}>
            {t("Coach.Notebook.Picture.TryAgain")}
          </Button>
        </Group>
      )}

      {dataUrl && !hasPosition && (
        <Text size="sm" c="dimmed" data-testid="notebook-dialog-picture-guide">
          {canRead ? t("Coach.Notebook.Picture.GuideRead") : t("Coach.Notebook.Picture.GuideSetUp")}
        </Text>
      )}

      {showReader ? (
        <PictureReader
          picture={dataUrl}
          removeButton={removeButton}
          positionFen={positionFen}
          orientation={orientation}
          sideToMove={sideToMove}
          sideChoice={sideChoice}
          saving={saving}
          intakeBusy={intakeBusy}
          noticeOpen={noticeOpen}
          onNoticeOpenChange={setNoticeOpen}
          onRead={onRead}
          onRestore={onRestore}
        />
      ) : (
        noConnectionKnown && (
          <PictureNeedsConnection disabled={saving} onLeaveDialog={onLeaveDialog} />
        )
      )}

      {/* With a reader, Remove picture sits in the reader's model row. */}
      {hasPicture && !showReader && (
        <Group gap="xs" justify="flex-end">
          {removeButton}
        </Group>
      )}
    </Stack>
  );
}

function PictureNeedsConnection({
  disabled,
  onLeaveDialog,
}: {
  disabled: boolean;
  onLeaveDialog: (then: () => void) => void;
}) {
  const { t } = useTranslation();
  const store = useStore();
  const { showPageTab } = useTabCommands();
  return (
    <Group gap="xs" wrap="wrap" data-testid="notebook-dialog-picture-needs-connection">
      <Text size="sm" c="dimmed">
        {t("Coach.Notebook.Picture.NeedsConnection")}
      </Text>
      <Button
        size="compact-sm"
        variant="subtle"
        disabled={disabled}
        onClick={() => {
          onLeaveDialog(() => {
            requestSettingsNavigation({ kind: "category", category: "coach" }, store);
            void showPageTab("settings");
          });
        }}
      >
        {t("Scoresheet.Intake.OpenAiSettings")}
      </Button>
    </Group>
  );
}

/** Reading the shown picture's position with the chosen connection (mounted with a picture). */
function PictureReader({
  picture,
  removeButton,
  positionFen,
  orientation,
  sideToMove,
  sideChoice,
  saving,
  intakeBusy,
  noticeOpen,
  onNoticeOpenChange: setNoticeOpen,
  onRead,
  onRestore,
}: {
  picture: string;
  /** Remove picture, shown at the end of the model row. */
  removeButton: ReactNode;
  positionFen: string;
  orientation: BoardOrientation;
  sideToMove: Color;
  sideChoice: SideChoice;
  saving: boolean;
  intakeBusy: boolean;
  /** The first-use notice, held by the picture part so its paste shortcut can pause. */
  noticeOpen: boolean;
  onNoticeOpenChange: (open: boolean) => void;
  onRead: (fen: string, orientation: BoardOrientation) => void;
  onRestore: (fen: string, orientation: BoardOrientation) => void;
}) {
  const { t } = useTranslation();
  const [undo, setUndo] = useState<ReadUndo | null>(null);
  const positionRef = useRef({ fen: positionFen, orientation });
  positionRef.current = { fen: positionFen, orientation };
  const handleRead = useCallback(
    (fen: string, readOrientation: BoardOrientation) => {
      const before = positionRef.current;
      setUndo(
        before.fen.trim() !== ""
          ? { readFen: fen, previousFen: before.fen, previousOrientation: before.orientation }
          : null,
      );
      onRead(fen, readOrientation);
    },
    [onRead],
  );
  const {
    modelSelection,
    errorMessages,
    reading,
    stopping,
    readError,
    noBoard,
    windowReadUnsettled,
    requestRead,
    acceptNotice,
    stopRead,
  } = usePictureRead({
    picture,
    sideToMove,
    sideChoice,
    noticeAcceptedAtom: pictureNoticeAcceptedAtom,
    onRead: handleRead,
    noticeOpen,
    onNoticeOpenChange: setNoticeOpen,
  });
  const { chosen } = modelSelection;

  useEffect(() => {
    if (saving) stopRead();
  }, [saving, stopRead]);

  // A new picture drops the Undo line of the one before.
  useEffect(() => {
    setUndo(null);
  }, [picture]);

  // The Undo line lasts until the next change of the field.
  const activeUndo = undo !== null && undo.readFen === positionFen ? undo : null;

  const held = reading || intakeBusy || windowReadUnsettled;
  const selectionHint = aiSelectionHint(modelSelection, errorMessages, t);
  const canRead = Boolean(chosen.connection && chosen.model) && !held && !saving;
  const connectionLabel = chosen.connection?.label ?? "";

  return (
    <Stack gap="xs">
      {activeUndo && (
        <Group gap="xs" wrap="wrap" data-testid="notebook-dialog-picture-undo">
          <Text size="sm" c="dimmed">
            {t("Coach.Notebook.Picture.ReadInto")}
          </Text>
          <Button
            size="compact-sm"
            variant="subtle"
            leftSection={<Undo2 size="0.875rem" aria-hidden />}
            onClick={() => {
              setUndo(null);
              onRestore(activeUndo.previousFen, activeUndo.previousOrientation);
            }}
          >
            {t("Common.Undo")}
          </Button>
        </Group>
      )}
      <Group gap="xs" wrap="wrap" justify="space-between">
        <AiModelButton
          state={modelSelection}
          errors={errorMessages}
          position="top-start"
          disabled={held}
        />
        {removeButton}
      </Group>
      {selectionHint && <AiSelectionHint text={selectionHint} onRetry={modelSelection.reconnect} />}
      {reading ? (
        <Group gap="xs" wrap="wrap" role="status" data-testid="notebook-dialog-picture-reading">
          <Loader size="xs" aria-hidden />
          <Text size="sm">{t("Coach.Notebook.Picture.Reading")}</Text>
          <Button
            size="compact-sm"
            variant="default"
            onClick={stopRead}
            disabled={stopping}
            data-testid="notebook-dialog-picture-stop"
          >
            {t("Common.Stop")}
          </Button>
        </Group>
      ) : (
        <Group gap="xs">
          <Button
            size="xs"
            disabled={!canRead}
            onClick={requestRead}
            data-testid="notebook-dialog-picture-read"
          >
            {t("Coach.Notebook.Picture.Read", { connection: connectionLabel })}
          </Button>
        </Group>
      )}
      {noBoard && (
        <Text size="sm" role="status" data-testid="notebook-dialog-picture-no-board">
          {t("Coach.Notebook.Picture.NoBoard")}
        </Text>
      )}
      {readError && (
        <Group gap="xs" wrap="wrap" data-testid="notebook-dialog-picture-read-error">
          <Text size="sm" c="danger" role="alert">
            {readError}
          </Text>
          <Button size="compact-sm" variant="subtle" disabled={!canRead} onClick={requestRead}>
            {t("Coach.Notebook.Picture.TryAgain")}
          </Button>
        </Group>
      )}

      {noticeOpen && chosen.connection && (
        <AiNoticeModal
          title={t("Coach.Notebook.Picture.Notice.Title")}
          body={t("Coach.Notebook.Picture.Notice.Body", { provider: chosen.connection.label })}
          acceptLabel={t("Coach.Notebook.Picture.Notice.Accept")}
          onCancel={() => setNoticeOpen(false)}
          onAccept={acceptNotice}
        />
      )}
    </Stack>
  );
}
