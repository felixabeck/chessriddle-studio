import { beforeEach, describe, expect, test, vi } from "vitest";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import type { ReviewedGameSummaryDocument } from "./reviewDocuments";
import { fetchValidReviewedWindow } from "./reviewedWindow";

const mocks = vi.hoisted(() => ({
    reviewCacheQueryReviewedWindow: vi.fn(),
    reviewCacheReportInvalid: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        reviewCacheQueryReviewedWindow: mocks.reviewCacheQueryReviewedWindow,
        reviewCacheReportInvalid: mocks.reviewCacheReportInvalid,
    },
}));

const summary: ReviewedGameSummaryDocument = {
    state: "reviewed",
    rulesVersion: REVIEW_RULES_VERSION,
    analysisKey: "a".repeat(64),
    date: "2026.11.20",
    dateKey: "20261120",
    time: "12:00:00",
    white: "Me",
    black: "Opponent",
    userSide: "white",
    result: "1-0",
    timeControl: "600+0",
    timeClass: "rapid",
    plyCount: 60,
    accuracy: 82.5,
    phaseAccuracy: { opening: 88, middlegame: 80, endgame: 78 },
    mistakesByKind: {
        allowsMate: 0,
        missesMate: 0,
        losesMaterial: 1,
        missesMaterial: 0,
        missesWin: 0,
        decisive: 1,
        other: 0,
    },
    mistakesByPhase: { opening: 0, middlegame: 1, endgame: 1 },
    clockedMoves: 30,
    timeTroubleMoves: 4,
    timeTroubleMistakes: 1,
    repertoire: { status: "none" },
};

beforeEach(() => {
    vi.resetAllMocks();
});

describe("fetchValidReviewedWindow", () => {
    test("copies the row's ratings and platform into the item's facts and reads absent keys as null", async () => {
        mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({
            rows: [
                {
                    sourceId: "database:mine.db3",
                    contentId: "1".repeat(64),
                    rowNumberHint: 1,
                    document: JSON.stringify(summary),
                    userRating: 1850,
                    opponentRating: 2010,
                    platform: "lichess",
                },
                {
                    sourceId: "database:mine.db3",
                    contentId: "2".repeat(64),
                    rowNumberHint: 2,
                    document: JSON.stringify(summary),
                },
                {
                    sourceId: "database:mine.db3",
                    contentId: "3".repeat(64),
                    rowNumberHint: 3,
                    document: JSON.stringify(summary),
                    userRating: null,
                    opponentRating: 1500,
                    platform: null,
                },
            ],
            cut: false,
        });
        const result = await fetchValidReviewedWindow({
            rulesVersion: REVIEW_RULES_VERSION,
            mode: { kind: "count", count: 30 },
            timeClasses: [],
            userSide: null,
        });
        expect(result.status).toBe("ok");
        const items = result.status === "ok" ? result.items : [];
        expect(items.map((item) => item.facts)).toEqual([
            { userRating: 1850, opponentRating: 2010, platform: "lichess" },
            { userRating: null, opponentRating: null, platform: null },
            { userRating: null, opponentRating: 1500, platform: null },
        ]);
        expect(items[0].summary).toEqual(summary);
    });
});
