import { createEmptyCard, type Card } from "ts-fsrs";
import { expect, test } from "vitest";
import { lex } from "@/state/tests/lexPgn";
import { parseValidGameTokens } from "./chess";
import type { Position } from "./practicePosition";
import {
    carryPracticeProgress,
    chapterMainLine,
    chapterMainReplies,
    keepTrainedReplies,
    nameCombinedTree,
    type PlacedChapter,
    placeChapterComments,
    shortenFileLabels,
} from "./repertoireCombine";
import { createRepertoireMerger } from "./repertoireImport";
import { defaultTree, getBoardState, type TreeNode, type TreeState } from "./treeReducer";

function game(pgn: string): TreeState {
    const parsed = parseValidGameTokens(lex(pgn));
    if (!parsed) throw new Error(`unparsable fixture: ${pgn}`);
    return parsed;
}

/** Merges `chapters` (title, file, pgn) into a fixed standard root, as the combine does. */
function combine(
    chapters: { file: number; title?: string; pgn: string; comment?: string }[],
    color: "white" | "black" = "white",
) {
    const merger = createRepertoireMerger(defaultTree(), color, {
        fixedRoot: true,
        markConflicts: false,
    });
    const placed: PlacedChapter[] = [];
    for (const chapter of chapters) {
        const source = game(chapter.pgn);
        merger.add(source, (anchor) =>
            placed.push({
                file: chapter.file,
                title: chapter.title,
                mainLine: chapterMainLine(source),
                anchor,
                ...(chapter.comment !== undefined ? { comment: chapter.comment } : {}),
                mainReplies: chapterMainReplies(source, color),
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

test("a title several chapters carry goes once on the move where they leave all other chapters", () => {
    const { root, placed } = combine([
        { file: 0, title: "2...exf4", pgn: "1. e4 e5 2. f4 exf4 3. Nf3 g5 *" },
        { file: 0, title: "2...exf4", pgn: "1. e4 e5 2. f4 exf4 3. Nf3 Be7 *" },
        { file: 0, title: "2...exf4", pgn: "1. e4 e5 2. f4 exf4 3. Nf3 Nf6 *" },
        { file: 0, title: "2...d5", pgn: "1. e4 e5 2. f4 d5 3. exd5 *" },
    ]);
    nameCombinedTree(root, placed, ["Königsgambit"]);
    expect(names(root)).toEqual([
        // The file's chapters share 1. e4 e5 2. f4, which no other file passes.
        "e4 e5 f4: Königsgambit",
        // Not on 3...g5, 3...Be7 and 3...Nf6, nor on 3. Nf3 (the deepest shared position).
        "e4 e5 f4 exf4: 2...exf4",
        "e4 e5 f4 d5: 2...d5",
    ]);
});

test("a title whose chapters leave the others at two places names both places", () => {
    const { root, placed } = combine([
        { file: 0, title: "Vorstoß", pgn: "1. e4 c6 2. d4 d5 3. e5 Bf5 4. Nf3 *" },
        { file: 0, title: "Vorstoß", pgn: "1. e4 c6 2. d4 d5 3. e5 Bf5 4. h4 *" },
        { file: 0, title: "Abtausch", pgn: "1. e4 c6 2. d4 d5 3. exd5 *" },
        { file: 0, title: "Vorstoß", pgn: "1. e4 c6 2. Nf3 d5 3. e5 *" },
        { file: 0, title: "Abtausch", pgn: "1. e4 c6 2. Nf3 d5 3. exd5 *" },
    ]);
    nameCombinedTree(root, placed, ["Caro Kann"]);
    expect(names(root)).toEqual([
        "e4 c6: Caro Kann",
        "e4 c6 d4 d5 e5: Vorstoß",
        "e4 c6 d4 d5 exd5: Abtausch",
        "e4 c6 Nf3 d5 e5: Vorstoß",
        "e4 c6 Nf3 d5 exd5: Abtausch",
    ]);
});

test("a file whose chapters share only a position another file passes takes no name there", () => {
    const { root, placed } = combine([
        { file: 0, title: "Aljechin", pgn: "1. e4 Nf6 2. e5 *" },
        { file: 0, title: "1...Sc6", pgn: "1. e4 Nc6 2. d4 *" },
        { file: 1, title: "Main", pgn: "1. e4 c6 2. d4 *" },
        { file: 1, title: "Other", pgn: "1. e4 c6 2. Nc3 *" },
    ]);
    nameCombinedTree(root, placed, ["Aljechin file", "Caro"]);
    expect(names(root)).toEqual([
        // 1. e4 is passed by both files: no file name on it, and each of file 0's chapters is a
        // group of one inside the file, which adds no file name.
        "e4 Nf6: Aljechin",
        "e4 Nc6: 1...Sc6",
        "e4 c6: Caro",
        "e4 c6 d4: Main",
        "e4 c6 Nc3: Other",
    ]);
});

test("one outlier chapter does not take a file's name away from its other chapters", () => {
    const { root, placed } = combine([
        { file: 0, title: "Hauptvariante", pgn: "1. e4 c6 2. d4 d5 3. Nc3 *" },
        { file: 0, title: "Vorstoß", pgn: "1. e4 c6 2. d4 d5 3. e5 *" },
        { file: 0, title: "1.b3", pgn: "1. b3 e5 *" },
        { file: 1, title: "Sicilian", pgn: "1. e4 c5 *" },
    ]);
    nameCombinedTree(root, placed, ["Caro Kann", "Sizilianisch"]);
    expect(names(root)).toContain("e4 c6 d4 d5: Caro Kann");
    expect(names(root)).toContain("b3: 1.b3");
    expect(names(root).filter((entry) => entry.endsWith(": Caro Kann"))).toHaveLength(1);
});

test("an untitled chapter of a file with several chapters keeps its position from other titles", () => {
    const { root, placed } = combine([
        { file: 0, title: "Najdorf", pgn: "1. e4 c5 2. Nf3 d6 3. d4 *" },
        { file: 0, pgn: "1. e4 c5 2. Nf3 d6 3. Bb5+ *" },
        { file: 0, title: "Najdorf", pgn: "1. e4 c5 2. Nf3 d6 3. c3 *" },
    ]);
    nameCombinedTree(root, placed, ["Sicilian"]);
    // 3. Bb5+ is untitled: "Najdorf" cannot claim 2...d6, which that chapter passes too.
    expect(names(root)).toEqual([
        "e4 c5 Nf3 d6: Sicilian",
        "e4 c5 Nf3 d6 d4: Najdorf",
        "e4 c5 Nf3 d6 c3: Najdorf",
    ]);
});

test("file names lose the text all of them share, cut only after a separator", () => {
    expect(shortenFileLabels(["Weiß_Caro Kann", "Weiß_Bird", "Weiß_Aljechin"])).toEqual([
        "Caro Kann",
        "Bird",
        "Aljechin",
    ]);
    expect(shortenFileLabels(["White - Ruy", "White - Italian"])).toEqual(["Ruy", "Italian"]);
    // One file: nothing is removed.
    expect(shortenFileLabels(["Weiß_Caro Kann"])).toEqual(["Weiß_Caro Kann"]);
    // No separator ends the shared text: a cut at a space would leave "Kann".
    expect(shortenFileLabels(["Caro Kann", "Caro Advance"])).toEqual(["Caro Kann", "Caro Advance"]);
    // A name would become empty.
    expect(shortenFileLabels(["Rep_", "Rep_Black"])).toEqual(["Rep_", "Rep_Black"]);
});

test("a chapter's comment goes on the position named after it, once per group", () => {
    const { root, placed } = combine([
        { file: 0, title: "Main", pgn: "1. e4 c6 2. Nc3 d5 *" },
        {
            file: 0,
            title: "2...g6",
            pgn: "1. e4 c6 2. Nf3 {own note} g6 *",
            comment: "spezielle Vorbereitung",
        },
        { file: 1, title: "Twice", pgn: "1. d4 d5 2. c4 *", comment: "same" },
        { file: 1, title: "Twice", pgn: "1. d4 d5 2. Nf3 *", comment: "same" },
    ]);
    nameCombinedTree(root, placed, ["Caro", "QP"]);
    placeChapterComments(root, placed, ["Caro", "QP"]);
    expect(root.comment).toBe("");
    const nf3 = root.children[0].children[0].children[1];
    expect(nf3.positionName).toBe("2...g6");
    // Before the node's own comment.
    expect(nf3.comment).toBe("spezielle Vorbereitung own note");
    // Only the two "Twice" chapters pass 1. d4: the title goes there, the file name on 1...d5.
    const d4 = root.children[1];
    expect(d4.positionName).toBe("Twice");
    expect(d4.children[0].positionName).toBe("QP");
    expect(d4.comment).toBe("same");
});

test("a chapter whose name went elsewhere keeps its comment on its own position", () => {
    const { root, placed } = combine([
        { file: 0, title: "Second", pgn: "1. e4 e5 2. Nf3 *", comment: "kept" },
        { file: 0, title: "Second", pgn: "1. e4 e5 2. Bc4 *" },
        { file: 1, pgn: "1. e4 c5 2. Nf3 *", comment: "untitled" },
        { file: 1, title: "Third", pgn: "1. d4 *" },
    ]);
    // The "Second" chapters leave every other chapter at 1...e5, which already has a name.
    const e5 = root.children[0].children[0];
    e5.positionName = "Taken";
    nameCombinedTree(root, placed, ["A", "B"]);
    placeChapterComments(root, placed, ["A", "B"]);
    expect(e5.comment).toBe("");
    // So the comment goes to the first position only its own chapter reaches: 2. Nf3.
    expect(e5.children[0].san).toBe("Nf3");
    expect(e5.children[0].comment).toBe("kept");
    // An untitled chapter of a file with several chapters names nothing: its own first position.
    expect(root.children[0].children[1].comment).toBe("untitled");
    expect(root.comment).toBe("");
});

test("a chapter wholly inside another chapter gives its comment to its last position", () => {
    const { root, placed } = combine([
        { file: 0, pgn: "1. e4 e5 *", comment: "short line" },
        { file: 0, title: "Longer", pgn: "1. e4 e5 2. Nf3 *" },
        { file: 1, title: "Other", pgn: "1. d4 *" },
    ]);
    nameCombinedTree(root, placed, ["A", "B"]);
    placeChapterComments(root, placed, ["A", "B"]);
    // Untitled in a file with two chapters, and no position of its own: its last move, 1...e5.
    expect(root.children[0].children[0].comment).toBe("short line");
    expect(root.comment).toBe("");
});

test("a reply another file trained is kept at the card node; side lines and mistakes are not", () => {
    const { root, placed } = combine([
        // File 0 trains 2. Nc3 after 1. e4 c6 and has 2. d4 as a side line.
        { file: 0, title: "Main", pgn: "1. e4 c6 2. Nc3 (2. d4) d5 *" },
        // File 1 trains 2. Nf3 there, and has 2. f3? as a mistake line.
        { file: 1, title: "Special", pgn: "1. e4 c6 2. Nf3 (2. f3?) d5 *" },
        // File 2 trains 1. f4 at the root.
        { file: 2, title: "Bird", pgn: "1. f4 d5 *" },
    ]);
    const kept = keepTrainedReplies(root, placed, "white");
    const replies = root.children[0].children[0].children;
    expect(replies.map((reply) => reply.san)).toEqual(["Nc3", "d4", "Nf3", "f3"]);
    expect(replies[0].keepBoth).toBeUndefined();
    // A side line stays a plain variation, as in its file.
    expect(replies[1].keepBoth).toBeUndefined();
    expect(replies[2].keepBoth).toBe(true);
    // A mistake is never kept.
    expect(replies[3].keepBoth).toBeUndefined();
    // The root is never a card: 1. f4 takes no mark of either kind.
    expect(root.children[1].san).toBe("f4");
    expect(root.children[1].keepBoth).toBeUndefined();
    expect(root.children[1].reviewMark).toBeUndefined();
    expect(kept).toBe(1);
    expect(replies.every((reply) => !reply.reviewMark)).toBe(true);
});

test("a file's main reply marked as a mistake is never kept", () => {
    for (const mark of ["?", "??", "?!"]) {
        const { root, placed } = combine([
            { file: 0, title: "Main", pgn: "1. e4 c6 2. Nc3 d5 *" },
            // File 1 plays 2. f3 as its main move, but marks it as a mistake.
            { file: 1, title: "Why not", pgn: `1. e4 c6 2. f3${mark} d5 *` },
        ]);
        expect(keepTrainedReplies(root, placed, "white")).toBe(0);
        expect(root.children[0].children[0].children[1].san).toBe("f3");
        expect(root.children[0].children[0].children[1].keepBoth).toBeUndefined();
    }
});

test("a kept reply loses a review mark it brought from its file", () => {
    const { root, placed } = combine([
        { file: 0, title: "A", pgn: "1. e4 e5 2. Nf3 *" },
        { file: 1, title: "B", pgn: "1. e4 e5 2. Bc4 *" },
    ]);
    root.children[0].children[0].children[1].reviewMark = true;
    expect(keepTrainedReplies(root, placed, "white")).toBe(1);
    expect(root.children[0].children[0].children[1].keepBoth).toBe(true);
    expect(root.children[0].children[0].children[1].reviewMark).toBeUndefined();
});

test("a chapter from another position keeps the reply it plays first; moves compare by position", () => {
    const { root, placed } = combine([
        { file: 0, title: "Main", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bb5 *" },
        {
            file: 1,
            title: "From e5",
            // Its root is the position after 1. e4 e5, where it plays 2. Bc4.
            pgn: '[FEN "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"]\n\n2. Bc4 *',
        },
    ]);
    expect(keepTrainedReplies(root, placed, "white")).toBe(1);
    const afterE5 = root.children[0].children[0];
    expect(afterE5.children.map((reply) => reply.san)).toEqual(["Nf3", "Bc4"]);
    expect(afterE5.children[1].keepBoth).toBe(true);
});

test("Black's trained replies are kept at Black's card nodes; White's moves never", () => {
    const { root, placed } = combine(
        [
            { file: 0, title: "Sicilian", pgn: "1. e4 c5 2. Nf3 d6 *" },
            { file: 1, title: "French", pgn: "1. e4 e6 2. d4 d5 *" },
            { file: 2, title: "QP", pgn: "1. d4 d5 *" },
        ],
        "black",
    );
    expect(keepTrainedReplies(root, placed, "black")).toBe(1);
    const afterE4 = root.children[0];
    expect(afterE4.children.map((reply) => reply.san)).toEqual(["c5", "e6"]);
    expect(afterE4.children[0].keepBoth).toBeUndefined();
    expect(afterE4.children[1].keepBoth).toBe(true);
    // 1. d4 is White's move beside 1. e4: never kept in Black's repertoire.
    expect(root.children[1].san).toBe("d4");
    expect(root.children[1].keepBoth).toBeUndefined();
});

test("a transposed position counts once: its first occurrence trains and takes the keep mark", () => {
    // 1. Nf3 Nc6 2. e4 e5 reaches the position after 1. e4 e5 2. Nf3 Nc6 a second time.
    const transposing = "1. e4 (1. Nf3 Nc6 2. e4 e5 3. Bb5 (3. Bc4)) 1... e5 2. Nf3 Nc6 3. Bc4 *";
    const position = getBoardState(
        "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    );
    const atPosition = chapterMainReplies(game(transposing), "white").filter(
        (reply) => reply.position === position,
    );
    // Only the first occurrence's reply, 3. Bc4; the later occurrence plays 3. Bb5 and does not count.
    expect(atPosition).toEqual([
        {
            position,
            reply: getBoardState(
                "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
            ),
        },
    ]);

    const { root, placed } = combine([
        { file: 0, title: "Italian", pgn: transposing },
        { file: 1, title: "Ruy Lopez", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bb5 *" },
    ]);
    expect(keepTrainedReplies(root, placed, "white")).toBe(1);
    const card = root.children[0].children[0].children[0].children[0];
    expect(card.children.map((reply) => reply.san)).toEqual(["Bc4", "Bb5"]);
    expect(card.children[1].keepBoth).toBe(true);
    // The later occurrence is no card: its 3. Bc4 stays a plain side line.
    const later = root.children[1].children[0].children[0].children[0];
    expect(later.children.map((reply) => reply.san)).toEqual(["Bb5", "Bc4"]);
    expect(later.children[1].keepBoth).toBeUndefined();
});

test("castling written another way is the same reply", () => {
    const opening = "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4.";
    const { root, placed } = combine([
        { file: 0, title: "A", pgn: `${opening} c3 *` },
        { file: 1, title: "B", pgn: `${opening} e1g1 *` },
        { file: 2, title: "C", pgn: `${opening} O-O *` },
    ]);
    expect(keepTrainedReplies(root, placed, "white")).toBe(1);
    const card = root.children[0].children[0].children[0].children[0].children[0].children[0];
    expect(card.children.map((reply) => reply.san)).toEqual(["c3", "O-O"]);
    expect(card.children[1].keepBoth).toBe(true);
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
