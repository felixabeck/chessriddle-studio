import { useAtomValue } from "jotai";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { DatabaseHandle } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { markErrorReported } from "@/platform/errors";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useProgress } from "@/hooks/useProgress";
import { isBuildingSearchIndex } from "@/components/panels/database/SearchIndexNotice";
import { useDatabaseWriteRevision } from "@/platform/databaseWrites";
import { isTreeViewDeferred, useSettledTree } from "@/state/deferredTreeView";
import { coverageMinGamesAtom } from "@/state/atoms";
import {
  heldReferenceStatistics,
  referenceStatisticsIdentity,
  retryStatistics,
  setStatisticsDemand,
  statisticsDemandState,
  type StatisticsDemandKind,
  useReferenceStatisticsVersion,
} from "@/state/referenceStatistics";
import { useReferenceResolution } from "./useReferenceResolution";
import { isPrefix } from "@/utils/misc";
import {
  collectStatisticsFens,
  coverageByPosition,
  coverageOverTree,
  type PositionCoverage,
  type TreeCoverage,
  type TreeStatistics,
  type TreeStatisticsEntry,
} from "@/utils/repertoire";
import { getBoardState, getMemoizedBoardStateMap, type TreeNode } from "@/utils/treeReducer";
import { useTranslation } from "react-i18next";

/**
 * Lifecycle of the tab's reference statistics (coverage). "pending" while the selected
 * reference is still being resolved, "absent" without a usable reference database. "refreshing"
 * while positions an edit added load: the figures are the last complete ones, laid over the
 * current tree (its new positions have none), and are shown marked as being updated.
 */
export type CoverageStatus = "absent" | "pending" | "loading" | "refreshing" | "error" | "success";

/** The tab's reference statistics for coverage, including the path to Start. */
export type PracticeStatistics = {
  statisticsResult: TreeCoverage | null;
  statisticsStatus: CoverageStatus;
  coverageMap: Map<string, number> | undefined;
  retryStatistics: () => void;
  /** Percent of the running statistics batch while loading or refreshing, null without a report. */
  loadingProgress: number | null;
  /** The statistics wait for the reference database's search index to be built. */
  indexing: boolean;
  referenceDb: DatabaseHandle | null;
  selectedReference: DatabaseHandle | null;
  /** The reference's content identity in the statistics store, null while there is none. */
  statisticsIdentity: string | null;
};

/** Per-position coverage with the statistics it was computed from and what it was computed for. */
type ComputedCoverage = { key: string; statistics: TreeStatistics; byPosition: PositionCoverage };

/**
 * The last complete figures of each tree store, so a panel mounted again keeps showing them while
 * new positions load: after an import or Add lines writes the file, the tree tab waits for the
 * file and mounts its panels again (f-20261212-07, d-20261208-04). One entry per live store.
 */
const lastCompleteByStore = new WeakMap<object, ComputedCoverage>();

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

/** The resolved reference and its identity in the statistics store; a currency failure is reported. */
function useStatisticsReference() {
  const reportFailure = useStatisticsFailureReport();
  const resolution = useReferenceResolution();
  const { currencyError } = resolution;
  useEffect(() => {
    if (!currencyError) return;
    reportFailure(currencyError);
    // The Repertoire and Practice panels each resolve the reference: one notice per failure.
    markErrorReported(currencyError);
  }, [currencyError, reportFailure]);
  const writes = useDatabaseWriteRevision(resolution.referenceDb);
  const statisticsIdentity =
    resolution.referenceDb && resolution.referenceKey
      ? referenceStatisticsIdentity(resolution.referenceKey, resolution.currencyGeneration, writes)
      : null;
  return { ...resolution, statisticsIdentity };
}

/**
 * The tab's coverage statistics, under `orientation`: the colour the tab's game is trained in (its
 * own `Orientation`, else the repertoire's), the same colour its cards are placed under.
 */
