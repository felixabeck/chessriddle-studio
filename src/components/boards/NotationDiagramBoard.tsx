import { useMemo } from "react";
import { MiniBoard } from "@/components/common/MiniBoard";
import { lastMoveSquares, positionFromFen, turnFromFen } from "@/utils/chessops";
import type { TreeNode } from "@/utils/treeReducer";

/** The small board a diagram mark shows, in the notation and on paper. */
export function NotationDiagramBoard({
  node,
  orientation,
  moveHighlight,
}: {
  node: TreeNode;
  orientation: "white" | "black";
  /** Highlights the last move and a king in check, as the board setting does. */
  moveHighlight: boolean;
}) {
  // Side to move and check come from the position itself: ply parity is wrong for a game that
  // starts from a Black-to-move FEN. The turn reads the FEN alone, so a setup chessops rejects as
  // a position (a study fragment) still shows the right side.
  const position = useMemo(() => positionFromFen(node.fen)[0], [node.fen]);
  const turn = turnFromFen(node.fen);
  return (
    <MiniBoard
      fen={node.fen}
      orientation={orientation}
      lastMove={moveHighlight ? lastMoveSquares(node) : undefined}
      turnColor={turn ?? "white"}
      check={moveHighlight && position?.isCheck()}
      shapes={node.shapes}
    />
  );
}
