import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { createEmptyCard } from "ts-fsrs";
import { describe, expect, test } from "vitest";
import { buildFromTree } from "@/components/files/opening";
import { fixtureNode } from "@/tests/treeFixtures";
import { parseSanOrUci, positionFromFen } from "./chessops";
import {
    collectNamedPositions,
    countRepertoireParts,
    placePracticeCards,
    countSubtrees,
    lineAlong,
    partCardKeys,
} from "./repertoireCounts";
import { mergeIntoRepertoire } from "./repertoireImport";
import { createNode, defaultTree, getBoardState, type TreeState } from "./treeReducer";

test("countSubtrees counts nodes and lines at and below every node", () => {
    const root = defaultTree().root;
    const nf3 = fixtureNode("Nf3", { halfMoves: 3 });
    const bc4 = fixtureNode("Bc4", { halfMoves: 3 });
    const e5 = fixtureNode("e5", { halfMoves: 2, children: [nf3, bc4] });
    const e4 = fixtureNode("e4", { children: [e5] });
    const d4 = fixtureNode("d4");
    root.children = [e4, d4];

    const counts = countSubtrees(root);
    expect(counts.get(root)).toEqual({ nodes: 6, lines: 3 });
    expect(counts.get(e4)).toEqual({ nodes: 4, lines: 2 });
    expect(counts.get(e5)).toEqual({ nodes: 3, lines: 2 });
    expect(counts.get(nf3)).toEqual({ nodes: 1, lines: 1 });
    expect(counts.get(d4)).toEqual({ nodes: 1, lines: 1 });
    // A root without moves is one line of its own.
    const empty = defaultTree().root;
    expect(countSubtrees(empty).get(empty)).toEqual({ nodes: 1, lines: 1 });
});

test("countSubtrees walks a 20,000-move line without recursion", () => {
    const root = defaultTree().root;
    let node = root;
    for (let ply = 1; ply <= 20_000; ply += 1) {
        const child = fixtureNode(`m${ply}`, { halfMoves: ply });
        node.children = [child];
        node = child;
    }
    expect(countSubtrees(root).get(root)).toEqual({ nodes: 20_001, lines: 1 });
});

function line(moves: string[]): TreeState {
    const tree = defaultTree();
    let node = tree.root;
    const [position] = positionFromFen(tree.root.fen);
    if (!position) throw new Error("Invalid start position");
    for (const san of moves) {
        const move = parseSanOrUci(position, san);
        if (!move) throw new Error(`Illegal fixture move ${san}`);
        const shown = makeSan(position, move);
        position.play(move);
        const child = createNode({
            fen: makeFen(position.toSetup()),
            move,
            san: shown,
            halfMoves: node.halfMoves + 1,
        });
        node.children.push(child);
        node = child;
    }
    return tree;
}

