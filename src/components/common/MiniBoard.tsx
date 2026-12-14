import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Key } from "@lichess-org/chessground/types";
import { Box } from "@mantine/core";
import type { Color } from "chessops";
import { Chessground } from "@/chessground/Chessground";

/** Edge length of the small board, in pixels. */
export const MINI_BOARD_SIZE = 200;

export type MiniBoardMovable = {
  dests: Map<Key, Key[]>;
  color?: Color;
  onAfter: (orig: Key, dest: Key) => void;
};

/**
 * The small board: the engine line's hover preview and the notation's diagrams. It is read-only
 * and takes no pointer events unless `movable` is set (the lesson dialog's line recording).
 */
export function MiniBoard({
  fen,
  orientation,
  lastMove,
  check,
  turnColor,
  shapes,
  size,
  scaledSize,
  movable,
}: {
  fen: string;
  orientation: "white" | "black";
  lastMove?: Key[];
  /** Highlights the king of `turnColor`. */
  check?: boolean;
  turnColor: Color;
  shapes?: DrawShape[];
  /**
   * Edge length in CSS pixels, fixed whatever the text size. Without it the board is
   * MINI_BOARD_SIZE and, like other Mantine sizes, scales with the text size.
   */
  size?: number;
  /**
   * Edge length in pixels at the default text size, scaling with the text size like the default
   * MINI_BOARD_SIZE does. Ignored when `size` is given.
   */
  scaledSize?: number;
  /** When set, the board accepts legal moves from `dests`. Omitted everywhere except recording. */
  movable?: MiniBoardMovable;
}) {
  const interactive = movable !== undefined;
  return (
    // Mantine converts every `w`, px strings included, to rem; a fixed size goes through style.
    <Box
      data-mini-board
      w={size === undefined ? (scaledSize ?? MINI_BOARD_SIZE) : undefined}
      style={{
        position: "relative",
        pointerEvents: interactive ? undefined : "none",
        ...(size !== undefined && { width: size }),
      }}
    >
      <Chessground
        fen={fen}
        coordinates={false}
        viewOnly={!interactive}
        orientation={orientation}
        lastMove={lastMove}
        turnColor={turnColor}
        check={check}
        // Omit `movable` when read-only: Chessground's configure deep-merges `undefined` onto
        // `state.movable` and then reads `rookCastle` from it.
        {...(movable
          ? {
              movable: {
                free: false,
                color: movable.color,
                dests: movable.dests,
                showDests: true,
                events: { after: movable.onAfter },
              },
            }
          : {})}
        drawable={{
          enabled: !interactive,
          visible: true,
          defaultSnapToValidMove: true,
          eraseOnMovablePieceClick: true,
          ...(shapes && { shapes }),
        }}
      />
    </Box>
  );
}
