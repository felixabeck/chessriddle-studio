import { useForceUpdate } from "@mantine/hooks";
import { type Move, makeUci } from "chessops";
import { useAtom, useAtomValue } from "jotai";
import { useContext, useEffect, useRef } from "react";
import { useStore } from "zustand";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { validateMoveSequence } from "@/state/store/tree";
import { useNodeDrawables } from "@/chessground/useNodeDrawables";
import type { PathRef } from "@/bindings";
import { jumpToNextPuzzleAtom } from "@/state/atoms";
import { replyDelay, replyPaceAtom } from "@/state/replyPace";
import { lastMoveSquares, positionFromFen } from "@/utils/chessops";
import { capabilityKey } from "@/utils/pathCapabilities";
import {
  captureTreePositionOwner,
  getPuzzleProgress,
  pendingReply,
  puzzleMoveMatches,
  type Completion,
  type Puzzle,
} from "@/utils/puzzles";
import { getNodeAtPath } from "@/utils/treeReducer";
import { chooserArrows, continuationBrushes } from "@/components/boards/continuationArrows";
import { useVariationChooser } from "@/components/common/TreeStateContext";
import type { PuzzleEnd } from "@/state/offlinePuzzleRecords";
import PuzzleBoardSurface from "./PuzzleBoardSurface";
import { TreeStateContext } from "../common/TreeStateContext";

