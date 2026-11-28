import { describe, expect, test } from "vitest";
import type { NotebookEntry } from "@/bindings";
import {
    groupNotebookEntries,
    hasNotebookDraftErrors,
    NOTEBOOK_MAX_BODY_BYTES,
    NOTEBOOK_MAX_GROUP_CHARS,
    NOTEBOOK_MAX_SEARCH_CHARS,
    NOTEBOOK_MAX_SOURCE_CHARS,
    NOTEBOOK_MAX_TITLE_CHARS,
    validateNotebookDraft,
    validateNotebookSearch,
} from "./notebook";

function makeEntry(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
    return {
        id: "entry-1",
        kind: "principle",
        title: "Develop pieces",
        body: "Bring out knights before bishops.",
        group: null,
        source: null,
        inFocus: false,
        archived: false,
        createdAt: 1000,
        updatedAt: 1000,
        ...overrides,
    };
}

describe("validateNotebookDraft", () => {
    test("accepts a valid draft at exact bounds", () => {
        const errors = validateNotebookDraft({
            title: "a".repeat(NOTEBOOK_MAX_TITLE_CHARS),
            body: "b".repeat(NOTEBOOK_MAX_BODY_BYTES),
            group: "g".repeat(NOTEBOOK_MAX_GROUP_CHARS),
            source: "s".repeat(NOTEBOOK_MAX_SOURCE_CHARS),
        });
        expect(hasNotebookDraftErrors(errors)).toBe(false);
    });

    test("rejects empty, overlong, and control-character titles", () => {
        expect(validateNotebookDraft({ title: "   ", body: "", group: "", source: "" }).title).toBe(
            "titleRequired",
        );
        expect(
            validateNotebookDraft({
                title: "a".repeat(NOTEBOOK_MAX_TITLE_CHARS + 1),
                body: "",
                group: "",
                source: "",
            }).title,
        ).toBe("titleTooLong");
        expect(
            validateNotebookDraft({ title: "Line 1\nLine 2", body: "", group: "", source: "" })
                .title,
        ).toBe("titleControlChars");
    });

    test("checks body byte length (UTF-8) and NUL bytes", () => {
        // 3-byte UTF-8 character repeated so char count < 16384 but bytes > 16384
        const multibyte = "棋".repeat(Math.floor(NOTEBOOK_MAX_BODY_BYTES / 3) + 1);
        expect(
            validateNotebookDraft({ title: "Valid", body: multibyte, group: "", source: "" }).body,
        ).toBe("bodyTooLarge");
        expect(
            validateNotebookDraft({ title: "Valid", body: "abc\0def", group: "", source: "" }).body,
        ).toBe("bodyControlChars");
    });

    test("rejects overlong or control-character group and source", () => {
        const errors = validateNotebookDraft({
            title: "Valid",
            body: "",
            group: "g".repeat(NOTEBOOK_MAX_GROUP_CHARS + 1),
            source: "s".repeat(NOTEBOOK_MAX_SOURCE_CHARS + 1),
        });
        expect(errors.group).toBe("groupTooLong");
        expect(errors.source).toBe("sourceTooLong");

        const ctrl = validateNotebookDraft({
            title: "Valid",
            body: "",
            group: "bad\tgroup",
            source: "bad\nsource",
        });
        expect(ctrl.group).toBe("groupControlChars");
        expect(ctrl.source).toBe("sourceControlChars");
    });
    test("checks search query bounds matching native normalize_search", () => {
        expect(validateNotebookSearch("")).toBeNull();
        expect(validateNotebookSearch("   ")).toBeNull();
        expect(validateNotebookSearch("q".repeat(NOTEBOOK_MAX_SEARCH_CHARS))).toBeNull();
        expect(validateNotebookSearch("q".repeat(NOTEBOOK_MAX_SEARCH_CHARS + 1))).toBe(
            "searchTooLong",
        );
        expect(validateNotebookSearch("abc\0def")).toBe("searchInvalid");
    });
});

describe("groupNotebookEntries", () => {
    test("separates focused active principles and places ungrouped entries before named groups", () => {
        const pFocus = makeEntry({ id: "f1", inFocus: true, group: "Endgame" });
        const pUngrouped = makeEntry({ id: "u1", group: null });
        const pGroupA = makeEntry({ id: "a1", group: "Calculation" });
        const pGroupB = makeEntry({ id: "b1", group: "Endgame" });
        const pArchived = makeEntry({
            id: "ar1",
            archived: true,
            inFocus: false,
            group: "Calculation",
        });

        const grouped = groupNotebookEntries([pFocus, pUngrouped, pGroupA, pGroupB, pArchived]);
        expect(grouped.focused.map((e) => e.id)).toEqual(["f1"]);
        expect(grouped.groups.map((g) => [g.label, g.entries.map((e) => e.id)])).toEqual([
            [null, ["u1"]],
            ["Calculation", ["a1", "ar1"]],
            ["Endgame", ["b1"]],
        ]);
    });
});
