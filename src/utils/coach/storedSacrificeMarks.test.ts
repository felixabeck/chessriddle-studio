import { makeUci, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { expect, test, vi } from "vitest";
import type { ReportPosition } from "@/bindings";
import { positionFromFen } from "@/utils/chessops";
import { deriveReport } from "@/utils/gameReview";
import {
    createNode,
    defaultTree,
    type TreeNode,
    treeIteratorPlayedLine,
} from "@/utils/treeReducer";
import { correctStoredSacrificeMarks } from "./storedSacrificeMarks";

// Black, to move after White's knight took on f7, is in check and loses material either way.
const FEN = "r2q1r1k/pppb2bp/2np1np1/4p1N1/1P2P3/1QP3P1/P2N1PBP/R1B2RK1 w - - 5 13";
const MOVES = ["g5f7", "f8f7", "b3f7"];

function tree(): TreeNode {
    const { root } = defaultTree(FEN);
    const [chess] = positionFromFen(FEN);
    let parent = root;
    for (const uci of MOVES) {
        const move = parseUci(uci)!;
        chess!.play(move);
        const node = createNode({
            fen: makeFen(chess!.toSetup()),
            move,
            san: makeUci(move),
            halfMoves: parent.halfMoves + 1,
        });
        parent.children.push(node);
        parent = node;
    }
    return root;
}

/** White-relative evaluations of the best and the second line. */
function position(lines: [string, number][], isSacrifice = false): ReportPosition {
    return {
        best: lines.map(([uci, value], index) => ({
            nodes: 1n,
            depth: 16,
            score: { value: { type: "cp" as const, value }, wdl: null },
            uciMoves: [uci],
            sanMoves: [],
            multipv: index + 1,
            nps: 1n,
        })),
        terminal: null,
        isSacrifice,
    };
}

/** A report of the game as the native side writes it with these sacrifice flags. */
function report(root: TreeNode, flags: boolean[], { rootValue = 0, played = "f8f7" } = {}) {
    const nodes = Array.from(treeIteratorPlayedLine(root), ({ node }) => node);
    return deriveReport(
        [
            position([["g5f7", rootValue]]),
            position(
                [
                    [played, 100],
                    ["h8g8", played === "f8f7" ? 700 : 110],
                ],
                flags[1],
            ),
            position([["b3f7", 100]], flags[2]),
            position([["d8e7", 100]], flags[3]),
        ],
        nodes,
    );
}

const OLD = [false, false, true, false];
const NEW = [false, false, false, false];

test.each([
    { name: "a forced only move loses `!!`", options: {}, before: "!!", after: null },
    {
        name: "a move that punishes an error keeps `!`",
        options: { rootValue: 400 },
        before: "!!",
        after: "!",
    },
    {
        name: "a move that is not the only good one loses `!?`",
        options: { played: "h8g8" },
        before: "!?",
        after: null,
    },
    {
        name: "`!?` never becomes `!`, also after an error",
        options: { rootValue: 400, played: "h8g8" },
        before: "!?",
        after: null,
    },
])("$name, as a new report has it", async ({ options, before, after }) => {
    const root = tree();
    const stored = report(root, OLD, options);
    expect(stored.marks[2]).toBe(before);
    const readFlags = vi.fn(async () => NEW);

    const corrected = await correctStoredSacrificeMarks(stored, root, readFlags);

    expect(readFlags).toHaveBeenCalledWith(FEN, MOVES);
    expect(corrected).toEqual(report(root, NEW, options));
    expect(corrected.marks[2]).toBe(after);
});

test("a real sacrifice keeps its mark, and a report without one is not looked up", async () => {
    const root = tree();
    const stored = report(root, OLD);
    expect(await correctStoredSacrificeMarks(stored, root, async () => OLD)).toEqual(stored);

    const plain = report(root, NEW);
    const readFlags = vi.fn(async () => NEW);
    expect(await correctStoredSacrificeMarks(plain, root, readFlags)).toBe(plain);
    expect(readFlags).not.toHaveBeenCalled();
});

test("moves added after the game's end are not looked up", async () => {
    const root = tree();
    const stored = report(root, OLD);
    let last = root;
    while (last.children[0]) last = last.children[0];
    last.gameEnd = {};
    last.children.push(createNode({ ...last, move: parseUci("d8e7")!, san: "Qe7", halfMoves: 0 }));
    const readFlags = vi.fn(async () => NEW);
    const corrected = await correctStoredSacrificeMarks(stored, root, readFlags);
    expect(readFlags).toHaveBeenCalledWith(FEN, MOVES);
    expect(corrected.marks[2]).toBeNull();
});

test("a failed lookup rejects", async () => {
    const root = tree();
    const broken = new Error("broken");
    await expect(
        correctStoredSacrificeMarks(report(root, OLD), root, () => Promise.reject(broken)),
    ).rejects.toBe(broken);
});
