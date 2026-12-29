import { describe, expect, test } from "vitest";
import {
    MAX_IMPORT_PART_BYTES,
    MAX_IMPORT_PART_HEADING_CHARS,
    MAX_SHEET_COLUMNS_CHARS,
    splitIntoParts,
    splitSheetIntoParts,
} from "./importParts";
import { utf8ByteLength } from "./notebook";

describe("splitIntoParts", () => {
    test("empty or blank text has no parts", () => {
        expect(splitIntoParts("")).toEqual([]);
        expect(splitIntoParts("\n \n\t\n")).toEqual([]);
    });

    test("a short text is one part without a heading", () => {
        expect(splitIntoParts("one\ntwo")).toEqual([{ text: "one\ntwo", heading: null }]);
    });

    test("parts end at paragraph boundaries and carry the last heading before them", () => {
        const text = ["# Openings", "aaaa", "## Sicilian", "bbbb", "cccc"].join("\n");
        const parts = splitIntoParts(text, 16);
        expect(parts).toEqual([
            { text: "# Openings\naaaa", heading: null },
            { text: "## Sicilian\nbbbb", heading: "Openings" },
            { text: "cccc", heading: "Sicilian" },
        ]);
        for (const part of parts) expect(utf8ByteLength(part.text)).toBeLessThanOrEqual(16);
    });

    test("a paragraph longer than a part is cut at a sentence, at a space and between characters", () => {
        expect(splitIntoParts("One idea. Two ideas here", 14).map((part) => part.text)).toEqual([
            "One idea.",
            "Two ideas here",
        ]);
        expect(splitIntoParts("alpha beta gamma", 12).map((part) => part.text)).toEqual([
            "alpha beta",
            "gamma",
        ]);
        expect(splitIntoParts("ääääää", 5).map((part) => part.text)).toEqual(["ää", "ää", "ää"]);
    });

    test("a long paragraph keeps the heading in force, and every part stays within its bound", () => {
        const long = Array.from({ length: 4_000 }, (_, i) => `Wort${i}. ♔ü`).join(" ");
        const text = `# Endgames\nshort\n${long}\nafter`;
        const parts = splitIntoParts(text);
        expect(parts.length).toBeGreaterThan(3);
        for (const part of parts) {
            expect(part.text).not.toBe("");
            expect(utf8ByteLength(part.text)).toBeLessThanOrEqual(MAX_IMPORT_PART_BYTES);
        }
        expect(parts[0]).toEqual({ text: "# Endgames\nshort", heading: null });
        expect(parts.slice(1).every((part) => part.heading === "Endgames")).toBe(true);
        // Nothing of the text is lost but the white space at the cuts.
        expect(
            parts
                .map((part) => part.text)
                .join(" ")
                .replace(/\s+/g, " "),
        ).toBe(text.replace(/\s+/g, " "));
    });

    test("the heading is cut to its bound in characters", () => {
        const heading = "Ü".repeat(MAX_IMPORT_PART_HEADING_CHARS + 50);
        const parts = splitIntoParts(`# ${heading}\nx\ny`, utf8ByteLength(`# ${heading}\nx`));
        expect(parts[1].heading).toBe("Ü".repeat(MAX_IMPORT_PART_HEADING_CHARS));
    });
});

test("a long line that starts with white space sends no blank part", () => {
    const parts = splitIntoParts(`${" ".repeat(MAX_IMPORT_PART_BYTES)}x`);
    expect(parts.map((part) => part.text)).toEqual(["x"]);
    expect(parts.every((part) => part.text.trim() !== "")).toBe(true);
});

describe("splitSheetIntoParts", () => {
    const TITLES = "Date | Opponent | Notes";

    test("a part that goes on with a table carries its first row; the first part does not", () => {
        const text = [TITLES, "1 | A | aaaa", "2 | B | bbbb", "3 | C | cccc"].join("\n");
        expect(splitSheetIntoParts(text, 40)).toEqual([
            { text: `${TITLES}\n1 | A | aaaa`, heading: null },
            { text: "2 | B | bbbb\n3 | C | cccc", heading: null, columns: TITLES },
        ]);
        // The notes import reads the same text as before.
        expect(splitIntoParts(text, 40).every((part) => !("columns" in part))).toBe(true);
    });

    test("a heading and a table of another width end a table; line breaks in a cell do not", () => {
        const wide = "Day\tEvent\tOpponent\tNotes";
        const columns = (text: string) =>
            splitSheetIntoParts(text, 30).map((part) => part.columns ?? null);
        expect(columns(`a\tb\n${"x".repeat(28)}\n# New\n${"y".repeat(20)}`)).toEqual([
            null,
            "a\tb",
            null,
        ]);
        const rows = `1\t2\t3\t${"w".repeat(20)}`;
        expect(columns(`a\tb\n\n${wide}\n${rows}`)).toEqual([null, wide]);
        // A cell with an empty line in it: its second half has fewer columns than the next row.
        const cell = `1\t2\t"first\n\nsecond"\t4\n${rows}`;
        expect(columns(`${wide}\n${cell}`).at(-1)).toBe(wide);
    });

    test("a game written as a block is not cut when an empty line is near", () => {
        const block = (name: string) => `${name}\n${"n".repeat(20)}`;
        const text = [block("A"), block("B"), block("C")].join("\n\n");
        expect(splitSheetIntoParts(text, 60).map((part) => part.text)).toEqual([
            `${block("A")}\n\n${block("B")}`,
            block("C"),
        ]);
        expect(splitIntoParts(text, 60)[1].text).toBe("n".repeat(20));
    });

    test("a part cut at an empty line carries the heading in force there", () => {
        const text = `# May\n${"a".repeat(20)}\n\nB\n${"b".repeat(20)}`;
        expect(splitSheetIntoParts(text, 40)).toEqual([
            { text: `# May\n${"a".repeat(20)}`, heading: null },
            { text: `B\n${"b".repeat(20)}`, heading: "May" },
        ]);
    });

    test("every part and its titles stay within their bounds, and no text is lost", () => {
        const titles = `Date\t${"T".repeat(2_000)}`;
        const rows = Array.from({ length: 900 }, (_, i) =>
            i % 7 === 0 ? "" : `${i}\t${"ü".repeat((i * 37) % 400)}`,
        );
        const text = [titles, ...rows, `x\t${"z ".repeat(9_000)}`].join("\n");
        const parts = splitSheetIntoParts(text);
        expect(parts.length).toBeGreaterThan(5);
        for (const [index, part] of parts.entries()) {
            expect(utf8ByteLength(part.text)).toBeLessThanOrEqual(MAX_IMPORT_PART_BYTES);
            expect(part.columns?.length).toBe(index === 0 ? undefined : MAX_SHEET_COLUMNS_CHARS);
        }
        const words = (value: string) => value.split(/\s+/).filter(Boolean);
        expect(parts.flatMap((part) => words(part.text))).toEqual(words(text));
    });
});
