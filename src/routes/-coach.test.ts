import { describe, expect, test } from "vitest";
import { coachRouteSearch, coachSearchSchema } from "./coach";

describe("coach route search parameter", () => {
    test("accepts valid section and kind values and ignores invalid ones", () => {
        expect(coachSearchSchema.parse({ section: "games" })).toEqual({
            section: "games",
            kind: undefined,
        });
        expect(coachSearchSchema.parse({ section: "notebook" })).toEqual({
            section: "notebook",
            kind: undefined,
        });
        expect(coachSearchSchema.parse({ section: "notebook", kind: "lesson" })).toEqual({
            section: "notebook",
            kind: "lesson",
        });
        expect(coachSearchSchema.parse({ section: "notebook", kind: "principle" })).toEqual({
            section: "notebook",
            kind: "principle",
        });
        expect(coachSearchSchema.parse({ section: "notebook", kind: "note" })).toEqual({
            section: "notebook",
            kind: "note",
        });
        expect(coachSearchSchema.parse({ section: "notebook", kind: "bogus" })).toEqual({
            section: "notebook",
            kind: undefined,
        });
        expect(coachSearchSchema.parse({})).toEqual({ section: undefined, kind: undefined });
        expect(coachSearchSchema.parse({ section: "unknown" })).toEqual({
            section: undefined,
            kind: undefined,
        });
        expect(coachSearchSchema.parse("not-an-object")).toEqual({});
    });

    test("omits default games section and keeps kind only for notebook", () => {
        expect(coachRouteSearch("games")).toEqual({ section: undefined, kind: undefined });
        expect(coachRouteSearch("games", "lesson")).toEqual({
            section: undefined,
            kind: undefined,
        });
        expect(coachRouteSearch("notebook")).toEqual({ section: "notebook", kind: undefined });
        expect(coachRouteSearch("notebook", "lesson")).toEqual({
            section: "notebook",
            kind: "lesson",
        });
    });
});
