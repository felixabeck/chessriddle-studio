import { describe, expect, test } from "vitest";
import { buildFromTree, firstPracticeCards } from "@/components/files/opening";
import { CONFIRMATION_KEY_LENGTH, confirmationKey } from "@/state/repertoireConfirmations";
import { treeFromLines } from "@/tests/treeFixtures";
import { subtreeCountsFor } from "./repertoireCounts";
import {
    lineDeletion,
    lineFirstMoves,
    lineMovesFromHere,
    linesFrom,
    severalReplies,
    tableMovesAt,
    transposingMovesAt,
} from "./repertoireLines";
import { defaultTree, getBoardState, getNodeAtPath, type TreeNode } from "./treeReducer";

const treeOf = treeFromLines;

const sans = (root: TreeNode, path: number[]) =>
    path.map((_, depth) => getNodeAtPath(root, path.slice(0, depth + 1)).san);

describe("lines from a position", () => {
    test("every leaf below each move is one line, in tree order", () => {
        const root = treeOf([
            ["e4", "e5", "Nf3"],
            ["e4", "e5", "Bc4"],
            ["e4", "c5"],
            ["d4", "d5"],
        ]);
        const lines = linesFrom(root, [], []);
        expect(lines.map((line) => sans(root, line.leafPath).join(" "))).toEqual([
            "e4 e5 Nf3",
            "e4 e5 Bc4",
            "e4 c5",
            "d4 d5",
        ]);
        expect(lines.map((line) => line.moves)).toEqual([3, 3, 2, 2]);
        // From 1. e4: the lines start with Black's replies, the moves counted from here.
        const fromE4 = linesFrom(root, [0], []);
        expect(fromE4.map((line) => line.moves)).toEqual([2, 2, 1]);
        expect(
            lineMovesFromHere(root, fromE4[0], 1).map((move) => `${move.halfMoves}:${move.san}`),
        ).toEqual(["2:e5", "3:Nf3"]);
        // The line count equals the leaves below the table's moves.
        const counts = subtreeCountsFor(root);
        const tableLines = tableMovesAt(root, [0], []).reduce(
            (sum, move) => sum + (counts.get(move.node)?.lines ?? 0),
            0,
        );
        expect(fromE4).toHaveLength(tableLines);
    });

    test("a leaf position has no lines unless the tree goes on from it elsewhere", () => {
        // 1. e4 e5 2. Nf3 Nc6 and 1. Nf3 Nc6 2. e4 e5 3. Bb5 reach the same position.
        const root = treeOf([
            ["e4", "e5", "Nf3", "Nc6"],
            ["Nf3", "Nc6", "e4", "e5", "Bb5", "a6"],
            ["d4"],
        ]);
        expect(linesFrom(root, [2], [])).toEqual([]);
        const fromTransposed = linesFrom(root, [0, 0, 0, 0], []);
        expect(fromTransposed).toHaveLength(1);
        expect(fromTransposed[0].first.transposed).toBe(true);
        expect(sans(root, fromTransposed[0].leafPath).join(" ")).toBe("Nf3 Nc6 e4 e5 Bb5 a6");
        expect(fromTransposed[0].moves).toBe(2);
        // From the root, the 1. e4 line ends where the 1. Nf3 line goes on: it continues.
        const fromRoot = linesFrom(root, [], []);
        expect(fromRoot.map((line) => line.continues)).toEqual([true, false, false]);
    });

    test("the first moves are the table's moves, inside Start first", () => {
        // The position after 1. d4 Nf6 2. c4 e6 is reached outside Start (under 1. d4, earlier in
        // tree order) and inside Start (under 1. c4 twice); 3. Nc3 is held outside and inside.
        const root = treeOf([
            ["d4", "Nf6", "c4", "e6", "Nc3", "d5"],
            ["c4", "Nf6", "d4", "e6", "g3"],
            ["c4", "e6", "d4", "Nf6", "Nc3", "Bb4"],
            ["c4", "e6", "d4", "Nf6", "Nc3", "c5"],
            ["d4", "Nf6", "c4", "e6", "Bg5"],
        ]);
        const start = [1];
        const cursor = [1, 0, 0, 0];
        const firsts = lineFirstMoves(root, cursor, start);
        // 3. Bg5 is held only outside Start: it follows the moves held inside.
        expect(firsts.map((move) => `${move.san}@${move.path.join(".")}`)).toEqual([
            "g3@1.0.0.0.0",
            "Nc3@1.1.0.0.0",
            "Bg5@0.0.0.0.1",
        ]);
        expect(tableMovesAt(root, cursor, start).map((move) => move.path)).toEqual(
            firsts.map((move) => move.path),
        );
        const lines = linesFrom(root, cursor, start);
        expect(lines).toHaveLength(4);
        // Without Start the outside occurrence comes first, as in the table.
        expect(lineFirstMoves(root, cursor, []).map((move) => move.path.join("."))).toEqual([
            "1.0.0.0.0",
            "0.0.0.0.0",
            "0.0.0.0.1",
        ]);
        // A position outside Start lists the whole tree's moves, its own first.
        expect(tableMovesAt(root, [0, 0, 0, 0], start).map((move) => move.path.join("."))).toEqual([
            "0.0.0.0.0",
            "0.0.0.0.1",
            "1.0.0.0.0",
        ]);
    });

    test("a repetition never lists a leaf twice or deletes the position's own line", () => {
        // 1. Nf3 Nf6 2. Ng1 Ng8 reaches the start position again; 3. d4 follows.
        const root = treeOf([["Nf3", "Nf6", "Ng1", "Ng8", "d4"]]);
        const fromRoot = linesFrom(root, [], []);
        expect(fromRoot.map((line) => line.key)).toEqual(["0.0.0.0.0"]);
        const repeated = [0, 0, 0, 0];
        const fromRepeated = linesFrom(root, repeated, []);
        expect(fromRepeated.map((line) => line.key)).toEqual(["0.0.0.0.0"]);
        expect(fromRepeated[0].first.path).toEqual([0, 0, 0, 0, 0]);
        const deletion = lineDeletion(root, fromRepeated, new Set(["0.0.0.0.0"]));
        expect(deletion).toEqual({ paths: [[0, 0, 0, 0, 0]], lines: 1, moves: 1, transposed: 0 });
        const all = lineDeletion(root, fromRoot, new Set(["0.0.0.0.0"]));
        expect(all.paths).toEqual([[0]]);
        expect(all.moves).toBe(5);
    });

    test("a transposed line is numbered from here, not from where the tree holds it", () => {
        // After 1. Nf3 Nf6 2. Ng1 Ng8 the start position is reached at ply 4; 1. e4 e5 is held at
        // the root, so from here it is 3. e4 e5.
        const root = treeOf([
            ["Nf3", "Nf6", "Ng1", "Ng8", "d4"],
            ["e4", "e5"],
        ]);
        const here = getNodeAtPath(root, [0, 0, 0, 0]);
        const lines = linesFrom(root, [0, 0, 0, 0], []);
        expect(lines.map((line) => line.key)).toEqual(["0.0.0.0.0", "1.0"]);
        expect(
            lineMovesFromHere(root, lines[1], here.halfMoves).map(
                (move) => `${move.halfMoves}:${move.san}`,
            ),
        ).toEqual(["5:e4", "6:e5"]);
    });

    test("a line back to a position it passed does not continue by transposition", () => {
        const repetition = treeOf([["Nf3", "Nf6", "Ng1", "Ng8"]]);
        expect(linesFrom(repetition, [], []).map((line) => line.continues)).toEqual([false]);
        // Another move held at the start position does go on from there.
        const branching = treeOf([["Nf3", "Nf6", "Ng1", "Ng8"], ["e4"]]);
        expect(linesFrom(branching, [], []).map((line) => line.continues)).toEqual([true, false]);
    });

    test("numbers the moves from a Black-to-move start position", () => {
        const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const root = treeOf([["e5", "Nf3", "Nc6"]], fen);
        const [only] = linesFrom(root, [0], []);
        expect(lineMovesFromHere(root, only, 2).map((move) => move.halfMoves)).toEqual([3, 4]);
    });

    test("the deepest name on the whole path names a line", () => {
        const root = treeOf([
            ["e4", "c6", "d4", "d5", "e5"],
            ["e4", "c6", "d4", "d5", "exd5"],
        ]);
        getNodeAtPath(root, [0, 0]).positionName = "Caro-Kann";
        getNodeAtPath(root, [0, 0, 0, 0, 0]).positionName = "Advance";
        const lines = linesFrom(root, [0, 0, 0], []);
        expect(lines.map((line) => line.name)).toEqual(["Advance", "Caro-Kann"]);
    });
});

