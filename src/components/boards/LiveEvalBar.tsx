import { useContext } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { shownLine } from "@/state/store/shownTree";
import { useOwnerTabId } from "@/state/tabScope";
import { displayedScore } from "@/utils/displayedScore";
import EvalBar from "./EvalBar";
import { useEvalBarScore } from "./useEvalBarScore";

/**
 * The evaluation bar of the shown position. It alone follows the score, which a running engine
 * changes several times a second: the board beside it must not render again for that, because a
 * render of the whole board can hold up a moving piece.
 */
export function LiveEvalBar({ orientation }: { orientation: "white" | "black" }) {
  const store = useContext(TreeStateContext)!;
  const bar = useEvalBarScore({
    score: useStore(store, (s) => displayedScore(s.root, s.engineScores, s.currentNode())),
    tab: useOwnerTabId(),
    documentId: useStore(store, (s) => s.documentId),
    rootFen: useStore(store, (s) => s.root.fen),
    moves: useStore(
      store,
      useShallow((s) => shownLine(s)),
    ),
  });
  return (
    <EvalBar
      score={bar?.score ?? null}
      engineName={bar?.engineName ?? null}
      orientation={orientation}
    />
  );
}
