import { expect, test } from "vitest";
import { createTreeStore } from "@/state/store/tree";
import type { Position } from "./practicePosition";
import { cardStatuses, placePracticeCards } from "./repertoireCounts";
import {
    folderCardKeys,
    folderFigures,
    folderMoveChanges,
    folderNames,
    groupLinesByFolder,
    lineCardPositions,
    lineFolder,
} from "./repertoireFolders";
import { linesFrom, type RepertoireLine } from "./repertoireLines";
import { getBoardState, getNodeAtPath, MAIN_FOLDER, type TreeNode } from "./treeReducer";

/** A tree of the given lines (SAN moves from the start), each added from the root. */
function treeOf(...lines: string[][]): TreeNode {
    const store = createTreeStore();
    for (const line of lines) {
        store.getState().goToStart();
        expect(store.getState().makeMoves({ payload: line }).success).toBe(true);
    }
    // The store's tree is frozen; the tests mark moves on a copy.
    return structuredClone(store.getState().root);
}

/** The node reached by `sans` from `root`. */
function at(root: TreeNode, ...sans: string[]): TreeNode {
    let node = root;
    for (const san of sans) node = node.children.find((child) => child.san === san)!;
    return node;
}

const text = (root: TreeNode, line: RepertoireLine) =>
    line.leafPath
        .map((_, depth) => getNodeAtPath(root, line.leafPath.slice(0, depth + 1)).san)
        .join(" ");

const foldersOf = (root: TreeNode) =>
    Object.fromEntries(
        linesFrom(root, [], []).map((line) => [text(root, line), lineFolder(root, line)]),
    );

/**
 * Applies `folderMoveChanges` the way the store command does: on a new tree (the folder index is
 * cached per tree, and the store never changes a tree in place).
 */
function applyChanges(root: TreeNode, changes: ReturnType<typeof folderMoveChanges>): TreeNode {
    const next = structuredClone(root);
    for (const { path, folder } of changes) {
        const node = getNodeAtPath(next, path);
        if (folder === undefined) delete node.folder;
        else node.folder = folder;
    }
    return next;
}

const LINES = [
    ["e4", "e5", "Nf3"],
    ["e4", "e5", "Bc4"],
    ["e4", "c5", "Nf3"],
    ["d4", "d5"],
];

test("a mark covers every line through its move; a deeper mark wins; the rest is Main", () => {
    const root = treeOf(...LINES);
    at(root, "e4").folder = "Smith";
    at(root, "e4", "c5").folder = "Jones";
    at(root, "e4", "e5", "Bc4").folder = MAIN_FOLDER;
    expect(foldersOf(root)).toEqual({
        "e4 e5 Nf3": "Smith",
        "e4 e5 Bc4": MAIN_FOLDER,
        "e4 c5 Nf3": "Jones",
        "d4 d5": MAIN_FOLDER,
    });
    expect(folderNames(root)).toEqual(["Jones", "Smith"]);
    const groups = groupLinesByFolder(root, linesFrom(root, [], []));
    expect(groups.map((group) => [group.folder, group.lines.length])).toEqual([
        [MAIN_FOLDER, 2],
        ["Jones", 1],
        ["Smith", 1],
    ]);
    // Below a position only the folders with a line there are listed.
    const belowC5 = groupLinesByFolder(root, linesFrom(root, [0, 1], []));
    expect(belowC5.map((group) => group.folder)).toEqual(["Jones"]);
});

test("a move whose mark could not be read counts as unmarked: its lines are Main", () => {
    const root = treeOf(["e4", "e5"], ["e4", "c5"]);
    // The parser keeps an unreadable mark verbatim in the commands and sets no folder.
    at(root, "e4").commands = "[%crfolder Main]";
    at(root, "e4", "c5").commands = "[%crfolder two words]";
    const lines = linesFrom(root, [], []);
    expect(lines.map((line) => lineFolder(root, line))).toEqual([MAIN_FOLDER, MAIN_FOLDER]);
    expect(folderNames(root)).toEqual([]);
});

test("moving two lines that share their way marks their highest common move", () => {
    let root = treeOf(...LINES);
    const lines = linesFrom(root, [], []);
    const keys = (...texts: string[]) =>
        new Set(lines.filter((line) => texts.includes(text(root, line))).map((line) => line.key));
    const changes = folderMoveChanges(root, lines, keys("e4 e5 Nf3", "e4 e5 Bc4"), "Smith");
    expect(changes).toEqual([{ path: [0, 0], folder: "Smith" }]);
    root = applyChanges(root, changes);
    expect(foldersOf(root)).toEqual({
        "e4 e5 Nf3": "Smith",
        "e4 e5 Bc4": "Smith",
        "e4 c5 Nf3": MAIN_FOLDER,
        "d4 d5": MAIN_FOLDER,
    });
    // Already there: nothing to change (the keys are leaf paths, the same in the new tree).
    expect(folderMoveChanges(root, linesFrom(root, [], []), keys("e4 e5 Bc4"), "Smith")).toEqual(
        [],
    );
});

