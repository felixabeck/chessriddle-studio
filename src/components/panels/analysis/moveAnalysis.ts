import type { EngineOption, ReportPosition } from "@/bindings";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type { ReportGoMode } from "@/state/reportSettings";
import type { LocalEngine } from "@/utils/engines";

/**
 * Has `engine` search a position and the position after one move, as a report does with every move
 * of a game: `[before, after]`, White-relative. `null` when `signal` aborted before the search; an
 * abort during it cancels the native search, whose command then rejects.
 */
export async function analyzeMove({
    tab,
    engine,
    goMode,
    fen,
    uci,
    uciOptions,
    signal,
}: {
    tab: string;
    engine: LocalEngine;
    goMode: ReportGoMode;
    fen: string;
    uci: string;
    uciOptions: EngineOption[];
    signal: AbortSignal;
}): Promise<ReportPosition[] | null> {
    const operationId = await tauri.prepareAnalysis(tab, { signal });
    const cancel = () => {
        tauri.cancelAnalysis(operationId).catch((error: unknown) => {
            warnSafely(
                `move analysis: cancelling ${operationId} failed (${safeFailureContext(error).message})`,
            );
        });
    };
    if (signal.aborted) {
        cancel();
        return null;
    }
    signal.addEventListener("abort", cancel, { once: true });
    try {
        const { positions } = await tauri.analyzeGame(
            operationId,
            tab,
            engine.handle,
            engine.id,
            goMode,
            { annotateNovelties: false, fen, referenceDb: null, moves: [uci] },
            uciOptions,
        );
        return positions;
    } finally {
        signal.removeEventListener("abort", cancel);
    }
}

/** Whether both positions of [`analyzeMove`] hold something to compare. */
export function isAnalyzed([before, after]: readonly ReportPosition[]): boolean {
    return (
        before?.best.length > 0 &&
        after !== undefined &&
        (after.best.length > 0 || after.terminal !== null)
    );
}
