import { createEmptyCard, type Card } from "ts-fsrs";
import { expect, test } from "vitest";
import { lex } from "@/state/tests/lexPgn";
import { parseValidGameTokens } from "./chess";
import type { Position } from "./practicePosition";
import {
    carryPracticeProgress,
    chapterMainLine,
    nameCombinedTree,
    type PlacedChapter,
} from "./repertoireCombine";
import { createRepertoireMerger } from "./repertoireImport";
import { defaultTree, getBoardState, type TreeNode, type TreeState } from "./treeReducer";

function game(pgn: string): TreeState {
    const parsed = parseValidGameTokens(lex(pgn));
    if (!parsed) throw new Error(`unparsable fixture: ${pgn}`);
    return parsed;
}

/** Merges `chapters` (title, file, pgn) into a fixed standard root, as the combine does. */
function combine(chapters: { file: number; title?: string; pgn: string }[]) {
    const merger = createRepertoireMerger(defaultTree(), "white", { fixedRoot: true });
    const placed: PlacedChapter[] = [];
    for (const chapter of chapters) {
        const source = game(chapter.pgn);
        merger.add(source, (anchor) =>
            placed.push({
                file: chapter.file,
                title: chapter.title,
                mainLine: chapterMainLine(source),
                anchor,
            }),
        );
    }
    const merged = merger.finish();
    if (!merged.ok) throw new Error(merged.message);
    return { root: merged.tree.root, placed };
}

/** Every name in the tree as "san-line: name". */
function names(root: TreeNode): string[] {
    const found: string[] = [];
    const visit = (node: TreeNode, line: string[]) => {
        if (node.positionName !== undefined) found.push(`${line.join(" ")}: ${node.positionName}`);
        for (const child of node.children) visit(child, [...line, child.san ?? "?"]);
    };
    visit(root, []);
    return found;
}