test("moving one of two sibling lines marks only its own move; the other keeps its folder", () => {
    let root = treeOf(...LINES);
    at(root, "e4").folder = "Smith";
    const lines = linesFrom(root, [], []);
    const bc4 = lines.find((line) => text(root, line) === "e4 e5 Bc4")!;
    const changes = folderMoveChanges(root, lines, new Set([bc4.key]), "Jones");
    expect(changes).toEqual([{ path: [0, 0, 1], folder: "Jones" }]);
    root = applyChanges(root, changes);
    expect(foldersOf(root)).toMatchObject({ "e4 e5 Nf3": "Smith", "e4 e5 Bc4": "Jones" });
});

test("moving to Main below a marked move writes the Main mark; to the inherited folder removes the own mark", () => {
    let root = treeOf(...LINES);
    at(root, "e4").folder = "Smith";
    const lines = linesFrom(root, [], []);
    const nf3 = lines.find((line) => text(root, line) === "e4 e5 Nf3")!;
    const toMain = folderMoveChanges(root, lines, new Set([nf3.key]), MAIN_FOLDER);
    expect(toMain).toEqual([{ path: [0, 0, 0], folder: MAIN_FOLDER }]);
    root = applyChanges(root, toMain);
    expect(foldersOf(root)["e4 e5 Nf3"]).toBe(MAIN_FOLDER);
    const back = folderMoveChanges(root, linesFrom(root, [], []), new Set([nf3.key]), "Smith");
    expect(back).toEqual([{ path: [0, 0, 0], folder: undefined }]);
});

test("moving a subtree removes the marks inside it, and no unselected line changes folder", () => {
    let root = treeOf(...LINES);
    at(root, "e4", "c5").folder = "Jones";
    at(root, "e4", "e5", "Bc4").folder = "Brown";
    const lines = linesFrom(root, [], []);
    const e4Lines = new Set(
        lines.filter((line) => text(root, line).startsWith("e4")).map((line) => line.key),
    );
    const changes = folderMoveChanges(root, lines, e4Lines, "Smith");
    expect(changes).toContainEqual({ path: [0], folder: "Smith" });
    expect(changes).toContainEqual({ path: [0, 1], folder: undefined });
    expect(changes).toContainEqual({ path: [0, 0, 1], folder: undefined });
    expect(changes).toHaveLength(3);
    root = applyChanges(root, changes);
    expect(foldersOf(root)).toEqual({
        "e4 e5 Nf3": "Smith",
        "e4 e5 Bc4": "Smith",
        "e4 c5 Nf3": "Smith",
        "d4 d5": MAIN_FOLDER,
    });
});

const card = (boardState: string, reps: number, due: string): Position =>
    ({
        fen: `${boardState} 0 1`,
        card: {
            reps,
            due,
            stability: 1,
            difficulty: 1,
            elapsed_days: 0,
            scheduled_days: 0,
            lapses: 0,
            state: reps === 0 ? 0 : 2,
        },
        outOfScope: false,
    }) as unknown as Position;

test("card positions per line: in scope, every move order counts, each once", () => {
    // White: 1. e4 e5 2. Nf3 Nc6 and 1. Nf3 Nc6 2. e4 e5 reach the same position after move 2.
    const root = treeOf(["e4", "e5", "Nf3", "Nc6", "Bb5"], ["Nf3", "Nc6", "e4", "e5", "Bb5"]);
    const placed = placePracticeCards(root, "white", []);
    const byLeaf = lineCardPositions(root, "white", placed, []);
    const [first, second] = linesFrom(root, [], []);
    const firstKeys = byLeaf.get(first.leaf)!;
    const secondKeys = byLeaf.get(second.leaf)!;
    // The transposed position before Bb5 is a card position of both lines, owned by the first.
    const beforeBb5 = getBoardState(at(root, "e4", "e5", "Nf3", "Nc6").fen);
    expect(firstKeys).toContain(beforeBb5);
    expect(secondKeys).toContain(beforeBb5);
    expect(new Set(firstKeys).size).toBe(firstKeys.length);
    // The start position is no card (out of scope with an empty Start).
    expect(firstKeys).not.toContain(getBoardState(root.fen));
});

