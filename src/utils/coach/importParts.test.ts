import { describe, expect, test } from "vitest";
import {
    MAX_IMPORT_PART_BYTES,
    MAX_IMPORT_PART_HEADING_CHARS,
    splitIntoParts,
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
