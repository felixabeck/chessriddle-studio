import { Chess, parseUci } from "chessops";
import { makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { describe, expect, test, vi } from "vitest";
import * as chessops from "@/utils/chessops";
import { fixtureNode } from "@/tests/treeFixtures";
import { openingLine } from "./openingLine";
import {
    acceptsStartingComment,
    boardStateAfterMove,
    boardStateMapBuilder,
    countMainPly,
    createNode,
    defaultTree,
    findMainlinePath,
    COACH_COMMENT_COMMAND,
    COACH_LINE_COMMAND,
    FOLDER_COMMAND,
    GAME_END_COMMAND,
    GAME_END_PROSE,
    KEEP_BOTH_COMMAND,
    MAIN_FOLDER,
    PAUSE_COMMAND,
    POSITION_ORDER_COMMAND,
    BOARD_STATE_CACHE_LIMIT,
    getBoardState,
    getGameName,
    getMainlineEndNode,
    getMemoizedBoardStateMap,
    getNodeAtPath,
    getResolvedPathLength,
    isOneMoveSideLine,
    isPausedLine,
    isVisibleContinuation,
    annotatedLineToTree,
    lineToTree,
    longestBoardStatePath,
    MAX_GAME_END_TERMINATION_LENGTH,
    MAX_POSITION_NAME_LENGTH,
    nextInNotationOrder,
    normalizeTreeHalfMoves,
    pathAcrossTrees,
    POSITION_NAME_COMMAND,
    POSITION_NAME_INPUT_MAX_UNITS,
    practiceCardNodes,
    repertoireNodeSet,
    REVIEW_MARK_COMMAND,
    rootHalfMoves,
    treeIterator,
    treeIteratorMainLine,
    treeIteratorPlayedLine,
    type TreeNode,
    withScoresheetReviewMarks,
} from "@/utils/treeReducer";
import { nextOpenVariation } from "@/state/openVariations";

const child = (fen: string, halfMoves: number): TreeNode =>
    createNode({
        fen,
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves,
    });

test("preserves a zero [%clk 0:00:00] clock as a numeric zero", () => {
    const node = createNode({
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 1,
        clock: 0,
    });
    expect(node.clock).toBe(0);
});

test("the marks in saved PGN files keep their names", () => {
    expect([
        GAME_END_COMMAND,
        GAME_END_PROSE,
        REVIEW_MARK_COMMAND,
        POSITION_NAME_COMMAND,
        POSITION_ORDER_COMMAND,
        FOLDER_COMMAND,
        MAIN_FOLDER,
        KEEP_BOTH_COMMAND,
        PAUSE_COMMAND,
        COACH_COMMENT_COMMAND,
        COACH_LINE_COMMAND,
    ]).toEqual([
        "gameend",
        "Game ended here",
        "crreview",
        "crname",
        "crorder",
        "crfolder",
        "",
        "crkeep",
        "crpause",
        "crcoach",
        "crcoachline",
    ]);
});

test("the text of a game's end may be as long as the lexer allows", () => {
    expect(MAX_GAME_END_TERMINATION_LENGTH).toBe(10_485_760);
});

test("a new tree has no unsaved changes and no attempted append", () => {
    expect(defaultTree()).toMatchObject({ dirty: false, appendAttempted: false });
});

test("converts nonzero clocks from milliseconds and omits an absent clock", () => {
    expect(
        createNode({
            fen: "clocked",
            move: parseUci("e2e4")!,
            san: "e4",
            halfMoves: 1,
            clock: 5_000,
        }).clock,
    ).toBe(5);
    expect(child("without-clock", 1).clock).toBeUndefined();
});

test("tree iterators preserve depth-first sibling positions and the exact main line", () => {
    const root = defaultTree().root;
    const first = child("first", 1);
    const firstReply = child("first-reply", 2);
    const second = child("second", 1);
    first.children.push(firstReply);
    root.children.push(first, second);

    expect([...treeIterator(root)].map(({ position, node }) => [position, node.fen])).toEqual([
        [[], root.fen],
        [[0], "first"],
        [[0, 0], "first-reply"],
        [[1], "second"],
    ]);
    expect(
        [...treeIteratorMainLine(root)].map(({ position, node }) => [position, node.fen]),
    ).toEqual([
        [[], root.fen],
        [[0], "first"],
        [[0, 0], "first-reply"],
    ]);
    expect(countMainPly(root)).toBe(2);
    expect(countMainPly(second)).toBe(0);
});

test("the played line ends at the first marked move, and a mark on the root does not end it", () => {
    const root = defaultTree().root;
    const played = child("played", 1);
    const last = child("last", 2);
    const analysis = child("analysis", 3);
    root.children.push(played);
    played.children.push(last);
    last.children.push(analysis);
    root.gameEnd = {};
    last.gameEnd = {};
    analysis.gameEnd = {};

    expect([...treeIteratorPlayedLine(root)].map(({ node }) => node.fen)).toEqual([
        root.fen,
        "played",
        "last",
    ]);
});

test("with the report's lines hidden, only one that is not the first continuation is left out", () => {
    const reportLine = { reportLine: true } as const;
    expect(isVisibleContinuation(reportLine, 0, false)).toBe(true);
    expect(isVisibleContinuation(reportLine, 1, false)).toBe(false);
    expect(isVisibleContinuation(reportLine, 1, true)).toBe(true);
    expect(isVisibleContinuation({}, 1, false)).toBe(true);
});

test("a line is paused from its paused move on, and a path that leaves the tree is not", () => {
    const root = defaultTree().root;
    const paused = child("paused", 1);
    paused.trainingPaused = true;
    paused.children.push(child("below", 2));
    root.children.push(child("trained", 1), paused);

    expect(isPausedLine(root, [])).toBe(false);
    expect(isPausedLine(root, [0])).toBe(false);
    expect(isPausedLine(root, [1])).toBe(true);
    expect(isPausedLine(root, [1, 0])).toBe(true);
    expect(isPausedLine(root, [0, 3, 0])).toBe(false);
});

test("the repertoire's nodes are collected once per tree and color", () => {
    const root = defaultTree().root;
    const mistake = child("mistake", 1);
    mistake.nags = [2];
    root.children.push(child("move", 1), mistake);
    const nodes = repertoireNodeSet(root, "white");

    expect([...nodes]).toEqual([root, root.children[0]]);
    expect([...repertoireNodeSet(root, "black")]).toEqual([root, ...root.children]);
    expect(repertoireNodeSet(root, "white")).toBe(nodes);
    expect(repertoireNodeSet({ ...root }, "white")).not.toBe(nodes);
});

test("defaultTree normalizes the root while preserving complete deterministic defaults", () => {
    const fen = "  4k3/8/8/8/8/8/8/4K3 b - - 0 1  ";
    const tree = defaultTree(fen);
    expect(tree).toMatchObject({
        dirty: false,
        position: [],
        report: { inProgress: false },
        headers: {
            id: 0,
            fen: fen.trim(),
            white: "",
            black: "",
            result: "*",
            event: "",
            site: "",
        },
        root: {
            fen: fen.trim(),
            halfMoves: 1,
            children: [],
            shapes: [],
            nags: [],
            comment: "",
        },
    });
    expect(defaultTree().root.halfMoves).toBe(0);
});

test("root move numbering derives from the FEN fullmove and side to move", () => {
    const white = "8/8/8/8/8/8/8/K6k w - - 0 23";
    const black = "8/8/8/8/8/8/8/K6k b - - 0 23";

    expect(rootHalfMoves(white)).toBe(44);
    expect(rootHalfMoves(black)).toBe(45);
    expect(defaultTree(white).root.halfMoves).toBe(44);
    expect(defaultTree(black).root.halfMoves).toBe(45);
});

test("root move numbering has a deterministic fallback for a malformed FEN", () => {
    expect(rootHalfMoves("not a FEN")).toBe(0);
    expect(defaultTree("not a FEN").root.halfMoves).toBe(0);
});

test("normalizing a branched tree completes and derives every ply from its depth", () => {
    const root = defaultTree("8/8/8/8/8/8/8/K6k b - - 0 23").root;
    const first = child("first", 1);
    const reply = child("reply", 2);
    const sibling = child("sibling", 99);
    first.children.push(reply);
    root.children.push(first, sibling);

    expect(() => normalizeTreeHalfMoves(root)).not.toThrow();
    expect([root.halfMoves, first.halfMoves, reply.halfMoves, sibling.halfMoves]).toEqual([
        45, 46, 47, 46,
    ]);
});

describe("pathAcrossTrees", () => {
    test("follows the moves into the newer tree and stops where either tree ends", () => {
        const current = fixtureNode("root", {
            children: [fixtureNode("e4", { children: [fixtureNode("e5")] }), fixtureNode("d4")],
        });
        const next = fixtureNode("root", {
            children: [fixtureNode("d4"), fixtureNode("e4", { children: [fixtureNode("c5")] })],
        });
        expect(pathAcrossTrees(current, [0], next)).toEqual([1]);
        // The newer tree does not hold 1... e5: the path ends at 1. e4.
        expect(pathAcrossTrees(current, [0, 0], next)).toEqual([1]);
        // An index past the current tree's moves ends the path there, without throwing.
        expect(pathAcrossTrees(current, [1, 3], next)).toEqual([0]);
        expect(pathAcrossTrees(current, [0, 3], next)).toEqual([1]);
        expect(pathAcrossTrees(current, [5], next)).toEqual([]);
        // Nothing after the missing move is followed.
        expect(pathAcrossTrees(current, [5, 0], next)).toEqual([]);
    });
});

describe("game display name", () => {
    const headers = defaultTree().headers;

    test("uses player names when either real player is present", () => {
        expect(getGameName({ ...headers, white: "Alice", black: "Bob" })).toBe("Alice - Bob");
        expect(getGameName({ ...headers, white: "Alice", black: "" })).toBe("Alice - ");
        expect(getGameName({ ...headers, white: "?", black: "Bob" })).toBe("? - Bob");
    });

    test("falls back to event and then Unknown for placeholder players", () => {
        expect(getGameName({ ...headers, white: "?", black: "?", event: "Candidates" })).toBe(
            "Candidates",
        );
        expect(getGameName({ ...headers, white: "?", black: "?", event: "" })).toBe("Unknown");
    });
});

test("annotatedLineToTree keeps everything a PGN holds on the line and lands on the depth", () => {
    const fen = "8/8/8/8/8/8/8/K6k b - - 0 23";
    const tree = defaultTree(fen);
    tree.root.comment = "root note";
    tree.root.commands = "[%evp 1]";
    const first = createNode({
        fen: "after-first",
        move: parseUci("h1h2")!,
        san: "Kh2",
        halfMoves: 46,
    });
    first.comment = "first note";
    first.nags = [1];
    first.score = { value: { type: "cp", value: 34 }, wdl: null };
    first.depth = 20;
    first.shapes = [
        { orig: "h1", dest: "h2", brush: "green" },
        { orig: "a1", dest: "a2", brush: "red", modifiers: { lineWidth: 4 } },
    ];
    first.commands = "[%timestamp 3]";
    first.clock = 61;
    first.diagram = true;
    first.positionName = "Corner";
    // A stored review shown on the move: its mark and evaluation are not part of the game.
    first.reportMark = 2;
    first.nags.push(2);
    first.shownReview = { score: first.score, depth: first.depth, mark: true };
    first.score = { value: { type: "cp", value: -300 }, wdl: null };
    first.depth = 12;
    first.unsure = true;
    first.clockCopied = true;
    const main = createNode({
        fen: "after-main",
        move: parseUci("a1a2")!,
        san: "Ka2",
        halfMoves: 47,
    });
    const side = createNode({
        fen: "after-side",
        move: parseUci("a1b1")!,
        san: "Kb1",
        halfMoves: 47,
    });
    side.startingComment = "{why}";
    side.reportLine = true;
    side.coachComment = "The Coach's idea.";
    side.coachLine = true;
    side.gameEnd = { termination: "agreed" };
    first.children = [main, side];
    tree.root.children = [first];

    const copied = annotatedLineToTree(
        tree.root,
        { orientation: "black", variant: "Chess960" },
        [0, 1],
        1,
    );

    expect(copied).not.toBeNull();
    expect(copied!.headers.fen).toBe(fen);
    expect(copied!.headers.orientation).toBe("black");
    expect(copied!.headers.variant).toBe("Chess960");
    expect(copied!.headers.start).toBeUndefined();
    expect(copied!.position).toEqual([0]);
    expect(copied!.root.comment).toBe("root note");
    expect(copied!.root.commands).toBe("[%evp 1]");
    const [move] = copied!.root.children;
    expect(copied!.root.children).toHaveLength(1);
    expect(move).toMatchObject({
        san: "Kh2",
        comment: "first note",
        nags: [1],
        depth: 20,
        commands: "[%timestamp 3]",
        clock: 61,
        diagram: true,
        positionName: "Corner",
    });
    expect(move.score).toEqual(first.shownReview.score);
    expect(move.shownReview).toBeUndefined();
    expect(move.shapes).toEqual(first.shapes);
    expect(move.shapes).not.toBe(first.shapes);
    expect(move.shapes[1].modifiers).not.toBe(first.shapes[1].modifiers);
    expect(move.nags).not.toBe(first.nags);
    expect(Object.hasOwn(move, "gameEnd")).toBe(false);
    expect(Object.hasOwn(copied!.root, "gameEnd")).toBe(false);
    expect(move.reportMark).toBeUndefined();
    expect(move.unsure).toBeUndefined();
    expect(move.clock).toBe(61);
    expect(move.clockCopied).toBeUndefined();
    expect(move.children).toHaveLength(1);
    const [end] = move.children;
    // On one line every move is a first child: the Coach's comment stays, its line mark goes.
    expect(end.coachComment).toBe("The Coach's idea.");
    expect(end.coachLine).toBeUndefined();
    expect(end).toMatchObject({
        san: "Kb1",
        startingComment: "{why}",
        gameEnd: { termination: "agreed" },
    });
    expect(end.gameEnd).not.toBe(side.gameEnd);
    expect(end.reportLine).toBeUndefined();
    expect(end.children).toEqual([]);
    // The source tree is untouched.
    expect(first.children).toHaveLength(2);

    expect(annotatedLineToTree(tree.root, {}, [0, 2], 0)).toBeNull();
    expect(annotatedLineToTree(tree.root, {}, [0, 1], 3)).toBeNull();
    expect(annotatedLineToTree(tree.root, {}, [0, 1], -1)).toBeNull();
    expect(annotatedLineToTree(tree.root, {}, [0, 1], 0.5)).toBeNull();
    const deepest = annotatedLineToTree(tree.root, {}, [0, 1], 2)!;
    expect(deepest.position).toEqual([0, 0]);
    expect(Object.hasOwn(deepest.headers, "variant")).toBe(false);
    // The empty line is the start position alone.
    expect(annotatedLineToTree(tree.root, {}, [], 0)!.root.children).toEqual([]);
});

test("lineToTree copies only the path to a variation node onto a new mainline", () => {
    const fen = "8/8/8/8/8/8/8/K6k b - - 0 23";
    const tree = defaultTree(fen);
    tree.headers.orientation = "black";
    tree.root.comment = "root note";
    const first = createNode({
        fen: "after-first",
        move: parseUci("h1h2")!,
        san: "Kh2",
        halfMoves: 46,
    });
    first.comment = "keep me off the copy";
    first.nags = [1];
    first.score = { value: { type: "cp", value: 34 }, wdl: null };
    first.shapes = [{ orig: "h1", dest: "h2", brush: "green" }];
    const mainReply = createNode({
        fen: "after-main",
        move: parseUci("a1a2")!,
        san: "Ka2",
        halfMoves: 47,
    });
    const side = createNode({
        fen: "after-side",
        move: parseUci("a1b1")!,
        san: "Kb1",
        halfMoves: 47,
    });
    side.comment = "side comment";
    side.score = { value: { type: "mate", value: 2 }, wdl: null };
    side.shapes = [{ orig: "a1", dest: "b1", brush: "red" }];
    first.children = [mainReply, side];
    tree.root.children = [first];

    const copied = lineToTree(tree.root, tree.headers.orientation, [0, 1]);

    expect(copied.headers.fen).toBe(fen);
    expect(copied.headers.orientation).toBe("black");
    expect(copied.root.fen).toBe(tree.root.fen);
    expect(copied.root.comment).toBe("");
    expect(copied.position).toEqual([0, 0]);
    expect(copied.root.children).toHaveLength(1);
    expect(copied.root.children[0].san).toBe("Kh2");
    expect(copied.root.children[0].comment).toBe("");
    expect(copied.root.children[0].nags).toEqual([]);
    expect(copied.root.children[0].score).toBe(null);
    expect(copied.root.children[0].shapes).toEqual([]);
    expect(copied.root.children[0].children).toHaveLength(1);
    expect(copied.root.children[0].children[0].san).toBe("Kb1");
    expect(copied.root.children[0].children[0].comment).toBe("");
    expect(copied.root.children[0].children[0].score).toBe(null);
    expect(copied.root.children[0].children[0].shapes).toEqual([]);
    expect(copied.root.children[0].children[0].children).toHaveLength(0);
    expect(first.comment).toBe("keep me off the copy");
    expect(first.children).toHaveLength(2);
});

test("lineToTree copies a mainline interior cursor and an empty root cursor", () => {
    const tree = defaultTree();
    const e4 = createNode({
        fen: "after-e4",
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 1,
    });
    const e5 = createNode({
        fen: "after-e5",
        move: parseUci("e7e5")!,
        san: "e5",
        halfMoves: 2,
    });
    const nf3 = createNode({
        fen: "after-nf3",
        move: parseUci("g1f3")!,
        san: "Nf3",
        halfMoves: 3,
    });
    const nc6 = createNode({
        fen: "after-nc6",
        move: parseUci("b8c6")!,
        san: "Nc6",
        halfMoves: 4,
    });
    nf3.children = [nc6];
    e5.children = [nf3];
    e4.children = [e5];
    tree.root.children = [e4];

    const interior = lineToTree(tree.root, "white", [0, 0]);
    expect(interior.position).toEqual([0, 0]);
    expect(interior.root.children.map((node) => node.san)).toEqual(["e4"]);
    expect(interior.root.children[0].children.map((node) => node.san)).toEqual(["e5"]);
    expect(interior.root.children[0].children[0].children).toEqual([]);

    const atRoot = lineToTree(tree.root, undefined, []);
    expect(atRoot.position).toEqual([]);
    expect(atRoot.root.children).toEqual([]);
});

test("lineToTree stops copying when a path node has a null move", () => {
    const tree = defaultTree();
    const e4 = createNode({
        fen: "after-e4",
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 1,
    });
    const malformed = createNode({
        fen: "malformed",
        move: parseUci("e7e5")!,
        san: "e5",
        halfMoves: 2,
    });
    malformed.move = null;
    const nf3 = createNode({
        fen: "after-nf3",
        move: parseUci("g1f3")!,
        san: "Nf3",
        halfMoves: 3,
    });
    malformed.children = [nf3];
    e4.children = [malformed];
    tree.root.children = [e4];

    const copied = lineToTree(tree.root, tree.headers.orientation, [0, 0, 0]);
    expect(copied.position).toEqual([0]);
    expect(copied.root.children.map((node) => node.san)).toEqual(["e4"]);
    expect(copied.root.children[0].children).toEqual([]);
});

test("lineToTree stops copying when a path node has a null san", () => {
    const tree = defaultTree();
    const e4 = createNode({
        fen: "after-e4",
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 1,
    });
    const malformed = createNode({
        fen: "malformed",
        move: parseUci("e7e5")!,
        san: "e5",
        halfMoves: 2,
    });
    malformed.san = null;
    const nf3 = createNode({
        fen: "after-nf3",
        move: parseUci("g1f3")!,
        san: "Nf3",
        halfMoves: 3,
    });
    malformed.children = [nf3];
    e4.children = [malformed];
    tree.root.children = [e4];

    const copied = lineToTree(tree.root, tree.headers.orientation, [0, 0, 0]);
    expect(copied.position).toEqual([0]);
    expect(copied.root.children.map((node) => node.san)).toEqual(["e4"]);
    expect(copied.root.children[0].children).toEqual([]);
});

test("getMainlineEndNode is the last children[0] node, ignoring sibling variations", () => {
    const root = defaultTree().root;
    expect(getMainlineEndNode(root)).toBe(root);
    const first = child("first", 1);
    const reply = child("reply", 2);
    const side = child("side", 2);
    first.children.push(reply, side);
    root.children.push(first);
    expect(getMainlineEndNode(root)).toBe(reply);
});

test("path lookup stops at the last valid node instead of crossing a missing child", () => {
    const root = defaultTree().root;
    const first = child("first", 1);
    const reply = child("reply", 2);
    first.children.push(reply);
    root.children.push(first);
    expect(getNodeAtPath(root, [0, 0])).toBe(reply);
    expect(getNodeAtPath(root, [0, 1])).toBe(first);
    expect(getNodeAtPath(root, [1])).toBe(root);
});

test.each([
    { description: "a fully resolved path", path: [0, 0], expected: 2 },
    { description: "an index equal to the child count", path: [2], expected: 0 },
    { description: "an index past the child count", path: [3], expected: 0 },
    { description: "a negative index", path: [-1], expected: 0 },
    { description: "a fractional index", path: [1.5], expected: 0 },
    { description: "a non-number index", path: ["0"], expected: 0 },
    { description: "an empty path", path: [], expected: 0 },
    { description: "an invalid index in the middle", path: [0, 1, 0], expected: 1 },
])("counts resolved indices for $description", ({ path, expected }) => {
    const root = defaultTree().root;
    const first = child("first", 1);
    first.children.push(child("reply", 2));
    root.children.push(first, child("second", 1));

    expect(getResolvedPathLength(root, path)).toBe(expected);
});

test("transposition maps retain duplicate paths and respect a non-root start path", () => {
    const root = defaultTree("root w - - 0 1").root;
    const first = child("same b - - 0 1", 1);
    const duplicate = child("same b - - 7 9", 1);
    const reply = child("reply w - - 0 2", 2);
    first.children.push(reply);
    root.children.push(first, duplicate);

    const complete = getMemoizedBoardStateMap(root);
    expect(complete["same b - -"].map(({ path }) => path)).toEqual([[0], [1]]);
    expect(complete["root w - -"][0].path).toEqual([]);

    const subtree = getMemoizedBoardStateMap(root, [0]);
    expect(Object.keys(subtree).sort()).toEqual(["reply w - -", "same b - -"]);
    expect(subtree["same b - -"][0].path).toEqual([0]);
    expect(subtree["reply w - -"][0].path).toEqual([0, 0]);
});

test("the memoized map is keyed by the whole start path, not its concatenated digits", () => {
    const root = defaultTree().root;
    const build = vi
        .spyOn(boardStateMapBuilder, "build")
        .mockImplementation(() => ({}) as ReturnType<typeof boardStateMapBuilder.build>);
    try {
        const nested = getMemoizedBoardStateMap(root, [1, 1]);
        const eleventh = getMemoizedBoardStateMap(root, [11]);

        expect(eleventh).not.toBe(nested);
        expect(build.mock.calls.map(([, start]) => start)).toEqual([[1, 1], [11]]);
    } finally {
        build.mockRestore();
    }
});

test("getMemoizedBoardStateMap keeps whole-tree and start-path maps for one root without evicting each other", () => {
    const root = defaultTree().root;
    root.children.push(child("after-e4 b KQkq - 0 1", 1));
    const build = vi.spyOn(boardStateMapBuilder, "build");
    try {
        const whole = getMemoizedBoardStateMap(root);
        const start = getMemoizedBoardStateMap(root, [0]);

        expect(whole).not.toBe(start);
        expect(getMemoizedBoardStateMap(root)).toBe(whole);
        expect(getMemoizedBoardStateMap(root, [0])).toBe(start);
        expect(getMemoizedBoardStateMap(root)).toBe(whole);
        expect(build.mock.calls.map(([, startPath]) => startPath)).toEqual([[], [0]]);
    } finally {
        build.mockRestore();
    }
});

test("getMemoizedBoardStateMap evicts the least recently used start-path map after a third start path", () => {
    const root = defaultTree().root;
    root.children.push(child("after-e4 b KQkq - 0 1", 1), child("after-d4 b KQkq - 0 1", 1));
    const build = vi.spyOn(boardStateMapBuilder, "build");
    try {
        const whole = getMemoizedBoardStateMap(root);
        const zero = getMemoizedBoardStateMap(root, [0]);
        expect(getMemoizedBoardStateMap(root)).toBe(whole); // Refreshes `[]`; `[0]` is LRU.

        const one = getMemoizedBoardStateMap(root, [1]);
        expect(getMemoizedBoardStateMap(root)).toBe(whole);
        expect(getMemoizedBoardStateMap(root, [1])).toBe(one);

        const rebuiltZero = getMemoizedBoardStateMap(root, [0]);
        expect(rebuiltZero).not.toBe(zero);
        expect(build.mock.calls.map(([, startPath]) => startPath)).toEqual([[], [0], [1], [0]]);
    } finally {
        build.mockRestore();
    }
});

test("board-state map follows a node whose FEN changed", () => {
    const root = defaultTree().root;
    const oldFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const newFen = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";
    const move = child(oldFen, 1);
    root.children.push(move);

    const oldKey = getBoardState(oldFen);
    const newKey = getBoardState(newFen);
    expect(getMemoizedBoardStateMap(root)[oldKey]?.map(({ path }) => path)).toEqual([[0]]);

    move.fen = newFen;
    const nextRoot: TreeNode = { ...root };
    const updated = getMemoizedBoardStateMap(nextRoot);
    expect(updated[oldKey]).toBeUndefined();
    expect(updated[newKey]?.map(({ path }) => path)).toEqual([[0]]);
});

test("R1(b): the board-state cache parses no known FEN again when a 10,000-node tree is edited", () => {
    const sampleFens = [
        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
        "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2",
        "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2",
        "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    ];
    const root = defaultTree().root;
    let totalNodes = 1;
    const queue: TreeNode[] = [root];
    while (totalNodes < 10_000 && queue.length > 0) {
        const parent = queue.shift()!;
        for (let i = 0; i < 3 && totalNodes < 10_000; i++) {
            const node = child(
                sampleFens[(totalNodes + i) % sampleFens.length],
                parent.halfMoves + 1,
            );
            parent.children.push(node);
            queue.push(node);
            totalNodes++;
        }
    }

    // Measured on 10,000 nodes after a single-node edit (budget: <= 2x BASE stripClock ~6.6 ms):
    // uncached, getBoardState = 81.30 ms vs stripClock = 6.60 ms (budget missed). Keys are cached
    // by FEN, so the edited nodes' unchanged FENs are not parsed again either (f-20261201-06).
    getMemoizedBoardStateMap(root);
    const editedRoot: TreeNode = {
        ...root,
        children: [{ ...root.children[0], comment: "edited" }, ...root.children.slice(1)],
    };

    const parse = vi.spyOn(chessops, "positionFromFen");
    try {
        const boardResult = getMemoizedBoardStateMap(editedRoot);
        expect(Object.keys(boardResult).length).toBeGreaterThan(0);
        expect(parse).not.toHaveBeenCalled();
    } finally {
        parse.mockRestore();
    }
});

test("getBoardState computes each FEN once and recomputes a FEN evicted past the cache bound", () => {
    const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1";
    const parse = vi.spyOn(chessops, "positionFromFen");
    try {
        const key = getBoardState(fen);
        parse.mockClear();
        expect(getBoardState(fen)).toBe(key);
        expect(parse).not.toHaveBeenCalled();
        // Distinct FENs without castling or en passant fill the cache without parsing.
        for (let index = 0; index < BOARD_STATE_CACHE_LIMIT; index++) {
            getBoardState(`8/8/8/8/8/8/8/K6k w - - 0 ${index + 2}`);
        }
        expect(getBoardState(fen)).toBe(key);
        expect(parse).toHaveBeenCalledTimes(1);
    } finally {
        parse.mockRestore();
    }
});

test("the board-state cache holds exactly BOARD_STATE_CACHE_LIMIT FENs and drops the oldest past it", () => {
    // A FEN with en passant is parsed when computed, so a recomputation is visible; the filler
    // FENs are not parsed. Both are unique to this test, so the cache's earlier content does not
    // matter: the filler evicts it first (f-20261203-04).
    const tracked = "rnbqkbnr/pppp1ppp/8/4pP2/8/8/PPPPP1PP/RNBQKBNR w KQkq e6 0 4417";
    const filler = (index: number) => `8/8/8/8/8/8/8/k6K b - - 0 ${index + 9001}`;
    const parse = vi.spyOn(chessops, "positionFromFen");
    try {
        for (let index = 0; index < BOARD_STATE_CACHE_LIMIT; index++) getBoardState(filler(index));
        const key = getBoardState(tracked);
        for (let index = 0; index < BOARD_STATE_CACHE_LIMIT - 1; index++) {
            getBoardState(filler(BOARD_STATE_CACHE_LIMIT + index));
        }
        parse.mockClear();
        // The tracked FEN and the newer ones fill the cache exactly: it is still there.
        expect(getBoardState(tracked)).toBe(key);
        expect(parse).not.toHaveBeenCalled();
        // One more FEN drops the oldest, the tracked one.
        getBoardState(filler(2 * BOARD_STATE_CACHE_LIMIT));
        expect(getBoardState(tracked)).toBe(key);
        expect(parse).toHaveBeenCalledTimes(1);
    } finally {
        parse.mockRestore();
    }
});

test("boardStateAfterMove answers each position and move once and holds exactly BOARD_STATE_CACHE_LIMIT of them", () => {
    // Every computation parses its FEN, so a recomputation is visible. The questions are unique to
    // this test, so the cache's earlier content does not matter: the filler evicts it first.
    const tracked = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 7301";
    const filler = (index: number) => `8/8/8/8/8/8/8/K6k w - - 0 ${index + 12001}`;
    const parse = vi.spyOn(chessops, "positionFromFen");
    try {
        const answer = boardStateAfterMove(tracked, "Nf3");
        expect(answer).toBe(
            getBoardState("rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -"),
        );
        parse.mockClear();
        // Asked again: answered from the cache.
        expect(boardStateAfterMove(tracked, "Nf3")).toBe(answer);
        expect(parse).not.toHaveBeenCalled();
        // The tracked answer and the newer ones fill the cache exactly: it is still there.
        for (let index = 0; index < BOARD_STATE_CACHE_LIMIT - 1; index++) {
            boardStateAfterMove(filler(index), "Kb1");
        }
        parse.mockClear();
        expect(boardStateAfterMove(tracked, "Nf3")).toBe(answer);
        expect(parse).not.toHaveBeenCalled();
        // One more answer drops the oldest, the tracked one: it is computed again (its board state
        // may be derived again too, so at least one parse; a cache hit parses nothing).
        boardStateAfterMove(filler(BOARD_STATE_CACHE_LIMIT), "Kb1");
        parse.mockClear();
        expect(boardStateAfterMove(tracked, "Nf3")).toBe(answer);
        expect(parse.mock.calls.length).toBeGreaterThanOrEqual(1);
    } finally {
        parse.mockRestore();
    }
});

test.each([
    { board: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR", rights: "HAha" },
    { board: "rkr5/8/8/8/8/8/8/RKR5", rights: "CAca" },
])(
    "castling maps preserve occurrence order, subtree bounds and root ownership for $rights",
    ({ board, rights }) => {
        const raw = `${board} b ${rights} - 0 1`;
        const canonical = `${board} b KQkq - 4 3`;
        const root = defaultTree(raw).root;
        root.children.push(child(canonical, 2), child(raw, 2));
        const key = `${board} b KQkq -`;
        const complete = getMemoizedBoardStateMap(root);
        expect(complete[key].map(({ path }) => path)).toEqual([[], [0], [1]]);
        expect(complete[key].map(({ node }) => node.fen)).toEqual([raw, canonical, raw]);
        expect(getMemoizedBoardStateMap(root)).toBe(complete);
        expect(getMemoizedBoardStateMap(root, [1])[key].map(({ path }) => path)).toEqual([[1]]);
        const replacement = { ...root, children: [root.children[1]] };
        const rebuilt = getMemoizedBoardStateMap(replacement);
        expect(rebuilt).not.toBe(complete);
        expect(rebuilt[key].map(({ path }) => path)).toEqual([[], [0]]);
        expect(root.fen).toBe(raw);
    },
);

test("board-state identity excludes clocks even for incomplete positions", () => {
    expect(getBoardState("8/8/8/8/8/8/8/8 w - - 17 42")).toBe("8/8/8/8/8/8/8/8 w - -");
});

test("board-state identity tokenizes FEN fields the same way chessops does", () => {
    const single = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 17";
    const key = getBoardState(single);
    expect(getBoardState("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR  b KQkq - 0 17")).toBe(key);
    expect(getBoardState("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR\tb KQkq - 0 17")).toBe(key);
    expect(getBoardState("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR_b_KQkq_-_0_17")).toBe(key);
});

test("board-state identity skips construction only when castling and EP are both absent", () => {
    const parse = vi.spyOn(chessops, "positionFromFen");
    try {
        for (const [fen, expectedKey] of [
            [
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1",
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - -",
            ],
            ["4k3/8/8/8/8/8/8/4K3 b - - 0 1", "4k3/8/8/8/8/8/8/4K3 b - -"],
            ["8/8/8/8/8/8/8/8 w - - 17 42", "8/8/8/8/8/8/8/8 w - -"],
            ["synthetic w - - 0 1", "synthetic w - -"],
            ["synthetic w -", "synthetic w -"],
            ["not a", "not a"],
            ["", ""],
        ]) {
            expect(getBoardState(fen)).toBe(expectedKey);
        }
        expect(parse).not.toHaveBeenCalled();

        // Ordinary KQ claims also need interpretation, even without EP (d-20261026-08).
        for (const [fen, expected] of [
            [
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
            ],
            [
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 17 42",
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
            ],
            [
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 17 42",
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
            ],
            ["4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2", "4k3/8/8/3pP3/8/8/8/4K3 w - d6"],
            ["4k3/8/8/3pP3/8/8/8/4K2R w H d6 0 2", "4k3/8/8/3pP3/8/8/8/4K2R w K d6"],
            [
                "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b HAha e3 0 1",
                "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
            ],
            ["synthetic w KQ", "synthetic w KQ"],
            ["synthetic w KQ - 0 1", "synthetic w KQ -"],
            ["not a FEN", "not a FEN"],
        ]) {
            parse.mockClear();
            expect(getBoardState(fen)).toBe(expected);
            expect(parse).toHaveBeenCalledExactlyOnceWith(fen);
        }
    } finally {
        parse.mockRestore();
    }
});

test.each([
    {
        name: "absent capturer",
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
        captures: [],
        rejected: [],
    },
    {
        name: "legal capture",
        fen: "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",
        captures: ["e5d6"],
        rejected: [],
    },
    {
        name: "file pin",
        fen: "k3r3/8/8/3pP3/8/8/8/4K3 w - d6 0 2",
        captures: [],
        rejected: ["e5d6"],
    },
    {
        name: "horizontal discovered check",
        fen: "7k/8/8/r4pPK/8/8/8/8 w - f6 0 2",
        captures: [],
        rejected: ["g5f6"],
    },
    {
        name: "one pinned and one legal capturer",
        fen: "k3r3/8/8/2PpP3/8/8/8/4K3 w - d6 0 2",
        captures: ["c5d6"],
        rejected: ["e5d6"],
    },
])("board-state EP identity follows library legality for $name", ({ fen, captures, rejected }) => {
    const [position, error] = chessops.positionFromFen(fen);
    expect(error).toBeNull();
    for (const uci of captures) expect(position!.isLegal(parseUci(uci)!)).toBe(true);
    for (const uci of rejected) expect(position!.isLegal(parseUci(uci)!)).toBe(false);
    const withoutEp = fen.replace(/ [a-h][36] /, " - ");
    const expectedKey = (captures.length ? fen : withoutEp)
        .split(/[\s_]+/)
        .slice(0, 4)
        .join(" ");
    expect(getBoardState(fen) === getBoardState(withoutEp)).toBe(captures.length === 0);
    expect(getBoardState(fen)).toBe(expectedKey);
});

test("rights correction preserves board and turn while canonicalizing castling aliases", () => {
    const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b HAha e3 17 42";
    expect(chessops.positionFromFen(fen)[1]).toBeNull();
    expect(getBoardState(fen)).toBe("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -");
    expect(getBoardState(fen)).not.toBe(getBoardState(fen.replace(" b ", " w ")));
    expect(getBoardState(fen)).toBe(getBoardState(fen.replace(" HAha ", " KQkq ")));
    expect(getBoardState(fen)).not.toBe(getBoardState(fen.replace(" HAha ", " - ")));
    const alternateBoard = "4k3/8/8/8/8/8/8/4K11R w H - 17 42";
    expect(chessops.positionFromFen(alternateBoard)[1]).toBeNull();
    expect(getBoardState(alternateBoard)).toBe("4k3/8/8/8/8/8/8/4K11R w K -");
});

test.each([
    {
        name: "Chess960 both colours",
        board: "rkr5/8/8/8/8/8/8/RKR5",
        turn: "w",
        alias: "CAca",
        canonical: "KQkq",
    },
    {
        name: "inner queenside rook",
        board: "4k3/8/8/8/8/8/8/RR2K2R",
        turn: "w",
        alias: "HB",
        canonical: "KB",
    },
    {
        name: "inner kingside rook",
        board: "4k3/8/8/8/8/8/8/3K1R1R",
        turn: "w",
        alias: "F",
        canonical: "F",
    },
    {
        name: "absent rooks with ordinary claims",
        board: "4k3/8/8/8/8/8/8/4K3",
        turn: "w",
        alias: "KQkq",
        canonical: "-",
    },
    {
        name: "absent rooks with file claims",
        board: "4k3/8/8/8/8/8/8/4K3",
        turn: "w",
        alias: "HAha",
        canonical: "-",
    },
    {
        name: "off-rank king",
        board: "4k3/8/8/8/8/8/4K3/R6R",
        turn: "w",
        alias: "KQ",
        canonical: "-",
    },
])(
    "castling identity uses actual library rights for $name",
    ({ board, turn, alias, canonical }) => {
        const fen = `${board} ${turn} ${alias} - 17 42`;
        expect(chessops.positionFromFen(fen)[1]).toBeNull();
        expect(getBoardState(fen)).toBe(`${board} ${turn} ${canonical} -`);
        expect(getBoardState(fen)).toBe(getBoardState(`${board} ${turn} ${canonical} - 0 1`));
    },
);

test.each([
    ["4k3/8/8/8/8/8/8/RR2K2R w HB - 0 1", "KQ"],
    ["4k3/8/8/8/8/8/8/3K1R1R w F - 0 1", "K"],
    ["rr2k2r/8/8/8/8/8/8/4K3 b hb - 0 1", "kq"],
])("castling identity distinguishes actual rook squares in %s", (fen, otherRights) => {
    const other = fen.replace(/ [A-Za-z]+ - /, ` ${otherRights} - `);
    expect(chessops.positionFromFen(fen)[1]).toBeNull();
    expect(chessops.positionFromFen(other)[1]).toBeNull();
    expect(getBoardState(fen)).not.toBe(getBoardState(other));
});

test.each([
    {
        name: "blocked paths",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 0 1",
        castle: "e1h1",
        rights: "KQkq",
    },
    { name: "current check", fen: "k3r3/8/8/8/8/8/8/4K2R w H - 0 1", castle: "e1h1", rights: "K" },
    {
        name: "attacked transit",
        fen: "k4r2/8/8/8/8/8/8/4K2R w H - 0 1",
        castle: "e1h1",
        rights: "K",
    },
])("castling possession survives unavailable moves from $name", ({ fen, castle, rights }) => {
    const [position, error] = chessops.positionFromFen(fen);
    expect(error).toBeNull();
    expect(position!.isLegal(parseUci(castle)!)).toBe(false);
    expect(getBoardState(fen)).toBe(fen.replace(/ [A-Za-z]+ - 0 1$/, ` ${rights} -`));
    expect(getBoardState(fen)).not.toBe(getBoardState(fen.replace(/ [A-Za-z]+ - /, " - - ")));
});

test.each([
    "8/8/8/8/8/8/8/8 w - e3 17 42",
    "8/8/8/8/8/8/8/8 w H - 17 42",
    "4k3/8/8/8/8/8/8/8 w K - 0 1",
    "4k3/8/8/8/8/8/8/8 w - e3 0 1",
    "4k3/8/8/8/8/8/8/4K3 w - invalid 0 1",
    "synthetic w KQ e3 0 1",
    "not a FEN",
    "",
])("board-state identity tolerates rejected positions without rewriting %s", (fen) => {
    expect(chessops.positionFromFen(fen)[0]).toBeNull();
    expect(getBoardState(fen)).toBe(
        fen
            .split(/[\s_]+/)
            .slice(0, 4)
            .join(" "),
    );
});

/** A tree whose mainline plays `sans` from `fen`; each returned fen is the one after that move. */
function playedLine(sans: string[], fen?: string) {
    const tree = defaultTree(fen);
    const pos = fen ? Chess.fromSetup(parseFen(fen).unwrap()).unwrap() : Chess.default();
    const fens: string[] = [];
    let node = tree.root;
    for (const san of sans) {
        const move = parseSan(pos, san)!;
        pos.play(move);
        const next = createNode({
            fen: makeFen(pos.toSetup()),
            move,
            san,
            halfMoves: node.halfMoves + 1,
        });
        node.children.push(next);
        node = next;
        fens.push(next.fen);
    }
    return { tree, fens };
}

describe("findMainlinePath", () => {
    test("finds the reached position and ignores the move clocks", () => {
        const { tree, fens } = playedLine(["e4", "e5", "f4", "exf4", "Nf3"]);
        expect(findMainlinePath(tree.root, [fens[3]])).toEqual([0, 0, 0, 0]);
        const otherClocks = fens[3].replace(/ \d+ \d+$/, " 7 40");
        expect(findMainlinePath(tree.root, [otherClocks])).toEqual([0, 0, 0, 0]);
        expect(findMainlinePath(tree.root, [tree.root.fen])).toEqual([]);
    });

    test("a transposition lands on the game's own move order", () => {
        const { tree } = playedLine(["Nf3", "d5", "d4", "Nf6"]);
        const { fens } = playedLine(["d4", "d5", "Nf3", "Nf6"]);
        expect(findMainlinePath(tree.root, [fens[3]])).toEqual([0, 0, 0, 0]);
    });

    test("a repeated position returns its first occurrence", () => {
        const { tree, fens } = playedLine(["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6"]);
        expect(getBoardState(fens[5])).toBe(getBoardState(fens[1]));
        expect(findMainlinePath(tree.root, [fens[5]])).toEqual([0, 0]);
    });

    test("side to move and castling rights are part of the position", () => {
        const { tree } = playedLine(["Nf3", "Nf6", "Ng1", "Ng8"]);
        const start = tree.root.fen;
        expect(findMainlinePath(tree.root, [start.replace(" w ", " b ")])).toBeNull();
        expect(findMainlinePath(tree.root, [start.replace(" KQkq ", " Qkq ")])).toBeNull();
        // The same squares after the knights' round trip are the start position again.
        expect(findMainlinePath(tree.root, [start])).toEqual([]);
    });

    test("a game from a Black-to-move setup is matched from its own root", () => {
        const fen = "4k3/8/8/8/8/8/4P3/4K3 b - - 3 30";
        const { tree, fens } = playedLine(["Kd7", "e4", "Kc6"], fen);
        expect(findMainlinePath(tree.root, [fens[1]])).toEqual([0, 0]);
    });

    test("the first listed position the mainline reaches wins", () => {
        const { tree, fens } = playedLine(["e4", "e5", "Nf3"]);
        const deviation = playedLine(["e4", "e5", "Bc4"]).fens[2];
        expect(findMainlinePath(tree.root, [deviation, fens[1], fens[0]])).toEqual([0, 0]);
        expect(findMainlinePath(tree.root, [fens[0], fens[1]])).toEqual([0]);
        expect(findMainlinePath(tree.root, [deviation])).toBeNull();
        expect(findMainlinePath(tree.root, [])).toBeNull();
    });

    test("a position reached only in a variation, or never, is not found", () => {
        const { tree } = playedLine(["e4", "e5"]);
        const { fens } = playedLine(["d4"]);
        const variation = createNode({
            fen: fens[0],
            move: parseUci("d2d4")!,
            san: "d4",
            halfMoves: 1,
        });
        tree.root.children.push(variation);
        expect(findMainlinePath(tree.root, [fens[0]])).toBeNull();
        expect(findMainlinePath(tree.root, [playedLine(["c4"]).fens[0]])).toBeNull();
    });
});

test("acceptsStartingComment holds on a variation's first move and on a move still carrying one", () => {
    const root = defaultTree().root;
    const e4 = child("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", 1);
    const d4 = child("rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1", 1);
    root.children.push(e4, d4);

    expect(acceptsStartingComment(root, [1])).toBe(true);
    expect(acceptsStartingComment(root, [0])).toBe(false);
    e4.startingComment = "kept after a promotion";
    expect(acceptsStartingComment(root, [0])).toBe(true);

    // Neither the start position nor a path that leaves the tree has a move to comment on, even
    // when the node the walk would stop at carries a starting comment.
    root.startingComment = "never written";
    expect(acceptsStartingComment(root, [])).toBe(false);
    expect(acceptsStartingComment(root, [2])).toBe(false);
    expect(acceptsStartingComment(root, [0, 3])).toBe(false);
});

/**
 * 1.e4 (1.d4) e5 (1...c5 2.Nf3 d6 (2...Nc6)) (1...e6) 2.Nf3 (2.Bc4)
 * Open variations in notation order: d4, Nc6, e6, Bc4.
 */
function openVariationTree() {
    const root = defaultTree().root;
    const nc6 = fixtureNode("Nc6", { halfMoves: 4 });
    const c5 = fixtureNode("c5", {
        halfMoves: 2,
        children: [
            fixtureNode("Nf3", {
                halfMoves: 3,
                children: [fixtureNode("d6", { halfMoves: 4 }), nc6],
            }),
        ],
    });
    const e5 = fixtureNode("e5", {
        halfMoves: 2,
        children: [fixtureNode("Nf3", { halfMoves: 3 }), fixtureNode("Bc4", { halfMoves: 3 })],
    });
    const e4 = fixtureNode("e4", {
        children: [e5, c5, fixtureNode("e6", { halfMoves: 2 })],
    });
    root.children = [e4, fixtureNode("d4")];
    return { root, e4, e5, c5, nc6 };
}

const OPEN_D4 = [1];
const OPEN_NC6 = [0, 1, 0, 1];
const OPEN_E6 = [0, 2];
const OPEN_BC4 = [0, 0, 1];

test("a one-move side line is an alternative with nothing below it, whatever it is annotated with", () => {
    const { root, e4, e5, c5, nc6 } = openVariationTree();
    nc6.comment = "still to analyse";
    nc6.nags = [2];
    nc6.score = { value: { type: "cp", value: 300 }, wdl: null };

    expect(isOneMoveSideLine(root, 1)).toBe(true);
    expect(isOneMoveSideLine(c5.children[0], 1)).toBe(true);
    // A side line that already has a second move.
    expect(isOneMoveSideLine(e4, 1)).toBe(false);
    // A continuation is never one, even as the last move of its line.
    expect(isOneMoveSideLine(e5, 0)).toBe(false);
    expect(isOneMoveSideLine(c5.children[0], 0)).toBe(false);
    expect(isOneMoveSideLine(e4, 3)).toBe(false);

    const oneMoveGame = defaultTree().root;
    oneMoveGame.children = [fixtureNode("e4")];
    expect(isOneMoveSideLine(oneMoveGame, 0)).toBe(false);
});

test.each([
    { from: "the root", position: [], expected: OPEN_D4 },
    { from: "the continuation printed before its alternative", position: [0], expected: OPEN_D4 },
    { from: "the first open variation", position: OPEN_D4, expected: OPEN_NC6 },
    { from: "a continuation with alternatives", position: [0, 0], expected: OPEN_NC6 },
    { from: "inside an alternative", position: [0, 1, 0, 0], expected: OPEN_NC6 },
    { from: "a nested open variation", position: OPEN_NC6, expected: OPEN_E6 },
    { from: "the last alternative of a move", position: OPEN_E6, expected: OPEN_BC4 },
    { from: "below the continuation", position: [0, 0, 0], expected: OPEN_BC4 },
    { from: "the last open variation, wrapping", position: OPEN_BC4, expected: OPEN_D4 },
])("the next open variation from $from follows notation order", ({ position, expected }) => {
    expect(nextOpenVariation(openVariationTree().root, position)).toEqual(expected);
});

test("the only open variation is its own next one, and a tree without any has none", () => {
    const root = defaultTree().root;
    root.children = [fixtureNode("e4", { children: [fixtureNode("e5", { halfMoves: 2 })] })];
    expect(nextOpenVariation(root, [])).toBeNull();
    expect(nextOpenVariation(root, [0, 0])).toBeNull();

    root.children.push(fixtureNode("d4"));
    expect(nextOpenVariation(root, [1])).toEqual([1]);
    expect(nextOpenVariation(root, [0, 0])).toEqual([1]);
});

describe("several own replies", () => {
    // 1. e4 e5 2. Nf3 (alternative 2. Bc4) and 1. d4: the position after 1. e4 e5 holds two White
    // replies; Nf3 is the card's answer.
    function tree() {
        const root = openingLine(["e4", "e5", "Nf3"]);
        root.children[0].children[0].children.push(
            ...openingLine(["e4", "e5", "Bc4"]).children[0].children[0].children,
        );
        root.children.push(...openingLine(["d4"]).children);
        return root;
    }

    const cards = (root: TreeNode, color: "white" | "black", start: number[] = []) =>
        [...practiceCardNodes(root, color, start)].map(({ position, answer }) => ({
            position,
            answer,
        }));

    test("a position with several own replies is one card whose answer is the first reply", () => {
        const root = tree();
        expect(cards(root, "white")).toEqual([{ position: [0, 0], answer: "Nf3" }]);
        // For Black the card is the position after 1. e4.
        expect(cards(root, "black")).toEqual([{ position: [0], answer: "e5" }]);
        // Outside the Start the position is no card either.
        expect(cards(root, "white", [1])).toEqual([]);
    });

    test("below an own move marked as a mistake stands no card; the first unmarked place owns it", () => {
        // 1. e4 e5 2. Nf3 Nc6 3. Bc4, and 1. Nf3 e5 2. e4 Nc6 3. Bc4 into the same position.
        const root = openingLine(["e4", "e5", "Nf3", "Nc6", "Bc4"]);
        root.children.push(...openingLine(["Nf3", "e5", "e4", "Nc6", "Bc4"]).children);
        expect(cards(root, "white").map(({ position }) => position)).toEqual([
            [0, 0],
            [0, 0, 0, 0],
            [1, 0],
        ]);
        root.children[0].children[0].children[0].nags = [2];
        expect(cards(root, "white").map(({ position }) => position)).toEqual([
            [1, 0],
            [1, 0, 0, 0],
        ]);
        // The mark is on a move of White: Black's repertoire keeps its cards below it.
        expect(cards(root, "black").map(({ position }) => position)).toContainEqual([0, 0, 0]);
    });

    test("a reply marked ?, ?? or ?! is never the answer; !? is", () => {
        for (const nag of [2, 4, 6]) {
            const root = tree();
            root.children[0].children[0].children[0].nags = [nag];
            expect(cards(root, "white")).toEqual([{ position: [0, 0], answer: "Bc4" }]);
            // A node whose replies are all mistakes asks for nothing.
            root.children[0].children[0].children[1].nags = [nag];
            expect(cards(root, "white")).toEqual([]);
        }
        const interesting = tree();
        interesting.children[0].children[0].children[0].nags = [5];
        expect(cards(interesting, "white")).toEqual([{ position: [0, 0], answer: "Nf3" }]);
    });

    test("only the first occurrence of a position is a card", () => {
        // 1. e4 e5 2. Nf3 Nc6 3. Bc4 and 1. Nf3 Nc6 2. e4 e5 3. Bb5 reach one position.
        const root = openingLine(["e4", "e5", "Nf3", "Nc6", "Bc4"]);
        root.children.push(...openingLine(["Nf3", "Nc6", "e4", "e5", "Bb5"]).children);
        // The later 2. e4 e5 (path [1, 0, 0, 0]) repeats [0, 0, 0, 0] and asks nothing.
        expect(cards(root, "white").map(({ position }) => position)).toEqual([
            [0, 0],
            [0, 0, 0, 0],
            [1, 0],
        ]);
    });

    test("a reply without a move is never the answer", () => {
        const root = tree();
        const position = root.children[0].children[0];
        position.children[0] = { ...position.children[0], san: null };
        expect(cards(root, "white")).toEqual([{ position: [0, 0], answer: "Bc4" }]);
    });

    test("nextInNotationOrder visits each move once and stops at the first match", () => {
        // 1. e4 (1. d4 d5) e5: notation order e4, d4, d5, e5.
        const root = openingLine(["e4", "e5"]);
        root.children.push(...openingLine(["d4", "d5"]).children);
        const matching = (...paths: number[][]) => {
            const keys = new Set(paths.map((path) => path.join(",")));
            return (_parent: TreeNode, _index: number, path: number[]) => keys.has(path.join(","));
        };
        // From a matching continuation move, the next match below it is found, not the move again.
        expect(nextInNotationOrder(root, [0], matching([0], [0, 0]))).toEqual([0, 0]);
        // The first match after the cursor wins over a later one below it.
        expect(nextInNotationOrder(root, [0], matching([1], [1, 0]))).toEqual([1]);
    });

    test("nextInNotationOrder still finds open variations in notation order", () => {
        const root = tree();
        // 1. d4 is printed right after 1. e4, before 1... e5 and 2. Bc4.
        expect(nextOpenVariation(root, [])).toEqual([1]);
        expect(nextOpenVariation(root, [1])).toEqual([0, 0, 1]);
        expect(
            nextInNotationOrder(root, [], (parent, index) => isOneMoveSideLine(parent, index)),
        ).toEqual([1]);
    });
});

test("a name field takes the longest name even when every character needs two UTF-16 units", () => {
    expect("\u{1D538}".repeat(MAX_POSITION_NAME_LENGTH)).toHaveLength(
        POSITION_NAME_INPUT_MAX_UNITS,
    );
});

describe("longestBoardStatePath", () => {
    // Four positions a line passes through, told apart by the white king's file.
    const fens = ["K7", "1K6", "2K5", "3K4"].map((rank) => `7k/8/8/8/8/8/8/${rank} w - - 0 1`);
    const states = fens.map(getBoardState);
    /** A move reaching position `index`, with `children` below it. */
    const reaching = (index: number, ...children: TreeNode[]): TreeNode => {
        const node = child(fens[index], index + 1);
        node.children.push(...children);
        return node;
    };
    const rootWith = (...children: TreeNode[]): TreeNode => {
        const { root } = defaultTree();
        root.children.push(...children);
        return root;
    };

    test("a move recorded twice is followed into the copy that goes further", () => {
        const deep = () => reaching(0, reaching(3), reaching(1, reaching(2)));
        const shallow = () => reaching(0, reaching(1));
        expect(longestBoardStatePath(rootWith(shallow(), deep()), states)).toEqual([1, 1, 0]);
        expect(longestBoardStatePath(rootWith(deep(), shallow()), states)).toEqual([0, 1, 0]);
    });

    test("of two equally long paths the first one is taken", () => {
        const root = rootWith(reaching(0, reaching(1)), reaching(0, reaching(1)));
        expect(longestBoardStatePath(root, states)).toEqual([0, 0]);
    });

    test("the path ends with the last state and is empty when the first is not reached", () => {
        const root = rootWith(reaching(0, reaching(1, reaching(2))));
        expect(longestBoardStatePath(root, states.slice(0, 2))).toEqual([0, 0]);
        expect(longestBoardStatePath(root, states.slice(1))).toEqual([]);
        expect(longestBoardStatePath(root, [])).toEqual([]);
    });
});

test("review marks follow the shared main line only, whichever version is longer, and only unsure moves get them", () => {
    const line = (moves: string[], unsure: number[] = []) => {
        const root = child("start", 0);
        let node = root;
        moves.forEach((san, index) => {
            const next = { ...child(`${san}-${index}`, index + 1), san };
            if (unsure.includes(index)) next.unsure = true;
            node.children.push(next);
            node = next;
        });
        return root;
    };
    const marks = (root: TreeNode) =>
        [...treeIteratorMainLine(root)].slice(1).map(({ node }) => node.unsure === true);

    const shown = line(["e4", "e5", "Nf3"], [0, 2]);
    expect(marks(withScoresheetReviewMarks(line(["e4", "e5", "Nf3"]), shown))).toEqual([
        true,
        false,
        true,
    ]);
    // The stored game is longer, then shorter, than the one the tab showed.
    expect(marks(withScoresheetReviewMarks(line(["e4", "e5", "Nf3", "Nc6"]), shown))).toEqual([
        true,
        false,
        true,
        false,
    ]);
    expect(marks(withScoresheetReviewMarks(line(["e4", "e5"]), shown))).toEqual([true, false]);
    // From a differing move on it is another game.
    expect(marks(withScoresheetReviewMarks(line(["e4", "c5", "Nf3"]), shown))).toEqual([
        true,
        false,
        false,
    ]);
});
