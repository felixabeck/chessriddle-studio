import { describe, expect, test, vi } from "vitest";
import { firstPracticeCards } from "@/components/files/opening";
import { buildDocument } from "@/state/repertoireDocument";
import { treeFromLines } from "@/tests/treeFixtures";
import {
    decideMainMoves,
    decideOneReply,
    firstMovePositions,
    mainLineMoves,
    type MainMovesRequest,
    nodesOfPausedChapters,
    type OneReplyRequest,
    pauseChangesFor,
} from "./oneReplyTraining";
import { severalReplies, trainsSeveral } from "./repertoireLines";
import { defaultTree, getBoardState, getNodeAtPath, type TreeNode } from "./treeReducer";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));

type Color = OneReplyRequest["color"];

const san = (root: TreeNode, path: number[]) =>
    path.map((_, depth) => getNodeAtPath(root, path.slice(0, depth + 1)).san).join(" ");
const stateAt = (root: TreeNode, path: number[]) => getBoardState(getNodeAtPath(root, path).fen);

/** Decides and marks `root` in place; the changes as "-line" (paused) and "+line" (resumed). */
function settle(root: TreeNode, color: Color, request: Partial<OneReplyRequest> = {}): string[] {
    const decisions = decideOneReply(root, { color, ...request });
    const { changes } = pauseChangesFor(root, color, decisions, request.inactive);
    for (const { path, paused } of changes) {
        const node = getNodeAtPath(root, path);
        if (paused) node.trainingPaused = true;
        else delete node.trainingPaused;
    }
    return changes.map(({ path, paused }) => `${paused ? "-" : "+"}${san(root, path)}`);
}

const open = (root: TreeNode, color: Color, inactive?: ReadonlySet<TreeNode>) =>
    severalReplies(root, color, inactive).filter(trainsSeveral);
const cards = (root: TreeNode, color: Color) =>
    [...firstPracticeCards(root, color, [])].map(({ frame, answer }) =>
        `${san(root, frame.position)} | ${answer}`.trim(),
    );