describe("deleting lines", () => {
    const root = treeOf([
        ["e4", "e5", "Nf3", "Nc6"],
        ["e4", "e5", "Nf3", "d6"],
        ["e4", "e5", "Bc4"],
        ["e4", "c5"],
    ]);
    const lines = linesFrom(root, [], []);
    const keyOf = (moves: string) =>
        lines.find((line) => sans(root, line.leafPath).join(" ") === moves)!.key;

    test("a partial selection removes only the selected leaves' own moves", () => {
        const deletion = lineDeletion(root, lines, new Set([keyOf("e4 e5 Nf3 Nc6")]));
        expect(deletion).toEqual({
            paths: [[0, 0, 0, 0]],
            lines: 1,
            moves: 1,
            transposed: 0,
        });
    });

    test("selecting every line below a move removes the move", () => {
        const deletion = lineDeletion(
            root,
            lines,
            new Set([keyOf("e4 e5 Nf3 Nc6"), keyOf("e4 e5 Nf3 d6"), keyOf("e4 c5")]),
        );
        expect(deletion.paths).toEqual([
            [0, 0, 0],
            [0, 1],
        ]);
        expect(deletion.moves).toBe(4);
        expect(deletion.lines).toBe(3);
    });

    test("selecting every line from here removes the first moves, never the position", () => {
        const fromE4 = linesFrom(root, [0], []);
        const deletion = lineDeletion(root, fromE4, new Set(fromE4.map((line) => line.key)));
        expect(deletion.paths).toEqual([
            [0, 0],
            [0, 1],
        ]);
        expect(deletion.moves).toBe(6);
    });

    test("a transposed line is counted as one held after another move order", () => {
        const transposing = treeOf([
            ["e4", "e5", "Nf3", "Nc6"],
            ["Nf3", "Nc6", "e4", "e5", "Bb5", "a6"],
        ]);
        const fromHere = linesFrom(transposing, [0, 0, 0, 0], []);
        const deletion = lineDeletion(transposing, fromHere, new Set([fromHere[0].key]));
        expect(deletion).toEqual({ paths: [[1, 0, 0, 0, 0]], lines: 1, moves: 2, transposed: 1 });
    });
});

