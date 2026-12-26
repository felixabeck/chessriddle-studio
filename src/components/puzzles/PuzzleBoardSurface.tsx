import type { Config } from "@lichess-org/chessground/config";
import { Box } from "@mantine/core";
import { useElementSize, useForceUpdate } from "@mantine/hooks";
import type { Chess, Color, Move } from "chessops";
import { chessgroundDests } from "chessops/compat";
import { makeFen } from "chessops/fen";
import { useAtomValue } from "jotai";
import type { ReactNode } from "react";
import { Chessground } from "@/chessground/Chessground";
import BoardFrame from "@/components/boards/BoardFrame";
import BoardSurround from "@/components/boards/BoardSurround";
import PromotionModal from "@/components/boards/PromotionModal";
import { useBoardFocusTarget } from "@/components/boards/useBoardFocusTarget";
import { usePromotionDrop } from "@/components/boards/usePromotionDrop";
import { type MoveSquares, positionFromFen } from "@/utils/chessops";
import { moveHighlightAtom, showCoordinatesAtom, showDestsAtom } from "@/state/atoms";
import { coordinatesOnBoard } from "@/state/boardSurround";
import classes from "@/styles/Chessboard.module.css";
import surfaceClasses from "./PuzzleBoardSurface.module.css";

export default function PuzzleBoardSurface({
  position,
  fen,
  orientation,
  lastMove,
  canPlay,
  onMove,
  drawable,
  still = null,
  withVariationChooser = false,
  aside,
  takesKeyboard = false,
}: {
  position: Chess | null;
  fen?: string;
  orientation: Color;
  /** The squares to highlight, from `lastMoveSquares` or `moveSquares`. */
  lastMove?: MoveSquares;
  canPlay: boolean;
  onMove: (move: Move) => void | Promise<void>;
  drawable?: Config["drawable"];
  /**
   * Keeps this board in view while moves are still entered in `position`: the website's Show moves
   * turned off. It may be a board without pieces, which is no legal position. The highlighted move
   * is then its own.
   */
  still?: { fen: string; lastMove?: MoveSquares } | null;
  withVariationChooser?: boolean;
  /** Stands beside the board, as high as it; the board gives up the width. */
  aside?: ReactNode;
  /**
   * The keyboard belongs to this board after a click on a control beside it, so the keys of a
   * training reach it. A bar in `aside` keeps its own keys.
   */
  takesKeyboard?: boolean;
}) {
  const focusTarget = useBoardFocusTarget(orientation, takesKeyboard);
  const { ref, height } = useElementSize();
  const reset = useForceUpdate();
  const positionFen = position ? makeFen(position.toSetup()) : undefined;
  const moveHighlight = useAtomValue(moveHighlightAtom);
  const coordinates = useAtomValue(showCoordinatesAtom);
  const showDests = useAtomValue(showDestsAtom);
  const turn = position?.turn ?? "white";
  async function accept(move: Move) {
    try {
      if (canPlay && position?.isLegal(move)) await onMove(move);
    } finally {
      drop.clearPending();
      reset();
    }
  }
  // A rejected move must restore Chessground and never escape its event handler.
  function play(move: Move) {
    void accept(move).catch(() => undefined);
  }
  const drop = usePromotionDrop({
    position,
    positionFen,
    canPlay,
    play,
    reset,
  });
  // The board that takes the moves; over a still board it is invisible.
  const input = (
    <Chessground
      animation={{ enabled: true }}
      {...coordinatesOnBoard(still ? "no" : coordinates)}
      orientation={orientation}
      drawable={{ enabled: true, visible: true, ...drawable }}
      movable={{
        free: false,
        color: canPlay ? turn : undefined,
        dests: position ? chessgroundDests(position) : new Map(),
        showDests,
        events: {
          after: drop.after,
        },
      }}
      lastMove={!still && moveHighlight ? lastMove : undefined}
      turnColor={turn}
      fen={fen ?? positionFen}
      check={!still && moveHighlight && position?.isCheck()}
    />
  );
  const board = (
    <BoardFrame style={{ maxWidth: height }} withVariationChooser={withVariationChooser}>
      <Box className={classes.chessboard}>
        <PromotionModal
          pendingMove={drop.pendingMove}
          cancelMove={drop.cancelMove}
          confirmMove={drop.confirmMove}
          turn={turn}
          orientation={orientation}
        />
        <BoardSurround orientation={orientation} />
        {still && (
          <Chessground
            animation={{ enabled: true }}
            {...coordinatesOnBoard(coordinates)}
            orientation={orientation}
            viewOnly
            lastMove={moveHighlight ? still.lastMove : undefined}
            // The side to move decides which king is marked as checked.
            turnColor={still.fen.split(" ")[1] === "b" ? "black" : "white"}
            fen={still.fen}
            check={moveHighlight && positionFromFen(still.fen)[0]?.isCheck()}
          />
        )}
        {still ? (
          <Box className={surfaceClasses.inputLayer} data-puzzle-input-layer>
            {input}
          </Box>
        ) : (
          input
        )}
      </Box>
    </BoardFrame>
  );
  return (
    <Box w="100%" h="100%" ref={ref} {...(takesKeyboard && focusTarget)}>
      {aside ? (
        <div className={surfaceClasses.row}>
          {board}
          {aside}
        </div>
      ) : (
        board
      )}
    </Box>
  );
}