test("a line repeating a position counts it once", () => {
    // 1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. d4: the position after 1... Nf6 comes twice.
    const root = treeOf(["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "d4"]);
    const placed = placePracticeCards(root, "white", []);
    const [line] = linesFrom(root, [], []);
    const keys = lineCardPositions(root, "white", placed, []).get(line.leaf)!;
    const afterNf6 = getBoardState(at(root, "Nf3", "Nf6").fen);
    expect(keys.filter((key) => key === afterNf6)).toHaveLength(1);
    expect(new Set(keys).size).toBe(keys.length);
});

test("a line through a transposed first move takes the folder of its own path", () => {
    // After 1. e4 e5 2. Nf3, Black's 2... Nc6 is held only after 1. Nf3 e5 2. e4 (a transposition).
    const root = treeOf(["e4", "e5", "Nf3", "Nf6"], ["Nf3", "e5", "e4", "Nc6"]);
    at(root, "Nf3").folder = "Reti";
    const lines = linesFrom(root, [0, 0, 0], []);
    const transposed = lines.find((line) => line.first.transposed)!;
    expect(transposed).toBeDefined();
    expect(lineFolder(root, transposed)).toBe("Reti");
    const own = lines.find((line) => !line.first.transposed)!;
    expect(lineFolder(root, own)).toBe(MAIN_FOLDER);
    expect(groupLinesByFolder(root, lines).map((group) => group.folder)).toEqual([
        MAIN_FOLDER,
        "Reti",
    ]);
    // Moving it marks a move of the other move order's subtree.
    const changes = folderMoveChanges(root, lines, new Set([transposed.key]), "Smith");
    expect(changes).toEqual([{ path: transposed.first.path, folder: "Smith" }]);
});

test("a move order returning to the start position does not count the root as a card", () => {
    const root = treeOf(["Nf3", "Nf6", "Ng1", "Ng8", "d4"], ["e4", "e5"]);
    const placed = placePracticeCards(root, "white", []);
    const byLeaf = lineCardPositions(root, "white", placed, []);
    const lines = linesFrom(root, [], []);
    const e4Line = lines.find((line) => text(root, line) === "e4 e5")!;
    // The knights' return reaches the start position; it is a card there, never on 1. e4 e5.
    expect(byLeaf.get(e4Line.leaf)).toEqual([]);
});

test("a line has no card position below an own move marked as a mistake", () => {
    // 2. Bc4 Nc6 3. Nf3 Bc5 reaches the card position of 2. Nf3 Nc6 3. Bc4 Bc5; 2. Bc4 gets marked.
    const root = treeOf(
        ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3"],
        ["e4", "e5", "Bc4", "Nc6", "Nf3", "Bc5", "d3"],
    );
    const lines = linesFrom(root, [], []);
    const marked = lines.find((line) => text(root, line).startsWith("e4 e5 Bc4"))!;
    const keysOf = () =>
        lineCardPositions(root, "white", placePracticeCards(root, "white", []), []).get(
            marked.leaf,
        );
    const shared = getBoardState(at(root, "e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5").fen);
    expect(keysOf()).toContain(shared);
    at(root, "e4", "e5", "Bc4").nags = [2];
    expect(keysOf()).toEqual([getBoardState(at(root, "e4", "e5").fen)]);
    // Nor below a move whose training is paused.
    at(root, "e4", "e5", "Bc4").nags = [];
    at(root, "e4", "e5", "Bc4").trainingPaused = true;
    expect(keysOf()).toEqual([getBoardState(at(root, "e4", "e5").fen)]);
});

test("a position before or outside Start is no card position of a line", () => {
    // 1. e4 e5 2. d4 and 1. d4 e5 2. e4 reach the same position; Start is the first order's 2. d4.
    const root = treeOf(["e4", "e5", "d4", "d5", "exd5"], ["d4", "e5", "e4", "d5", "exd5"]);
    const start = [0, 0, 0];
    const placed = placePracticeCards(root, "white", start);
    const byLeaf = lineCardPositions(root, "white", placed, start);
    const lines = linesFrom(root, [], []);
    const inside = lines.find((line) => text(root, line) === "e4 e5 d4 d5 exd5")!;
    const outside = lines.find((line) => text(root, line) === "d4 e5 e4 d5 exd5")!;
    expect(byLeaf.get(inside.leaf)).toEqual([getBoardState(at(root, "e4", "e5", "d4", "d5").fen)]);
    expect(byLeaf.get(outside.leaf)).toEqual([]);
});

test("folder figures: lines, learned, due and what training asks", () => {
    // White: 1. e4 e5 2. Nf3 Nc6 3. Bb5 and 1. e4 e5 2. Nf3 Nc6 3. Bc4 share two card positions;
    // 1. e4 c5 2. Nf3 has one of its own; 1. d4 (a leaf after White's move) holds no card position.
    const root = treeOf(
        ["e4", "e5", "Nf3", "Nc6", "Bb5"],
        ["e4", "e5", "Nf3", "Nc6", "Bc4"],
        ["e4", "c5", "Nf3"],
        ["d4"],
    );
    const placed = placePracticeCards(root, "white", []);
    const byLeaf = lineCardPositions(root, "white", placed, []);
    const lines = linesFrom(root, [], []);
    const line = (moves: string) => lines.find((entry) => text(root, entry) === moves)!;
    const afterE5 = getBoardState(at(root, "e4", "e5").fen);
    const afterNc6 = getBoardState(at(root, "e4", "e5", "Nf3", "Nc6").fen);
    const afterC5 = getBoardState(at(root, "e4", "c5").fen);
    expect(byLeaf.get(line("e4 e5 Nf3 Nc6 Bb5").leaf)).toEqual([afterE5, afterNc6]);
    expect(byLeaf.get(line("d4").leaf)).toEqual([]);

    const past = "2000-01-01T00:00:00.000Z";
    const future = "2999-01-01T00:00:00.000Z";
    const now = new Date("2026-12-14T00:00:00Z");
    // Both shared positions due, the c5 position practised; a stale out-of-scope copy of the c5
    // position as never practised must not count.
    const positions = [
        card(afterE5, 2, past),
        card(afterNc6, 2, past),
        card(afterC5, 1, future),
        { ...card(afterC5, 0, past), outOfScope: true } as Position,
    ];
    const figures = folderFigures(lines, byLeaf, cardStatuses(positions, now));
    // Four lines; all learned (d4 has no card position); a line with two due positions counts
    // once; the shared due positions are trained once.
    expect(figures).toMatchObject({ lines: 4, learned: 4, due: 2, trainable: 2 });
    expect(figures.keys).toEqual(new Set([afterE5, afterNc6, afterC5]));

    // One practised and one never practised position: the line is not learned.
    const partial = cardStatuses([card(afterE5, 2, future), card(afterC5, 1, future)], now);
    expect(folderFigures(lines, byLeaf, partial)).toMatchObject({
        learned: 2,
        due: 0,
        trainable: 1,
    });
    // Without a deck the figures that need it are absent, never 0.
    expect(folderFigures(lines, byLeaf, null)).toMatchObject({
        lines: 4,
        learned: null,
        due: null,
        trainable: null,
    });
});

test("folderCardKeys: the card positions of one folder's lines below a position, read from the tree", () => {
    const root = treeOf(["e4", "e5", "Nf3"], ["e4", "c5", "Nf3"], ["d4", "d5", "c4"]);
    at(root, "e4", "c5").folder = "Sicilian";
    const afterE5 = getBoardState(at(root, "e4", "e5").fen);
    const afterC5 = getBoardState(at(root, "e4", "c5").fen);
    expect(folderCardKeys(root, "white", [], [0], MAIN_FOLDER)).toEqual(new Set([afterE5]));
    expect(folderCardKeys(root, "white", [], [0], "Sicilian")).toEqual(new Set([afterC5]));
    // From the root Main also holds 1. d4 d5 2. c4.
    expect(folderCardKeys(root, "white", [], [], MAIN_FOLDER).size).toBe(2);
    // As Black the cards are Black's: the positions after 1. e4 and 1. d4.
    expect(folderCardKeys(root, "black", [], [], MAIN_FOLDER)).toEqual(
        new Set([getBoardState(at(root, "e4").fen), getBoardState(at(root, "d4").fen)]),
    );
    // Under a Start on 1. e4 e5 only the card inside it is asked, and Main below 1. d4 has none.
    expect(folderCardKeys(root, "white", [0, 0], [], MAIN_FOLDER)).toEqual(new Set([afterE5]));
    expect(folderCardKeys(root, "white", [0, 0], [1], MAIN_FOLDER).size).toBe(0);
    // A position that is not in the tree, and a folder without lines there, give nothing.
    expect(folderCardKeys(root, "white", [], [5], MAIN_FOLDER).size).toBe(0);
    expect(folderCardKeys(root, "white", [], [1], "Sicilian").size).toBe(0);
});
