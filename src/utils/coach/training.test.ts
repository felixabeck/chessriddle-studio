import type { TrainingPlan } from "@/bindings";
import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import {
    buildStartingPlanSuggestion,
    hasTrainingMaterialDraftErrors,
    isCoachProposalSuggestion,
    mapProposalToEditorSuggestion,
    parseExternalMaterialLocation,
    TRAINING_MAX_AREA_NAME_CHARS,
    TRAINING_MAX_AREAS,
    TRAINING_MAX_MATERIAL_GROUP_CHARS,
    TRAINING_MAX_MATERIAL_KIND_CHARS,
    TRAINING_MAX_MATERIAL_LOCATION_CHARS,
    TRAINING_MAX_MATERIAL_NOTE_BYTES,
    TRAINING_MAX_MATERIAL_TITLE_CHARS,
    TRAINING_MAX_PLAN_GOAL_BYTES,
    TRAINING_MAX_PLAN_NOTE_BYTES,
    TRAINING_MAX_REVIEW_QUESTION_CHARS,
    TRAINING_MAX_REVIEW_QUESTIONS,
    TRAINING_MAX_SESSION_MINUTES,
    TRAINING_MAX_SESSION_TEXT_BYTES,
    TRAINING_MAX_WEEKLY_TARGET_MINUTES,
    validateTrainingMaterialDraft,
    validateTrainingPlanDraft,
    validateTrainingSessionNoteDraft,
    withStoredAreaIds,
} from "./training";

const fakeT = ((key: string) => key) as unknown as TFunction;

