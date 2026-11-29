import type { ReviewedWindowQuery, ReviewPlatform } from "@/bindings";
import { reviewCacheErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import {
    parseStoredGameSummaryDocument,
    type ReviewedGameSummaryDocument,
} from "./reviewDocuments";

/**
 * Both players' ratings and the platform of a reviewed game as read from its cache row; each is
 * null when the row has none (unlike a listing's `ReviewGameFacts`, whose platform is known).
 */
export interface StoredReviewGameFacts {
    userRating: number | null;
    opponentRating: number | null;
    platform: ReviewPlatform | null;
}

export interface ValidatedReviewedGameItem {
    sourceId: string;
    contentId: string;
    rowNumberHint: number;
    summary: ReviewedGameSummaryDocument;
    facts: StoredReviewGameFacts;
}

export type ValidatedWindowResult =
    | {
          status: "ok";
          items: ValidatedReviewedGameItem[];
          cut: boolean;
          reportInvalidError: string | null;
          cacheUnavailable: boolean;
      }
    | { status: "cancelled" }
    | { status: "error"; code: string; cacheUnavailable: boolean };

/**
 * Shared reviewed-window query + validation + invalid-document reporting helper (O6, O8, O9, C3).
 * Used by the Coach page (Insights and Reviewed games cards) and the personal Coach games digest
 * so invalid/outdated rows are reported through one path.
 */
export async function fetchValidReviewedWindow(
    query: ReviewedWindowQuery,
): Promise<ValidatedWindowResult> {
    let result;
    try {
        result = await tauri.reviewCacheQueryReviewedWindow(query);
    } catch (error) {
        const code = reviewCacheErrorCode(error);
        if (code === "cancelled") return { status: "cancelled" };
        return { status: "error", code, cacheUnavailable: code === "unavailable" };
    }

    const items: ValidatedReviewedGameItem[] = [];
    let reportInvalidError: string | null = null;
    let cacheUnavailable = false;
    let reportInvalidFailureCount = 0;
    let reportInvalidFailureCode: string | null = null;
    let stopReportingInvalid = false;

    for (const row of result.rows) {
        const parsed = parseStoredGameSummaryDocument(row.document);
        if (parsed && parsed.state === "reviewed" && parsed.rulesVersion === REVIEW_RULES_VERSION) {
            items.push({
                sourceId: row.sourceId,
                contentId: row.contentId,
                rowNumberHint: row.rowNumberHint,
                summary: parsed,
                facts: {
                    userRating: row.userRating ?? null,
                    opponentRating: row.opponentRating ?? null,
                    platform: row.platform ?? null,
                },
            });
        } else if (!stopReportingInvalid) {
            try {
                await tauri.reviewCacheReportInvalid("gameSummary", row.contentId, row.sourceId);
            } catch (error) {
                const code = reviewCacheErrorCode(error);
                if (code === "cancelled") continue;
                reportInvalidFailureCount += 1;
                reportInvalidFailureCode = code;
                if (code === "unavailable") {
                    cacheUnavailable = true;
                    reportInvalidError = code;
                    stopReportingInvalid = true;
                } else if (code === "storage" && reportInvalidError === null) {
                    reportInvalidError = code;
                }
            }
        }
    }

    if (reportInvalidFailureCount > 0) {
        warnSafely(
            `coach: failed to report ${reportInvalidFailureCount} invalid game ${reportInvalidFailureCount === 1 ? "summary" : "summaries"} (${reportInvalidFailureCode ?? "unknown"})`,
        );
    }

    return {
        status: "ok",
        items,
        cut: result.cut,
        reportInvalidError,
        cacheUnavailable,
    };
}