test("each chapter names the first node after the line it shares with another chapter", () => {
    const { root, placed } = combine([
        { file: 0, title: "Ruy Lopez", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bb5 *" },
        { file: 0, title: "Italian", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bc4 *" },
        { file: 1, title: "Sicilian", pgn: "1. e4 c5 2. Nf3 *" },
    ]);
    const created = nameCombinedTree(root, placed, ["Open games", "Sicilian file"]);
    expect(names(root)).toEqual([
        // File 0's chapters share 1. e4 e5 2. Nf3 Nc6: the file's name goes there.
        "e4 e5 Nf3 Nc6: Open games",
        "e4 e5 Nf3 Nc6 Bb5: Ruy Lopez",
        "e4 e5 Nf3 Nc6 Bc4: Italian",
        "e4 c5: Sicilian",
    ]);
    expect(created).toBe(4);
});

test("a chapter wholly inside another names its last node; a node keeps its first name", () => {
    const { root, placed } = combine([
        { file: 0, title: "King pawn", pgn: "1. e4 *" },
        { file: 0, title: "Open game", pgn: "1. e4 e5 2. Nf3 *" },
        { file: 1, title: "Also e4", pgn: "1. e4 *" },
    ]);
    nameCombinedTree(root, placed, ["White", "Other"]);
    expect(names(root)).toEqual([
        // "Also e4" and the file names target 1. e4 too; the first name stays.
        "e4: King pawn",
        "e4 e5: Open game",
    ]);
});

test("the single merged chapter of a run names nothing, even with a title", () => {
    const { root, placed } = combine([{ file: 0, title: "Only", pgn: "1. d4 d5 *" }]);
    expect(nameCombinedTree(root, placed, ["File"])).toBe(0);
    expect(names(root)).toEqual([]);
});

test("an untitled chapter names nothing unless it is its file's only merged chapter", () => {
    const { root, placed } = combine([
        { file: 0, pgn: "1. d4 d5 *" },
        { file: 0, title: "London", pgn: "1. d4 d5 2. Bf4 *" },
        { file: 1, pgn: "1. c4 *" },
    ]);
    nameCombinedTree(root, placed, ["Queen pawn", "English file"]);
    expect(names(root)).toEqual([
        // File 0: the untitled chapter names nothing; their shared line takes the file's name.
        "d4 d5: Queen pawn",
        "d4 d5 Bf4: London",
        // File 1's single chapter has no title and takes the file's name.
        "c4: English file",
    ]);
});

test("a chapter without moves would name the root and names nothing", () => {
    const { root, placed } = combine([
        { file: 0, title: "Empty", pgn: "*" },
        { file: 1, title: "French", pgn: "1. e4 e6 *" },
    ]);
    nameCombinedTree(root, placed, ["A", "B"]);
    expect(root.positionName).toBeUndefined();
    expect(names(root)).toEqual(["e4: French"]);
});

test("a chapter from another start position names below where it was attached", () => {
    const { root, placed } = combine([
        { file: 0, title: "Main", pgn: "1. e4 e5 2. Nf3 *" },
        {
            file: 1,
            title: "From e5",
            pgn: '[FEN "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"]\n\n2. Nc3 *',
        },
    ]);
    nameCombinedTree(root, placed, ["A", "B"]);
    expect(names(root)).toEqual(["e4 e5 Nf3: Main", "e4 e5 Nc3: From e5"]);
});

test("a chapter that spells castling another way follows the node the merger made of it", () => {
    const opening = "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4.";
    const { root, placed } = combine([
        { file: 0, title: "Castles", pgn: `${opening} O-O Nf6 *` },
        // The king's move as coordinates: the merger joins it with O-O.
        { file: 0, title: "Coordinates", pgn: `${opening} e1g1 d6 *` },
    ]);
    nameCombinedTree(root, placed, ["Italian"]);
    expect(names(root)).toEqual([
        "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O: Italian",
        "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6: Castles",
        "e4 e5 Nf3 Nc6 Bc4 Bc5 O-O d6: Coordinates",
    ]);
});

test("names are normalised and cut to the name length", () => {
    const { root, placed } = combine([
        { file: 0, title: `  Long\nname ${"x".repeat(200)}`, pgn: "1. e4 *" },
        { file: 0, title: "Other", pgn: "1. d4 *" },
    ]);
    nameCombinedTree(root, placed, ["F"]);
    const name = root.children[0].positionName!;
    expect(name.startsWith("Long name x")).toBe(true);
    expect([...name]).toHaveLength(80);
});

function card(lastReview: string | undefined, reps: number): Card {
    const base = createEmptyCard(new Date("2026-01-01T00:00:00Z"));
    return { ...base, reps, ...(lastReview ? { last_review: new Date(lastReview) } : {}) };
}

test("each card carries the most recently reviewed source schedule of its position", () => {
    const after = (pgn: string) => {
        const tree = game(pgn);
        let node = tree.root;
        while (node.children[0]) node = node.children[0];
        return node.fen;
    };
    const e4 = after("1. e4 e5 *");
    const d4 = after("1. d4 d5 *");
    const c4 = after("1. c4 e5 *");
    const fresh = (fen: string): Position => ({ fen, answer: "x", card: card(undefined, 0) });
    const reviewed = (fen: string, at: string, reps: number): Position => ({
        fen,
        answer: "y",
        card: card(at, reps),
    });
    // Stored decks are JSON: a date may arrive as a string.
    const stored = (position: Position) => JSON.parse(JSON.stringify(position)) as Position;
    const result = carryPracticeProgress(
        [fresh(e4), fresh(d4), fresh(c4)],
        [
            [reviewed(e4, "2026-03-01T00:00:00Z", 3), reviewed(d4, "2026-02-01T00:00:00Z", 1)],
            [stored(reviewed(e4, "2026-04-01T00:00:00Z", 7)), fresh(c4)],
        ],
    );
    expect(result.carried).toBe(2);
    const byBoard = new Map(result.positions.map((p) => [getBoardState(p.fen), p]));
    expect(byBoard.get(getBoardState(e4))?.card.reps).toBe(7);
    expect(byBoard.get(getBoardState(d4))?.card.reps).toBe(1);
    // Never reviewed anywhere: stays new, and the new tree's answer is kept.
    expect(byBoard.get(getBoardState(c4))?.card.reps).toBe(0);
    expect(result.positions.every((p) => p.answer === "x")).toBe(true);
});
