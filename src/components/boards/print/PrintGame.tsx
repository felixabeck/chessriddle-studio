import { useAtom, useAtomValue } from "jotai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { tauri } from "@/platform/tauri";
import {
  moveHighlightAtom,
  printIncludeEvaluationsAtom,
  printLayoutAtom,
  showEngineLinesAtom,
  showEngineMarksAtom,
} from "@/state/atoms";
import type { TreeStore } from "@/state/store/tree";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";
import { PrintDocumentHost, type PrintSnapshot } from "./PrintDocument";
import PrintGameModal from "./PrintGameModal";
import { logPrintFailure, notifyPrintFailure, PrintErrorBoundary } from "./printFailure";

/** How long a print waits for its pages to be laid out before it fails instead of hanging. */
export const PAGINATION_TIMEOUT_MS = 10_000;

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

type PrintOptions = Omit<PrintSnapshot, "root" | "headers" | "orientation">;

/** The game as the preview and the print show it. */
function takeSnapshot(root: TreeNode, headers: GameHeaders, options: PrintOptions): PrintSnapshot {
  return {
    ...options,
    root,
    headers,
    // The diagrams face the way the notation's diagrams do.
    orientation: headers.orientation ?? "white",
    includeEvaluations: options.includeEvaluations && hasSavedEvaluation(root),
  };
}

type PrintJob = {
  id: number;
  store: TreeStore;
  snapshot: PrintSnapshot;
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
  const showEngineMarks = useAtomValue(showEngineMarksAtom);
  const showEngineLines = useAtomValue(showEngineLinesAtom);
  const [layout, setLayout] = useAtom(printLayoutAtom);
  const root = useStore(store, (state) => state.root);
  const headers = useStore(store, (state) => state.headers);
  const hasEvaluations = useMemo(() => hasSavedEvaluation(root), [root]);
  const options = useMemo<PrintOptions>(
    () => ({ moveHighlight, includeEvaluations, showEngineMarks, showEngineLines, layout }),
    [moveHighlight, includeEvaluations, showEngineMarks, showEngineLines, layout],
  );
  // The preview shows the game as it is now, with the dialog's current options.
  const preview = useMemo(() => takeSnapshot(root, headers, options), [root, headers, options]);
  const [job, setJob] = useState<PrintJob | null>(null);
  const [printing, setPrinting] = useState(false);
  // Synchronous twins of `printing` and the job identity: a double click or a late frame or
  // settlement checks them before React has re-rendered.
  const printingRef = useRef(false);
  const jobIdRef = useRef(0);
  const framesRef = useRef<number[]>([]);
  // The job whose platform dialog was asked for: a later re-pagination never opens a second one.
  const dialogJobRef = useRef(0);
  const watchdogRef = useRef<number | undefined>(undefined);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  /** Invalidates the job in flight: its frames never fire and its settlement does nothing. */
  const cancelPending = useCallback(() => {
    jobIdRef.current++;
    window.clearTimeout(watchdogRef.current);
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

  /** Opens the platform print dialog once the mounted document is paginated and painted. */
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
    // The snapshot is taken now: an edit while the platform dialog is open does not change the print.
    const { root: printedRoot, headers: printedHeaders } = store.getState();
    const snapshot = takeSnapshot(printedRoot, printedHeaders, options);
    setJob({ id, store, snapshot });
    // A print whose pages never get laid out fails, so the pending dialog is never locked.
    window.clearTimeout(watchdogRef.current);
    watchdogRef.current = window.setTimeout(() => {
      if (jobIdRef.current !== id || dialogJobRef.current === id) return;
      logPrintFailure("Print pages were not laid out", new Error("pagination timed out"));
      failPrint();
    }, PAGINATION_TIMEOUT_MS);
  }, [store, options, failPrint]);

  /** The job's pages are laid out: the platform dialog may open, once per job. */
  const jobPaginated = useCallback(
    (id: number) => {
      if (jobIdRef.current !== id || !printingRef.current || dialogJobRef.current === id) return;
      dialogJobRef.current = id;
      window.clearTimeout(watchdogRef.current);
      openPlatformDialog(id);
    },
    [openPlatformDialog],
  );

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
          layout={layout}
          onLayoutChange={setLayout}
          preview={preview}
          onPrint={print}
          onClose={onClose}
        />
      )}
      {shownJob && (
        <PrintErrorBoundary key={shownJob.id} onError={documentFailed}>
          <PrintDocumentHost
            snapshot={shownJob.snapshot}
            onPaginated={() => jobPaginated(shownJob.id)}
          />
        </PrintErrorBoundary>
      )}
    </>
  );
}
