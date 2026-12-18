import type { DrawBrush, DrawShape } from "@lichess-org/chessground/draw";
import { defaults } from "@lichess-org/chessground/state";
import { squareMarkBox } from "@lichess-org/chessground/svg";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { parseFen } from "chessops/fen";
import { parseSquare, squareFile, squareRank, type Square } from "chessops";
import { lastMoveHighlightColorAtom, lastMoveHighlightOpacityAtom } from "@/state/atoms";
import { lastMoveHighlightBackground } from "@/state/lastMoveHighlight";
import { lastMoveSquares, positionFromFen } from "@/utils/chessops";
import { pgnDrawingBrushes } from "@/utils/drawings";
import type { TreeNode } from "@/utils/treeReducer";
import styles from "./PrintDocument.module.css";

const BRUSHES: Record<string, DrawBrush> = { ...defaults().drawable.brushes, ...pgnDrawingBrushes };

type Orientation = "white" | "black";

/** The square's column and row on the drawn board, 0–7 from the top left. */
function cell(square: Square, orientation: Orientation): { x: number; y: number } {
  const file = squareFile(square);
  const rank = squareRank(square);
  return orientation === "white" ? { x: file, y: 7 - rank } : { x: 7 - file, y: rank };
}

function cellStyle(square: Square, orientation: Orientation): React.CSSProperties {
  const { x, y } = cell(square, orientation);
  return { left: `${x * 12.5}%`, top: `${y * 12.5}%` };
}

/** An arrow or a marked square, as Chessground draws a drawing shape, in board units (1 = a square). */
function ShapeMark({ shape, orientation }: { shape: DrawShape; orientation: Orientation }) {
  const brush = shape.brush ? BRUSHES[shape.brush] : undefined;
  const orig = parseSquare(shape.orig);
  if (!brush || orig === undefined) return null;
  const dest = shape.dest ? parseSquare(shape.dest) : undefined;
  const from = cell(orig, orientation);
  const color = brush.color;
  const opacity = brush.opacity;
  // Chessground's line width is in 1/64 of a square. Print keeps the brush's width for square marks
  // too, a stronger line than the board's, so a mark still stands out in a small printed diagram.
  const width = brush.lineWidth / 64;
  if (dest === undefined || dest === orig) {
    return (
      <rect
        {...squareMarkBox([from.x + 0.5, from.y + 0.5], 1, 1, width)}
        fill="none"
        stroke={color}
        strokeWidth={width}
        opacity={opacity}
        data-print-square-mark
      />
    );
  }
  const to = cell(dest, orientation);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  // The line stops short of the head, whose tip ends a little before the target square's centre.
  const head = 0.45;
  const tip = length - 0.15;
  const unitX = dx / length;
  const unitY = dy / length;
  const x1 = from.x + 0.5;
  const y1 = from.y + 0.5;
  const tipX = x1 + unitX * tip;
  const tipY = y1 + unitY * tip;
  const baseX = x1 + unitX * (tip - head);
  const baseY = y1 + unitY * (tip - head);
  const halfHead = 0.3;
  return (
    <g opacity={opacity} data-print-arrow>
      <line x1={x1} y1={y1} x2={baseX} y2={baseY} stroke={color} strokeWidth={width} />
      <polygon
        points={`${tipX},${tipY} ${baseX - unitY * halfHead},${baseY + unitX * halfHead} ${baseX + unitY * halfHead},${baseY - unitX * halfHead}`}
        fill={color}
      />
    </g>
  );
}

/**
 * A printed diagram: the neutral grey board with the user's piece set, the move highlight and the
 * drawings. It is static markup sized in percent, so the scaled preview and every page copy show
 * it alike without a board engine measuring pixels.
 */
export function PrintDiagramBoard({
  node,
  orientation,
  moveHighlight,
}: {
  node: TreeNode;
  orientation: Orientation;
  /** Highlights the last move and a king in check, as the board setting does. */
  moveHighlight: boolean;
}) {
  const lastMoveColor = useAtomValue(lastMoveHighlightColorAtom);
  const lastMoveOpacity = useAtomValue(lastMoveHighlightOpacityAtom);
  const setup = useMemo(
    () =>
      parseFen(node.fen).unwrap(
        (value) => value,
        () => undefined,
      ),
    [node.fen],
  );
  const checkedKing = useMemo(() => {
    if (!moveHighlight) return undefined;
    const position = positionFromFen(node.fen)[0];
    return position?.isCheck() ? position.board.kingOf(position.turn) : undefined;
  }, [moveHighlight, node.fen]);
  const lastMove = moveHighlight ? lastMoveSquares(node) : undefined;
  const pieces = setup ? [...setup.board] : [];
  return (
    <div className={styles.paperBoard} data-print-board>
      {lastMove?.map((key) => {
        const square = parseSquare(key);
        if (square === undefined) return null;
        return (
          <div
            key={`last-${key}`}
            className={styles.square}
            data-print-last-move
            style={{
              ...cellStyle(square, orientation),
              background: lastMoveHighlightBackground(lastMoveColor, lastMoveOpacity),
            }}
          />
        );
      })}
      {checkedKing !== undefined && (
        <div
          className={`${styles.square} ${styles.check}`}
          data-print-check
          style={cellStyle(checkedKing, orientation)}
        />
      )}
      {pieces.map(([square, piece]) => (
        <div
          key={square}
          className={`${styles.piece} ${piece.role} ${piece.color}`}
          data-print-piece={`${piece.color} ${piece.role}`}
          style={cellStyle(square, orientation)}
        />
      ))}
      {node.shapes.length > 0 && (
        <svg className={styles.shapes} viewBox="0 0 8 8" aria-hidden="true">
          {node.shapes.map((shape, index) => (
            <ShapeMark key={index} shape={shape} orientation={orientation} />
          ))}
        </svg>
      )}
    </div>
  );
}
