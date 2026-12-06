import { useAtomValue } from "jotai";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { DatabaseHandle } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { markErrorReported } from "@/platform/errors";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useProgress } from "@/hooks/useProgress";
import { useDatabaseWriteRevision } from "@/platform/databaseWrites";
import { isTreeViewDeferred, useSettledTree } from "@/state/deferredTreeView";
import { coverageMinGamesAtom } from "@/state/atoms";
import {
  heldReferenceStatistics,
  referenceStatisticsIdentity,
  requestReferenceStatistics,
  useReferenceStatisticsVersion,
} from "@/state/referenceStatistics";
import { useReferenceResolution } from "./useReferenceResolution";
import { isPrefix } from "@/utils/misc";
import {
  collectStatisticsFens,
  coverageFromStatistics,
  type TreeCoverage,
  type TreeStatistics,
  type TreeStatisticsEntry,
} from "@/utils/repertoire";
import { getBoardState, getMemoizedBoardStateMap } from "@/utils/treeReducer";
import { useTranslation } from "react-i18next";

/**
 * Lifecycle of the reference statistics (coverage and Train weights). "pending" while the selected
 * reference is still being resolved, "absent" without a usable reference database.
 */
export type CoverageStatus = "absent" | "pending" | "loading" | "error" | "success";

/** Reference statistics for coverage and Train weights, including the path to Start. */
export type PracticeStatistics = {
  statisticsResult: TreeCoverage | null;
  statisticsStatus: CoverageStatus;
  coverageMap: Map<string, number> | undefined;
  retryStatistics: () => void;
  /** Percent of the running statistics batch while loading, null without a progress report. */
  loadingProgress: number | null;
  referenceDb: DatabaseHandle | null;
  selectedReference: DatabaseHandle | null;
  /** The reference's content identity in the statistics store, null while there is none. */
  statisticsIdentity: string | null;
};

/** Same entries for every position: the earlier map, so the figures are not computed again. */
function sameStatistics(left: TreeStatistics, right: TreeStatistics) {
  if (left.size !== right.size) return false;
  for (const [fen, entry] of right) if (left.get(fen) !== entry) return false;
  return true;
}

function useStatisticsFailureReport() {
  const { t } = useTranslation();
  const errorTitle = t("Common.Error");
  const errorTitleRef = useRef(errorTitle);
  errorTitleRef.current = errorTitle;
  return useCallback((error: unknown) => notifyUnlessCancelled(errorTitleRef.current, error), []);
}

/** The resolved reference and its identity in the statistics store. */
function useStatisticsReference() {
  const resolution = useReferenceResolution();
  const writes = useDatabaseWriteRevision(resolution.referenceDb);
  const statisticsIdentity =
    resolution.referenceDb && resolution.referenceKey
      ? referenceStatisticsIdentity(resolution.referenceKey, resolution.currencyGeneration, writes)
      : null;
  return { ...resolution, statisticsIdentity };
}

export function usePracticeStatistics(): PracticeStatistics {
  const reportFailure = useStatisticsFailureReport();
  const store = useContext(TreeStateContext)!;
  const { root, headers } = useSettledTree(store);

  const {
    selectedReference,
    referenceDb,
    currencyError,
    currencyPending,
    statisticsIdentity: identity,
  } = useStatisticsReference();
  useEffect(() => {
    if (!currencyError) return;
    reportFailure(currencyError);
    // The Repertoire and Practice panels each resolve the reference: one notice per failure.
    markErrorReported(currencyError);
  }, [currencyError, reportFailure]);

  const minGames = useAtomValue(coverageMinGamesAtom);
  const orientation = useMemo(() => headers.orientation || "white", [headers.orientation]);
  const startPath = useMemo(() => headers.start || [], [headers.start]);
  const boardStateMap = useMemo(() => {
    if (isTreeViewDeferred(store)) return {};
    return getMemoizedBoardStateMap(root, startPath);
  }, [root, startPath, store]);
  const startStateMoves = useMemo(() => {
    const movesMap = new Map<string, Map<string, string>>();
    for (const [fen, entries] of Object.entries(boardStateMap)) {
      const perFenMap = new Map<string, string>();
      for (const { node, path } of entries) {
        if (isPrefix(startPath, path)) {
          for (const child of node.children) {
            if (child.san) {
              perFenMap.set(child.san, getBoardState(child.fen));
            }
          }
        }
      }
      if (perFenMap.size > 0) {
        movesMap.set(fen, perFenMap);
      }
    }
    return movesMap;
  }, [boardStateMap, startPath]);

  // The positions the tree needs under its current Start; a whole-tree walk of the settled tree.
  const neededFens = useMemo(
    () => (isTreeViewDeferred(store) ? null : collectStatisticsFens(root, startPath)),
    [root, startPath, store],
  );

  const query = useReferenceStatisticsQuery(identity, referenceDb, neededFens, false);
  const statistics = query.statistics;

  const statisticsResult = useMemo(
    () =>
      statistics
        ? coverageFromStatistics(
            root,
            orientation,
            statistics,
            minGames,
            startPath,
            startStateMoves,
          )
        : null,
    [statistics, root, orientation, minGames, startPath, startStateMoves],
  );
  const statisticsStatus: CoverageStatus = !selectedReference
    ? "absent"
    : currencyPending
      ? "pending"
      : !referenceDb
        ? "absent"
        : statisticsResult
          ? "success"
          : query.failed
            ? "error"
            : "loading";

  const loading = statisticsStatus === "loading";
  const { item: progressItem } = useProgress(loading ? query.progressId : null);

  return {
    statisticsResult,
    statisticsStatus,
    coverageMap: statisticsResult?.coverageMap,
    retryStatistics: query.retry,
    loadingProgress:
      loading && progressItem && !progressItem.finished ? progressItem.progress : null,
    referenceDb,
    selectedReference,
    statisticsIdentity: identity,
  };
}

