import { Box, Button, Stack } from "@mantine/core";
import { useForceUpdate } from "@mantine/hooks";
import type { Color, NormalMove } from "chessops";
import { chessgroundDests, chessgroundMove } from "chessops/compat";
import { ArrowUpDown, LayoutGrid, Undo2 } from "lucide-react";
import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { BoardOrientation } from "@/bindings";
import PromotionModal from "@/components/boards/PromotionModal";
import { usePromotionDrop } from "@/components/boards/usePromotionDrop";
import { MiniBoard } from "@/components/common/MiniBoard";
import {
  appendLessonLineMove,
  type LessonLineProgressError,
  type LessonPositionValidation,
  NOTEBOOK_MAX_LINE_MOVES,
  legalLessonLinePrefix,
  takeBackLessonLine,
} from "@/utils/coach/notebook";
import { positionFromFen } from "@/utils/chessops";
import classes from "./CoachPage.module.css";
import { SideToMoveControl } from "./SideToMoveControl";

/**
 * Edge length of the lesson dialog's board, in pixels at the default text size: big enough to
 * play the Line on it, and small enough that the board and the lesson's picture, framed the same
 * size, sit side by side in the dialog.
 */
export const LESSON_DIALOG_BOARD_SIZE = 268;

export type LessonLineRecording = {
  lineText: string;
  onLineTextChange: (text: string) => void;
  onLineValidity: (error?: LessonLineProgressError | { error: "lineRequiresPosition" }) => void;
  disabled: boolean;
};

/**
 * A lesson position's small board while the position is accepted, with "Side to move" and "Flip
 * board": the lesson dialog's (step 2a, P1) and a read position's on the import's review (plan
 * 5c, V3). The side-to-move control is disabled only while the text is no FEN at all, unless the
 * holder keeps a chosen side (`sideChoice`). The lesson dialog adds "Set up position" (`setUp`).
 * `recording` is the dialog-only opt-in: legal moves append to the Line; the import preview stays
 * read-only.
 */