test("an opponent move transposes only into a position an unmarked line holds", () => {
    // From 1. d4 Nf6 2. e4 the move 2... d6 reaches 1. e4 d6 2. d4 Nf6, whose 2. d4 is marked.
    const lines = [
        ["e4", "d6", "d4", "Nf6", "Nc3"],
        ["d4", "Nf6", "e4"],
    ];
    const from = [1, 0, 0];
    const marked = treeOf(lines);
    expect(transposingMovesAt(marked, from, [], "white", ["d6"])).toHaveLength(1);
    const again = treeOf([...lines, ["d4", "d6", "e4", "Nf6", "Nc3"]]);
    for (const root of [marked, again]) getNodeAtPath(root, [0, 0, 0]).nags = [2];
    // A mark is an edit and makes a new root; the sets are computed once per root.
    const edited = (root: TreeNode) => ({ ...root });
    expect(transposingMovesAt(edited(marked), from, [], "white", ["d6"])).toEqual([]);
    expect(
        transposingMovesAt(edited(again), from, [], "white", ["d6"]).map((move) => move.path),
    ).toEqual([[1, 1, 0, 0]]);

    // Inside a Start too: from 1. e4 e5 2. Nf3 Nf6 3. d4 the move 3... d6 is held below the marked
    // 2. d4 and, later in the tree, after 2. Nf3 d6 3. d4 Nf6.
    const inside = treeOf([
        ["e4", "e5", "d4", "d6", "Nf3", "Nf6", "Bd3"],
        ["e4", "e5", "Nf3", "Nf6", "d4"],
        ["e4", "e5", "Nf3", "d6", "d4", "Nf6", "Bd3"],
    ]);
    const fromInside = [0, 0, 1, 0, 0];
    const paths = (root: TreeNode) =>
        transposingMovesAt(root, fromInside, [0], "white", ["d6"]).map((move) => move.path);
    expect(paths(inside)).toEqual([[0, 0, 0, 0, 0, 0]]);
    getNodeAtPath(inside, [0, 0, 0]).nags = [2];
    expect(paths(edited(inside))).toEqual([[0, 0, 1, 1, 0, 0]]);
});

