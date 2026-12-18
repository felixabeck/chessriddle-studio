import type { createStore } from "jotai";
import { inScopeCards } from "@/components/files/opening";
import {
    deckAtomFamily,
    timedRunWeightsAtom,
    type TimedRunWeighing,
    type TimedRunWeightFile,
} from "@/state/atoms";
import { fileDeckKey } from "@/state/practiceStorage";
import { subscribeUntil } from "@/state/subscribeUntil";
import type { Position } from "@/utils/practicePosition";
import { validWeight } from "@/utils/practicePosition";
import { applyReachWeights, collectStatisticsFens, type TreeStatistics } from "@/utils/repertoire";
import { getBoardState } from "@/utils/treeReducer";
import { mergedTreeCardKeys, mergedTreeReachWeights } from "./fileDeckSources";

type JotaiStore = ReturnType<typeof createStore>;

/** Whether a file's deck lacks a reach weight its merged tree can give (A9). */
export function fileNeedsWeights(
    document: TimedRunWeightFile["document"],
    positions: readonly Position[],
): boolean {
    const cards = mergedTreeCardKeys(document);
    return (
        cards !== null &&
        inScopeCards(positions).some(
            (position) =>
                validWeight(position.weight) === undefined &&
                cards.has(getBoardState(position.fen)),
        )
    );
}

/** Every position the files' merged trees need reference statistics for, each once. */
export function weightStatisticsFens(files: readonly TimedRunWeightFile[]): string[] {
    const fens = new Set<string>();
    for (const { document } of files) {
        if (!document.tree) continue;
        for (const fen of collectStatisticsFens(document.tree.root, [])) fens.add(fen);
    }
    return [...fens];
}

/** Replaces the weighing of `launchId`; a newer run's is left alone. */
export function updateWeighing(
    store: JotaiStore,
    launchId: string,
    next: TimedRunWeighing | null,
): void {
    if (store.get(timedRunWeightsAtom)?.launchId === launchId) store.set(timedRunWeightsAtom, next);
}

/**
 * Writes weights onto the file's deck as it is now, not as it was when the run started: cards
 * rated meanwhile keep their rating. The deck stays mounted until the write has ended, as an
 * unmount drops a waiting sync. A deck that cannot be read or written keeps its weights.
 */
async function writeDeckWeights(
    store: JotaiStore,
    file: string,
    weights: Map<string, number>,
    signal: AbortSignal,
): Promise<void> {
    const deckAtom = deckAtomFamily(fileDeckKey(file));
    const release = store.sub(deckAtom, () => {});
    try {
        const deck = await subscribeUntil(
            signal,
            (check) => store.sub(deckAtom, check),
            () => {
                const value = store.get(deckAtom);
                return value.status === "loading" || value.status === "write-pending"
                    ? undefined
                    : value;
            },
        );
        if (deck.status !== "ready") return;
        const positions = applyReachWeights(deck.positions, weights);
        if (positions) await store.set(deckAtom, { type: "sync", positions });
    } finally {
        release();
    }
}

/**
 * Finishes a run's weighing once its statistics are held: publishes every file's reach weights for
 * the run's order first, then writes them into the decks, then drops the files.
 */
export async function completeTimedRunWeights(
    store: JotaiStore,
    launchId: string,
    files: readonly TimedRunWeightFile[],
    statistics: TreeStatistics,
    signal: AbortSignal,
): Promise<void> {
    const weights = new Map<string, Map<string, number>>();
    for (const { file, document } of files) {
        // One tree at a time: the user is training while this runs.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (signal.aborted) return;
        const computed = mergedTreeReachWeights(document, statistics);
        if (computed) weights.set(file, computed);
    }
    updateWeighing(store, launchId, { launchId, files, weights });
    for (const [file, computed] of weights) {
        await writeDeckWeights(store, file, computed, signal);
        if (signal.aborted) return;
    }
    updateWeighing(store, launchId, { launchId, files: [], weights });
}
