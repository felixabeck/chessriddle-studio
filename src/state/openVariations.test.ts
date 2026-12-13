import { describe, expect, test } from "vitest";
import { getTreeStats } from "@/utils/repertoire";
import { openingLine } from "@/utils/tests/openingLine";
import {
    getBoardState,
    getNodeAtPath,
    isOneMoveSideLine,
    type TreeNode,
} from "@/utils/treeReducer";
import { createOpenVariationCheck, nextOpenVariation } from "./openVariations";
import type { FileChapterOccurrence, FileOccurrenceLookup } from "./transpositionTarget";

/** The moves of `moves` below `root`, appended as a new child of the node at `at`. */
function addLine(root: TreeNode, at: number[], moves: string[]): void {
    const line = openingLine(moves);
    let source = line;
    for (let index = 0; index < at.length; index += 1) source = source.children[0];
    getNodeAtPath(root, at).children.push(source.children[0]);
}

// 1.e4 e5 2.Nf3 Nc6 3.Bb5 and 1.Nf3 Nc6 2.e4 d5 (2...e5): the side line 2...e5 reaches the
// position after 2...Nc6 of the main line, which goes on with 3.Bb5.
const TRANSPOSING = [1, 0, 0, 1];

function transposingTree(): TreeNode {
    const root = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    addLine(root, [], ["Nf3", "Nc6", "e4", "d5"]);
    addLine(root, [1, 0, 0], ["Nf3", "Nc6", "e4", "e5"]);
    return root;
}

function isOpenAt(root: TreeNode, path: number[], file?: FileOccurrenceLookup | null) {
    const parent = getNodeAtPath(root, path.slice(0, -1));
    return createOpenVariationCheck(root, file)(parent, path.at(-1)!, path);
}

describe("createOpenVariationCheck", () => {
    test("a one-move side line that transposes into a line that goes on is not open", () => {
        const root = transposingTree();
        const parent = getNodeAtPath(root, TRANSPOSING.slice(0, -1));
        // Structurally it is a side line one move long.
        expect(isOneMoveSideLine(parent, 1)).toBe(true);
        expect(isOpenAt(root, TRANSPOSING)).toBe(false);
    });

    test("it is open again when the other move order ends there too", () => {
        const root = transposingTree();
        getNodeAtPath(root, [0, 0, 0, 0]).children = [];
        expect(isOpenAt(root, TRANSPOSING)).toBe(true);
    });

    test("a repetition on the move's own line is no continuation", () => {
        // 1.Nf3 Nf6 2.Ng1 e5 (2...Ng8): 2...Ng8 is the starting position again, which goes on.
        const root = openingLine(["Nf3", "Nf6", "Ng1", "e5"]);
        addLine(root, [0, 0, 0], ["Nf3", "Nf6", "Ng1", "Ng8"]);
        expect(getBoardState(getNodeAtPath(root, [0, 0, 0, 1]).fen)).toBe(getBoardState(root.fen));
        expect(isOpenAt(root, [0, 0, 0, 1])).toBe(true);
    });

    test("a continuation is never open, whatever it transposes into", () => {
        const root = transposingTree();
        // 2...d5, the continuation, ends its line.
        expect(isOpenAt(root, [1, 0, 0, 0])).toBe(false);
    });

    describe("another chapter of the file", () => {
        // 1.e4 e5 (1...c5): 1...c5 is a side line one move long.
        const sideLeaf = [0, 1];
        function tree() {
            const root = openingLine(["e4", "e5"]);
            addLine(root, [0], ["e4", "c5"]);
            return root;
        }
        const startKey = getBoardState(openingLine([]).fen);
        function file(occurrence: Partial<FileChapterOccurrence>): FileOccurrenceLookup {
            const c5 = getBoardState(getNodeAtPath(tree(), sideLeaf).fen);
            return {
                chapter: 0,
                occurrences: (boardState) =>
                    boardState === c5
                        ? [
                              {
                                  chapter: 3,
                                  chapterName: "Sicilian",
                                  path: [1, 0],
                                  hasContinuation: true,
                                  rootKey: startKey,
                                  moveOrder: "c4 c5 e4",
                                  color: "white",
                                  ...occurrence,
                              },
                          ]
                        : [],
            };
        }

        test.each([
            { name: "a continuation by another move order closes it", occurrence: {}, open: false },
            {
                name: "an occurrence that ends there leaves it open",
                occurrence: { hasContinuation: false },
                open: true,
            },
            {
                name: "the same moves from the same start are no transposition",
                occurrence: { moveOrder: "e4 c5" },
                open: true,
            },
            {
                name: "the open chapter's own entry in the index does not count",
                occurrence: { chapter: 0 },
                open: true,
            },
        ])("$name", ({ occurrence, open }) => {
            expect(isOpenAt(tree(), sideLeaf, file(occurrence))).toBe(open);
        });

        test("in a repertoire, a game of the open game's colour continuing by the same moves closes it (f-20261212-07)", () => {
            const lookup = (
                color: "white" | "black" | undefined,
                chapterColor: "white" | "black",
            ) => ({
                ...file({ moveOrder: "e4 c5", color: chapterColor }),
                ...(color ? { color } : {}),
            });
            expect(isOpenAt(tree(), sideLeaf, lookup("black", "black"))).toBe(false);
            expect(isOpenAt(tree(), sideLeaf, lookup("white", "black"))).toBe(true);
            // A file that is not a repertoire has no colour on its lookup.
            expect(isOpenAt(tree(), sideLeaf, lookup(undefined, "black"))).toBe(true);
        });

        test("without the file's index only the open chapter counts", () => {
            expect(isOpenAt(tree(), sideLeaf)).toBe(true);
            expect(isOpenAt(tree(), sideLeaf, null)).toBe(true);
        });
    });
});

describe("the count and the jump follow the same rule", () => {
    test("getTreeStats does not count a side line that transposes into a line that goes on", () => {
        const root = transposingTree();
        expect(getTreeStats(root).openVariations).toBe(0);
        // The structural rule alone would count it.
        expect(getTreeStats(root, isOneMoveSideLine).openVariations).toBe(1);

        getNodeAtPath(root, [0, 0, 0, 0]).children = [];
        expect(getTreeStats(root).openVariations).toBe(1);
    });

    test("the jump passes over a side line that transposes into a line that goes on", () => {
        const root = transposingTree();
        // 1.e4 e5 (1...c5): an open variation printed before the transposing one.
        addLine(root, [0], ["e4", "c5"]);
        expect(nextOpenVariation(root, [])).toEqual([0, 1]);
        // From it, the next one wraps back to it instead of landing on 2...e5.
        expect(nextOpenVariation(root, [0, 1])).toEqual([0, 1]);
        expect(nextOpenVariation(root, [0, 1], isOneMoveSideLine)).toEqual(TRANSPOSING);
    });
});