describe("one own move per position", () => {
    test("keeps the main move, pauses the others and leaves the opponent's moves alone", () => {
        const root = treeFromLines([
            ["e4", "c6", "d4", "d5", "exd5"],
            ["e4", "c6", "d4", "d5", "e5"],
            ["e4", "c6", "Nf3"],
            ["e4", "e5"],
        ]);
        expect(settle(root, "white")).toEqual(["-e4 c6 Nf3", "-e4 c6 d4 d5 e5"]);
        expect(open(root, "white")).toEqual([]);
        expect(cards(root, "white")).toEqual(["e4 c6 | d4", "e4 c6 d4 d5 | exd5"]);
        // Settled: nothing is left to do.
        expect(decideOneReply(root, { color: "white" })).toEqual([]);
    });

    test("a Black repertoire keeps one Black move, whatever White plays", () => {
        const root = treeFromLines([
            ["e4", "c6", "d4", "d5"],
            ["e4", "e5"],
            ["d4", "d5"],
        ]);
        expect(settle(root, "black")).toEqual(["-e4 e5"]);
    });

    test("the side to move comes from the start position", () => {
        const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const root = treeFromLines([["e5", "Nf3"], ["e5", "Bc4"], ["c5"]], fen);
        expect(settle(root, "black")).toEqual(["-c5"]);
    });

    test("a first move paused by hand is not the main move: the active one stays", () => {
        const lines = [
            ["e4", "c5", "Nf3"],
            ["e4", "c5", "Nc3"],
            ["e4", "c5", "c3"],
        ];
        const two = treeFromLines(lines.slice(0, 2));
        getNodeAtPath(two, [0, 0, 0]).trainingPaused = true;
        expect(settle(two, "white")).toEqual([]);
        const three = treeFromLines(lines);
        getNodeAtPath(three, [0, 0, 0]).trainingPaused = true;
        expect(settle(three, "white")).toEqual(["-e4 c5 c3"]);
        expect(cards(three, "white")).toEqual(["e4 c5 | Nc3"]);
    });

    test("a move marked as a mistake is neither kept nor paused", () => {
        const root = treeFromLines([
            ["e4", "c5", "Nf3"],
            ["e4", "c5", "Nc3"],
            ["e4", "c5", "c3"],
        ]);
        getNodeAtPath(root, [0, 0, 0]).nags = [4];
        expect(settle(root, "white")).toEqual(["-e4 c5 c3"]);
    });

    test("a chosen move is kept instead, and loses a pause of its own", () => {
        const root = treeFromLines([
            ["e4", "c5", "Nf3"],
            ["e4", "c5", "Nc3"],
        ]);
        const choices = new Map([[stateAt(root, [0, 0]), "Nc3"]]);
        expect(settle(root, "white", { choices })).toEqual(["-e4 c5 Nf3"]);
        const back = new Map([[stateAt(root, [0, 0]), "Nf3"]]);
        expect(settle(root, "white", { choices: back })).toEqual(["+e4 c5 Nf3", "-e4 c5 Nc3"]);
        // A move the position does not hold chooses nothing.
        const unknown = new Map([[stateAt(root, [0, 0]), "d4"]]);
        expect(settle(root, "white", { choices: unknown })).toEqual([]);
    });

    test("a position only below a paused alternative is not decided", () => {
        const root = treeFromLines([
            ["e4", "e5", "Nf3", "Nc6", "Bb5"],
            ["e4", "e5", "Bc4", "Nf6", "d3"],
            ["e4", "e5", "Bc4", "Nf6", "Nf3"],
        ]);
        expect(settle(root, "white")).toEqual(["-e4 e5 Bc4"]);
        // Left as it is, the alternative keeps its own positions to decide.
        const other = treeFromLines([
            ["e4", "e5", "Nf3"],
            ["e4", "e5", "Bc4", "Nf6", "d3"],
            ["e4", "e5", "Bc4", "Nf6", "Nf3"],
        ]);
        const leave = stateAt(other, [0, 0]);
        expect(settle(other, "white", { decides: (state) => state !== leave })).toEqual([
            "-e4 e5 Bc4 Nf6 Nf3",
        ]);
    });

    test("one move is kept over every move order that reaches a position", () => {
        const root = treeFromLines([
            ["e4", "e5", "Nf3", "Nc6", "Bc4"],
            ["Nf3", "Nc6", "e4", "e5", "Bb5"],
        ]);
        const decides = (position: string) => position !== stateAt(root, []);
        expect(settle(root, "white", { decides })).toEqual(["-Nf3 Nc6 e4 e5 Bb5"]);
        expect(cards(root, "white")).toContain("e4 e5 Nf3 Nc6 | Bc4");
    });

    test("the kept move stands on a line that stays in training", () => {
        // 1. Nf3 leaves training, so its 5. Bb5 no longer counts: the order 1. e4 decides.
        const root = treeFromLines([
            ["Nf3", "Nc6", "d4", "d5"],
            ["Nf3", "Nc6", "e4", "e5", "Bb5"],
            ["e4", "e5", "Nf3", "Nc6", "Bc4"],
        ]);
        const start = stateAt(root, []);
        const choices = new Map([[start, "e4"]]);
        expect(settle(root, "white", { choices })).toEqual(["-Nf3"]);
        expect(cards(root, "white")).toEqual(["e4 e5 | Nf3", "e4 e5 Nf3 Nc6 | Bc4"]);
        expect(open(root, "white")).toEqual([]);
    });

    test("every position a kept line reaches keeps exactly one answer", () => {
        const root = treeFromLines([
            ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"],
            ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Bxc6"],
            ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3"],
            ["e4", "e5", "Nc3", "Nc6", "Nf3", "Nf6", "Bb5"],
            ["Nf3", "Nc6", "e4", "e5", "Bc4", "Bc5", "b4"],
            ["Nf3", "d5", "d4", "Nf6", "c4"],
            ["d4", "d5", "Nf3", "Nf6", "e3"],
        ]);
        settle(root, "white");
        expect(open(root, "white")).toEqual([]);
        for (const entry of severalReplies(root, "white")) {
            expect(entry.replies.filter((reply) => reply.trained).length).toBeLessThanOrEqual(1);
        }
        expect(cards(root, "white")).toEqual([
            "e4 e5 | Nf3",
            "e4 e5 Nf3 Nc6 | Bb5",
            "e4 e5 Nf3 Nc6 Bb5 a6 | Ba4",
        ]);
    });

    test("a position at several depths keeps the move of the place nearest the start", () => {
        // After 1. e4 Nc6 2. Nc3 Nb8 3. Nb1 Nf6 the position after 1. e4 Nf6 is back, first in
        // tree order and deeper; 3. Nb1 leaves training for 3. d4.
        const root = treeFromLines([
            ["e4", "Nc6", "Nc3", "Nb8", "d4"],
            ["e4", "Nc6", "Nc3", "Nb8", "Nb1", "Nf6", "c4"],
            ["e4", "Nf6", "d4"],
        ]);
        const decisions = decideOneReply(root, { color: "white" });
        expect(decisions.map(({ kept, paused }) => [kept.san, paused])).toEqual([["d4", ["Nb1"]]]);
        expect(settle(root, "white")).toEqual(["-e4 Nc6 Nc3 Nb8 Nb1"]);
        expect(cards(root, "white")).toContain("e4 Nf6 | d4");
        expect(open(root, "white")).toEqual([]);
    });

    test("a position left as it is stays so wherever it comes back", () => {
        // After 1. Nf3 Nf6 2. Ng1 Ng8 the start position is back, with two more moves.
        const root = treeFromLines([
            ["Nf3", "Nf6", "Ng1", "Ng8", "e4"],
            ["Nf3", "Nf6", "Ng1", "Ng8", "c4"],
            ["d4"],
        ]);
        const first = firstMovePositions(root, "white");
        expect(settle(root, "white", { decides: (state) => !first.has(state) })).toEqual([]);
        // Nor does a choice there take effect.
        const paused = treeFromLines([["e4", "e5", "Nf3"], ["e4", "e5", "Nc3"], ["d4"]]);
        getNodeAtPath(paused, [0]).trainingPaused = true;
        const start = stateAt(paused, []);
        const request = {
            choices: new Map([[start, "e4"]]),
            decides: (state: string) => state !== start,
        };
        expect(settle(paused, "white", request)).toEqual([]);
    });

    test("the first moves of the game are White's at the start and Black's after each first move", () => {
        const root = treeFromLines([
            ["Nf3", "Nf6", "Ng1", "Ng8", "e4", "c5"],
            ["e4", "e5"],
        ]);
        expect(firstMovePositions(root, "white")).toEqual(new Set([stateAt(root, [])]));
        expect(firstMovePositions(root, "black")).toEqual(
            new Set([stateAt(root, [0]), stateAt(root, [1])]),
        );
    });

    test("of two places at one depth the one inside Start decides, and one without a move never does", () => {
        const root = treeFromLines([
            ["e4", "e5", "Nf3", "Nc6"],
            ["Nf3", "Nc6", "e4", "e5", "Bb5"],
            ["e4", "Nc6", "Nf3", "e5", "Bc4"],
        ]);
        const kept = (start: number[]) =>
            decideOneReply(root, {
                color: "white",
                start,
                decides: (state) => state === stateAt(root, [0, 0, 0, 0]),
            }).map((decision) => decision.kept.san);
        // 1. e4 e5 2. Nf3 Nc6 ends there; 1. e4 Nc6 comes first in the tree, 1. Nf3 is the Start.
        expect(kept([])).toEqual(["Bc4"]);
        expect(kept([1])).toEqual(["Bb5"]);
    });

    test("a move trained at one of its places counts as trained", () => {
        const root = treeFromLines([
            ["e4", "e5", "Nf3", "Nc6", "Bb5"],
            ["Nf3", "Nc6", "e4", "e5", "Bb5"],
            ["Nf3", "Nc6", "e4", "e5", "Bc4"],
        ]);
        getNodeAtPath(root, [0, 0, 0, 0, 0]).trainingPaused = true;
        const entry = severalReplies(root, "white").find(({ path }) => path.length === 4)!;
        expect(entry.replies.map(({ san: move, trained }) => [move, trained])).toEqual([
            ["Bb5", true],
            ["Bc4", true],
        ]);
    });

    test("resuming a move keeps the pauses below it", () => {
        const root = treeFromLines([
            ["e4", "e5", "Nf3", "Nc6", "Bb5"],
            ["e4", "e5", "Nf3", "Nc6", "Bc4"],
            ["e4", "e5", "Nc3"],
        ]);
        getNodeAtPath(root, [0, 0, 0]).trainingPaused = true;
        getNodeAtPath(root, [0, 0, 0, 0, 1]).trainingPaused = true;
        const choices = new Map([[stateAt(root, [0, 0]), "Nf3"]]);
        expect(settle(root, "white", { choices })).toEqual(["+e4 e5 Nf3", "-e4 e5 Nc3"]);
        expect(open(root, "white")).toEqual([]);
    });

    test("a chosen move that stands only below the position's other move is not taken", () => {
        // After 1. Nf3 Nf6 2. Ng1 Ng8 the start position is back: 3. d4 stands only below 1. Nf3.
        const root = treeFromLines([["Nf3", "Nf6", "Ng1", "Ng8", "d4"], ["e4"]]);
        const start = stateAt(root, []);
        const kept = (move: string) =>
            decideOneReply(root, { color: "white", choices: new Map([[start, move]]) })[0].kept;
        expect(kept("e4")).toEqual({ san: "e4", chosen: true });
        expect(kept("d4")).toEqual({ san: "Nf3", chosen: false });
    });
});