describe("several replies", () => {
    test("lists positions where the player has two or more replies, not mistakes", () => {
        const root = treeOf([
            ["e4", "e5", "Nf3"],
            ["e4", "e5", "Bc4"],
            ["e4", "c5", "Nf3"],
            ["e4", "c5", "c3"],
            ["e4", "e6", "d4"],
            ["e4", "e6", "Qh5"],
            ["d4"],
        ]);
        // 2. Qh5 after 1. e4 e6 is marked ?: one reply there.
        getNodeAtPath(root, [0, 2, 1]).nags = [2];
        const entries = severalReplies(root, "white");
        expect(entries.map((entry) => entry.path)).toEqual([[], [0, 0], [0, 1]]);
        expect(entries[1].replies.map((reply) => reply.san)).toEqual(["Nf3", "Bc4"]);
        // Black has several replies after 1. e4: only in a Black repertoire.
        expect(severalReplies(root, "black").map((entry) => entry.path)).toEqual([[0]]);
    });

    test("a position below a marked own move is listed only where an unmarked order holds it", () => {
        // 2. Nf3 is marked; below it stand 3. Bb5 and 3. Bc4 after 2... Nc6, 3. d4 and 3. c3 after
        // 2... d6. 1. Nf3 Nc6 2. e4 e5 reaches the first position unmarked, with 3. Bc4 and 3. d4.
        const root = treeOf([
            ["e4", "e5", "Nf3", "Nc6", "Bb5"],
            ["e4", "e5", "Nf3", "Nc6", "Bc4"],
            ["e4", "e5", "Nf3", "d6", "d4"],
            ["e4", "e5", "Nf3", "d6", "c3"],
            ["Nf3", "Nc6", "e4", "e5", "Bc4"],
            ["Nf3", "Nc6", "e4", "e5", "d4"],
        ]);
        getNodeAtPath(root, [0, 0, 0]).nags = [4];
        const entries = severalReplies(root, "white").filter((entry) => entry.path.length > 0);
        expect(entries.map((entry) => entry.path)).toEqual([[1, 0, 0, 0]]);
        expect(entries[0].replies.map((reply) => reply.san)).toEqual(["Bc4", "d4"]);
    });

    test("unites the replies of every occurrence at the first one", () => {
        const root = treeOf([
            ["e4", "e5", "Nf3", "Nc6", "Bc4"],
            ["Nf3", "Nc6", "e4", "e5", "Bb5"],
        ]);
        const entries = severalReplies(root, "white").filter((entry) => entry.path.length > 0);
        expect(entries).toHaveLength(1);
        expect(entries[0].path).toEqual([0, 0, 0, 0]);
        expect(entries[0].replies.map((reply) => `${reply.san}@${reply.path.join(".")}`)).toEqual([
            "Bc4@0.0.0.0.0",
            "Bb5@1.0.0.0.0",
        ]);
    });

    test("a reply held at both occurrences of a position counts once", () => {
        const root = treeOf([
            ["e4", "e5", "Nf3", "Nc6", "Bb5"],
            ["Nf3", "Nc6", "e4", "e5", "Bb5"],
        ]);
        expect(severalReplies(root, "white").filter((entry) => entry.path.length > 0)).toEqual([]);
    });

    test("reads the side to move from the position, not from the ply", () => {
        const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const root = treeOf([["e5"], ["c5"]], fen);
        expect(severalReplies(root, "black").map((entry) => entry.path)).toEqual([[]]);
        expect(severalReplies(root, "white")).toEqual([]);
    });

    test("the key changes with the reply set and not with its order", () => {
        const board = getBoardState(defaultTree().root.fen);
        const key = confirmationKey(board, ["e4", "d4"]);
        expect(key).toMatch(new RegExp(`^[0-9a-f]{${CONFIRMATION_KEY_LENGTH}}$`));
        expect(confirmationKey(board, ["d4", "e4"])).toBe(key);
        expect(confirmationKey(board, ["d4", "e4", "c4"])).not.toBe(key);
        expect(confirmationKey(`${board}x`, ["d4", "e4"])).not.toBe(key);
    });

    test("listing several replies never changes what practice asks", () => {
        const root = treeOf([
            ["e4", "e5", "Nf3"],
            ["e4", "e5", "Bc4"],
        ]);
        const before = firstPracticeCards(root, "white", []).map((card) => card.boardState);
        const deck = buildFromTree(root, "white", []).map((position) => position.fen);
        severalReplies(root, "white");
        expect(firstPracticeCards(root, "white", []).map((card) => card.boardState)).toEqual(
            before,
        );
        expect(buildFromTree(root, "white", []).map((position) => position.fen)).toEqual(deck);
    });
});

