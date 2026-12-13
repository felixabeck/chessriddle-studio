import type { DatabaseHandle } from "@/bindings";
import { inScopeCards } from "@/components/files/opening";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import type { Position } from "@/utils/practicePosition";
import { validWeight } from "@/utils/practicePosition";
import { applyReachWeights, fetchTreesStatistics } from "@/utils/repertoire";
import { mergedTreeReachWeights } from "./fileDeckSources";

/** One repertoire file of a timed run: its file deck's cards and its document. */
export type TimedRunPrepareFile = {
    file: string;
    positions: Position[];
    document: RepertoireDocument;
};

export type TimedRunPrepareDeps = {
    writeDeck: (file: string, positions: Position[]) => Promise<void>;
    fetchStatistics?: typeof fetchTreesStatistics;
};

export type TimedRunPrepareResult =
    | { status: "aborted" }
    | { status: "ready"; statsFailed: boolean; statsError?: unknown };

export function isAbortError(error: unknown): boolean {
    return error instanceof DOMException
        ? error.name === "AbortError"
        : error instanceof Error && error.name === "AbortError";
}

function deckNeedsWeights(positions: readonly Position[]): boolean {
    return inScopeCards(positions).some((position) => validWeight(position.weight) === undefined);
}

/**
 * Writes the reach weights a timed run orders by (A9): for each file whose deck still lacks some,
 * from the reference statistics of the file's merged tree, onto that tree's cards only. A file
 * without a merged tree gets none.
 */
export async function prepareTimedRunWeights(options: {
    files: readonly TimedRunPrepareFile[];
    referenceDb: DatabaseHandle;
    signal: AbortSignal;
    deps: TimedRunPrepareDeps;
}): Promise<TimedRunPrepareResult> {
    const fetchStatistics = options.deps.fetchStatistics ?? fetchTreesStatistics;
    const needingWeights = options.files.flatMap((file) =>
        file.document.status === "ready" && file.document.tree && deckNeedsWeights(file.positions)
            ? [{ ...file, root: file.document.tree.root }]
            : [],
    );
    if (needingWeights.length === 0) return { status: "ready", statsFailed: false };

    let statistics;
    try {
        statistics = await fetchStatistics(
            needingWeights.map((file) => ({ root: file.root, startPath: [] })),
            options.referenceDb,
            options.signal,
        );
    } catch (error) {
        if (isAbortError(error) || options.signal.aborted) return { status: "aborted" };
        return { status: "ready", statsFailed: true, statsError: error };
    }
    if (options.signal.aborted) return { status: "aborted" };

    for (const file of needingWeights) {
        if (options.signal.aborted) return { status: "aborted" };
        const weights = mergedTreeReachWeights(file.document, statistics);
        if (!weights) continue;
        const updated = applyReachWeights(file.positions, weights);
        if (!updated) continue;
        try {
            await options.deps.writeDeck(file.file, updated);
        } catch (error) {
            if (isAbortError(error) || options.signal.aborted) return { status: "aborted" };
        }
        if (options.signal.aborted) return { status: "aborted" };
    }
    return { status: "ready", statsFailed: false };
}
