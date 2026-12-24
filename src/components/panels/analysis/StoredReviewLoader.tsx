import { useAtomValue, useStore as useAtomStore } from "jotai";
import { useContext, useEffect } from "react";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { reviewCacheErrorCode } from "@/platform/coach";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { reportSettingsAtom } from "@/state/atoms";
import type { TreeStoreState } from "@/state/store/tree";
import { nextHistoryEdit } from "@/state/store/treeHistory";
import { getPlayedLine, reportFingerprint, reportRootFingerprint } from "@/utils/chess";
import { parseUsableStoredAnalysis, sha256Hex } from "@/utils/coach/reviewDocuments";
import { correctStoredSacrificeMarks } from "@/utils/coach/storedSacrificeMarks";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { treeIteratorPlayedLine } from "@/utils/treeReducer";

/** Changes exactly when the start position or the played moves do; cheap enough for every update. */
function playedLineKey(state: TreeStoreState): string {
  let key = state.root.fen;
  for (const { node } of treeIteratorPlayedLine(state.root)) key += ` ${node.san ?? ""}`;
  return key;
}

/**
 * Whether the game has moves, no report of its moves, none running, and none just undone. A review
 * that is only shown is shown again when the better-lines choice (`lines`) is not the one it was
 * shown with.
 */
function wantsStoredReview(state: TreeStoreState, lines: boolean): boolean {
  if (state.root.children.length === 0 || state.report.inProgress) return false;
  // A scoresheet import still corrects the moves, and treats marks on them as the player's.
  if (state.scoresheetReview !== undefined) return false;
  // Undoing a report the user ran must not bring it back from the store at once.
  if (nextHistoryEdit(state.history, "redo") === "applyReport") return false;
  const { summary } = state.report;
  if (!summary || (summary.shownOnly && summary.lines !== lines)) return true;
  return summary.fingerprint !== reportFingerprint(state.root);
}

/**
 * Shows the newest stored report of the board's game (the user's own or the background review's)
 * when the board has none. It is only shown: nothing is written into the game (`showStoredReview`).
 */
export function StoredReviewLoader() {
  const store = useContext(TreeStateContext)!;
  const atomStore = useAtomStore();
  const lines = useAtomValue(reportSettingsAtom).variations;
  const documentId = useStore(store, (s) => s.documentId);
  const playedLine = useStore(store, playedLineKey);
  const summary = useStore(store, (s) => s.report.summary ?? null);
  const inProgress = useStore(store, (s) => s.report.inProgress);
  const reviewingScoresheet = useStore(store, (s) => s.scoresheetReview !== undefined);
  const undone = useStore(store, (s) => nextHistoryEdit(s.history, "redo") === "applyReport");

  useEffect(() => {
    const initial = store.getState();
    if (!wantsStoredReview(initial, lines)) return;
    const moves = getPlayedLine(initial.root);
    const fingerprint = reportRootFingerprint(initial.root.fen, moves);
    let cancelled = false;
    const isCurrent = () => {
      if (cancelled) return false;
      const state = store.getState();
      return (
        state.documentId === documentId &&
        playedLineKey(state) === playedLine &&
        wantsStoredReview(state, lines)
      );
    };

    void (async () => {
      let storedAnalysisKey: string;
      try {
        storedAnalysisKey = await sha256Hex(fingerprint);
      } catch (error) {
        warnSafely(`Stored review: hashing the game failed (${safeFailureContext(error).message})`);
        return;
      }
      if (!isCurrent()) return;
      let raw: string | null;
      try {
        raw = await tauri.reviewCacheGetAnalysis(storedAnalysisKey, REVIEW_RULES_VERSION);
      } catch (error) {
        if (isCurrent() && reviewCacheErrorCode(error) !== "cancelled") {
          warnSafely(`Stored review: lookup failed (${reviewCacheErrorCode(error)})`);
        }
        return;
      }
      if (raw === null || !isCurrent()) return;
      const document = parseUsableStoredAnalysis(raw, moves.length + 1, REVIEW_RULES_VERSION);
      if (document) {
        let { derived } = document;
        try {
          derived = await correctStoredSacrificeMarks(derived, initial.root);
        } catch (error) {
          if (!isCurrent()) return;
          // The report is worth showing with the marks it was stored with.
          warnSafely(
            `Stored review: sacrifices could not be checked (${safeFailureContext(error).message})`,
          );
        }
        if (!isCurrent()) return;
        store.getState().showStoredReview(derived, {
          fingerprint,
          engine: document.engine,
          goMode: document.goMode,
          marks: atomStore.get(reportSettingsAtom).marks,
          lines,
          createdAt: document.analyzedAt,
        });
        return;
      }
      try {
        await tauri.reviewCacheReportInvalid("analysis", storedAnalysisKey, null);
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
  }, [
    atomStore,
    documentId,
    inProgress,
    lines,
    playedLine,
    reviewingScoresheet,
    store,
    summary,
    undone,
  ]);

  return null;
}
