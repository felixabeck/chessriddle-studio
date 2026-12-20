import type { ReferenceCountsSource } from "@/components/panels/practice/useReferenceResolution";
import { errorUnlessCancelled, safeFailureContext, warnSafely } from "@/platform/errors";
import type { PreparationReference } from "@/state/atoms";
import type { IndexedRepertoireFile } from "@/state/repertoireIndex";
import { opponentToMovePositions } from "@/utils/preparationGraph";
import type { PreparationColor } from "@/utils/preparationNotation";
import { fetchBatchCounts } from "@/utils/repertoire";

/**
 * Counts how often each reply is played in general where the opponent is to move. A failure is
 * logged and is a result; only an abort is thrown.
 */
export async function countPreparationReference(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
    reference: ReferenceCountsSource,
    signal: AbortSignal,
): Promise<PreparationReference> {
    try {
        const counts = await fetchBatchCounts(
            opponentToMovePositions(files, opponentColor),
            reference.file,
            signal,
            `opponent-prep-reference:${crypto.randomUUID()}`,
        );
        signal.throwIfAborted();
        return { status: "ready", key: reference.key, counts };
    } catch (error) {
        signal.throwIfAborted();
        if (errorUnlessCancelled(error)) {
            warnSafely(
                `The general frequencies for a preparation could not be counted: ${safeFailureContext(error).message}`,
            );
        }
        return { status: "failed" };
    }
}