/**
 * Reads `fens` from the statistics store and, while it does not hold them all, requests them: the
 * held figures, or this hook's own last answer for a reply the store's bound did not keep. A
 * request that ends without an answer (a failure, or a cancellation this hook did not cause) is a
 * terminal failure until Retry; a new identity or position set starts over.
 */
function useReferenceStatisticsQuery(
  identity: string | null,
  referenceDb: DatabaseHandle | null,
  fens: readonly string[] | null,
  priority: boolean,
) {
  const reportFailure = useStatisticsFailureReport();
  // Every requested position the store holds, re-read whenever its content changes.
  const storeVersion = useReferenceStatisticsVersion();
  const previousHeld = useRef<TreeStatistics | null>(null);
  const held = useMemo(() => {
    void storeVersion;
    const next = identity && fens ? heldReferenceStatistics(identity, fens) : null;
    const previous = previousHeld.current;
    return next && previous && sameStatistics(previous, next) ? previous : next;
  }, [identity, fens, storeVersion]);
  previousHeld.current = held;

  const [retry, setRetry] = useState(0);
  type Outcome = { identity: string; fens: readonly string[]; retry: number } & (
    | { statistics: TreeStatistics }
    | { failed: true }
    | { progressId: string }
  );
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const current =
    outcome !== null &&
    outcome.identity === identity &&
    outcome.fens === fens &&
    outcome.retry === retry
      ? outcome
      : null;
  const statistics = held ?? (current && "statistics" in current ? current.statistics : null);
  const hasStatistics = statistics !== null;

  useEffect(() => {
    if (!identity || !referenceDb || !fens || hasStatistics) return;
    const controller = new AbortController();
    const key = { identity, fens, retry };
    requestReferenceStatistics({
      identity,
      database: referenceDb,
      fens,
      signal: controller.signal,
      priority,
      onFailure: reportFailure,
      onProgressId: (progressId) => {
        if (!controller.signal.aborted) setOutcome({ ...key, progressId });
      },
    })
      .then((result) => {
        if (!controller.signal.aborted) setOutcome({ ...key, statistics: result });
      })
      .catch(() => {
        // A failure was reported by the store; a cancellation this hook did not cause (native,
        // or another identity) also ends here, without a notice, so the panel offers Retry.
        if (!controller.signal.aborted) setOutcome({ ...key, failed: true });
      });
    return () => controller.abort();
  }, [identity, referenceDb, fens, hasStatistics, retry, priority, reportFailure]);

  return {
    statistics,
    failed: !hasStatistics && current !== null && "failed" in current,
    progressId: current && "progressId" in current ? current.progressId : null,
    retry: useCallback(() => setRetry((attempt) => attempt + 1), []),
  };
}

export type PositionStatisticsStatus = "absent" | "loading" | "error" | "success";

/**
 * The reference statistics of one position (the cursor's). Read from the store; when the store
 * does not hold it, a one-position request of its own that a tree request waits for.
 */
export function usePositionStatistics(
  fen: string,
  identity: string | null,
  referenceDb: DatabaseHandle | null,
): { entry: TreeStatisticsEntry | undefined; status: PositionStatisticsStatus; retry: () => void } {
  const boardFen = getBoardState(fen);
  const fens = useMemo(() => [boardFen], [boardFen]);
  const query = useReferenceStatisticsQuery(identity, referenceDb, fens, true);
  const entry = query.statistics?.get(boardFen);
  const status: PositionStatisticsStatus = !identity
    ? "absent"
    : entry
      ? "success"
      : query.failed
        ? "error"
        : "loading";
  return { entry, status, retry: query.retry };
}
