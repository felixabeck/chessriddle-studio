import { useStore as useJotaiStore } from "jotai";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BookMoves } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import ConfirmChangesModal from "@/components/tabs/ConfirmChangesModal";
import { tabsAtom } from "@/state/atoms";
import { bookMovesPgn } from "@/utils/book";
import { parsePGN } from "@/utils/chess";
import { replaceTabGame, type Tab } from "@/utils/tabs";
import { defaultTree, type TreeState } from "@/utils/treeReducer";
import { BookDiagramDialog, type PickedDiagram, type ReadBookMoves } from "./BookDiagramDialog";

/**
 * The dialog for a picked diagram and what its main action does: replace this tab's game with a new
 * unsaved game from the confirmed position, after asking about unsaved changes. The tab keeps its
 * book and its selected panel.
 */
export function BookAnalyse({
  tab,
  diagram,
  readMoves,
  onDone,
}: {
  tab: Tab;
  diagram: PickedDiagram;
  readMoves: ReadBookMoves;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const jotaiStore = useJotaiStore();
  const treeStore = useContext(TreeStateContext)!;
  const [confirm, setConfirm] = useState<TreeState | null>(null);
  const [analysing, setAnalysing] = useState(false);
  const mountedRef = useRef(true);
  // Parsing the book's moves stops when the dialog goes away.
  const parseRef = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      mountedRef.current = false;
      parseRef.current?.abort();
    },
    [],
  );

  const replace = useCallback(
    (tree: TreeState) => {
      const owner = jotaiStore.get(tabsAtom).find((candidate) => candidate.value === tab.value);
      if (!owner) return;
      const snapshot = treeStore.getState();
      const result = replaceTabGame({
        store: jotaiStore,
        owner,
        treeStore,
        snapshot: { root: snapshot.root, headers: snapshot.headers },
        tree,
        successor: (current) => ({ name: current.name, gameOrigin: { kind: "none" } }),
        isCurrent: () => mountedRef.current,
      });
      setAnalysing(false);
      if (result.kind === "committed") onDone();
    },
    [jotaiStore, onDone, tab.value, treeStore],
  );

  // The new game goes on the board, after the question about unsaved changes when there are any.
  const analyse = useCallback(
    (tree: TreeState) => {
      setAnalysing(true);
      if (treeStore.getState().dirty) setConfirm(tree);
      else replace(tree);
    },
    [replace, treeStore],
  );

  const analyseMoves = useCallback(
    async (moves: BookMoves) => {
      parseRef.current?.abort();
      const controller = new AbortController();
      parseRef.current = controller;
      setAnalysing(true);
      try {
        const pgn = bookMovesPgn(moves, (list) => t("Book.UnclearMoves", { moves: list }));
        const tree = await parsePGN(pgn, undefined, { signal: controller.signal });
        if (!controller.signal.aborted) analyse(tree);
      } catch (error) {
        if (controller.signal.aborted) return;
        setAnalysing(false);
        notifyUnlessCancelled(t("Common.Error"), error);
      }
    },
    [analyse, t],
  );

  return (
    <>
      <BookDiagramDialog
        diagram={diagram}
        onClose={onDone}
        analysing={analysing}
        onAnalyse={(fen) => analyse(defaultTree(fen))}
        readMoves={readMoves}
        onAnalyseMoves={(moves) => void analyseMoves(moves)}
      />
      <ConfirmChangesModal
        pendingClose={
          confirm !== null ? { tabId: tab.value, store: treeStore, intent: "newAnalysis" } : null
        }
        tab={tab}
        onCancel={() => {
          setConfirm(null);
          setAnalysing(false);
        }}
        onDiscard={() => {
          const tree = confirm;
          setConfirm(null);
          if (tree !== null) replace(tree);
        }}
        onSaved={() => {
          const tree = confirm;
          setConfirm(null);
          if (tree !== null) replace(tree);
        }}
      />
    </>
  );
}
