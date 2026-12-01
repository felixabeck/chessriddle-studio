import { useEffect, useRef } from "react";
import type { PracticeDeckValue } from "@/state/practiceStorage";
import { applyReachWeights, computeReachWeights, reachWeightsChange } from "@/utils/repertoire";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";
import type { PracticeStatistics } from "./usePracticeStatistics";
import type { UseDeckSyncResult } from "./useDeckSync";

export type UseDeckWeightsParams = {
    root: TreeNode;
    headers: GameHeaders;
    /** A deferred file install, or a settled tree behind the store: no weights are written. */
    treeNotReady: boolean;
    deck: PracticeDeckValue;
    setDeck: UseDeckSyncResult["setDeck"];
    statistics: PracticeStatistics;
};

export function useDeckWeights({
    root,
    headers,
    treeNotReady,
    deck,
    setDeck,
    statistics,
}: UseDeckWeightsParams) {
    const setDeckRef = useRef(setDeck);
    setDeckRef.current = setDeck;

    useEffect(() => {
        if (treeNotReady) return;
        if (deck.status !== "ready") return;
        if (statistics.statisticsStatus !== "success" || !statistics.statisticsResult) return;

        const orientation = headers.orientation || "white";
        const startPath = headers.start || [];
        const weights = computeReachWeights(
            root,
            orientation,
            startPath,
            statistics.statisticsResult.dbMovesMap,
        );
        if (!weights) return;

        if (!reachWeightsChange(deck.positions, weights)) return;

        setDeckRef.current((previous) => {
            if (previous.status !== "ready") return previous;
            const updated = applyReachWeights(previous.positions, weights);
            return updated ? { ...previous, positions: updated } : previous;
        });
    }, [
        root,
        headers,
        treeNotReady,
        deck.status,
        deck.positions,
        statistics.statisticsStatus,
        statistics.statisticsResult,
    ]);
}
