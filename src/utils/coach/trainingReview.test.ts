import { describe, expect, test } from "vitest";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import {
    buildRatingHistoryByLabel,
    buildTrainingFactsBlock,
    computeMonthlyAreaTarget,
    computeReviewOffers,
    parseTrainingReviewFacts,
    serializeTrainingReviewFacts,
    sumOwnGamesForReview,
    TRAINING_MAX_REVIEW_ANSWER_BYTES,
    TRAINING_MAX_REVIEW_RATING_LINES,
    TRAINING_MAX_REVIEW_RATING_VALUE,
    validateTrainingReviewDraft,
} from "./trainingReview";
import { isFullReviewDateKey } from "./reviewDocuments";

function makeReviewedSummaryJson(overrides: {
    dateKey: string | null;
    state?: "reviewed" | "skipped";
    rulesVersion?: number;
    allowsMate?: number;
    losesMaterial?: number;
    other?: number;
}): string {
    if (overrides.state === "skipped") {
        return JSON.stringify({
            state: "skipped",
            rulesVersion: overrides.rulesVersion ?? REVIEW_RULES_VERSION,
            reason: "tooShort",
            plyCount: 4,
        });
    }
    return JSON.stringify({
        state: "reviewed",
        rulesVersion: overrides.rulesVersion ?? REVIEW_RULES_VERSION,
        analysisKey: "a".repeat(64),
        date: "2026.10.28",
        dateKey: overrides.dateKey,
        time: null,
        white: "Alice",
        black: "Bob",
        userSide: "white",
        result: "1-0",
        timeControl: "600+0",
        timeClass: "rapid",
        plyCount: 40,
        accuracy: 85,
        phaseAccuracy: { opening: 90, middlegame: 82, endgame: 80 },
        mistakesByKind: {
            allowsMate: overrides.allowsMate ?? 0,
            missesMate: 0,
            losesMaterial: overrides.losesMaterial ?? 0,
            missesMaterial: 0,
            missesWin: 0,
            decisive: 0,
            other: overrides.other ?? 0,
        },
        mistakesByPhase: { opening: 0, middlegame: 1, endgame: 0 },
        clockedMoves: 0,
        timeTroubleMoves: 0,
        timeTroubleMistakes: 0,
        repertoire: { status: "unknown" },
    });
}

describe("computeReviewOffers", () => {
    const today = "2026-11-29"; // Sunday; last ended Mon-Sun week is 2026-11-16..2026-11-22, last month 2026-10-01..2026-10-31.

    test("offers nothing when no plan and no session notes exist", () => {
        const offers = computeReviewOffers({
            today,
            facts: {
                planExists: false,
                firstWeekday: 1,
                newestWeeklyEndDate: null,
                newestMonthlyEndDate: null,
                hasWeekSessionNote: false,
                hasMonthSessionNote: false,
            },
        });
        expect(offers.weekly).toBeNull();
        expect(offers.monthly).toBeNull();
    });

    test("offers both when plan exists and no reviews recorded yet", () => {
        const offers = computeReviewOffers({
            today,
            facts: {
                planExists: true,
                firstWeekday: 1,
                newestWeeklyEndDate: null,
                newestMonthlyEndDate: null,
                hasWeekSessionNote: false,
                hasMonthSessionNote: false,
            },
        });
        expect(offers.weekly).toEqual({
            periodKind: "week",
            startDate: "2026-11-16",
            endDate: "2026-11-22",
        });
        expect(offers.monthly).toEqual({
            periodKind: "month",
            startDate: "2026-10-01",
            endDate: "2026-10-31",
        });
    });

    test("offers only the period that has a session note when no plan exists", () => {
        const offers = computeReviewOffers({
            today,
            facts: {
                planExists: false,
                firstWeekday: 1,
                newestWeeklyEndDate: null,
                newestMonthlyEndDate: null,
                hasWeekSessionNote: true,
                hasMonthSessionNote: false,
            },
        });
        expect(offers.weekly).not.toBeNull();
        expect(offers.monthly).toBeNull();
    });

    test("does not offer when last ended period is already reviewed or skipped", () => {
        const offers = computeReviewOffers({
            today,
            facts: {
                planExists: true,
                firstWeekday: 1,
                newestWeeklyEndDate: "2026-11-22",
                newestMonthlyEndDate: "2026-10-31",
                hasWeekSessionNote: true,
                hasMonthSessionNote: true,
            },
        });
        expect(offers.weekly).toBeNull();
        expect(offers.monthly).toBeNull();
    });

    test("does not offer when a newer review exists after a first-weekday change", () => {
        // Suppose user switched firstWeekday from Sunday (7) to Monday (1):
        // Under Sunday start, they already reviewed up to 2026-11-28.
        // Under Monday start, last ended week ends 2026-11-22 <= 2026-11-28 -> no offer.
        const offers = computeReviewOffers({
            today,
            facts: {
                planExists: true,
                firstWeekday: 1,
                newestWeeklyEndDate: "2026-11-28",
                newestMonthlyEndDate: "2026-10-31",
                hasWeekSessionNote: true,
                hasMonthSessionNote: true,
            },
        });
        expect(offers.weekly).toBeNull();
    });
});

