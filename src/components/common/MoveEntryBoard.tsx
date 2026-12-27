import type { Key } from "@lichess-org/chessground/types";
import { Box } from "@mantine/core";
import { useForceUpdate } from "@mantine/hooks";
import type { Chess, NormalMove } from "chessops";
import { chessgroundDests } from "chessops/compat";
import PromotionModal from "@/components/boards/PromotionModal";
import { usePromotionDrop } from "@/components/boards/usePromotionDrop";
import { MiniBoard } from "./MiniBoard";

/** A small board that takes the moves of a line; `position` is the one the line has reached. */
export function MoveEntryBoard({
  position,
  fen,
  orientation,
  lastMove,
  scaledSize,
  canPlay,
  onMove,
}: {
  position: Chess;
  /** The FEN of `position`. */
  fen: string;
  orientation: "white" | "black";
  lastMove?: Key[];
  /** The board's edge (see `MiniBoard`). */
  scaledSize?: number;
  canPlay: boolean;
  /** Whether the line took the move; else the piece goes back. */
  onMove: (move: NormalMove) => boolean;
}) {
  const reset = useForceUpdate();
  const drop = usePromotionDrop({
    position,
    positionFen: fen,
    canPlay,
    play: (move) => {
      drop.clearPending();
      if (!onMove(move)) reset();
    },
    reset,
  });
  return (
    <Box pos="relative">
      <PromotionModal
        pendingMove={drop.pendingMove}
        cancelMove={drop.cancelMove}
        confirmMove={drop.confirmMove}
        turn={position.turn}
        orientation={orientation}
      />
      <MiniBoard
        fen={fen}
        scaledSize={scaledSize}
        orientation={orientation}
        turnColor={position.turn}
        check={position.isCheck()}
        lastMove={lastMove}
        movable={{
          dests: canPlay ? chessgroundDests(position) : new Map(),
          color: canPlay ? position.turn : undefined,
          onAfter: drop.after,
        }}
      />
    </Box>
  );
}
