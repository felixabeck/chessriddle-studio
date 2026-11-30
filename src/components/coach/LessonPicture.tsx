import { Button, Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { Clipboard, ImagePlus, Undo2, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BoardOrientation, ScoresheetPhoto } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import {
  AiModelButton,
  aiSelectionHint,
  useAiModelSelection,
} from "@/components/panels/coach/AiModelSelection";
import { AiNoticeModal } from "@/components/panels/coach/AiNoticeModal";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import { usePictureErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { useTabCommands } from "@/components/tabs/TabCommands";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { pictureNoticeAcceptedAtom, withNoticeAccepted } from "@/state/coach";
import {
  assistantAvailableAtom,
  coachConnectionHandlesAtom,
  refreshAssistantAvailabilityAtom,
} from "@/state/coachAvailability";
import { requestSettingsNavigation } from "@/state/settingsNavigation";
import { isPictureShortcut } from "@/utils/textField";
import classes from "./CoachPage.module.css";

/**
 * The newest read's command until it settles, kept past the picture part's unmount (a close or a
 * kind switch ends the read but not at once): until then the window's native slot is still taken,
 * so a picture part mounted meanwhile holds its buttons instead of meeting `busy`.
 */
let unsettledRead: Promise<void> | null = null;

/** A position the reading put into the dialog's field, with what the field held before. */
type ReadUndo = {
  readFen: string;
  previousFen: string;
  previousOrientation: BoardOrientation;
};

/**
 * The lesson dialog's "Position from a picture" (Coach P1). Mounted only while the dialog is open,
 * the kind is Lesson and the Coach is on, so unmounting it ends a running read and drops the
 * picture, the result and the Undo position from memory. Nothing of it is stored.
 */
export function LessonPicture({
  board,
  positionFen,
  orientation,
  saving,
  onRead,
  onRestore,
  onCloseDialog,
}: {
  /** The dialog's small board and its controls; the picture sits beside it for comparison. */
  board: ReactNode;
  positionFen: string;
  orientation: BoardOrientation;
  /** True while the dialog saves: a running read is ended first. */
  saving: boolean;
  /** Puts a read position into the dialog's own position field and orientation. */
  onRead: (fen: string, orientation: BoardOrientation) => void;
  /** Puts back what the field held before the reading. */
  onRestore: (fen: string, orientation: BoardOrientation) => void;
  onCloseDialog: () => void;
}) {
  const hasConnection = useAtomValue(assistantAvailableAtom);
  const handles = useAtomValue(coachConnectionHandlesAtom);
  const refreshAvailability = useSetAtom(refreshAssistantAvailabilityAtom);

  useEffect(() => {
    void refreshAvailability();
  }, [refreshAvailability]);

  if (hasConnection) {
    return (
      <PictureReader
        board={board}
        positionFen={positionFen}
        orientation={orientation}
        saving={saving}
        onRead={onRead}
        onRestore={onRestore}
      />
    );
  }
  return (
    <Stack gap="xs">
      {board}
      {/* Only once the handle list is known, so the line never flashes during startup. */}
      {handles !== null && handles.length === 0 && (
        <PictureNeedsConnection onCloseDialog={onCloseDialog} />
      )}
    </Stack>
  );
}

function PictureNeedsConnection({ onCloseDialog }: { onCloseDialog: () => void }) {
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
        onClick={() => {
          onCloseDialog();
          requestSettingsNavigation({ kind: "category", category: "coach" }, store);
          void showPageTab("settings");
        }}
      >
        {t("Scoresheet.Intake.OpenAiSettings")}
      </Button>
    </Group>
  );
}

function PictureReader({
  board,
  positionFen,
  orientation,
  saving,
  onRead,
  onRestore,
}: {
  board: ReactNode;
  positionFen: string;
  orientation: BoardOrientation;
  saving: boolean;
  onRead: (fen: string, orientation: BoardOrientation) => void;
  onRestore: (fen: string, orientation: BoardOrientation) => void;
}) {
  const { t } = useTranslation();
  const errorMessages = usePictureErrorMessages();
  const modelSelection = useAiModelSelection();
  const { chosen } = modelSelection;
  const [noticeAccepted, setNoticeAccepted] = useAtom(pictureNoticeAcceptedAtom);

  const [picture, setPicture] = useState<string | null>(null);
  const [intakeBusy, setIntakeBusy] = useState(false);
  const [intakeError, setIntakeError] = useState<string | null>(null);
  // True from the start of a read until its command has settled, also after Stop.
  const [reading, setReading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [noBoard, setNoBoard] = useState(false);
  const [undo, setUndo] = useState<ReadUndo | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [largeOpen, setLargeOpen] = useState(false);
  const [earlierReadSettling, setEarlierReadSettling] = useState(unsettledRead !== null);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const readIdRef = useRef(0);
  // Bumped by Remove picture, so a paste or choose still in flight cannot put a picture back.
  const intakeIdRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const positionRef = useRef({ fen: positionFen, orientation });
  positionRef.current = { fen: positionFen, orientation };

  /** Ends the running read: its late answer or rejection changes nothing. */
  const stopRead = useCallback(() => {
    readIdRef.current += 1;
    const controller = controllerRef.current;
    if (controller) {
      controllerRef.current = null;
      controller.abort();
      setStopping(true);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopRead();
    };
  }, [stopRead]);

  useEffect(() => {
    if (saving) stopRead();
  }, [saving, stopRead]);

  // A read ended by an earlier close or kind switch may still hold the window's slot.
  useEffect(() => {
    const earlier = unsettledRead;
    if (!earlier) return;
    let active = true;
    void earlier.then(() => {
      if (active) setEarlierReadSettling(false);
    });
    return () => {
      active = false;
    };
  }, []);

  // The Undo line lasts until the next change of the field.
  const activeUndo = undo !== null && undo.readFen === positionFen ? undo : null;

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
        setPicture(next.dataUrl);
        setReadError(null);
        setNoBoard(false);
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
    [errorMessages],
  );

  const pastePicture = useCallback(
    () => takePicture(() => tauri.coachPastePicture()),
    [takePicture],
  );
  const choosePicture = useCallback(
    () => takePicture(() => tauri.coachChoosePicture()),
    [takePicture],
  );

  const runRead = useCallback(async () => {
    const connection = chosen.connection;
    const model = chosen.model;
    if (!picture || !connection || !model || busyRef.current) return;
    const readId = ++readIdRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    busyRef.current = true;
    setReading(true);
    setStopping(false);
    setReadError(null);
    setNoBoard(false);
    const isCurrent = () => mountedRef.current && readIdRef.current === readId;
    const call = tauri.coachReadPosition(
      {
        connection: connection.handle,
        model: model.id,
        effort: chosen.effort ?? undefined,
        picture,
      },
      { signal: controller.signal },
    );
    const settled: Promise<void> = call.then(
      () => undefined,
      () => undefined,
    );
    unsettledRead = settled;
    void settled.then(() => {
      if (unsettledRead === settled) unsettledRead = null;
    });
    try {
      const result = await call;
      if (!isCurrent()) return;
      if (result.status === "noBoard") {
        setNoBoard(true);
        return;
      }
      const before = positionRef.current;
      setUndo(
        before.fen.trim() !== ""
          ? {
              readFen: result.fen,
              previousFen: before.fen,
              previousOrientation: before.orientation,
            }
          : null,
      );
      onRead(result.fen, result.orientation);
    } catch (cause) {
      if (!isCurrent()) return;
      const code = coachErrorCode(cause);
      if (code !== "cancelled") setReadError(errorMessages[code]);
    } finally {
      // The read counts as running until its command has settled, also after Stop.
      if (controllerRef.current === controller) controllerRef.current = null;
      busyRef.current = false;
      if (mountedRef.current) {
        setReading(false);
        setStopping(false);
      }
    }
  }, [chosen.connection, chosen.effort, chosen.model, errorMessages, onRead, picture]);

  const requestRead = useCallback(() => {
    const connection = chosen.connection;
    if (!picture || !connection || !chosen.model || busyRef.current) return;
    if (!noticeAccepted.includes(connection.handle)) {
      setNoticeOpen(true);
      return;
    }
    void runRead();
  }, [chosen.connection, chosen.model, noticeAccepted, picture, runRead]);

  const removePicture = useCallback(() => {
    intakeIdRef.current += 1;
    stopRead();
    setPicture(null);
    setReadError(null);
    setNoBoard(false);
    setIntakeError(null);
    setUndo(null);
    setLargeOpen(false);
  }, [stopRead]);

  const held = reading || intakeBusy || earlierReadSettling;

  // Ctrl/Cmd+V outside a text field pastes a picture; inside a field the text paste stays.
  useEffect(() => {
    if (held || noticeOpen || largeOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPictureShortcut(event)) return;
      event.preventDefault();
      void pastePicture();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [held, largeOpen, noticeOpen, pastePicture]);

  const selectionHint = aiSelectionHint(modelSelection, errorMessages, t);
  const canRead = Boolean(picture && chosen.connection && chosen.model) && !held && !saving;
  const connectionLabel = chosen.connection?.label ?? "";

  return (
    <Stack gap="xs" data-testid="notebook-dialog-picture">
      <Group gap="xs" wrap="wrap" align="center">
        <Text size="sm" fw={500}>
          {t("Coach.Notebook.Picture.Title")}
        </Text>
        <Button
          size="compact-sm"
          variant="default"
          leftSection={<Clipboard size="0.875rem" aria-hidden />}
          disabled={held}
          onClick={() => void pastePicture()}
          data-testid="notebook-dialog-picture-paste"
        >
          {t("Coach.Notebook.Picture.Paste")}
        </Button>
        <Button
          size="compact-sm"
          variant="default"
          leftSection={<ImagePlus size="0.875rem" aria-hidden />}
          disabled={held}
          onClick={() => void choosePicture()}
          data-testid="notebook-dialog-picture-choose"
        >
          {t("Coach.Notebook.Picture.Choose")}
        </Button>
      </Group>
      {intakeError && (
        <Text size="sm" c="danger" role="alert" data-testid="notebook-dialog-picture-intake-error">
          {intakeError}
        </Text>
      )}

      <div className={classes.notebookDialogPreviewRow}>
        {board}
        {picture && (
          <UnstyledButton
            className={classes.notebookDialogPictureThumb}
            onClick={() => setLargeOpen(true)}
            aria-label={t("Coach.Notebook.Picture.ShowLarger")}
            data-testid="notebook-dialog-picture-thumbnail"
          >
            <img src={picture} alt={t("Coach.Notebook.Picture.Alt")} />
          </UnstyledButton>
        )}
      </div>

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

      {picture && (
        <Stack gap="xs">
          <Group gap="xs" wrap="wrap" justify="space-between">
            <AiModelButton
              state={modelSelection}
              errors={errorMessages}
              position="top-start"
              disabled={held}
            />
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              leftSection={<X size="0.875rem" aria-hidden />}
              onClick={removePicture}
              data-testid="notebook-dialog-picture-remove"
            >
              {t("Coach.Notebook.Picture.Remove")}
            </Button>
          </Group>
          {selectionHint && (
            <AiSelectionHint text={selectionHint} onRetry={modelSelection.retryModels} />
          )}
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
        </Stack>
      )}

      {noticeOpen && chosen.connection && (
        <AiNoticeModal
          title={t("Coach.Notebook.Picture.Notice.Title")}
          body={t("Coach.Notebook.Picture.Notice.Body", { provider: chosen.connection.label })}
          acceptLabel={t("Coach.Notebook.Picture.Notice.Accept")}
          onCancel={() => setNoticeOpen(false)}
          onAccept={() => {
            const handle = chosen.connection?.handle;
            setNoticeOpen(false);
            if (!handle) return;
            // A functional update, so an acceptance never drops another one.
            setNoticeAccepted((accepted) => withNoticeAccepted(accepted, handle));
            void runRead();
          }}
        />
      )}

      {largeOpen && picture && (
        <AppModal
          opened
          onClose={() => setLargeOpen(false)}
          title={t("Coach.Notebook.Picture.Alt")}
          size="xl"
          centered
        >
          <img
            src={picture}
            alt={t("Coach.Notebook.Picture.Alt")}
            className={classes.notebookDialogPictureLarge}
            data-testid="notebook-dialog-picture-large"
          />
        </AppModal>
      )}
    </Stack>
  );
}
