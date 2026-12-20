import { expect, test } from "vitest";
import { MAX_REMEMBERED_DEFENCES, rememberedDefencesSchema, withDefence } from "./defenceChoices";

test("stored defences are read entry by entry and bounded", () => {
    expect(rememberedDefencesSchema.parse({ a: "c5", b: 3, c: "", d: "x".repeat(11) })).toEqual({
        a: "c5",
    });
    for (const broken of [null, "c5", ["c5"], 4]) {
        expect(rememberedDefencesSchema.parse(broken)).toEqual({});
    }
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`p${index}`, "c5"]));
    const kept = Object.keys(rememberedDefencesSchema.parse(many));
    expect(kept).toHaveLength(MAX_REMEMBERED_DEFENCES);
    expect(kept.at(-1)).toBe("p59");
});

test("a new choice is the newest, replaces the old one and drops the oldest beyond the bound", () => {
    const choices = withDefence(withDefence({}, "a", "c5", 2), "b", "e5", 2);
    expect(Object.entries(withDefence(choices, "a", "c6", 2))).toEqual([
        ["b", "e5"],
        ["a", "c6"],
    ]);
    expect(withDefence(choices, "c", "d5", 2)).toEqual({ b: "e5", c: "d5" });
    expect(withDefence(choices, "a", null, 2)).toEqual({ b: "e5" });
});