export function LessonBoardPreview({
  fen,
  validation,
  orientation,
  onFenChange,
  flip,
  sideToMoveDisabled,
  sideChoice,
  setUp,
  recording,
  boardSize,
  testIdPrefix,
}: {
  /** The position field's text. */
  fen: string;
  validation: LessonPositionValidation | null;
  orientation: BoardOrientation;
  onFenChange: (fen: string) => void;
  /** "Flip board", when it is offered, and whether it is disabled. */
  flip: { onFlip: () => void; disabled: boolean } | null;
  sideToMoveDisabled: boolean;
  /** The holder's own chosen side, kept while the text is no FEN (see `SideToMoveControl`). */
  sideChoice?: { side: Color; onChange: (side: Color) => void; withoutFen: boolean };
  /** "Set up position", when it is offered, and whether it is disabled. */
  setUp?: { onOpen: () => void; disabled: boolean };
  /** Dialog-only: play moves on the board into the Line field. */
  recording?: LessonLineRecording;
  /** The board's edge (see `MiniBoard`'s `scaledSize`); the small-board size by default. */
  boardSize?: number;
  /** `<prefix>-board-preview`, `<prefix>-side-to-move`, `<prefix>-flip-board`,
   * `<prefix>-set-up` and `<prefix>-take-back` for tests. */
  testIdPrefix: string;
}) {
  const { t } = useTranslation();
  const resetBoard = useForceUpdate();

  const lineText = recording?.lineText ?? "";
  const progress = useMemo(() => {
    if (!recording || validation?.status !== "ok") return null;
    return legalLessonLinePrefix(validation.position, lineText);
  }, [lineText, recording, validation]);

  const currentFen =
    progress && progress.steps.length > 0
      ? progress.steps.at(-1)!.fenAfter
      : validation?.status === "ok"
        ? validation.fen
        : null;
  const currentPosition = useMemo(() => {
    if (validation?.status !== "ok") return null;
    if (!currentFen || currentFen === validation.fen) return validation.position;
    return positionFromFen(currentFen)[0] ?? validation.position;
  }, [currentFen, validation]);

  const onLineValidity = recording?.onLineValidity;
  useEffect(() => {
    if (!onLineValidity) return;
    if (validation?.status === "empty" && lineText.trim().length > 0) {
      onLineValidity({ error: "lineRequiresPosition" });
      return;
    }
    if (validation?.status !== "ok") {
      onLineValidity(undefined);
      return;
    }
    onLineValidity(progress?.error);
  }, [lineText, onLineValidity, progress?.error, validation]);

  const canRecord =
    Boolean(recording) &&
    !recording?.disabled &&
    validation?.status === "ok" &&
    currentPosition !== null &&
    (progress?.moves.length ?? 0) < NOTEBOOK_MAX_LINE_MOVES;

  function playRecordedMove(move: NormalMove) {
    if (!recording || validation?.status !== "ok") {
      resetBoard();
      return;
    }
    const next = appendLessonLineMove(
      validation.fen,
      validation.position,
      recording.lineText,
      move,
    );
    drop.clearPending();
    if (next === null) {
      resetBoard();
      return;
    }
    recording.onLineTextChange(next);
  }

  const drop = usePromotionDrop({
    position: currentPosition,
    positionFen: currentFen ?? undefined,
    canPlay: canRecord,
    play: playRecordedMove,
    reset: resetBoard,
  });

  const lastMove =
    progress && progress.steps.length > 0
      ? chessgroundMove(progress.steps.at(-1)!.move)
      : undefined;

  return (
    <div className={classes.notebookDialogPreviewRow}>
      {validation?.status === "ok" && currentPosition && (
        <div
          className={classes.notebookDialogPreviewBoard}
          data-testid={`${testIdPrefix}-board-preview`}
        >
          <Box pos="relative">
            {recording && (
              <PromotionModal
                pendingMove={drop.pendingMove}
                cancelMove={drop.cancelMove}
                confirmMove={drop.confirmMove}
                turn={currentPosition.turn}
                orientation={orientation}
              />
            )}
            <MiniBoard
              fen={currentFen ?? validation.fen}
              scaledSize={boardSize}
              orientation={orientation}
              turnColor={currentPosition.turn}
              check={currentPosition.isCheck()}
              lastMove={lastMove}
              movable={
                recording
                  ? {
                      dests: canRecord ? chessgroundDests(currentPosition) : new Map(),
                      color: canRecord ? currentPosition.turn : undefined,
                      onAfter: drop.after,
                    }
                  : undefined
              }
            />
          </Box>
        </div>
      )}
      <Stack gap="xs" align="flex-start" className={classes.notebookDialogPreviewControls}>
        <SideToMoveControl
          fen={fen}
          onChange={onFenChange}
          disabled={sideToMoveDisabled}
          chosenSide={sideChoice?.side}
          onChosenSideChange={sideChoice?.onChange}
          choiceWithoutFen={sideChoice?.withoutFen}
          testId={`${testIdPrefix}-side-to-move`}
        />
        {setUp && (
          <Button
            size="xs"
            variant="default"
            leftSection={<LayoutGrid size="0.875rem" strokeWidth={2} aria-hidden />}
            onClick={setUp.onOpen}
            disabled={setUp.disabled}
            data-testid={`${testIdPrefix}-set-up`}
          >
            {t("Coach.Notebook.Dialog.SetUpPosition")}
          </Button>
        )}
        {flip && (
          <Button
            size="xs"
            variant="default"
            leftSection={<ArrowUpDown size="0.875rem" strokeWidth={2} aria-hidden />}
            onClick={flip.onFlip}
            disabled={flip.disabled}
            data-testid={`${testIdPrefix}-flip-board`}
          >
            {t("Coach.Notebook.Dialog.FlipBoard")}
          </Button>
        )}
        {recording && (
          <Button
            size="xs"
            variant="default"
            leftSection={<Undo2 size="0.875rem" strokeWidth={2} aria-hidden />}
            onClick={() => {
              if (!recording || validation?.status !== "ok") return;
              recording.onLineTextChange(
                takeBackLessonLine(validation.fen, validation.position, recording.lineText),
              );
            }}
            disabled={recording.disabled || (progress?.moves.length ?? 0) === 0}
            data-testid={`${testIdPrefix}-take-back`}
          >
            {t("Coach.Notebook.Dialog.TakeBack")}
          </Button>
        )}
      </Stack>
    </div>
  );
}
