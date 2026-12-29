import type { GameAnalysis } from "@/bindings";
import { reviewCacheErrorCode } from "@/platform/coach";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type { ReportGoMode } from "@/state/reportSettings";
import { deriveReport, REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { type TreeNode, treeIteratorPlayedLine } from "@/utils/treeReducer";
import {
    buildStoredAnalysisDocument,
    computeAnalysisKeyFromRoot,
    computeStoredAnalysisKey,
} from "./reviewDocuments";

/**
 * Keeps a report the user ran as its game's stored review, in place of an older one, so the game
 * opens with it next time. What Insights and the Coach read of the game becomes due with it, for the
 * reviewer's next pass. The report on the board does not depend on it: a failure is only logged.
 */
export async function storeUserReport(
    root: TreeNode,
    result: GameAnalysis,
    run: { engine: string; goMode: ReportGoMode; createdAt: number },
): Promise<void> {
    let storedAnalysisKey: string;
    let wholeLineKey: string;
    let document: string;
    try {
        const nodes = Array.from(treeIteratorPlayedLine(root), ({ node }) => node);
        document = JSON.stringify(
            buildStoredAnalysisDocument({
                derived: deriveReport(result.positions, nodes),
                engine: run.engine,
                goMode: run.goMode,
                analyzedAt: run.createdAt,
            }),
        );
        storedAnalysisKey = await computeStoredAnalysisKey(root);
        wholeLineKey = await computeAnalysisKeyFromRoot(root);
    } catch (error) {
        warnSafely(
            `Report could not be prepared for storage (${safeFailureContext(error).message})`,
        );
        return;
    }
    try {
        await tauri.reviewCachePutAnalysis(
            storedAnalysisKey,
            REVIEW_RULES_VERSION,
            document,
            wholeLineKey,
        );
    } catch (error) {
        warnSafely(`Storing the report failed (${reviewCacheErrorCode(error)})`);
    }
}
