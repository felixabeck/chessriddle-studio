import { Box } from "@mantine/core";
import MoveCell from "@/components/common/MoveCell";
import classes from "./BestMoves.module.css";
import { onKeyboardFocus } from "./previewFocus";

/**
 * Colour and full-move number of the `index`-th move of an engine line searched after
 * `halfMoves` plies. A threat search plays one extra (null) ply first.
 */
export function engineLineMoveNumber(halfMoves: number, index: number, threat: boolean) {
  const totalMoves = halfMoves + index + 1 + (threat ? 1 : 0);
  return { isWhite: totalMoves % 2 === 1, moveNumber: Math.ceil(totalMoves / 2) };
}

/**
 * One move of an engine line, with its move number. A click hands its index to `onPlay`, or to
 * `onPick` on a preview-only line, which never changes the game and previews on keyboard focus
 * like on hovering.
 *
 * A running engine sends its lines several times a second, mostly with the same first moves, and
 * every step dims them, so a move renders again only for what it shows. Its line and whether that
 * may be played are the parent's to know.
 */
function EngineLineMove({
  san,
  index,
  halfMoves,
  threat,
  previewed = false,
  onHover,
  onPlay,
  onPick,
}: {
  san: string;
  index: number;
  halfMoves: number;
  threat: boolean;
  /** The move a line preview board currently shows. */
  previewed?: boolean;
  onHover: (index: number) => void;
  onPlay: (index: number) => void;
  onPick?: (index: number) => void;
}) {
  const { isWhite, moveNumber } = engineLineMoveNumber(halfMoves, index, threat);

  return (
    <Box
      onMouseEnter={() => onHover(index)}
      onFocus={onPick && onKeyboardFocus(() => onHover(index))}
    >
      {(index === 0 || isWhite) && (
        <span className={classes.moveNumber}>{`${moveNumber}${isWhite ? "." : "..."}`}</span>
      )}
      <MoveCell
        move={san}
        isCurrentVariation={previewed}
        annotations={[]}
        onContextMenu={() => undefined}
        isStart={false}
        onClick={() => {
          if (onPick) onPick(index);
          else onPlay(index);
        }}
      />
    </Box>
  );
}

export default EngineLineMove;