describe("buildStartingPlanSuggestion", () => {
    test("splits every whole hour 1..40 equally across the four areas in 15-minute steps", () => {
        for (let hours = 1; hours <= 40; hours += 1) {
            const suggestion = buildStartingPlanSuggestion(hours, fakeT);
            expect(suggestion).not.toBeNull();
            expect(suggestion?.hoursPerWeek).toBe(hours);
            expect(suggestion?.areas.map((a) => a.name)).toEqual([
                "Coach.Training.Suggestion.Area.Calculation",
                "Coach.Training.Suggestion.Area.Study",
                "Coach.Training.Suggestion.Area.Play",
                "Coach.Training.Suggestion.Area.Fix",
            ]);
            expect(suggestion?.areas.map((a) => a.activities)).toEqual([
                ["chessriddle", "offlinePuzzles", "coordinates"],
                ["practice", "endgames"],
                ["onlineGames"],
                ["gameAnalysis"],
            ]);
            expect(suggestion?.note).toBe("Coach.Training.Suggestion.Note");
            expect(suggestion?.weeklyQuestions).toHaveLength(3);
            expect(suggestion?.monthlyQuestions).toHaveLength(3);

            const minutes = suggestion!.areas.map((a) => a.weeklyTargetMinutes);
            // A quarter of an hour per area for every hour of the week.
            expect(minutes).toEqual([hours * 15, hours * 15, hours * 15, hours * 15]);
        }
    });

    test("refuses values outside 1..40 or non-integers", () => {
        for (const bad of [0, -1, 41, 100, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(buildStartingPlanSuggestion(bad, fakeT)).toBeNull();
        }
    });
});

describe("parseExternalMaterialLocation", () => {
    test("accepts http and https addresses with a host and no user info", () => {
        expect(parseExternalMaterialLocation("https://example.com/course")).toBe(
            "https://example.com/course",
        );
        expect(parseExternalMaterialLocation("  http://chess.example.org/puzzles?id=1  ")).toBe(
            "http://chess.example.org/puzzles?id=1",
        );
        expect(parseExternalMaterialLocation("https://example.com/path@home")).toBe(
            "https://example.com/path@home",
        );
    });

    test("rejects locations without a host, with user info, disallowed schemes, or plain text", () => {
        for (const plain of [
            null,
            undefined,
            "",
            "   ",
            "Shelf 2, red binder",
            "example.com/book",
            "http://",
            "https:///",
            "https://user@example.com/book",
            "https://user:pass@example.com/book",
            "https://:pass@example.com/book",
            "https://@example.com/book",
            "mailto:coach@example.com",
            "file:///home/user/book.pdf",
            "javascript:alert(1)",
            "https://example.com/\nline",
        ]) {
            expect(parseExternalMaterialLocation(plain)).toBeNull();
        }
    });
});

describe("validateTrainingPlanDraft", () => {
    test("accepts a valid plan draft and parses optional targets", () => {
        const prepared = validateTrainingPlanDraft({
            goal: "Reach 1800",
            note: "Rest on Sundays",
            firstWeekday: 1,
            areas: [
                { key: "a1", id: "id-1", name: "Tactics", weeklyTargetText: "90", activities: [] },
                { key: "a2", id: null, name: "Endgames", weeklyTargetText: "", activities: [] },
            ],
            weeklyQuestions: [{ key: "wq1", text: "What went well?" }],
            monthlyQuestions: [{ key: "mq1", text: "What improved?" }],
        });
        expect(prepared.hasErrors).toBe(false);
        expect(prepared.parsedTargetsByKey).toEqual({ a1: 90, a2: null });
    });

    test("reports bounds, duplicate area names without regard to case, and invalid targets", () => {
        const prepared = validateTrainingPlanDraft({
            goal: "g".repeat(TRAINING_MAX_PLAN_GOAL_BYTES + 1),
            note: "n".repeat(TRAINING_MAX_PLAN_NOTE_BYTES + 1),
            firstWeekday: 8,
            areas: [
                { key: "a1", id: null, name: "Tactics", weeklyTargetText: "abc", activities: [] },
                {
                    key: "a2",
                    id: null,
                    name: "tactics",
                    weeklyTargetText: String(TRAINING_MAX_WEEKLY_TARGET_MINUTES + 1),
                    activities: [],
                },
                {
                    key: "a3",
                    id: null,
                    name: "   ",
                    weeklyTargetText: "",
                    activities: [],
                },
                {
                    key: "a4",
                    id: null,
                    name: "x".repeat(TRAINING_MAX_AREA_NAME_CHARS + 1),
                    weeklyTargetText: "",
                    activities: [],
                },
            ],
            weeklyQuestions: [
                { key: "wq1", text: "   " },
                { key: "wq2", text: "q".repeat(TRAINING_MAX_REVIEW_QUESTION_CHARS + 1) },
            ],
            monthlyQuestions: Array.from({ length: TRAINING_MAX_REVIEW_QUESTIONS + 1 }, (_, i) => ({
                key: `mq${i}`,
                text: `Question ${i}`,
            })),
        });
        expect(prepared.hasErrors).toBe(true);
        expect(prepared.errors.goal).toBe("goalTooLarge");
        expect(prepared.errors.note).toBe("noteTooLarge");
        expect(prepared.errors.firstWeekday).toBe("weekdayInvalid");
        expect(prepared.errors.areaByKey.a1).toEqual({
            name: "nameDuplicate",
            weeklyTarget: "targetInvalid",
        });
        expect(prepared.errors.areaByKey.a2).toEqual({
            name: "nameDuplicate",
            weeklyTarget: "targetOutOfRange",
        });
        expect(prepared.errors.areaByKey.a3?.name).toBe("nameRequired");
        expect(prepared.errors.areaByKey.a4?.name).toBe("nameTooLong");
        expect(prepared.errors.weeklyQuestionByKey.wq1).toBe("questionRequired");
        expect(prepared.errors.weeklyQuestionByKey.wq2).toBe("questionTooLong");
        expect(prepared.errors.monthlyQuestionsCount).toBe("tooManyQuestions");

        const tooManyAreas = validateTrainingPlanDraft({
            goal: "",
            note: "",
            firstWeekday: 1,
            areas: Array.from({ length: TRAINING_MAX_AREAS + 1 }, (_, i) => ({
                key: `k${i}`,
                id: null,
                name: `Area ${i}`,
                weeklyTargetText: "",
                activities: [],
            })),
            weeklyQuestions: [],
            monthlyQuestions: [],
        });
        expect(tooManyAreas.errors.areasCount).toBe("tooManyAreas");
    });
});

describe("validateTrainingMaterialDraft", () => {
    test("checks all material bounds", () => {
        expect(
            hasTrainingMaterialDraftErrors(
                validateTrainingMaterialDraft({
                    title: "Woodpecker",
                    kind: "Book",
                    location: "https://example.com",
                    note: "Cycles 1-3",
                    source: "ChessMood",
                    series: "",
                }),
            ),
        ).toBe(false);

        const errors = validateTrainingMaterialDraft({
            title: "   ",
            kind: "k".repeat(TRAINING_MAX_MATERIAL_KIND_CHARS + 1),
            location: "l".repeat(TRAINING_MAX_MATERIAL_LOCATION_CHARS + 1),
            note: "n".repeat(TRAINING_MAX_MATERIAL_NOTE_BYTES + 1),
            source: "s".repeat(TRAINING_MAX_MATERIAL_GROUP_CHARS + 1),
            series: "two\nlines",
        });
        expect(hasTrainingMaterialDraftErrors(errors)).toBe(true);
        expect(errors).toEqual({
            title: "titleRequired",
            kind: "kindTooLong",
            location: "locationTooLong",
            note: "noteTooLarge",
            source: "groupTooLong",
            series: "groupControlChars",
        });

        expect(
            validateTrainingMaterialDraft({
                title: "t".repeat(TRAINING_MAX_MATERIAL_TITLE_CHARS + 1),
                kind: "",
                location: "",
                note: "",
                source: "ChessMood",
                series: "",
            }).title,
        ).toBe("titleTooLong");
    });
});

describe("validateTrainingSessionNoteDraft", () => {
    test("accepts valid session notes and rejects out-of-bounds date, minutes, and text", () => {
        const ok = validateTrainingSessionNoteDraft({
            date: "2026-11-29",
            minutesText: "45",
            text: "Solved 20 puzzles.",
        });
        expect(ok.hasErrors).toBe(false);
        expect(ok.parsedMinutes).toBe(45);

        expect(
            validateTrainingSessionNoteDraft({
                date: "2026-02-29",
                minutesText: "",
                text: "x".repeat(TRAINING_MAX_SESSION_TEXT_BYTES + 1),
            }).errors,
        ).toEqual({
            date: "dateInvalid",
            minutes: "minutesRequired",
            text: "textTooLarge",
        });

        expect(
            validateTrainingSessionNoteDraft({
                date: "2026-11-29",
                minutesText: "abc",
                text: "a\0b",
            }).errors,
        ).toEqual({
            minutes: "minutesInvalid",
            text: "textInvalid",
        });

        expect(
            validateTrainingSessionNoteDraft({
                date: "2026-11-29",
                minutesText: "0",
                text: "",
            }).errors.minutes,
        ).toBe("minutesOutOfRange");

        expect(
            validateTrainingSessionNoteDraft({
                date: "2026-11-29",
                minutesText: String(TRAINING_MAX_SESSION_MINUTES + 1),
                text: "",
            }).errors.minutes,
        ).toBe("minutesOutOfRange");
    });
});

describe("withStoredAreaIds", () => {
    test("gives each stored id to one area only, first to the area that has it", () => {
        const stored = {
            areas: [
                { id: "a", name: "Tactics" },
                { id: "b", name: "Endgames" },
            ],
        } as TrainingPlan;
        const ids = (areas: { id: string | null; name: string }[]) =>
            withStoredAreaIds(areas, stored).map((area) => area.id);
        // A new area under the old name of a renamed one stays new.
        expect(
            ids([
                { id: null, name: "Tactics" },
                { id: "a", name: "Calculation" },
            ]),
        ).toEqual([null, "a"]);
        expect(
            ids([
                { id: null, name: " endgames " },
                { id: null, name: "Endgames" },
            ]),
        ).toEqual(["b", null]);
        expect(withStoredAreaIds([{ id: null, name: "Tactics" }], null)[0].id).toBeNull();
    });
});

describe("mapProposalToEditorSuggestion", () => {
    test("keeps matching area identifiers case-insensitively, keeps first weekday, and names left-out areas", () => {
        const proposal = {
            goal: "Reach 1950 rapid",
            note: "Keep Sundays light.",
            areas: [
                { name: "tactics", weeklyTargetMinutes: 120, activities: [] },
                { name: "Rook endgames", weeklyTargetMinutes: 60, activities: [] },
                { name: "Game review", weeklyTargetMinutes: null, activities: [] },
            ],
            weeklyQuestions: ["What worked?"],
            monthlyQuestions: ["What improved?"],
        };

        // Against an existing plan: matching area keeps its id, firstWeekday is preserved,
        // and unmatched existing areas are listed in leftOutAreaNames.
        const existingPlan: TrainingPlan = {
            goal: "Old goal",
            note: "Old note",
            firstWeekday: 7, // Sunday
            areas: [
                {
                    id: "area-tactics",
                    name: "Tactics",
                    weeklyTargetMinutes: 90,
                    sortOrder: 0,
                    activities: ["chessriddle"],
                },
                {
                    id: "area-openings",
                    name: "Openings",
                    weeklyTargetMinutes: 60,
                    sortOrder: 1,
                    activities: ["practice"],
                },
                {
                    id: "area-endgames",
                    name: "Endgames",
                    weeklyTargetMinutes: null,
                    sortOrder: 2,
                    activities: [],
                },
            ],
            weeklyQuestions: [],
            monthlyQuestions: [],
            createdAt: 1000,
            updatedAt: 2000,
        };

        const mapped = mapProposalToEditorSuggestion(proposal, existingPlan);
        expect(isCoachProposalSuggestion(mapped)).toBe(true);
        expect(mapped.goal).toBe("Reach 1950 rapid");
        expect(mapped.note).toBe("Keep Sundays light.");
        expect(mapped.firstWeekday).toBe(7);
        expect(mapped.areas).toEqual([
            {
                // The proposal names no activity, so the plan keeps its own.
                id: "area-tactics",
                name: "tactics",
                weeklyTargetMinutes: 120,
                activities: ["chessriddle"],
            },
            { id: null, name: "Rook endgames", weeklyTargetMinutes: 60, activities: [] },
            { id: null, name: "Game review", weeklyTargetMinutes: null, activities: [] },
        ]);
        expect(mapped.weeklyQuestions).toEqual(["What worked?"]);
        expect(mapped.monthlyQuestions).toEqual(["What improved?"]);
        expect(mapped.leftOutAreaNames).toEqual(["Openings", "Endgames"]);

        // One that names an activity decides all of them.
        const naming = {
            ...proposal,
            areas: proposal.areas.map((area, i) => ({
                ...area,
                activities: i === 1 ? (["endgames"] as const).slice() : [],
            })),
        };
        expect(
            mapProposalToEditorSuggestion(naming, existingPlan).areas.map((a) => a.activities),
        ).toEqual([[], ["endgames"], []]);

        // Without an existing plan: defaults to Monday (1), all area ids null, no left-out areas.
        const withoutExisting = mapProposalToEditorSuggestion(proposal, null);
        expect(withoutExisting.firstWeekday).toBe(1);
        expect(withoutExisting.areas.every((a) => a.id === null)).toBe(true);
        expect(withoutExisting.leftOutAreaNames).toEqual([]);
    });
});
