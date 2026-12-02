import { Merge } from "lucide-react";
import { useDeferredValue, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useSettledTree, useTreeView } from "@/state/deferredTreeView";
import type { TreeStore } from "@/state/store/tree";
import { formatMoveNumber, formatNumberedMove } from "@/utils/format";
import { repertoireMovesAt, subtreeCountsFor } from "@/utils/repertoireCounts";
import type { TreeNode } from "@/utils/treeReducer";
import classes from "./OpeningTreeTable.module.css";

/** The table lists the whole tree's moves, like the notation; Practice → Build keeps to Start. */
const WHOLE_TREE: readonly number[] = [];

function samePath(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((index, depth) => index === right[depth]);
}

/** The node at `path`, or null when the path does not resolve in `root`. */
function nodeAt(root: TreeNode, path: readonly number[]): TreeNode | null {
  let node = root;
  for (const index of path) {
    const child = node.children[index];
    if (!child) return null;
    node = child;
  }
  return node;
}

/**
 * The repertoire's opening tree at the current position: every move the repertoire holds there,
 * for either side, with its name where it is a named position and the lines below it (the same
 * figure as its heading). Moves held only where the position is reached by another move order
 * carry the transposition mark. A click goes to the move and never adds one. The rows follow the
 * settled tree and cursor, so a step paints the board first; while they lag the table is busy and
 * a click does nothing. Its height is fixed, so stepping never moves the notation below it.
 */
export function OpeningTreeTable({ store }: { store: TreeStore }) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const { root, headers, pending: treePending } = useSettledTree(store);
  const livePosition = useTreeView(store).position;
  const position = useDeferredValue(livePosition);
  const pending = treePending || position !== livePosition;

  const moves = useMemo(() => repertoireMovesAt(root, position, WHOLE_TREE), [root, position]);
  const counts = useMemo(() => subtreeCountsFor(root), [root]);
  const current = useMemo(() => nodeAt(root, position), [root, position]);
  // Every row is a move from this position, whatever ply its node has at another occurrence.
  const moveNumber = current ? formatMoveNumber(current.halfMoves + 1) : "";

  const goTo = (path: number[]) => {
    const state = store.getState();
    // Only while the rows belong to the store's tree, headers and cursor.
    if (state.root !== root || state.headers !== headers || !samePath(state.position, position))
      return;
    state.goToMove(path);
  };

  return (
    <section
      className={classes.tree}
      aria-label={t("Notation.Tree.Label")}
      aria-busy={pending || undefined}
      data-opening-tree
    >
      <div className={classes.header} aria-hidden>
        <span>{t("Notation.Tree.Move")}</span>
        <span>{t("Notation.Tree.Name")}</span>
        <span className={classes.lines}>{t("Notation.Tree.Lines")}</span>
      </div>
      <div className={classes.rows} data-opening-tree-rows>
        {moves.length === 0 ? (
          <p className={classes.empty}>{t("Notation.Tree.Empty")}</p>
        ) : (
          moves.map((move) => {
            const name = move.node.positionName;
            const lines = counts.get(move.node)?.lines ?? 0;
            return (
              <button
                key={move.path.join(".")}
                type="button"
                className={classes.row}
                data-opening-tree-row={move.san}
                data-transposed={move.transposed ? "true" : undefined}
                title={move.transposed ? t("Notation.Transposition") : undefined}
                onClick={() => goTo(move.path)}
              >
                <span className={classes.move}>
                  {formatNumberedMove({ moveNumber, san: move.san }, formatSan)}
                  {move.transposed && (
                    <Merge size="0.75rem" aria-label={t("Notation.Transposition")} />
                  )}
                </span>
                <span className={classes.name}>{name ?? ""}</span>
                <span className={classes.lines}>{lines.toLocaleString()}</span>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}
