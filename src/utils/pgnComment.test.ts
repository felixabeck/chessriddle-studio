import { expect, test } from "vitest";
import {
    decodePositionName,
    encodePositionName,
    extractDiagramMarker,
    isValidPositionName,
    nodeMarkCommands,
    normalizePositionName,
    replacePgnCommentText,
    splitPgnComment,
} from "./pgnComment";

test.each([
    ["[#]", ""],
    ["[#] Nice", "Nice"],
    ["Nice [#]", "Nice"],
    ["foo [#] bar", "foo bar"],
    ["foo[#]bar", "foo bar"],
    ["[#] one [#] two", "one two"],
])("extractDiagramMarker lifts the marker out of %j", (comment, text) => {
    expect(extractDiagramMarker(comment)).toEqual({ text, diagram: true });
});

test("extractDiagramMarker returns text without a marker untouched", () => {
    expect(extractDiagramMarker("  spaced  prose ")).toEqual({
        text: "  spaced  prose ",
        diagram: false,
    });
});

test("splitPgnComment reports the marker apart from prose, commands and drawings", () => {
    expect(splitPgnComment("[%cal Ge2e4] [#] Plan [%evp 0,34]")).toMatchObject({
        text: "Plan",
        commands: "[%evp 0,34]",
        diagram: true,
        reviewMark: false,
        shapes: [{ color: "green" }],
    });
    expect(splitPgnComment("Plan").diagram).toBe(false);
    expect(splitPgnComment("Plan").reviewMark).toBe(false);
});

test("splitPgnComment extracts [%crreview] into reviewMark and never keeps it in commands", () => {
    expect(splitPgnComment("[%crreview]")).toEqual({
        text: "",
        commands: "",
        evaluation: undefined,
        shapes: [],
        clock: undefined,
        gameEnds: [],
        diagram: false,
        reviewMark: true,
        keepBoth: false,
    });
    expect(
        splitPgnComment("[%cal Ge2e4] [%crreview] [#] Check this [%evp 0,34] [%crreview]"),
    ).toMatchObject({
        text: "Check this",
        commands: "[%evp 0,34]",
        diagram: true,
        reviewMark: true,
        shapes: [{ color: "green" }],
    });
});

test.each([
    { comment: "", text: "new", expected: "new" },
    { comment: "old", text: "new", expected: "new" },
    {
        comment: "[%cal Ge2e4] old [%emt 0:00:05]",
        text: "new",
        expected: "[%cal Ge2e4] [%emt 0:00:05] new",
    },
    { comment: "[#] old", text: "new", expected: "[#] new" },
    { comment: "[%cal Ge2e4] old", text: "  ", expected: "[%cal Ge2e4]" },
    { comment: "old", text: "", expected: "" },
])("replacePgnCommentText($comment, $text) keeps every command", ({ comment, text, expected }) => {
    const replaced = replacePgnCommentText(comment, text);
    expect(replaced).toBe(expected);
    expect(splitPgnComment(replaced).text).toBe(text.trim());
});

const MOVE = { modelGameEnd: true, modelNodeMarks: true };

const HOSTILE_NAMES = [
    "Najdorf",
    "Sicilian, Najdorf: 6. Bg5",
    "close ] bracket",
    "close } brace",
    "open { brace [ bracket",
    "100% sure",
    "%25 already encoded",
    "Königsindisch – Mar del Plata",
    "♞ 🐉 dragon",
    "a\\b \"quoted\" 'single'",
    "[%crname nested]",
    "bell\u0007 nel\u0085 nul\u0000",
    "x".repeat(80),
    "🐉".repeat(80),
];

test.each(HOSTILE_NAMES)("a position name survives encode and decode: %j", (name) => {
    expect(isValidPositionName(name)).toBe(true);
    const body = encodePositionName(name);
    expect(body).not.toMatch(/[\s[\]{}]/);
    expect(decodePositionName(body)).toBe(name);
    // Through the comment grammar and the parser's split, as a saved comment would be read.
    const split = splitPgnComment(`Plan [%crname ${body}] [%evp 0,1]`, MOVE);
    expect(split.positionName).toBe(name);
    expect(split.text).toBe("Plan");
    expect(split.commands).toBe("[%evp 0,1]");
});

test("normalizePositionName joins whitespace and line breaks and trims", () => {
    expect(normalizePositionName("  Caro\n\tKann  \r\n Advance ")).toBe("Caro Kann Advance");
    expect(normalizePositionName(" \n\t ")).toBe("");
    expect(normalizePositionName("a\uD800b")).toBe("ab");
    expect(isValidPositionName("")).toBe(false);
    expect(isValidPositionName(" padded")).toBe(false);
    expect(isValidPositionName("x".repeat(81))).toBe(false);
    expect(isValidPositionName("🐉".repeat(81))).toBe(false);
    expect(isValidPositionName(42)).toBe(false);
});

test.each([
    ["", "empty"],
    ["%2", "truncated escape"],
    ["%ZZ", "bad hex"],
    ["%e2%80%a8", "lowercase escape"],
    ["a%41", "escaped ordinary character"],
    ["%20padded", "leading space"],
    ["%FF", "invalid UTF-8"],
    ["x".repeat(81), "over-long"],
])("decodePositionName refuses %j (%s)", (body) => {
    expect(decodePositionName(body)).toBeUndefined();
});

test("node marks are lifted only when modeled; anything undecodable stays verbatim", () => {
    const comment = "[%crname Najdorf] [%crkeep] Main";
    const modeled = splitPgnComment(comment, MOVE);
    expect(modeled).toMatchObject({
        text: "Main",
        commands: "",
        positionName: "Najdorf",
        keepBoth: true,
    });
    const unmodeled = splitPgnComment(comment);
    expect(unmodeled.positionName).toBeUndefined();
    expect(unmodeled.keepBoth).toBe(false);
    expect(unmodeled.commands).toBe("[%crname Najdorf] [%crkeep]");
    expect(unmodeled.text).toBe("Main");

    const odd = splitPgnComment("[%crname a%41] [%crname] [%crkeep yes] [%crname B]", MOVE);
    expect(odd.positionName).toBe("B");
    expect(odd.keepBoth).toBe(false);
    expect(odd.commands).toBe("[%crname a%41] [%crname] [%crkeep yes]");

    const twice = splitPgnComment("[%crname A] [%evp 0,1] [%crname B]", MOVE);
    expect(twice.positionName).toBe("A");
    expect(twice.commands).toBe("[%evp 0,1] [%crname B]");

    // A node that already holds a name lifts none; every crname stays in source order.
    const named = splitPgnComment("[%evp 0,1] [%crname B] [%crkeep]", { ...MOVE, named: true });
    expect(named.positionName).toBeUndefined();
    expect(named.keepBoth).toBe(true);
    expect(named.commands).toBe("[%evp 0,1] [%crname B]");
});

test("nodeMarkCommands writes name then keep and skips an invalid name", () => {
    expect(nodeMarkCommands({ positionName: "A B", keepBoth: true })).toEqual([
        "[%crname A%20B]",
        "[%crkeep]",
    ]);
    expect(nodeMarkCommands({ positionName: " bad " })).toEqual([]);
    expect(nodeMarkCommands({})).toEqual([]);
});