describe("moves into a position held after another move order", () => {
    // 1. Nf3 d5 2. g3 e6 3. Bg2 and 1. Nf3 e6 2. g3: 2... d5 reaches the position after 2... e6.
    const root = () =>
        treeOf([
            ["Nf3", "d5", "g3", "e6", "Bg2"],
            ["Nf3", "e6", "g3"],
        ]);

    test("an opponent move the position holds no node of is held at the other order's position", () => {
        const tree = root();
        expect(transposingMovesAt(tree, [0, 1, 0], [], "white", ["d5", "c5", "Zz9"])).toEqual([
            {
                san: "d5",
                node: getNodeAtPath(tree, [0, 0, 0, 0]),
                path: [0, 0, 0, 0],
                transposed: true,
            },
        ]);
    });

    test("none at the side's own turn, for a move the tree holds, or for a stale path", () => {
        const tree = root();
        // Black's repertoire: at 1. Nf3 e6 2. g3 Black is to move, its own turn.
        expect(transposingMovesAt(tree, [0, 1, 0], [], "black", ["d5"])).toEqual([]);
        // 1... d5 is held at 1. Nf3 itself.
        expect(transposingMovesAt(tree, [0], [], "white", ["d5"])).toEqual([]);
        expect(transposingMovesAt(tree, [0, 1, 0, 5], [], "white", ["d5"])).toEqual([]);
    });

    test("inside Start an occurrence inside Start comes first", () => {
        // After 1. e4 e5 2. Nf3 Nc6 (outside Start 1. Nf3, first in tree order) = 1. Nf3 e5 2. e4
        // Nc6 (inside it); at 1. Nf3 Nc6 2. e4, a position held nowhere else, 2... e5 reaches it.
        const tree = treeOf([
            ["e4", "e5", "Nf3", "Nc6"],
            ["Nf3", "e5", "e4", "Nc6"],
            ["Nf3", "Nc6", "e4"],
        ]);
        const at = (start: number[]) =>
            transposingMovesAt(tree, [1, 1, 0], start, "white", ["e5"]).map((move) => move.path);
        expect(at([1])).toEqual([[1, 0, 0, 0]]);
        expect(at([])).toEqual([[0, 0, 0, 0]]);
        // A Start holding no occurrence falls back to the whole tree.
        expect(at([1, 1])).toEqual([[0, 0, 0, 0]]);
    });
});
