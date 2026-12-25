import { expect, test } from "vitest";
import { type OverviewSection, overviewText } from "./overviewText";

const file = (name: string, count: number) => ({
    line: `- ${name} with every name`,
    shortLine: `- ${name}`,
    chapterLines: Array.from(
        { length: count },
        (_, index) => `  · ${name}${index} 1. e4 e5 2. Nf3`,
    ),
});
const bytes = (lines: string[]) => new TextEncoder().encode(lines.join("\n")).length;

const sections: OverviewSection[] = [
    { heading: "White:", files: [file("A", 9), file("B", 1)] },
    { heading: "Black:", files: [file("C", 9), file("D", 0)] },
];
/** Every file is named, each long one counts its rest below its own lines, and no room is wasted. */
const shortened = [
    "White:",
    "- A",
    ...file("A", 4).chapterLines,
    "  · 5 more line(s) of this file not shown",
    "- B",
    ...file("B", 1).chapterLines,
    "Black:",
    "- C",
    ...file("C", 4).chapterLines,
    "  · 5 more line(s) of this file not shown",
    "- D",
];

test("the room is used to the last byte, and what is left out is counted where it would stand", () => {
    const budget = bytes(shortened) + 1;
    expect(overviewText(sections, budget)).toEqual({ text: shortened.join("\n"), cut: true });
    // One byte less: the last line shown gives way.
    const { text } = overviewText(sections, budget - 1);
    expect(text).toContain("  · 6 more line(s)");
    expect(new TextEncoder().encode(text).length).toBeLessThan(budget);
});

test("a text that fits exactly is whole, one byte less shortens it", () => {
    const whole = sections.flatMap(({ heading, files }) => [
        heading,
        ...files.flatMap(({ line, chapterLines }) => [line, ...chapterLines]),
    ]);
    expect(overviewText(sections, bytes(whole))).toEqual({ text: whole.join("\n"), cut: false });
    expect(overviewText(sections, bytes(whole) - 1).cut).toBe(true);
});

test("files without room are counted under their colour only", () => {
    const many = (letter: string, count: number) =>
        Array.from({ length: count }, (_, index) => file(`${letter}${index}`, 0));
    const expected = [
        "White:",
        ...many("w", 3).map(({ shortLine }) => shortLine),
        "- 17 more file(s) not listed here",
        "Black:",
        ...many("b", 2).map(({ shortLine }) => shortLine),
    ];
    expect(
        overviewText(
            [
                { heading: "White:", files: many("w", 20) },
                { heading: "Black:", files: many("b", 2) },
            ],
            bytes(expected) + 1,
        ),
    ).toEqual({ text: expected.join("\n"), cut: true });
});
