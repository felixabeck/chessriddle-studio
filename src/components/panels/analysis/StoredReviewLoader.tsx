import { useStore as useAtomStore } from "jotai";
import { useContext, useEffect } from "react";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { reviewCacheErrorCode } from "@/platform/coach";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { reportSettingsAtom } from "@/state/atoms";
import type { TreeStoreState } from "@/state/store/tree";
import { nextHistoryEdit } from "@/state/store/treeHistory";
import { getMainLine, reportRootFingerprint } from "@/utils/chess";
import { parseUsableStoredAnalysis, sha256Hex } from "@/utils/coach/reviewDocuments";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { treeIteratorMainLine } from "@/utils/treeReducer";

/** Changes exactly when the start position or the main line does; cheap enough for every update. */
function mainLineKey(state: TreeStoreState): string {
  let key = state.root.fen;
  for (const { node } of treeIteratorMainLine(state.root)) key += ` ${node.san ?? ""}`;
  return key;
}

/** Whether the game has moves, no report of its moves, none running, and none just undone. */
function wantsStoredReview(state: TreeStoreState): boolean {
  if (state.root.children.length === 0 || state.report.inProgress) return false;
  // A scoresheet import still corrects the moves, and treats marks on them as the player's.
  if (state.scoresheetReview !== undefined) return false;
  // Undoing a report the user ran must not bring it back from the store at once.
  if (nextHistoryEdit(state.history, "redo") === "applyReport") return false;
  const { summary } = state.report;
  if (!summary) return true;
  return summary.fingerprint !== reportRootFingerprint(state.root.fen, getMainLine(state.root));
}

/**
 * Shows the newest stored report of the board's game (the user's own or the background review's)
 * when the board has none. It is only shown: nothing is written into the game (`showStoredReview`).
 */
export function StoredReviewLoader() {
  const store = useContext(TreeStateContext)!;
  const atomStore = useAtomStore();
  const documentId = useStore(store, (s) => s.documentId);
  const mainLine = useStore(store, mainLineKey);
  const summary = useStore(store, (s) => s.report.summary ?? null);
  const inProgress = useStore(store, (s) => s.report.inProgress);
  const reviewingScoresheet = useStore(store, (s) => s.scoresheetReview !== undefined);
  const undone = useStore(store, (s) => nextHistoryEdit(s.history, "redo") === "applyReport");

  useEffect(() => {
    const initial = store.getState();
    if (!wantsStoredReview(initial)) return;
    const moves = getMainLine(initial.root);
    const fingerprint = reportRootFingerprint(initial.root.fen, moves);
    let cancelled = false;
    const isCurrent = () => {
      if (cancelled) return false;
      const state = store.getState();
      return (
        state.documentId === documentId &&
        mainLineKey(state) === mainLine &&
        wantsStoredReview(state)
      );
    };

    void (async () => {
      let analysisKey: string;
      try {
        analysisKey = await sha256Hex(fingerprint);
      } catch (error) {
        warnSafely(`Stored review: hashing the game failed (${safeFailureContext(error).message})`);
        return;
      }
      if (!isCurrent()) return;
      let raw: string | null;
      try {
        raw = await tauri.reviewCacheGetAnalysis(analysisKey, REVIEW_RULES_VERSION);
      } catch (error) {
        if (isCurrent() && reviewCacheErrorCode(error) !== "cancelled") {
          warnSafely(`Stored review: lookup failed (${reviewCacheErrorCode(error)})`);
        }
        return;
      }
      if (raw === null || !isCurrent()) return;
      const document = parseUsableStoredAnalysis(raw, moves.length + 1, REVIEW_RULES_VERSION);
      if (document) {
        store.getState().showStoredReview(document.derived, {
          fingerprint,
          engine: document.engine,
          goMode: document.goMode,
          marks: atomStore.get(reportSettingsAtom).marks,
          createdAt: document.analyzedAt,
        });
        return;
      }
      try {
        await tauri.reviewCacheReportInvalid("analysis", analysisKey, null);
      } catch (error) {
        if (reviewCacheErrorCode(error) !== "cancelled") {
          warnSafely(
            `Stored review: failed to report invalid stored analysis (${reviewCacheErrorCode(error)})`,
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [atomStore, documentId, inProgress, mainLine, reviewingScoresheet, store, summary, undone]);

  return null;
}