const chapter = (index: number, lines: string[][], paused = false) => {
    const tree = { ...defaultTree(), root: treeFromLines(lines) };
    tree.headers.orientation = "white";
    if (paused) tree.headers.other = { Training: "paused" };
    return { index, stamp: `s${index}`, parsed: { tree, losses: [] } };
};
const documentOf = (...chapters: ReturnType<typeof chapter>[]) =>
    buildDocument("r", chapters, null);

describe("chapters with paused training", () => {
    test("a paused chapter's move never takes the place of an active one", () => {
        const document = documentOf(
            chapter(0, [["e4", "c5", "Nc3", "Nc6"]], true),
            chapter(1, [["e4", "c5", "Nf3"]]),
        );
        const { root } = document.tree!;
        const inactive = nodesOfPausedChapters(root, document);
        expect([...inactive].map((node) => node.san)).toEqual(["Nc3", "Nc6"]);
        expect(open(root, "white", inactive)).toEqual([]);
        expect(settle(root, "white", { inactive })).toEqual([]);
    });

    test("a paused chapter's unmarked move does not hide the pause an active chapter has on it", () => {
        const active = chapter(0, [
            ["e4", "e5", "Nf3"],
            ["e4", "e5", "Nc3"],
        ]);
        getNodeAtPath(active.parsed.tree.root, [0, 0, 0]).trainingPaused = true;
        const document = documentOf(active, chapter(1, [["e4", "e5", "Nf3"]], true));
        const { root } = document.tree!;
        expect(getNodeAtPath(root, [0, 0, 0]).trainingPaused).toBeUndefined();
        const inactive = nodesOfPausedChapters(root, document);
        expect([...inactive].map((node) => node.san)).toEqual(["Nf3"]);
        expect(settle(root, "white", { inactive })).toEqual([]);
    });

    test("a move every chapter pauses stays one that can be resumed", () => {
        const active = chapter(0, [
            ["e4", "e5", "Nf3", "Nc6"],
            ["e4", "e5", "Nc3"],
        ]);
        getNodeAtPath(active.parsed.tree.root, [0, 0, 0]).trainingPaused = true;
        const document = documentOf(active, chapter(1, [["d4"]], true));
        const { root } = document.tree!;
        const inactive = nodesOfPausedChapters(root, document);
        expect([...inactive].map((node) => node.san)).toEqual(["d4"]);
        const choices = new Map([[stateAt(root, [0, 0]), "Nf3"]]);
        expect(settle(root, "white", { inactive, choices })).toEqual(["+e4 e5 Nf3", "-e4 e5 Nc3"]);
    });

    test("a move below a pause of its active chapter is not trained by it", () => {
        const first = chapter(0, [["e4", "e5", "Nf3"]]);
        getNodeAtPath(first.parsed.tree.root, [0]).trainingPaused = true;
        const document = documentOf(
            first,
            chapter(1, [["e4", "e5", "Nc3"]]),
            chapter(2, [["e4", "e5", "Nf3"]], true),
        );
        const { root } = document.tree!;
        const inactive = nodesOfPausedChapters(root, document);
        expect([...inactive].map((node) => node.san)).toEqual(["Nf3"]);
    });

    test("a move only a paused chapter holds cannot be kept, its own pause or not", () => {
        const paused = chapter(1, [["e4", "e5", "Nf3"]], true);
        getNodeAtPath(paused.parsed.tree.root, [0, 0, 0]).trainingPaused = true;
        const document = documentOf(chapter(0, [["e4", "e5", "Nc3"]]), paused);
        const { root } = document.tree!;
        const inactive = nodesOfPausedChapters(root, document);
        expect([...inactive].map((node) => node.san)).toEqual(["Nf3"]);
        const choices = new Map([[stateAt(root, [0, 0]), "Nf3"]]);
        expect(settle(root, "white", { inactive, choices })).toEqual([]);
    });

    test("a chapter that pauses the line above the kept move does not train it", () => {
        const first = chapter(0, [["e4", "e5", "Nf3"]]);
        getNodeAtPath(first.parsed.tree.root, [0, 0]).trainingPaused = true;
        const second = chapter(1, [["e4", "e5", "Nc3"]]);
        const document = documentOf(first, second);
        const { root } = document.tree!;
        const position = stateAt(root, [0, 0]);
        const decisions = decideOneReply(root, {
            color: "white",
            choices: new Map([[position, "Nf3"]]),
        });
        expect(pauseChangesFor(root, "white", decisions).kept).toEqual(new Set([position]));
        const chapters = [first, second].map(({ parsed }) =>
            pauseChangesFor(parsed.tree.root, "white", decisions),
        );
        expect(chapters.map(({ kept }) => kept.size)).toEqual([0, 0]);
    });

    test("an unsaved move counts with the line it was added to", () => {
        const document = documentOf(
            chapter(0, [["e4", "c5", "Nc3"]], true),
            chapter(1, [["e4", "c5", "Nf3"]]),
        );
        const edited = treeFromLines([
            ["e4", "c5", "Nc3", "g6"],
            ["e4", "c5", "Nf3"],
            ["e4", "c5", "c3"],
        ]);
        const inactive = nodesOfPausedChapters(edited, document);
        expect([...inactive].map((node) => node.san)).toEqual(["Nc3", "g6"]);
        expect(settle(edited, "white", { inactive })).toEqual(["-e4 c5 c3"]);
    });

    test("without a paused chapter every node counts", () => {
        const document = documentOf(chapter(0, [["e4", "c5"]]));
        expect(nodesOfPausedChapters(document.tree!.root, document).size).toBe(0);
    });
});

