import { useEffect, useRef } from "react";
import type { PracticeDeckValue } from "@/state/practiceStorage";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import { applyReachWeights, reachWeightsChange, type TreeStatistics } from "@/utils/repertoire";
import { mergedTreeReachWeights } from "./fileDeckSources";
import type { UseDeckSyncResult } from "./useDeckSync";

export type UseDeckWeightsParams = {
    /** The file's document: weights come from its merged tree, never from one game's. */
    document: RepertoireDocument | null;
    deck: PracticeDeckValue;
    setDeck: UseDeckSyncResult["setDeck"];
    /** Reference statistics of the merged tree's positions (`useMergedTreeStatistics`). */
    statistics: TreeStatistics | null;
};

/**
 * Reach weights of the file deck (A9): computed on the merged tree under the repertoire's colour,
 * with no Start, and written only onto cards that are cards of that tree; every other card (a
 * game of the other colour, another start) keeps its stored weight. Without a merged tree no
 * weight is written.
 */
export function useDeckWeights({ document, deck, setDeck, statistics }: UseDeckWeightsParams) {
    const setDeckRef = useRef(setDeck);
    setDeckRef.current = setDeck;

    useEffect(() => {
        if (deck.status !== "ready" || !statistics) return;
        const weights = mergedTreeReachWeights(document, statistics);
        if (!weights) return;

        if (!reachWeightsChange(deck.positions, weights)) return;

        setDeckRef.current((previous) => {
            if (previous.status !== "ready") return previous;
            const updated = applyReachWeights(previous.positions, weights);
            return updated ? { ...previous, positions: updated } : previous;
        });
    }, [document, deck.status, deck.positions, statistics]);
}
