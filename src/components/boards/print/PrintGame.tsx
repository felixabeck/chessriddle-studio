import { useAtom, useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { tauri } from "@/platform/tauri";
import { moveHighlightAtom, printIncludeEvaluationsAtom } from "@/state/atoms";
import type { TreeStore } from "@/state/store/tree";
import type { TreeNode } from "@/utils/treeReducer";
import type {
  PrintDocumentHost as PrintDocumentHostComponent,
  PrintSnapshot,
} from "./PrintDocument";
import PrintGameModal from "./PrintGameModal";
import { logPrintFailure, notifyPrintFailure, PrintErrorBoundary } from "./printFailure";

/** Testable seam for the print document's chunk, loaded only when the user prints. */
export const printDocumentLoader = { load: () => import("./PrintDocument") };

/**
 * Whether any move of the tree carries the game's own saved evaluation. The root position's own
 * evaluation is never printed, so it does not count.
 */
export function hasSavedEvaluation(root: TreeNode): boolean {
  const pending: TreeNode[] = [...root.children];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.score) return true;
    pending.push(...node.children);
  }
  return false;
}

type PrintJob = {
  id: number;
  store: TreeStore;
  snapshot: PrintSnapshot;
  Host: typeof PrintDocumentHostComponent;
};

export type PrintGameProps = {
  store: TreeStore;
  /** The open Print dialog: a new number each time it opens, `null` while it is closed. */
  session: number | null;
  onClose: () => void;
};

/**
 * Prints the tab's game. The last printed document stays mounted after the dialog closes, because
 * no platform reports when its print dialog ends; it goes with the next print, a failed print, a
 * tree store swap, or this component's unmount.
 */
export default function PrintGame({ store, session, onClose }: PrintGameProps) {
  const { t } = useTranslation();
  const moveHighlight = useAtomValue(moveHighlightAtom);
  const [includeEvaluations, setIncludeEvaluations] = useAtom(printIncludeEvaluationsAtom);
  const root = useStore(store, (state) => state.root);
  const hasEvaluations = useMemo(() => hasSavedEvaluation(root), [root]);
  const [job, setJob] = useState<PrintJob | null>(null);
  const [printing, setPrinting] = useState(false);
  // Synchronous twins of `printing` and the job identity: a double click or a late frame or
  // settlement checks them before React has re-rendered.
  const printingRef = useRef(false);
  const jobIdRef = useRef(0);
  const framesRef = useRef<number[]>([]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  /** Invalidates the job in flight: its frames never fire and its settlement does nothing. */
  const cancelPending = useCallback(() => {
    jobIdRef.current++;
    for (const frame of framesRef.current) cancelAnimationFrame(frame);
    framesRef.current = [];
    printingRef.current = false;
  }, []);

  // A swapped tree store or an unmounted board cancels the print in flight and drops its document.
  useEffect(() => {
    return () => cancelPending();
  }, [store, cancelPending]);
  useEffect(() => {
    setJob(null);
    setPrinting(false);
  }, [store]);

  const failPrint = useCallback(() => {
    cancelPending();
    setPrinting(false);
    setJob(null);
    notifyPrintFailure(t);
  }, [cancelPending, t]);

  /** Opens the platform print dialog once the mounted document has committed and painted. */
  const openPlatformDialog = useCallback(
    (id: number) => {
      // Two frames: the document has committed and painted before the platform reads the page.
      const first = requestAnimationFrame(() => {
        const second = requestAnimationFrame(() => {
          framesRef.current = [];
          if (jobIdRef.current !== id) return;
          tauri.printWebview().then(
            () => {
              if (jobIdRef.current !== id) return;
              printingRef.current = false;
              setPrinting(false);
              onCloseRef.current();
            },
            (error: unknown) => {
              if (jobIdRef.current !== id) return;
              logPrintFailure("Print dialog failed", error);
              failPrint();
            },
          );
        });
        framesRef.current.push(second);
      });
      framesRef.current.push(first);
    },
    [failPrint],
  );

  const print = useCallback(() => {
    if (printingRef.current) return;
    printingRef.current = true;
    setPrinting(true);
    const id = ++jobIdRef.current;
    // The snapshot is taken now: edits while the document's chunk loads do not change the print.
    const { root: printedRoot, headers } = store.getState();
    const snapshot: PrintSnapshot = {
      root: printedRoot,
      headers,
      // The diagrams face the way the notation's diagrams do.
      orientation: headers.orientation ?? "white",
      moveHighlight,
      includeEvaluations: includeEvaluations && hasSavedEvaluation(printedRoot),
    };
    printDocumentLoader.load().then(
      ({ PrintDocumentHost }) => {
        if (jobIdRef.current !== id) return;
        setJob({ id, store, snapshot, Host: PrintDocumentHost });
        openPlatformDialog(id);
      },
      (error: unknown) => {
        if (jobIdRef.current !== id) return;
        logPrintFailure("Print document failed to load", error);
        failPrint();
      },
    );
  }, [store, moveHighlight, includeEvaluations, failPrint, openPlatformDialog]);

  const documentFailed = useCallback(
    (error: Error) => {
      logPrintFailure("Print failed to render", error);
      failPrint();
      onCloseRef.current();
    },
    [failPrint],
  );

  const shownJob = job && job.store === store ? job : null;

  return (
    <>
      {session !== null && (
        <PrintGameModal
          opened
          printing={printing}
          includeEvaluations={includeEvaluations}
          hasEvaluations={hasEvaluations}
          onIncludeEvaluationsChange={setIncludeEvaluations}
          onPrint={print}
          onClose={onClose}
        />
      )}
      {shownJob && (
        <PrintErrorBoundary key={shownJob.id} onError={documentFailed}>
          <shownJob.Host snapshot={shownJob.snapshot} />
        </PrintErrorBoundary>
      )}
    </>
  );
}
