import { describe, expect, test } from "vitest";
import coachCommentCases from "./coach/coachCommentCases.json";
import {
    decodeCoachComment,
    decodeFolderName,
    decodePositionName,
    encodeCoachComment,
    encodePositionName,
    extractDiagramMarker,
    isValidCoachComment,
    isValidFolderMark,
    isValidFolderName,
    isValidPositionName,
    normalizeCoachComment,
    nodeMarkCommands,
    normalizePositionName,
    replacePgnCommentText,
    splitPgnComment,
} from "./pgnComment";
import { MAIN_FOLDER } from "./treeReducer";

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
        droppedMarks: false,
        shapes: [{ color: "green" }],
    });
    expect(splitPgnComment("Plan").diagram).toBe(false);
    expect(splitPgnComment("Plan").droppedMarks).toBe(false);
});

// The retired "for review" mark (released in 1.4.0 and 1.5.0) is dropped wherever it is read,
// so the next save no longer writes it.
test("splitPgnComment drops the retired [%crreview] and never keeps it in commands", () => {
    expect(splitPgnComment("[%crreview]")).toEqual({
        text: "",
        commands: "",
        evaluation: undefined,
        shapes: [],
        clock: undefined,
        gameEnds: [],
        diagram: false,
        droppedMarks: true,
    });
    expect(
        splitPgnComment("[%cal Ge2e4] [%crreview] [#] Check this [%evp 0,34] [%crreview]"),
    ).toMatchObject({
        text: "Check this",
        commands: "[%evp 0,34]",
        diagram: true,
        droppedMarks: true,
        shapes: [{ color: "green" }],
    });
    // The root (no node marks modeled) drops it too.
    expect(splitPgnComment("[%crreview] Root", { modelGameEnd: true })).toMatchObject({
        text: "Root",
        commands: "",
        droppedMarks: true,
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
    // A move's bare [%crkeep] (never released) is dropped: every own reply already counts.
    const comment = "[%crname Najdorf] [%crkeep] Main";
    const modeled = splitPgnComment(comment, MOVE);
    expect(modeled).toMatchObject({
        text: "Main",
        commands: "",
        positionName: "Najdorf",
        droppedMarks: true,
    });
    // The root models no node marks, so its [%crkeep] stays verbatim like any foreign command.
    const unmodeled = splitPgnComment(comment);
    expect(unmodeled.positionName).toBeUndefined();
    expect(unmodeled.droppedMarks).toBe(false);
    expect(unmodeled.commands).toBe("[%crname Najdorf] [%crkeep]");
    expect(unmodeled.text).toBe("Main");

    const odd = splitPgnComment("[%crname a%41] [%crname] [%crkeep yes] [%crname B]", MOVE);
    expect(odd.positionName).toBe("B");
    expect(odd.droppedMarks).toBe(false);
    expect(odd.commands).toBe("[%crname a%41] [%crname] [%crkeep yes]");

    const twice = splitPgnComment("[%crname A] [%evp 0,1] [%crname B]", MOVE);
    expect(twice.positionName).toBe("A");
    expect(twice.commands).toBe("[%evp 0,1] [%crname B]");

    // A node that already holds a name lifts none; every crname stays in source order.
    const named = splitPgnComment("[%evp 0,1] [%crname B] [%crkeep]", { ...MOVE, named: true });
    expect(named.positionName).toBeUndefined();
    expect(named.droppedMarks).toBe(true);
    expect(named.commands).toBe("[%evp 0,1] [%crname B]");
});

test("nodeMarkCommands writes the name only and skips an invalid name", () => {
    expect(nodeMarkCommands({ positionName: "A B" })).toEqual(["[%crname A%20B]"]);
    expect(nodeMarkCommands({ positionName: " bad " })).toEqual([]);
    expect(nodeMarkCommands({})).toEqual([]);
});

describe("the Coach's comment codec (shared with game_comment_edit.rs)", () => {
    test("normalises, encodes and decodes every shared case; invalid bodies do not decode", () => {
        for (const { text, normalized, body } of coachCommentCases.valid) {
            expect(normalizeCoachComment(text)).toBe(normalized);
            expect(encodeCoachComment(normalized)).toBe(body);
            expect(decodeCoachComment(body)).toBe(normalized);
            expect(isValidCoachComment(normalized)).toBe(true);
        }
        for (const body of coachCommentCases.invalid) {
            expect(decodeCoachComment(body)).toBeUndefined();
        }
    });

    test("an empty or over-long comment is none", () => {
        expect(normalizeCoachComment(" \n \r\n ")).toBeUndefined();
        expect(normalizeCoachComment("é".repeat(1024))).toBe("é".repeat(1024));
        expect(normalizeCoachComment("é".repeat(1025))).toBeUndefined();
    });

    test("the first decodable comment is lifted on a move; a line mark only where a variation opens", () => {
        const split = splitPgnComment("[%crcoach a%41] [%crcoach Good.] [%crcoachline] Mine", {
            modelNodeMarks: true,
        });
        expect(split.coachComment).toBe("Good.");
        expect(split.coachLine).toBeUndefined();
        expect(split.commands).toBe("[%crcoach a%41] [%crcoachline]");
        expect(split.text).toBe("Mine");

        const opening = splitPgnComment("[%crcoachline] [%crcoach Good.]", {
            modelNodeMarks: true,
            variationStart: true,
            coached: true,
        });
        expect(opening.coachLine).toBe(true);
        expect(opening.coachComment).toBeUndefined();
        expect(opening.commands).toBe("[%crcoach Good.]");

        expect(splitPgnComment("[%crcoach Good.]").coachComment).toBeUndefined();
    });

    test("the first of two valid comments wins; a bad separator, a bad escape or a bare command stays verbatim", () => {
        const two = splitPgnComment("[%crcoach First.] [%crcoach Second.]", {
            modelNodeMarks: true,
        });
        expect(two.coachComment).toBe("First.");
        expect(two.commands).toBe("[%crcoach Second.]");
        for (const command of [
            "[%crcoach\tTab.]",
            "[%crcoach  Two spaces.]",
            "[%crcoach Bad %FF byte]",
            "[%crcoach]",
        ]) {
            const split = splitPgnComment(command, { modelNodeMarks: true });
            expect({ command, coachComment: split.coachComment, commands: split.commands }).toEqual(
                {
                    command,
                    coachComment: undefined,
                    commands: command,
                },
            );
        }
        const argued = splitPgnComment("[%crcoachline x]", {
            modelNodeMarks: true,
            variationStart: true,
        });
        expect(argued.coachLine).toBeUndefined();
        expect(argued.commands).toBe("[%crcoachline x]");
        expect(decodeCoachComment("%FF")).toBeUndefined();
    });

    test("the writer puts the line mark only on a move written as a variation's first move", () => {
        const node = { coachComment: "Good.\nBetter: d4.", coachLine: true as const };
        expect(nodeMarkCommands(node)).toEqual(["[%crcoach Good.%0ABetter: d4.]"]);
        expect(nodeMarkCommands(node, { variationStart: true })).toEqual([
            "[%crcoach Good.%0ABetter: d4.]",
            "[%crcoachline]",
        ]);
        expect(nodeMarkCommands({ coachComment: " not normalised" })).toEqual([]);
    });
});

describe("position order marks", () => {
    const marks = { modelNodeMarks: true };

    test("a well-formed rank beside a name is lifted, before or after it", () => {
        expect(splitPgnComment("[%crname Open] [%crorder 3]", marks)).toMatchObject({
            positionName: "Open",
            positionOrder: 3,
            commands: "",
        });
        expect(splitPgnComment("[%crorder 2] [%crname Open]", marks)).toMatchObject({
            positionName: "Open",
            positionOrder: 2,
            commands: "",
        });
        expect(splitPgnComment("[%crorder 999999]", { ...marks, named: true }).positionOrder).toBe(
            999999,
        );
    });

    test("a malformed rank is ignored and kept verbatim", () => {
        for (const body of ["0", "01", "1000000", "-1", "1.5", "abc", "", "2 3"]) {
            const mark = `[%crorder ${body}]`.replace("crorder ]", "crorder]");
            const split = splitPgnComment(`[%crname Open] ${mark}`, marks);
            expect(split.positionOrder).toBeUndefined();
            expect(split.commands).toBe(mark);
            expect(split.droppedMarks).toBe(false);
        }
        // Not modeled (the root): kept verbatim.
        const root = splitPgnComment("[%crname Open] [%crorder 1]");
        expect(root.positionOrder).toBeUndefined();
        expect(root.commands).toBe("[%crname Open] [%crorder 1]");
    });

    test("a redundant well-formed rank is dropped, never kept to rank a later name", () => {
        const twice = splitPgnComment("[%crname Open] [%crorder 1] [%crorder 2]", marks);
        expect(twice).toMatchObject({ positionOrder: 1, commands: "", droppedMarks: true });
        // A rank stands only beside a name: on an unnamed move it is dropped.
        const unnamed = splitPgnComment("[%evp 0,1] [%crorder 1] [%emt 0:00:05]", marks);
        expect(unnamed.positionOrder).toBeUndefined();
        expect(unnamed.commands).toBe("[%evp 0,1] [%emt 0:00:05]");
        expect(unnamed.droppedMarks).toBe(true);
        // The node already holds a rank (an earlier comment of the move).
        const ranked = splitPgnComment("[%crorder 1]", { ...marks, named: true, ordered: true });
        expect(ranked).toMatchObject({ commands: "", droppedMarks: true });
        expect(ranked.positionOrder).toBeUndefined();
    });

    test("the rank is written right after the name, and only with one", () => {
        expect(nodeMarkCommands({ positionName: "Open", positionOrder: 4 })).toEqual([
            "[%crname Open]",
            "[%crorder 4]",
        ]);
        expect(nodeMarkCommands({ positionOrder: 4 })).toEqual([]);
        expect(nodeMarkCommands({ positionName: "Open", positionOrder: 0 })).toEqual([
            "[%crname Open]",
        ]);
    });
});

test("a bare training pause is lifted from a move, once; with an argument or on the root it stays", () => {
    const marks = { modelNodeMarks: true };
    expect(splitPgnComment("[%crpause] [%evp 0,1] Old [%crpause]", marks)).toMatchObject({
        trainingPaused: true,
        commands: "[%evp 0,1]",
    });
    for (const split of [splitPgnComment("[%crpause x]", marks), splitPgnComment("[%crpause]")]) {
        expect(split.trainingPaused).toBeUndefined();
        expect(split.commands).toContain("[%crpause");
    }
    expect(nodeMarkCommands({ folder: MAIN_FOLDER, trainingPaused: true })).toEqual([
        "[%crfolder]",
        "[%crpause]",
    ]);
});

describe("folder marks", () => {
    const marks = { modelNodeMarks: true };

    test("a readable folder mark is lifted; a bare one is the Main mark", () => {
        expect(splitPgnComment("[%crfolder Smith%20prep] Text", marks)).toMatchObject({
            folder: "Smith prep",
            commands: "",
            text: "Text",
        });
        expect(splitPgnComment("[%evp 0,1] [%crfolder]", marks)).toMatchObject({
            folder: MAIN_FOLDER,
            commands: "[%evp 0,1]",
        });
    });

    test("an unreadable mark is ignored and kept verbatim; on the root nothing is lifted", () => {
        for (const mark of [
            "[%crfolder Main]",
            "[%crfolder mAIN]",
            "[%crfolder two words]",
            "[%crfolder %ZZ]",
            "[%crfolder\tSmith]",
            `[%crfolder ${"x".repeat(81)}]`,
        ]) {
            const split = splitPgnComment(mark, marks);
            expect(split.folder).toBeUndefined();
            expect(split.commands).toBe(mark);
            expect(split.droppedMarks).toBe(false);
        }
        const root = splitPgnComment("[%crfolder Smith]");
        expect(root.folder).toBeUndefined();
        expect(root.commands).toBe("[%crfolder Smith]");
    });

    test("a repeated readable mark is dropped, never kept to become the folder later", () => {
        const twice = splitPgnComment("[%crfolder A] [%crfolder B] [%crfolder]", marks);
        expect(twice).toMatchObject({ folder: "A", commands: "", droppedMarks: true });
        const held = splitPgnComment("[%crfolder B]", { ...marks, foldered: true });
        expect(held).toMatchObject({ commands: "", droppedMarks: true });
        expect(held.folder).toBeUndefined();
    });

    test("folder names and marks: 1 to 80 characters, normalised, never Main", () => {
        expect(isValidFolderName("Smith")).toBe(true);
        expect(isValidFolderName("x".repeat(80))).toBe(true);
        for (const invalid of ["", "Main", "main", " Smith", "a  b", "x".repeat(81), 3]) {
            expect(isValidFolderName(invalid)).toBe(false);
        }
        expect(isValidFolderMark(MAIN_FOLDER)).toBe(true);
        expect(isValidFolderMark("MAIN")).toBe(false);
        expect(decodeFolderName("Smith%5D")).toBe("Smith]");
        expect(decodeFolderName("Main")).toBeUndefined();
        expect(decodeFolderName("Smith%5d")).toBeUndefined();
    });

    test("the folder is written after the name and rank, and reads back byte for byte", () => {
        expect(
            nodeMarkCommands({ positionName: "Open", positionOrder: 2, folder: "Smith [prep]" }),
        ).toEqual(["[%crname Open]", "[%crorder 2]", "[%crfolder Smith%20%5Bprep%5D]"]);
        expect(nodeMarkCommands({ folder: MAIN_FOLDER })).toEqual(["[%crfolder]"]);
        expect(nodeMarkCommands({ folder: "Main" })).toEqual([]);
        const written = nodeMarkCommands({ folder: "Smith [prep]" }).join(" ");
        expect(splitPgnComment(written, marks).folder).toBe("Smith [prep]");
    });
});