export function usePracticeStatistics(orientation: "white" | "black"): PracticeStatistics {
  const store = useContext(TreeStateContext)!;
  const { root, headers, documentId } = useSettledTree(store);

  const {
    selectedReference,
    referenceDb,
    currencyPending,
    statisticsIdentity: identity,
  } = useStatisticsReference();

  const minGames = useAtomValue(coverageMinGamesAtom);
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

  // The tree document for a first load: an import can replace the root keeping `documentId`.
  const rootState = getBoardState(root.fen);
  const document = useMemo(() => JSON.stringify([documentId, rootState]), [documentId, rootState]);
  const query = useReferenceStatisticsQuery(identity, referenceDb, neededFens, "tree", document);
  const statistics = query.statistics;

  // What the figures were computed for: older figures are shown only for the same reference,
  // document, side, threshold and Start (d-20261208-04).
  const figuresKey = useMemo(
    () => JSON.stringify([identity, document, orientation, minGames, startPath]),
    [identity, document, orientation, minGames, startPath],
  );
  const complete = useMemo<ComputedCoverage | null>(
    () =>
      statistics
        ? {
            key: figuresKey,
            statistics,
            byPosition: coverageByPosition(orientation, statistics, minGames, startStateMoves),
          }
        : null,
    [statistics, figuresKey, orientation, minGames, startStateMoves],
  );
  // The last complete figures, kept while new positions load (and across a Retry).
  const lastComplete = useRef<ComputedCoverage | null>(null);
  if (complete) {
    lastComplete.current = complete;
    lastCompleteByStore.set(store, complete);
  }
  // A panel mounted again starts from the store's last figures.
  lastComplete.current ??= lastCompleteByStore.get(store) ?? null;
  // Not while a file install defers the tree: no figures are derived from a retained tree.
  const older =
    !complete && !query.failed && neededFens !== null && lastComplete.current?.key === figuresKey
      ? lastComplete.current
      : null;
  const shown = complete ?? older;
  // Mounted while a file install still defers the tree: no figures come from the retained tree,
  // but the store's figures for this document are being updated, not loaded for the first time.
  const updatingDeferred =
    !complete && !query.failed && neededFens === null && lastComplete.current?.key === figuresKey;
  const statisticsResult = useMemo(
    () => (shown ? coverageOverTree(root, startPath, shown.byPosition, shown.statistics) : null),
    [shown, root, startPath],
  );
  const statisticsStatus: CoverageStatus = !selectedReference
    ? "absent"
    : currencyPending
      ? "pending"
      : !referenceDb
        ? "absent"
        : complete
          ? "success"
          : query.failed
            ? "error"
            : older || updatingDeferred
              ? "refreshing"
              : "loading";

  const loading = statisticsStatus === "loading" || statisticsStatus === "refreshing";
  const { item: progressItem } = useProgress(loading ? query.progressId : null);

  return {
    statisticsResult,
    statisticsStatus,
    coverageMap: statisticsResult?.coverageMap,
    retryStatistics: query.retry,
    loadingProgress:
      loading && progressItem && !progressItem.finished ? progressItem.progress : null,
    indexing: loading && isBuildingSearchIndex(progressItem),
    referenceDb,
    selectedReference,
    statisticsIdentity: identity,
  };
}

/**
 * Reads `fens` from the statistics store and declares them as this hook's demand: the store fetches
 * what it does not hold (one scan at a time, edits coalesced, d-20261208-05). The demand is replaced
 * when the positions change and removed on unmount, so an edit or a cursor move never cancels a
 * running scan whose positions are still wanted. A failed batch is a failure until Retry; a new
 * identity starts over.
 */
function useReferenceStatisticsQuery(
  identity: string | null,
  referenceDb: DatabaseHandle | null,
  fens: readonly string[] | null,
  kind: StatisticsDemandKind,
  document: string | null,
) {
  const reportFailure = useStatisticsFailureReport();
  const [consumer] = useState(() => ({}));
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

  useEffect(() => {
    setStatisticsDemand(
      consumer,
      identity && referenceDb && fens
        ? { identity, database: referenceDb, fens, kind, document, onFailure: reportFailure }
        : null,
    );
  }, [consumer, identity, referenceDb, fens, kind, document, reportFailure]);
  // Only an unmount removes the demand: a change replaces it above without a gap in between.
  useEffect(() => () => setStatisticsDemand(consumer, null), [consumer]);

  const state = useMemo(() => {
    void storeVersion;
    return identity && fens ? statisticsDemandState(consumer, identity, fens) : null;
  }, [consumer, identity, fens, storeVersion]);

  return {
    statistics: held,
    failed: held === null && state?.failed === true,
    progressId: held === null ? (state?.progressId ?? null) : null,
    retry: retryStatistics,
  };
}

/**
 * The reference statistics of given positions (a stable array) for the weights: a demand of its
 * own. Null until all are held; `failed` while a failed read waits for Retry, `absent` without a
 * usable reference database.
 */
export function useStatisticsOf(
  fens: readonly string[] | null,
  documentKey: string | null,
): { statistics: TreeStatistics | null; failed: boolean; absent: boolean } {
  const { referenceDb, currencyPending, statisticsIdentity: identity } = useStatisticsReference();
  const query = useReferenceStatisticsQuery(identity, referenceDb, fens, "tree", documentKey);
  return {
    statistics: query.statistics,
    failed: query.failed,
    absent: !currencyPending && !referenceDb,
  };
}

/**
 * The reference statistics of a file's merged tree, for the Train weights (A9): a demand of its
 * own beside the tab's coverage query, for the merged tree's positions. Null until all are held.
 */
export function useMergedTreeStatistics(
  mergedRoot: TreeNode | null,
  documentKey: string | null,
): TreeStatistics | null {
  const fens = useMemo(
    () => (mergedRoot ? collectStatisticsFens(mergedRoot, []) : null),
    [mergedRoot],
  );
  return useStatisticsOf(fens, documentKey).statistics;
}

export type PositionStatisticsStatus = "absent" | "loading" | "error" | "success";

/**
 * The reference statistics of one position (the cursor's): from the store, or read at once when it
 * does not hold it (taking the tree's missing positions along; on a first load alone and first).
 */
export function usePositionStatistics(
  fen: string,
  identity: string | null,
  referenceDb: DatabaseHandle | null,
): { entry: TreeStatisticsEntry | undefined; status: PositionStatisticsStatus; retry: () => void } {
  const boardFen = getBoardState(fen);
  const fens = useMemo(() => [boardFen], [boardFen]);
  const query = useReferenceStatisticsQuery(identity, referenceDb, fens, "cursor", null);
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