describe("computeMonthlyAreaTarget & buildTrainingFactsBlock", () => {
    test("multiplies weekly target by weeks ending in the month", () => {
        // Nov 2026 has 5 Sundays (Nov 1, 8, 15, 22, 29), so 5 Mon-Sun weeks end in Nov 2026.
        expect(computeMonthlyAreaTarget(120, "2026-11-01", 1)).toBe(600);
        // Oct 2026 has 4 Sundays (Oct 4, 11, 18, 25).
        expect(computeMonthlyAreaTarget(120, "2026-10-01", 1)).toBe(480);
        expect(computeMonthlyAreaTarget(null, "2026-11-01", 1)).toBeNull();
    });

    test("buildTrainingFactsBlock computes monthly targets as weeklyTarget * weeksEndingInMonth", () => {
        const block = buildTrainingFactsBlock({
            summary: {
                byArea: [
                    { areaId: "a1", minutes: 450 },
                    { areaId: "a2", minutes: 200 },
                ],
                withoutAreaMinutes: 30,
                totalMinutes: 680,
                sessionCount: 12,
                doneTaskCount: 0,
            },
            areas: [
                {
                    id: "a1",
                    name: "Tactics",
                    weeklyTargetMinutes: 120,
                    activities: [],
                    sortOrder: 0,
                },
                {
                    id: "a2",
                    name: "Openings",
                    weeklyTargetMinutes: null,
                    activities: [],
                    sortOrder: 1,
                },
            ],
            periodKind: "month",
            startDate: "2026-11-01",
            firstWeekday: 1,
        });
        expect(block).toEqual({
            status: "ok",
            areas: [
                { name: "Tactics", minutes: 450, targetMinutes: 600 },
                { name: "Openings", minutes: 200, targetMinutes: null },
            ],
            withoutAreaMinutes: 30,
            totalMinutes: 680,
            sessionCount: 12,
        });
    });
});

describe("sumOwnGamesForReview", () => {
    test("handles zero games, one game, many games, and cut flag", () => {
        expect(sumOwnGamesForReview([], false)).toEqual({
            gameCount: 0,
            mistakesByKind: {
                allowsMate: 0,
                missesMate: 0,
                losesMaterial: 0,
                missesMaterial: 0,
                missesWin: 0,
                decisive: 0,
                other: 0,
            },
            cut: false,
        });

        const one = sumOwnGamesForReview(
            [{ document: makeReviewedSummaryJson({ dateKey: "20261118", allowsMate: 2 }) }],
            false,
        );
        expect(one.gameCount).toBe(1);
        expect(one.mistakesByKind.allowsMate).toBe(2);

        const many = sumOwnGamesForReview(
            [
                {
                    document: makeReviewedSummaryJson({
                        dateKey: "20261116",
                        allowsMate: 1,
                        losesMaterial: 2,
                    }),
                },
                {
                    document: makeReviewedSummaryJson({
                        dateKey: "20261122",
                        losesMaterial: 1,
                        other: 3,
                    }),
                },
            ],
            true,
        );
        expect(many.gameCount).toBe(2);
        expect(many.mistakesByKind.allowsMate).toBe(1);
        expect(many.mistakesByKind.losesMaterial).toBe(3);
        expect(many.mistakesByKind.other).toBe(3);
        expect(many.cut).toBe(true);
    });

    test("skips partial date keys in cross-month and cross-year ranges, invalid JSON, and skipped games (difference 4)", () => {
        expect(isFullReviewDateKey("20261118")).toBe(true);
        expect(isFullReviewDateKey("20261100")).toBe(false);
        expect(isFullReviewDateKey("20260000")).toBe(false);
        expect(isFullReviewDateKey("20260015")).toBe(false);
        expect(isFullReviewDateKey(null)).toBe(false);

        const result = sumOwnGamesForReview(
            [
                { document: makeReviewedSummaryJson({ dateKey: "20261028", allowsMate: 1 }) },
                // Cross-month partial key: "20261026" <= "20261100" <= "20261101"
                { document: makeReviewedSummaryJson({ dateKey: "20261100", allowsMate: 9 }) },
                // Cross-year partial key: "20251229" <= "20260000" <= "20260104"
                { document: makeReviewedSummaryJson({ dateKey: "20260000", allowsMate: 9 }) },
                { document: makeReviewedSummaryJson({ dateKey: null, allowsMate: 9 }) },
                { document: makeReviewedSummaryJson({ dateKey: "20261029", state: "skipped" }) },
                { document: "not-json" },
            ],
            false,
        );
        expect(result.gameCount).toBe(1);
        expect(result.mistakesByKind.allowsMate).toBe(1);
    });
});

