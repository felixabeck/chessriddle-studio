import type { Config } from "@lichess-org/chessground/config";
import { Box } from "@mantine/core";
import { useElementSize, useForceUpdate } from "@mantine/hooks";
import { type Chess, type Color, type Move, type NormalMove, parseSquare } from "chessops";
import { chessgroundDests, chessgroundMove } from "chessops/compat";
import { makeFen } from "chessops/fen";
import { useAtomValue } from "jotai";
import { useState } from "react";
import { Chessground } from "@/chessground/Chessground";
import BoardFrame from "@/components/boards/BoardFrame";
import PromotionModal from "@/components/boards/PromotionModal";
import { moveHighlightAtom, showCoordinatesAtom, showDestsAtom } from "@/state/atoms";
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
  stillPosition,
  withVariationChooser = false,
}: {
  position: Chess | null;
  fen?: string;
  orientation: Color;
  lastMove?: Move;
  canPlay: boolean;
  onMove: (move: Move) => void | Promise<void>;
  drawable?: Config["drawable"];
  /**
   * Keeps this position on the board while moves are still entered in `position`: the website's
   * Show moves turned off. `lastMove` then belongs to this position.
   */
  stillPosition?: Chess | null;
  withVariationChooser?: boolean;
}) {
  const { ref, height } = useElementSize();
  const reset = useForceUpdate();
  const [pending, setPending] = useState<{ move: NormalMove; fen: string } | null>(null);
  const positionFen = position ? makeFen(position.toSetup()) : undefined;
  if (pending && pending.fen !== positionFen) setPending(null);
  const moveHighlight = useAtomValue(moveHighlightAtom);
  const coordinates = useAtomValue(showCoordinatesAtom);
  const showDests = useAtomValue(showDestsAtom);
  const turn = position?.turn ?? "white";
  async function accept(move: Move) {
    try {
      if (canPlay && position?.isLegal(move)) await onMove(move);
    } finally {
      setPending(null);
      reset();
    }
  }
  // A rejected move must restore Chessground and never escape its event handler.
  function play(move: Move) {
    void accept(move).catch(() => undefined);
  }
  // The board that takes the moves; over a still board it is invisible.
  const input = (
    <Chessground
      animation={{ enabled: true }}
      coordinates={!stillPosition && coordinates !== "no"}
      coordinatesOnSquares={!stillPosition && coordinates === "all"}
      orientation={orientation}
      drawable={{ enabled: true, visible: true, ...drawable }}
      movable={{
        free: false,
        color: canPlay ? turn : undefined,
        dests: position ? chessgroundDests(position) : new Map(),
        showDests,
        events: {
          after: (orig, dest) => {
            const from = parseSquare(orig);
            const to = parseSquare(dest);
            if (from === undefined || to === undefined || !canPlay || !position) {
              reset();
              return;
            }
            const move: NormalMove = { from, to };
            if (
              position.board.get(from)?.role === "pawn" &&
              ((dest[1] === "8" && turn === "white") || (dest[1] === "1" && turn === "black"))
            )
              setPending({ move, fen: makeFen(position.toSetup()) });
            else play(move);
          },
        },
      }}
      lastMove={!stillPosition && moveHighlight && lastMove ? chessgroundMove(lastMove) : undefined}
      turnColor={turn}
      fen={fen ?? positionFen}
      check={!stillPosition && moveHighlight && position?.isCheck()}
    />
  );
  return (
    <Box w="100%" h="100%" ref={ref}>
      <BoardFrame style={{ maxWidth: height }} withVariationChooser={withVariationChooser}>
        <Box className={classes.chessboard}>
          <PromotionModal
            pendingMove={pending && pending.fen === positionFen && canPlay ? pending.move : null}
            cancelMove={() => {
              setPending(null);
              reset();
            }}
            confirmMove={(promotion) => {
              if (pending && pending.fen === positionFen) play({ ...pending.move, promotion });
            }}
            turn={turn}
            orientation={orientation}
          />
          {stillPosition && (
            <Chessground
              animation={{ enabled: true }}
              coordinates={coordinates !== "no"}
              coordinatesOnSquares={coordinates === "all"}
              orientation={orientation}
              viewOnly
              lastMove={moveHighlight && lastMove ? chessgroundMove(lastMove) : undefined}
              fen={makeFen(stillPosition.toSetup())}
              check={moveHighlight && stillPosition.isCheck()}
            />
          )}
          {stillPosition ? (
            <Box className={surfaceClasses.inputLayer} data-puzzle-input-layer>
              {input}
            </Box>
          ) : (
            input
          )}
        </Box>
      </BoardFrame>
    </Box>
  );
}
