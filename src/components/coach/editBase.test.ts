import { describe, expect, test } from "vitest";
import { editBaseOf, isEditConflict } from "./editBase";

describe("editBaseOf", () => {
    test("names the loaded item, no item, or a replace after a conflict", () => {
        expect(editBaseOf(1234, false)).toEqual({ kind: "loaded", updatedAt: 1234 });
        expect(editBaseOf(0, false)).toEqual({ kind: "loaded", updatedAt: 0 });
        expect(editBaseOf(null, false)).toEqual({ kind: "nothing" });
        expect(editBaseOf(1234, true)).toEqual({ kind: "replace" });
        expect(editBaseOf(null, true)).toEqual({ kind: "replace" });
    });

    test("only conflict counts as changed meanwhile", () => {
        expect(isEditConflict("conflict")).toBe(true);
        expect(isEditConflict("storage")).toBe(false);
    });
});
