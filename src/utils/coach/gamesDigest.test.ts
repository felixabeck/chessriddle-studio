import { beforeEach, describe, expect, test, vi } from "vitest";
import { ReviewCacheCommandError } from "@/platform/coach";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import {
    buildGamesDigestFromWindows,
    formatDigestGameLine,
    formatDigestWindow,
    loadGamesDigest,
    MAX_GAMES_DIGEST_BYTES,
} from "./gamesDigest";
import { computeCoachInsights } from "./insights";
import type { ReviewedGameSummaryDocument } from "./reviewDocuments";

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

function makeSummary(
    overrides: Partial<ReviewedGameSummaryDocument> = {},
): ReviewedGameSummaryDocument {
    return {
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
        ...overrides,
    };
}

beforeEach(() => {
    vi.resetAllMocks();
});

describe("gamesDigest", () => {
    test("formatDigestGameLine renders all game fields including repertoire departure", () => {
        const line = formatDigestGameLine(
            makeSummary({
                date: "2026.11.25",
                userSide: "black",
                white: "Carlsen",
                black: "Me",
                result: "0-1",
                timeClass: "blitz",
                accuracy: 91.4,
                repertoire: {
                    status: "left",
                    ply: 10,
                    moveNumber: 5,
                    played: "Nf6",
                    expected: ["Nc6", "e6"],
                    fileName: "Sicilian.pgn",
                },
            }),
        );
        expect(line).toContain("2026.11.25");
        expect(line).toContain("Black vs Carlsen");
        expect(line).toContain("0-1");
        expect(line).toContain("blitz");
        expect(line).toContain("91.4%");
        expect(line).toContain("2 mistake(s)");
        expect(line).toContain(
            'left repertoire "Sicilian.pgn" on move 5 (played Nf6, expected Nc6/e6)',
        );
    });

    test("formatDigestWindow handles fewer than 5 games and unclocked games", () => {
        const now = new Date(2026, 10, 29);
        const few = computeCoachInsights({
            summaries: [makeSummary(), makeSummary()],
            filters: { window: "last30", timeClasses: [], side: "all" },
            cut: false,
            now,
        });
        const fewText = formatDigestWindow("Last 30 games", few);
        expect(fewText).toContain("2 reviewed game(s)");
        expect(fewText).toContain("fewer than 5");

        const unclocked = computeCoachInsights({
            summaries: Array.from({ length: 6 }, () =>
                makeSummary({ clockedMoves: 0, timeTroubleMoves: 0, timeTroubleMistakes: 0 }),
            ),
            filters: { window: "last30", timeClasses: [], side: "all" },
            cut: false,
            now,
        });
        const unclockedText = formatDigestWindow("Last 30 games", unclocked);
        expect(unclockedText).toContain("Overall accuracy: 82.5%");
        expect(unclockedText).toContain("games have no clock times");
    });

    test("buildGamesDigestFromWindows returns none when empty, includes all 3 windows, and respects 10 KiB bound", () => {
        const now = new Date(2026, 10, 29);
        expect(buildGamesDigestFromWindows([], [], now)).toEqual({ kind: "none" });

        const sixGames = Array.from({ length: 6 }, (_, i) =>
            makeSummary({
                black: `Player ${i}`,
                date: `2026.11.${String(20 + i).padStart(2, "0")}`,
            }),
        );
        const digest = buildGamesDigestFromWindows(
            [
                { window: "last30", summaries: sixGames, cut: false },
                { window: "last100", summaries: sixGames, cut: false },
                { window: "last12Months", summaries: sixGames, cut: false },
            ],
            sixGames,
            now,
        );
        expect(digest.kind).toBe("text");
        const digestText = digest.kind === "text" ? digest.text : "";
        expect(digestText).toContain("Last 30 games");
        expect(digestText).toContain("Last 100 games");
        expect(digestText).toContain("Last 12 months");
        expect(digestText).toContain("Newest 6 reviewed game(s):");
        expect(new TextEncoder().encode(digestText).length).toBeLessThanOrEqual(
            MAX_GAMES_DIGEST_BYTES,
        );

        // Oversized opponent names still cut cleanly within 10 KiB.
        const hugeGames = Array.from({ length: 20 }, (_, i) =>
            makeSummary({ black: `LongName_${i}_${"x".repeat(600)}` }),
        );
        const cutDigest = buildGamesDigestFromWindows(
            [{ window: "last30", summaries: hugeGames, cut: false }],
            hugeGames,
            now,
        );
        expect(cutDigest.kind).toBe("text");
        const cutText = cutDigest.kind === "text" ? cutDigest.text : "";
        expect(new TextEncoder().encode(cutText).length).toBeLessThanOrEqual(
            MAX_GAMES_DIGEST_BYTES,
        );
        expect(cutText).toContain("cut to fit size limit");
    });

    test("loadGamesDigest returns none on empty cache, unavailable on query failure, and cancelled whenever any window is cancelled regardless of order", async () => {
        mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows: [], cut: false });
        expect(await loadGamesDigest(new Date(2026, 10, 29))).toEqual({ kind: "none" });

        mocks.reviewCacheQueryReviewedWindow.mockRejectedValueOnce(
            new ReviewCacheCommandError("storage"),
        );
        expect(await loadGamesDigest(new Date(2026, 10, 29))).toEqual({ kind: "unavailable" });

        // First window fails with storage error, second window is cancelled -> cancelled wins.
        mocks.reviewCacheQueryReviewedWindow
            .mockRejectedValueOnce(new ReviewCacheCommandError("storage"))
            .mockRejectedValueOnce(new ReviewCacheCommandError("cancelled"))
            .mockResolvedValueOnce({ rows: [], cut: false });
        expect(await loadGamesDigest(new Date(2026, 10, 29))).toEqual({ kind: "cancelled" });
    });
});
