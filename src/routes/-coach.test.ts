import { describe, expect, test } from "vitest";
import { coachRouteSearch, coachSearchSchema, DEFAULT_COACH_TRAINING_VIEW } from "./coach";

describe("coach route search parameter", () => {
    test("accepts valid section, kind, and view values and ignores invalid ones", () => {
        expect(coachSearchSchema.parse({ section: "games" })).toEqual({
            section: "games",
            kind: undefined,
            view: undefined,
        });
        expect(coachSearchSchema.parse({ section: "profile" })).toEqual({
            section: "profile",
            kind: undefined,
            view: undefined,
        });
        expect(coachRouteSearch("profile", "lesson")).toEqual({
            section: "profile",
            kind: undefined,
            view: undefined,
        });
        expect(coachSearchSchema.parse({ section: "notebook" })).toEqual({
            section: "notebook",
            kind: undefined,
            view: undefined,
        });
        expect(coachSearchSchema.parse({ section: "notebook", kind: "lesson" })).toEqual({
            section: "notebook",
            kind: "lesson",
            view: undefined,
        });
        expect(coachSearchSchema.parse({ section: "notebook", kind: "principle" })).toEqual({
            section: "notebook",
            kind: "principle",
            view: undefined,
        });
        expect(coachSearchSchema.parse({ section: "notebook", kind: "note" })).toEqual({
            section: "notebook",
            kind: "note",
            view: undefined,
        });
        expect(coachSearchSchema.parse({ section: "notebook", kind: "bogus" })).toEqual({
            section: "notebook",
            kind: undefined,
            view: undefined,
        });
        expect(coachSearchSchema.parse({ section: "training", view: "week" })).toEqual({
            section: "training",
            kind: undefined,
            view: "week",
        });
        expect(coachSearchSchema.parse({ section: "training", view: "plan" })).toEqual({
            section: "training",
            kind: undefined,
            view: "plan",
        });
        expect(coachSearchSchema.parse({ section: "training", view: "materials" })).toEqual({
            section: "training",
            kind: undefined,
            view: "materials",
        });
        expect(coachSearchSchema.parse({ section: "training", view: "reviews" })).toEqual({
            section: "training",
            kind: undefined,
            view: "reviews",
        });
        expect(coachSearchSchema.parse({ section: "training", view: "invalid" })).toEqual({
            section: "training",
            kind: undefined,
            view: undefined,
        });
        expect(coachSearchSchema.parse({})).toEqual({
            section: undefined,
            kind: undefined,
            view: undefined,
        });
        expect(coachSearchSchema.parse({ section: "unknown" })).toEqual({
            section: undefined,
            kind: undefined,
            view: undefined,
        });
        expect(coachSearchSchema.parse("not-an-object")).toEqual({});
        expect(DEFAULT_COACH_TRAINING_VIEW).toBe("week");
    });

    test("omits default games section and keeps kind only for notebook and view only for training", () => {
        expect(coachRouteSearch("games")).toEqual({
            section: undefined,
            kind: undefined,
            view: undefined,
        });
        expect(coachRouteSearch("games", "lesson", "materials")).toEqual({
            section: undefined,
            kind: undefined,
            view: undefined,
        });
        expect(coachRouteSearch("notebook")).toEqual({
            section: "notebook",
            kind: undefined,
            view: undefined,
        });
        expect(coachRouteSearch("notebook", "lesson", "materials")).toEqual({
            section: "notebook",
            kind: "lesson",
            view: undefined,
        });
        expect(coachRouteSearch("training", "lesson", "materials")).toEqual({
            section: "training",
            kind: undefined,
            view: "materials",
        });
    });
});