describe("countRepertoireParts", () => {
    test("sums each deck over one placement of the tree's cards", () => {
        const tree = transposingTree();
        const placed = placePracticeCards(tree.root, "white", []);
        const fresh = countRepertoireParts(tree.root, placed, { positions: [] });
        expect(fresh.get(tree.root)).toMatchObject({ cards: 3, unseen: 3, due: 0 });
        const now = new Date("2026-12-01T12:00:00Z");
        const deck = buildFromTree(tree.root, "white", []).map((position) => ({
            ...position,
            card: { ...position.card, reps: 1, due: new Date(now.getTime() - 1_000) },
        }));
        const due = countRepertoireParts(tree.root, placed, { positions: deck, now });
        expect(due.get(tree.root)).toMatchObject({ cards: 3, unseen: 0, due: 3 });
    });

    // 1. e4 e5 2. Nf3 Nc6 3. Bc4 and 1. Nf3 Nc6 2. e4 e5 3. Bb5 reach the same position after
    // four half-moves; its card belongs to the first occurrence in tree order (under 1. e4).
    function transposingTree() {
        const merged = mergeIntoRepertoire(
            line(["e4", "e5", "Nf3", "Nc6", "Bc4"]),
            [line(["Nf3", "Nc6", "e4", "e5", "Bb5"])],
            "white",
        );
        if (!merged.ok) throw new Error("Expected the fixture to merge");
        const root = merged.tree.root;
        const e4 = root.children[0];
        const nf3 = root.children[1];
        return {
            root,
            e4,
            nf3,
            transposedFirst: e4.children[0].children[0].children[0],
            transposedSecond: nf3.children[0].children[0].children[0],
        };
    }

    test("a transposed position is one card, counted at its first occurrence", () => {
        const tree = transposingTree();
        const counts = countRepertoireParts(tree.root, placePracticeCards(tree.root, "white", []), {
            positions: [],
        });
        expect(counts.get(tree.root)).toMatchObject({ lines: 2, cards: 3, unseen: 3 });
        expect(counts.get(tree.e4)).toMatchObject({ lines: 1, cards: 2 });
        // Under 1. Nf3 only the position after 1... Nc6 is a card of its own.
        expect(counts.get(tree.nf3)).toMatchObject({ lines: 1, cards: 1 });
        expect(counts.get(tree.transposedFirst)?.cards).toBe(1);
        expect(counts.get(tree.transposedSecond)?.cards).toBe(0);
        expect(getBoardState(tree.transposedFirst.fen)).toBe(
            getBoardState(tree.transposedSecond.fen),
        );
        // The same cards deck construction makes.
        expect(buildFromTree(tree.root, "white", []).length).toBe(3);
    });

    test("card states come from the deck's in-scope positions", () => {
        const tree = transposingTree();
        const now = new Date("2026-12-01T12:00:00Z");
        const due = { ...createEmptyCard(), reps: 1, due: new Date("2026-11-30T00:00:00Z") };
        const learned = { ...createEmptyCard(), reps: 2, due: new Date("2026-12-10T00:00:00Z") };
        const deck = buildFromTree(tree.root, "white", []);
        const positions = deck.map((position) =>
            getBoardState(position.fen) === getBoardState(tree.transposedFirst.fen)
                ? { ...position, card: due }
                : getBoardState(position.fen) === getBoardState(tree.e4.children[0].fen)
                  ? { ...position, card: learned }
                  : position,
        );
        // A card outside the scope does not take its status from the deck, even when due: the
        // card after 1. Nf3 Nc6 is stored out of scope with a due schedule and still counts unseen.
        const afterNc6 = getBoardState(tree.nf3.children[0].fen);
        const index = positions.findIndex((position) => getBoardState(position.fen) === afterNc6);
        positions[index] = { ...positions[index], card: due, outOfScope: true };
        const counts = countRepertoireParts(tree.root, placePracticeCards(tree.root, "white", []), {
            positions,
            now,
        });
        expect(counts.get(tree.root)).toEqual({
            lines: 2,
            cards: 3,
            due: 1,
            unseen: 1,
            practiced: 1,
        });
        expect(counts.get(tree.e4)).toEqual({
            lines: 1,
            cards: 2,
            due: 1,
            unseen: 0,
            practiced: 1,
        });
        expect(counts.get(tree.nf3)).toEqual({
            lines: 1,
            cards: 1,
            due: 0,
            unseen: 1,
            practiced: 0,
        });
    });

    test("a part's cards are the cards counted at its node, a transposed card in its first part only", () => {
        const tree = transposingTree();
        const counts = countRepertoireParts(tree.root, placePracticeCards(tree.root, "white", []), {
            positions: [],
        });
        const underE4 = partCardKeys(tree.root, "white", [], [0]);
        const underNf3 = partCardKeys(tree.root, "white", [], [1]);
        expect(underE4.size).toBe(counts.get(tree.e4)?.cards);
        expect(underNf3.size).toBe(counts.get(tree.nf3)?.cards);
        const transposed = getBoardState(tree.transposedFirst.fen);
        expect(underE4.has(transposed)).toBe(true);
        expect(underNf3.has(transposed)).toBe(false);
        // The part of the transposed node under 1. Nf3 holds no card of its own.
        expect(partCardKeys(tree.root, "white", [], [1, 0, 0, 0]).size).toBe(0);
        // The node itself belongs to its part.
        expect(partCardKeys(tree.root, "white", [], [0, 0, 0, 0])).toEqual(new Set([transposed]));
    });

    test("cards before the Start mark belong to no part", () => {
        const tree = transposingTree();
        const counts = countRepertoireParts(
            tree.root,
            placePracticeCards(tree.root, "white", [0, 0]),
            {
                positions: [],
            },
        );
        expect(counts.get(tree.root)?.cards).toBe(2);
        expect(counts.get(tree.nf3)?.cards).toBe(0);
    });
});

test("collectNamedPositions lists named positions in tree order with their nesting", () => {
    const tree = line(["e4", "e5", "Nf3", "Nc6"]);
    const e4 = tree.root.children[0];
    const nf3 = e4.children[0].children[0];
    e4.positionName = "King's pawn";
    nf3.positionName = "King's knight";
    const d4 = fixtureNode("d4");
    d4.positionName = "Queen's pawn";
    tree.root.children.push(d4);
    expect(
        collectNamedPositions(tree.root).map(({ name, path, depth }) => [name, path, depth]),
    ).toEqual([
        ["King's pawn", [0], 0],
        ["King's knight", [0, 0, 0], 1],
        ["Queen's pawn", [1], 0],
    ]);
});

test("lineAlong gives the moves to a path with their plies and stops at a path the tree lacks", () => {
    // A tree starting with Black to move: its first move completes ply 2.
    const root = { ...fixtureNode("start", { halfMoves: 1 }), move: null, san: null };
    const c5 = fixtureNode("c5", { halfMoves: 2 });
    const e6 = fixtureNode("e6", { halfMoves: 2 });
    c5.children = [fixtureNode("Nf3", { halfMoves: 3 })];
    root.children = [c5, e6];
    expect(lineAlong(root, [0, 0])).toEqual([
        { san: "c5", halfMoves: 2 },
        { san: "Nf3", halfMoves: 3 },
    ]);
    expect(lineAlong(root, [1])).toEqual([{ san: "e6", halfMoves: 2 }]);
    expect(lineAlong(root, [])).toEqual([]);
    // A stale path ends where the tree does.
    expect(lineAlong(root, [0, 5, 0])).toEqual([{ san: "c5", halfMoves: 2 }]);
});