function PuzzleBoard({
  puzzles,
  currentPuzzle,
  changeCompletion,
  generatePuzzle,
  db,
  blocked = false,
  playingSolution = false,
}: {
  puzzles: Puzzle[];
  currentPuzzle: number;
  changeCompletion: (
    completion: Completion,
    isCurrent?: () => boolean,
    refreshOwner?: () => void,
    end?: PuzzleEnd,
  ) => Promise<boolean | void>;
  generatePuzzle: (db: PathRef, isCurrent?: () => boolean) => Promise<void>;
  db: PathRef | null;
  blocked?: boolean;
  /** View Solution plays the reply itself. */
  playingSolution?: boolean;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const root = useStore(store, (s) => s.root);
  const position = useStore(store, (s) => s.position);
  const { choice } = useVariationChooser();
  const nodeDrawables = useNodeDrawables(store);
  const makeMove = useStore(store, (s) => s.makeMove);
  const makeMoves = useStore(store, (s) => s.makeMoves);
  const reset = useForceUpdate();
  const [jumpToNextPuzzleImmediately] = useAtom(jumpToNextPuzzleAtom);
  const pause = replyDelay(useAtomValue(replyPaceAtom));

  const currentNode = getNodeAtPath(root, position);

  let puzzle: Puzzle | null = null;
  if (puzzles.length > 0) {
    puzzle = puzzles[currentPuzzle];
  }
  const databaseKey = db ? capabilityKey(db) : null;
  const latest = useRef({ puzzle, currentPuzzle, databaseKey });
  latest.current = { puzzle, currentPuzzle, databaseKey };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  function captureOwner(expectedRoot = root, expectedPosition = position): () => boolean {
    const ownsSession = store.getState().capturePuzzleSessionOwner();
    const attemptId = store.getState().puzzleSession?.selectedAttemptId;
    const ownsPosition = captureTreePositionOwner(store, {
      root: expectedRoot,
      position: expectedPosition,
    });
    return () => {
      return (
        mounted.current &&
        ownsSession() &&
        (attemptId !== undefined ||
          (latest.current.puzzle === puzzle && latest.current.currentPuzzle === currentPuzzle)) &&
        latest.current.databaseKey === databaseKey &&
        ownsPosition()
      );
    };
  }

  const [pos] = positionFromFen(currentNode.fen);
  const [puzzlePos] = puzzle ? positionFromFen(puzzle.fen) : [null];
  const progress = getPuzzleProgress(puzzle, root, position);
  const currentMove = progress.step ?? 0;
  const orientation = puzzlePos ? (puzzlePos.turn === "white" ? "black" : "white") : "white";
  // The opponent's reply waits out the reply speed after the trainee's move; while it is due the
  // board takes no move. Stepping away cancels it and coming back to that position schedules it again.
  const dueReply = blocked || playingSolution ? null : pendingReply(puzzle, root, position);
  const session = useStore(store, (s) => s.puzzleSession);
  useEffect(() => {
    if (!dueReply) return;
    const owns = captureOwner();
    const timer = setTimeout(() => {
      if (!owns()) return;
      const answered = makeMoves({ payload: [dueReply], mainline: true, changeHeaders: false });
      if (!answered.success) notifyUnlessCancelled(t("Common.Error"), answered.error);
    }, pause);
    return () => clearTimeout(timer);
    // `captureOwner` and `t` are new functions each render; the list carries every value the owner
    // snapshot reads (tree, cursor, session, puzzle, database) and the pause.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dueReply, root, position, session, puzzle, currentPuzzle, databaseKey, pause]);
  const canPlay =
    !blocked &&
    !dueReply &&
    puzzle &&
    puzzlePos &&
    progress.atFrontier &&
    (puzzle.completion === "incomplete" || puzzle.completion === "incorrect");

  async function checkMove(move: Move) {
    const isCurrent = captureOwner();
    if (!isCurrent() || !pos || !puzzle || !canPlay || !pos.isLegal(move)) return;
    const sequence = validateMoveSequence(puzzle.fen, puzzle.moves);
    if (!sequence.success) {
      notifyUnlessCancelled(t("Common.Error"), sequence.error);
      reset();
      return;
    }

    const newPos = pos.clone();
    const uci = makeUci(move);
    newPos.play(move);

    if (puzzleMoveMatches(pos, move, puzzle.moves[currentMove]) || newPos.isCheckmate()) {
      const reply = newPos.isCheckmate()
        ? []
        : puzzle.moves.slice(currentMove + 1, currentMove + 2);
      // Instant keeps one step: the move and its reply land together. Otherwise the reply waits
      // out the reply speed as `dueReply`.
      const result = makeMoves({
        payload: pause > 0 ? [uci] : [uci, ...reply],
        mainline: true,
        changeHeaders: false,
      });
      if (!result.success) {
        notifyUnlessCancelled(t("Common.Error"), result.error);
        reset();
        return;
      }
      const state = store.getState();
      let ownsAfterMove = captureOwner(state.root, state.position);
      const isCurrentAfterMove = () => ownsAfterMove();
      const refreshOwner = () => {
        ownsAfterMove = captureOwner(store.getState().root, store.getState().position);
      };
      if (currentMove === puzzle.moves.length - 1 || newPos.isCheckmate()) {
        if (puzzle.completion !== "incorrect") {
          const saved = await changeCompletion("correct", isCurrentAfterMove, refreshOwner, {
            kind: "solved",
          });
          if (saved === false) return;
          if (!isCurrentAfterMove()) return;
        }

        if (db && jumpToNextPuzzleImmediately) {
          await generatePuzzle(db, isCurrentAfterMove);
          if (!isCurrentAfterMove()) return;
          reset();
          return;
        }
      }
    } else {
      makeMove({
        payload: move,
        changePosition: false,
        changeHeaders: false,
      });
      const state = store.getState();
      let ownsAfterMove = captureOwner(state.root, state.position);
      const isCurrentAfterMove = () => ownsAfterMove();
      if (puzzle.completion === "incomplete") {
        await changeCompletion(
          "incorrect",
          isCurrentAfterMove,
          () => {
            ownsAfterMove = captureOwner(store.getState().root, store.getState().position);
          },
          { kind: "wrongMove" },
        );
        if (!isCurrentAfterMove()) return;
      }
    }
    reset();
  }

  return (
    <PuzzleBoardSurface
      position={pos}
      fen={currentNode.fen}
      orientation={orientation}
      lastMove={lastMoveSquares(currentNode)}
      canPlay={!!canPlay}
      onMove={checkMove}
      withVariationChooser
      takesKeyboard
      drawable={{
        ...nodeDrawables,
        autoShapes: chooserArrows(choice),
        brushes: continuationBrushes,
      }}
    />
  );
}

export default PuzzleBoard;