describe("TrainingReviewFactsDocument", () => {
    test("round-trips valid v1 facts, accepts 40-emoji area and category names, and rejects invalid or newer versions", () => {
        const fortyEmoji = "🎯".repeat(40); // 40 code points, 80 UTF-16 code units (> 64)
        const blocks = {
            training: {
                status: "ok" as const,
                areas: [{ name: fortyEmoji, minutes: 90, targetMinutes: 120 }],
                withoutAreaMinutes: 15,
                totalMinutes: 105,
                sessionCount: 3,
            },
            ownGames: {
                status: "ok" as const,
                gameCount: 2,
                mistakesByKind: {
                    allowsMate: 1,
                    missesMate: 0,
                    losesMaterial: 2,
                    missesMaterial: 0,
                    missesWin: 0,
                    decisive: 0,
                    other: 0,
                },
                cut: false,
            },
            gameNotes: {
                status: "ok" as const,
                noteCount: 1,
                takeawaysByCategory: [{ categoryName: fortyEmoji, count: 2 }],
                principlesKept: 1,
                principlesBroken: 0,
            },
        };
        const json = serializeTrainingReviewFacts(blocks);
        expect(json).not.toBeNull();
        expect(parseTrainingReviewFacts(json)).toEqual({ version: 1, ...blocks });

        // Newer version -> null
        expect(parseTrainingReviewFacts(JSON.stringify({ version: 2, ...blocks }))).toBeNull();
        // Invalid shape -> null
        expect(parseTrainingReviewFacts("{broken")).toBeNull();
        expect(parseTrainingReviewFacts(JSON.stringify({ version: 1 }))).toBeNull();
    });
});

describe("validateTrainingReviewDraft & buildRatingHistoryByLabel", () => {
    test("omits rating lines without a number and validates bounds", () => {
        const ok = validateTrainingReviewDraft({
            answers: [{ key: "a1", question: "Q1", answer: "" }],
            ratings: [
                { key: "r1", label: "Lichess rapid", valueText: "" },
                { key: "r2", label: "OTB", valueText: "1720" },
            ],
            isMonthly: true,
        });
        expect(ok.hasErrors).toBe(false);
        expect(ok.ratings).toEqual([{ label: "OTB", value: 1720, writer: "user" }]);

        const bad = validateTrainingReviewDraft({
            answers: [
                {
                    key: "a1",
                    question: "Q1",
                    answer: "x".repeat(TRAINING_MAX_REVIEW_ANSWER_BYTES + 1),
                },
            ],
            ratings: [
                { key: "r1", label: "", valueText: "1500" },
                {
                    key: "r2",
                    label: "Too high",
                    valueText: String(TRAINING_MAX_REVIEW_RATING_VALUE + 1),
                },
            ],
            isMonthly: true,
        });
        expect(bad.hasErrors).toBe(true);
        expect(bad.errors.answerByKey.a1).toBe("answerTooLarge");
        expect(bad.errors.ratingByKey.r1?.label).toBe("labelRequired");
        expect(bad.errors.ratingByKey.r2?.value).toBe("valueOutOfRange");

        const tooMany = validateTrainingReviewDraft({
            answers: [],
            ratings: Array.from({ length: TRAINING_MAX_REVIEW_RATING_LINES + 1 }, (_, i) => ({
                key: `r${i}`,
                label: `R${i}`,
                valueText: "1500",
            })),
            isMonthly: true,
        });
        expect(tooMany.errors.ratingsCount).toBe("tooManyRatings");
    });

    test("builds oldest-to-newest rating history per label", () => {
        const history = buildRatingHistoryByLabel([
            {
                startDate: "2026-10-01",
                endDate: "2026-10-31",
                ratings: [{ label: "Rapid", value: 1620 }],
            },
            {
                startDate: "2026-09-01",
                endDate: "2026-09-30",
                ratings: [{ label: "Rapid", value: 1580 }],
            },
        ]);
        expect(history.get("Rapid")).toEqual([1580, 1620]);
    });
});

describe("the writer of a review's lines (area 3)", () => {
    test("a line the Coach saved stays the Coach's until the player changes it", () => {
        const prepared = validateTrainingReviewDraft({
            answers: [
                { key: "a", question: "Q1", answer: "Coach text", coachAnswer: "Coach text" },
                { key: "b", question: "Q2", answer: "Edited", coachAnswer: "Coach text" },
                { key: "c", question: "Q3", answer: "Mine" },
            ],
            ratings: [
                {
                    key: "r1",
                    label: "FIDE",
                    valueText: "1840",
                    coach: { label: "FIDE", valueText: "1840" },
                },
                {
                    key: "r2",
                    label: "DWZ",
                    valueText: "1790",
                    coach: { label: "DWZ", valueText: "1780" },
                },
                {
                    key: "r3",
                    label: "Rapid",
                    valueText: "1840",
                    coach: { label: "FIDE", valueText: "1840" },
                },
                { key: "r4", label: "Blitz", valueText: "1700" },
            ],
            isMonthly: true,
        });
        expect(prepared.answers.map((a) => a.writer)).toEqual(["coach", "user", "user"]);
        expect(prepared.ratings.map((r) => r.writer)).toEqual(["coach", "user", "user", "user"]);
    });
});
