import { describe, expect, test } from "vitest";
import { coachRouteSearch, coachSearchSchema } from "./coach";

describe("coach route search parameter", () => {
    test("accepts valid section values and ignores invalid ones", () => {
        expect(coachSearchSchema.parse({ section: "games" })).toEqual({ section: "games" });
        expect(coachSearchSchema.parse({ section: "notebook" })).toEqual({ section: "notebook" });
        expect(coachSearchSchema.parse({})).toEqual({ section: undefined });
        expect(coachSearchSchema.parse({ section: "unknown" })).toEqual({ section: undefined });
        expect(coachSearchSchema.parse("not-an-object")).toEqual({});
    });

    test("omits default games section in generated search params", () => {
        expect(coachRouteSearch("games")).toEqual({ section: undefined });
        expect(coachRouteSearch("notebook")).toEqual({ section: "notebook" });
    });
});
