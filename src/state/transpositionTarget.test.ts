import { describe, expect, test } from "vitest";
import { defaultTree, getBoardState } from "@/utils/treeReducer";
import {
    continuesElsewhere,
    getMoveLine,
    getTranspositionTarget,
    type FileChapterOccurrence,
    type OpenChapterOccurrence,
    type OpenMoveLine,
    type TranspositionTarget,
} from "./transpositionTarget";

const START_KEY = getBoardState("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
const AFTER_E4_KEY = getBoardState("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");

type RuleCase = {
    name: string;
    move: OpenMoveLine;
    openOccurrences: OpenChapterOccurrence[];
    fileOccurrences: FileChapterOccurrence[];
    expected: TranspositionTarget | undefined;
};

describe("getTranspositionTarget", () => {
    const cases: RuleCase[] = [
        {
            name: "returns undefined for the root path",
            move: { path: [], rootKey: START_KEY, moveOrder: "", chapter: 0 },
            openOccurrences: [{ path: [1, 0], hasContinuation: true }],
            fileOccurrences: [
                {
                    chapter: 1,
                    chapterName: "Ch 2",
                    path: [0],
                    hasContinuation: true,
                    rootKey: AFTER_E4_KEY,
                    moveOrder: "",
                    color: "white",
                },
            ],
            expected: undefined,
        },
        {
            name: "open-chapter analysed target wins over a later chapter's analysed target",
            move: { path: [0, 0, 0], rootKey: START_KEY, moveOrder: "e4 e5 Nf3", chapter: 0 },
            openOccurrences: [
                { path: [0, 0, 0], hasContinuation: true },
                { path: [1, 0, 0], hasContinuation: true },
            ],
            fileOccurrences: [
                {
                    chapter: 1,
                    chapterName: "Vienna",
                    path: [0, 0, 0],
                    hasContinuation: true,
                    rootKey: START_KEY,
                    moveOrder: "Nf3 e5 e4",
                    color: "white",
                },
            ],
            expected: { scope: "chapter", path: [1, 0, 0] },
        },
        {
            name: "analysed occurrence in another chapter wins over an empty one in the open chapter",
            move: { path: [0, 0, 0], rootKey: START_KEY, moveOrder: "e4 e5 Nf3", chapter: 0 },
            openOccurrences: [
                { path: [0, 0, 0], hasContinuation: false },
                { path: [1, 0, 0], hasContinuation: false },
            ],
            fileOccurrences: [
                {
                    chapter: 2,
                    chapterName: "Italian",
                    path: [0, 0, 0],
                    hasContinuation: true,
                    rootKey: START_KEY,
                    moveOrder: "Nf3 e5 e4",
                    color: "white",
                },
            ],
            expected: { scope: "file", chapter: 2, chapterName: "Italian", path: [0, 0, 0] },
        },
        {
            name: "shared move order in another chapter is no target, including differently spelled roots",
            move: {
                path: [0],
                rootKey: getBoardState("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b HAha -"),
                moveOrder: "e5",
                chapter: 0,
            },
            openOccurrences: [],
            fileOccurrences: [
                {
                    chapter: 1,
                    chapterName: "Duplicate line",
                    path: [1, 0],
                    hasContinuation: true,
                    rootKey: getBoardState(
                        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 7 25",
                    ),
                    moveOrder: "e5",
                    color: "white",
                },
            ],
            expected: undefined,
        },
        {
            name: "same moveOrder from a different starting position in another chapter is a target",
            move: { path: [0], rootKey: START_KEY, moveOrder: "e4", chapter: 0 },
            openOccurrences: [],
            fileOccurrences: [
                {
                    chapter: 1,
                    chapterName: "Setup position",
                    path: [0],
                    hasContinuation: true,
                    rootKey: AFTER_E4_KEY,
                    moveOrder: "e4",
                    color: "white",
                },
            ],
            expected: { scope: "file", chapter: 1, chapterName: "Setup position", path: [0] },
        },
        {
            name: "different move order to the same position in another chapter is a target",
            move: { path: [0, 0, 0], rootKey: START_KEY, moveOrder: "e4 e5 Nf3", chapter: 0 },
            openOccurrences: [],
            fileOccurrences: [
                {
                    chapter: 1,
                    chapterName: "Transposed",
                    path: [0, 0, 0],
                    hasContinuation: false,
                    rootKey: START_KEY,
                    moveOrder: "Nf3 e5 e4",
                    color: "white",
                },
            ],
            expected: { scope: "file", chapter: 1, chapterName: "Transposed", path: [0, 0, 0] },
        },
        {
            name: "another chapter's root is a target for a move that reaches its start position",
            move: { path: [0], rootKey: START_KEY, moveOrder: "e4", chapter: 0 },
            openOccurrences: [],
            fileOccurrences: [
                {
                    chapter: 3,
                    chapterName: "1.e4 Tabiya",
                    path: [],
                    hasContinuation: true,
                    rootKey: AFTER_E4_KEY,
                    moveOrder: "",
                    color: "white",
                },
            ],
            expected: { scope: "file", chapter: 3, chapterName: "1.e4 Tabiya", path: [] },
        },
        {
            name: "ignores occurrences from the open chapter's own number",
            move: { path: [0, 0, 0], rootKey: START_KEY, moveOrder: "e4 e5 Nf3", chapter: 2 },
            openOccurrences: [],
            fileOccurrences: [
                {
                    chapter: 2,
                    chapterName: "Open chapter stale copy",
                    path: [1, 0, 0],
                    hasContinuation: true,
                    rootKey: START_KEY,
                    moveOrder: "Nf3 e5 e4",
                    color: "white",
                },
                {
                    chapter: 4,
                    chapterName: "Other chapter",
                    path: [0, 0, 0],
                    hasContinuation: false,
                    rootKey: START_KEY,
                    moveOrder: "Nf3 e5 e4",
                    color: "white",
                },
            ],
            expected: { scope: "file", chapter: 4, chapterName: "Other chapter", path: [0, 0, 0] },
        },
        {
            name: "ignores self, ancestors, and descendants on the move's own line and returns undefined when none remain",
            move: { path: [0, 0], rootKey: START_KEY, moveOrder: "e4 e5", chapter: 0 },
            openOccurrences: [
                { path: [], hasContinuation: true },
                { path: [0], hasContinuation: true },
                { path: [0, 0], hasContinuation: true },
                { path: [0, 0, 0, 0], hasContinuation: true },
            ],
            fileOccurrences: [],
            expected: undefined,
        },
        {
            name: "orders other chapters by chapter number when picking among file candidates",
            move: { path: [0, 0, 0], rootKey: START_KEY, moveOrder: "e4 e5 Nf3", chapter: 0 },
            openOccurrences: [],
            fileOccurrences: [
                {
                    chapter: 3,
                    chapterName: "Later",
                    path: [0, 0, 0],
                    hasContinuation: true,
                    rootKey: START_KEY,
                    moveOrder: "Nf3 e5 e4",
                    color: "white",
                },
                {
                    chapter: 1,
                    chapterName: "Earlier",
                    path: [0, 0, 0],
                    hasContinuation: true,
                    rootKey: START_KEY,
                    moveOrder: "e4 Nf6 Nf3",
                    color: "white",
                },
            ],
            expected: { scope: "file", chapter: 1, chapterName: "Earlier", path: [0, 0, 0] },
        },
        {
            name: "when no candidate continues, first open-chapter candidate wins over file candidates",
            move: { path: [0, 0, 0], rootKey: START_KEY, moveOrder: "e4 e5 Nf3", chapter: 0 },
            openOccurrences: [{ path: [1, 0, 0], hasContinuation: false }],
            fileOccurrences: [
                {
                    chapter: 1,
                    chapterName: "Other",
                    path: [0, 0, 0],
                    hasContinuation: false,
                    rootKey: START_KEY,
                    moveOrder: "Nf3 e5 e4",
                    color: "white",
                },
            ],
            expected: { scope: "chapter", path: [1, 0, 0] },
        },
    ];

    test.each(cases)("$name", ({ move, openOccurrences, fileOccurrences, expected }) => {
        expect(getTranspositionTarget(move, openOccurrences, fileOccurrences)).toEqual(expected);
    });
});

describe("continuesElsewhere", () => {
    const move: OpenMoveLine = {
        path: [0, 0, 0],
        rootKey: START_KEY,
        moveOrder: "e4 e5 Nf3",
        chapter: 0,
    };
    const inFile = (occurrence: Partial<FileChapterOccurrence>): FileChapterOccurrence => ({
        chapter: 1,
        chapterName: "Other",
        path: [0, 0, 0],
        hasContinuation: true,
        rootKey: START_KEY,
        moveOrder: "Nf3 e5 e4",
        color: "white",
        ...occurrence,
    });
    const cases: {
        name: string;
        move?: OpenMoveLine;
        openOccurrences: OpenChapterOccurrence[];
        fileOccurrences: FileChapterOccurrence[];
        expected: boolean;
    }[] = [
        {
            name: "an occurrence elsewhere in the chapter goes on",
            openOccurrences: [{ path: [1, 0, 0], hasContinuation: true }],
            fileOccurrences: [],
            expected: true,
        },
        {
            name: "the only other occurrence ends there",
            openOccurrences: [{ path: [1, 0, 0], hasContinuation: false }],
            fileOccurrences: [],
            expected: false,
        },
        {
            name: "a later candidate goes on after one that ends",
            openOccurrences: [
                { path: [1, 0, 0], hasContinuation: false },
                { path: [2, 0, 0], hasContinuation: true },
            ],
            fileOccurrences: [],
            expected: true,
        },
        {
            name: "an earlier position of the move's own line is a repetition",
            openOccurrences: [{ path: [0], hasContinuation: true }],
            fileOccurrences: [],
            expected: false,
        },
        {
            name: "a later position of the move's own line is a repetition",
            openOccurrences: [{ path: [0, 0, 0, 0, 1], hasContinuation: true }],
            fileOccurrences: [],
            expected: false,
        },
        {
            name: "another chapter goes on",
            openOccurrences: [],
            fileOccurrences: [inFile({})],
            expected: true,
        },
        {
            name: "another chapter ends there",
            openOccurrences: [],
            fileOccurrences: [inFile({ hasContinuation: false })],
            expected: false,
        },
        {
            name: "another chapter reaches it by the same moves from the same start",
            openOccurrences: [],
            fileOccurrences: [inFile({ moveOrder: "e4 e5 Nf3" })],
            expected: false,
        },
        {
            name: "the open chapter's own index entry",
            openOccurrences: [],
            fileOccurrences: [inFile({ chapter: 0 })],
            expected: false,
        },
        {
            name: "the root has no transposition",
            move: { ...move, path: [] },
            openOccurrences: [{ path: [1, 0, 0], hasContinuation: true }],
            fileOccurrences: [inFile({})],
            expected: false,
        },
    ];

    test.each(cases)("$name", ({ move: moved, openOccurrences, fileOccurrences, expected }) => {
        const line = moved ?? move;
        expect(continuesElsewhere(line, openOccurrences, fileOccurrences)).toBe(expected);
        // It is true exactly when the marker's target is one that goes on.
        const target = getTranspositionTarget(line, openOccurrences, fileOccurrences);
        const targetContinues =
            target !== undefined &&
            [...openOccurrences, ...fileOccurrences].some(
                (occurrence) =>
                    occurrence.hasContinuation &&
                    occurrence.path.join() === target.path.join() &&
                    (target.scope === "chapter"
                        ? !("chapter" in occurrence)
                        : "chapter" in occurrence && occurrence.chapter === target.chapter),
            );
        expect(targetContinues).toBe(expected);
    });

    test("in a repertoire, a chapter of the open game's colour goes on after the same moves (f-20261212-07)", () => {
        const shared = inFile({ moveOrder: "e4 e5 Nf3", color: "black" });
        // The other game plays on from the same line: the side line is not open.
        expect(continuesElsewhere(move, [], [shared], "black")).toBe(true);
        // A game of the other colour does not continue the open game's line.
        expect(continuesElsewhere(move, [], [shared], "white")).toBe(false);
        // Without a colour (a file that is not a repertoire) a shared opening never counts.
        expect(continuesElsewhere(move, [], [shared])).toBe(false);
        // The marker still skips a shared move order: it is no transposition.
        expect(getTranspositionTarget(move, [], [shared])).toBeUndefined();
    });
});

test("getMoveLine derives normalized rootKey and SAN sequence along path", () => {
    const fourField = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b HAha -";
    const tree = defaultTree(fourField);
    tree.root.children = [
        {
            ...defaultTree().root,
            san: "e5",
            children: [{ ...defaultTree().root, san: "Nf3", children: [] }],
        },
        {
            ...defaultTree().root,
            san: "c5",
            children: [],
        },
    ];

    expect(getMoveLine(tree.root, [0, 0])).toEqual({
        rootKey: AFTER_E4_KEY,
        moveOrder: "e5 Nf3",
    });
    expect(getMoveLine(tree.root, [1])).toEqual({
        rootKey: AFTER_E4_KEY,
        moveOrder: "c5",
    });
});