describe("chapters with main lines of their own", () => {
    /** What is paused and what is left at a conflict, as moves. */
    const decide = (
        document: ReturnType<typeof documentOf>,
        request: Partial<MainMovesRequest> = {},
    ) => {
        const { root } = document.tree!;
        const { decisions, conflicts } = decideMainMoves(root, {
            color: "white",
            inactive: nodesOfPausedChapters(root, document),
            mainLines: mainLineMoves(document),
            ...request,
        });
        return {
            paused: decisions.flatMap(({ paused }) => paused),
            left: [...conflicts.values()].map(({ kept, paused }) => [kept.san, ...paused]),
        };
    };

    test("the main line follows the first move in training, and names every chapter that plays it", () => {
        const second = chapter(1, [
            ["e4", "c6", "Nf3"],
            ["e4", "c6", "Nc3"],
        ]);
        getNodeAtPath(second.parsed.tree.root, [0, 0, 0]).trainingPaused = true;
        const document = documentOf(
            chapter(0, [["e4", "c6", "Nc3", "d5"]]),
            second,
            chapter(2, [["e4", "c6", "d4"]], true),
        );
        const played = mainLineMoves(document).get(stateAt(document.tree!.root, [0, 0]));
        expect([...played!]).toEqual([["Nc3", [0, 1]]]);
    });

    test("a chapter that repeats a position is named once, and a marked mistake ends no main line", () => {
        const first = chapter(0, [
            ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "d5"],
            ["Nf3", "Nf6", "Nc3"],
        ]);
        const { root } = first.parsed.tree;
        const moves = mainLineMoves(documentOf(first));
        expect([...moves.get(stateAt(root, []))!]).toEqual([["Nf3", [0]]]);
        getNodeAtPath(root, [0, 0, 0]).nags = [4];
        const marked = mainLineMoves(documentOf(first));
        expect([...marked.get(stateAt(root, [0, 0]))!]).toEqual([["Nc3", [0]]]);
    });

    test("a side variation is paused, a chapter's main line is left to the player", () => {
        const side = [
            ["e4", "c6", "Nc3"],
            ["e4", "c6", "Nf3"],
        ];
        expect(decide(documentOf(chapter(0, side)))).toEqual({ paused: ["Nf3"], left: [] });
        const own = documentOf(chapter(0, side), chapter(1, [["e4", "c6", "Nf3", "d5"]]));
        expect(decide(own)).toEqual({ paused: [], left: [["Nc3", "Nf3"]] });
        // A paused chapter is not in training: nothing of it can be cut.
        const paused = documentOf(chapter(0, side), chapter(1, [["e4", "c6", "Nf3", "d5"]], true));
        expect(decide(paused)).toEqual({ paused: ["Nf3"], left: [] });
    });

    test("a chosen move and an accepted position are decided all the same", () => {
        const document = documentOf(
            chapter(0, [["e4", "c6", "Nc3"]]),
            chapter(1, [["e4", "c6", "Nf3"]]),
        );
        const position = stateAt(document.tree!.root, [0, 0]);
        expect(decide(document, { choices: new Map([[position, "Nf3"]]) })).toEqual({
            paused: ["Nc3"],
            left: [],
        });
        expect(decide(document, { accepts: (at) => at === position })).toEqual({
            paused: ["Nf3"],
            left: [],
        });
        expect(decide(document, { decides: () => false })).toEqual({ paused: [], left: [] });
    });

    test("what stays in training at a conflict keeps the positions after it in the step", () => {
        const document = documentOf(
            chapter(0, [["e4", "c6", "Nc3"]]),
            chapter(1, [
                ["e4", "c6", "Nf3", "d5", "d3"],
                ["e4", "c6", "Nf3", "d5", "e5"],
            ]),
            chapter(2, [["e4", "c6", "Nf3", "d6", "d4"]]),
            chapter(3, [["e4", "c6", "Nf3", "d6", "h3"]]),
        );
        expect(decide(document)).toEqual({
            paused: ["e5"],
            left: [
                ["Nc3", "Nf3"],
                ["d4", "h3"],
            ],
        });
    });

    test("a main line reaches the position by another move order", () => {
        const document = documentOf(
            chapter(0, [["d4", "d5", "c4", "e6", "Nc3"]]),
            chapter(1, [["c4", "e6", "d4", "d5", "Nf3"]]),
        );
        const { root } = document.tree!;
        const first = firstMovePositions(root, "white");
        const decides = (position: string) => !first.has(position);
        expect(decide(document, { decides })).toEqual({ paused: [], left: [["Nc3", "Nf3"]] });
    });

    test("a chapter outside the tree has no main line here", () => {
        const black = chapter(2, [["e4", "c6", "Nf3"]]);
        black.parsed.tree.headers.orientation = "black";
        const lines = [
            ["e4", "c6", "Nc3"],
            ["e4", "c6", "Nf3"],
        ];
        const document = documentOf(chapter(0, lines), chapter(1, [["e4", "c6", "Nc3"]]), black);
        expect(document.games[2].inTree).toBe(false);
        expect(decide(document)).toEqual({ paused: ["Nf3"], left: [] });
    });
});
