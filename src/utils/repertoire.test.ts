import { describe, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { parseUci } from "chessops";
import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { createEmptyCard } from "ts-fsrs";
import {
    boardStateMapBuilder,
    buildTranspositionMaps,
    createNode,
    defaultTree,
    getBoardState,
    getMemoizedBoardStateMap,
    normalizeTreeHalfMoves,
    type TreeNode,
} from "./treeReducer";
import { createTreeStore } from "@/state/store/tree";
import { openingLine } from "./tests/openingLine";

const mocks = vi.hoisted(() => ({
    searchPositionsStats: vi.fn(),
    searchPositionsCounts: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        searchPositionsStats: mocks.searchPositionsStats,
        searchPositionsCounts: mocks.searchPositionsCounts,
    },
}));

import {
    applyReachWeights,
    compareRecentGames,
    computeReachWeights,
    mergePositionStats,
    RECENT_GAMES_LIMIT,
    reachWeightsChange,
    collectStatisticsFens,
    coverageByPosition,
    repertoireStateMoves,
    coverageFromStatistics,
    coverageOverTree,
    fetchBatchCounts,
    fetchBatchStatistics,
    findBiggestGap,
    findNextGap,
    getTreeStats,
    roundReachWeight,
} from "./repertoire";

const database: DatabaseHandle = { id: { id: "db" }, kind: "database" };

/** The coverage of a tree from one statistics batch over the positions it needs. */
async function computeTreeCoverage(
    root: TreeNode,
    color: "white" | "black",
    db: DatabaseHandle,
    minGames: number,
    startPath: number[],
    stateMoves: Map<string, Map<string, string>>,
    signal?: AbortSignal,
) {
    const statistics = await fetchBatchCounts(collectStatisticsFens(root, startPath), db, signal);
    return coverageFromStatistics(root, color, statistics, minGames, startPath, stateMoves);
}

beforeEach(() => vi.clearAllMocks());

test("memoizes transposition content and does not rebuild it for an ordinary store set", () => {
    const root = defaultTree().root;
    const first = createNode({
        fen: "same w - - 0 1",
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 1,
    });
    const second = createNode({
        fen: "same w - - 0 1",
        move: parseUci("d2d4")!,
        san: "d4",
        halfMoves: 1,
    });
    root.children = [first, second];
    const store = createTreeStore(undefined, { ...defaultTree(), root });
    const builder = vi.spyOn(boardStateMapBuilder, "build");
    const setComment = store.getState().setComment;
    builder.mockClear();

    setComment("memoized");
    expect(builder).not.toHaveBeenCalled();

    const map = getMemoizedBoardStateMap(store.getState().root, []);
    expect(map).toEqual(buildTranspositionMaps(store.getState().root));
    expect(map["same w - -"].map(({ node }) => node)).toEqual([first, second]);
    expect(builder).toHaveBeenCalledTimes(1);
    expect(getMemoizedBoardStateMap(store.getState().root, [])).toBe(map);
});

test("iterative tree stats match the previous varied-tree counts", () => {
    const root = defaultTree().root;
    const first = createNode({
        fen: "first w - - 0 1",
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 1,
    });
    const firstChild = createNode({
        fen: "first-child b - - 0 1",
        move: parseUci("e7e5")!,
        san: "e5",
        halfMoves: 2,
    });
    const firstLeaf = createNode({
        fen: "first-leaf w - - 0 1",
        move: parseUci("g1f3")!,
        san: "Nf3",
        halfMoves: 3,
    });
    const second = createNode({
        fen: "second w - - 0 1",
        move: parseUci("d2d4")!,
        san: "d4",
        halfMoves: 1,
    });
    firstChild.children = [firstLeaf];
    first.children = [firstChild];
    root.children = [first, second];

    expect(getTreeStats(root)).toEqual({
        total: 4,
        leafs: 2,
        depth: 3,
        // 1.d4 beside 1.e4 e5 2.Nf3 is a side line one move long.
        openVariations: 1,
    });

    // A second move closes it. The store replaces changed nodes, and so does this tree.
    const reply = createNode({
        fen: "reply b - - 0 1",
        move: parseUci("d7d5")!,
        san: "d5",
        halfMoves: 2,
    });
    const answered = { ...root, children: [first, { ...second, children: [reply] }] };
    expect(getTreeStats(answered).openVariations).toBe(0);
});

test("a repetition line terminates coverage instead of recursing until the stack overflows", async () => {
    // 1. Nf3 Nf6 2. Ng1 Ng8 returns to the start position; with the clocks stripped both visits
    // share one board-state key, so stateMoves closes a cycle.
    const line = [
        {
            san: "Nf3",
            uci: "g1f3",
            fen: "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1",
        },
        {
            san: "Nf6",
            uci: "g8f6",
            fen: "rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 2 2",
        },
        {
            san: "Ng1",
            uci: "f3g1",
            fen: "rnbqkb1r/pppppppp/5n2/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 3 2",
        },
        {
            san: "Ng8",
            uci: "f6g8",
            fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 4 3",
        },
    ];
    const root = defaultTree().root;
    const stateMoves = new Map<string, Map<string, string>>();
    const nextSan = new Map<string, string>();
    let parent = root;
    for (const { san, uci, fen } of line) {
        const child = createNode({ fen, move: parseUci(uci)!, san, halfMoves: 0 });
        parent.children.push(child);
        stateMoves.set(getBoardState(parent.fen), new Map([[san, getBoardState(fen)]]));
        nextSan.set(getBoardState(parent.fen), san);
        parent = child;
    }
    normalizeTreeHalfMoves(root);
    expect(getBoardState(parent.fen)).toBe(getBoardState(root.fen));
    // After 1. Nf3 the opponent also plays 1... d5, which the repertoire does not answer, so the
    // start position's real coverage is 0.5 — distinguishable from the neutral placeholder.
    const afterNf3 = getBoardState(line[0].fen);
    mocks.searchPositionsCounts.mockImplementation(async (_db, fens: string[]) =>
        fens.map((fen) => ({
            fen,
            moves: [
                { move: nextSan.get(fen), white: 10, draw: 0, black: 0 },
                ...(fen === afterNf3 ? [{ move: "d5", white: 10, draw: 0, black: 0 }] : []),
            ],
        })),
    );

    const signal = new AbortController().signal;
    const { coverageMap, missingGamesMap, gamesMap } = await computeTreeCoverage(
        root,
        "white",
        database,
        1,
        [],
        stateMoves,
        signal,
    );

    expect(mocks.searchPositionsCounts).toHaveBeenCalledExactlyOnceWith(
        database,
        expect.arrayContaining([...nextSan.keys()]),
        expect.stringMatching(/^coverage-calc:/),
        { signal },
    );
    expect(mocks.searchPositionsStats).not.toHaveBeenCalled();
    expect(coverageMap.get("")).toBe(0.5);
    expect(coverageMap.get("0,0,0,0")).toBe(0.5);
    expect(coverageMap.get("0")).toBe(0.5);
    expect(missingGamesMap.get("0")).toBe(10);
    expect(coverageMap.get("0,0")).toBe(1);
    expect(coverageMap).toEqual(
        new Map([
            ["", 0.5],
            ["0", 0.5],
            ["0,0", 1],
            ["0,0,0", 1],
            ["0,0,0,0", 0.5],
        ]),
    );
    expect(gamesMap).toEqual(
        new Map([
            ["", 10],
            ["0", 20],
            ["0,0", 10],
            ["0,0,0", 10],
            ["0,0,0,0", 10],
        ]),
    );
    expect(missingGamesMap).toEqual(
        new Map([
            ["", 0],
            ["0", 10],
            ["0,0", 0],
            ["0,0,0", 0],
            ["0,0,0,0", 0],
        ]),
    );
});

test.each(["KQkq e3", "HAha -"])(
    "coverage shares a raw %s root's prepared moves and database result with its legal repetition",
    async (rightsAndEp) => {
        const fen = `rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b ${rightsAndEp} 0 1`;
        const builder = createTreeStore(undefined, defaultTree(fen));
        expect(
            builder.getState().makeMoves({ payload: ["g8f6", "g1f3", "f6g8", "f3g1"] }).success,
        ).toBe(true);
        const root = builder.getState().root;
        const stateMoves = repertoireStateMoves(root, "black", []);
        const canonical = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
        const afterNf6 = getBoardState(root.children[0].fen);
        mocks.searchPositionsCounts.mockImplementation(async (_db, fens: string[]) =>
            fens.map((key) => ({
                fen: key,
                moves: [
                    ...[...(stateMoves.get(key)?.keys() ?? [])].map((move) => ({
                        move,
                        white: 10,
                        draw: 0,
                        black: 0,
                    })),
                    ...(key === afterNf6 ? [{ move: "d4", white: 10, draw: 0, black: 0 }] : []),
                ],
            })),
        );

        const result = await computeTreeCoverage(root, "black", database, 1, [], stateMoves);
        expect(result.coverageMap.get("")).toBe(0.5);
        expect(result.coverageMap.get("0,0,0,0")).toBe(0.5);
        expect(result.gamesMap.get("")).toBe(10);
        expect(result.gamesMap.get("0,0,0,0")).toBe(10);
        expect(result.dbMovesMap.get(canonical)?.moves[0].move).toBe("Nf6");
        expect(
            mocks.searchPositionsCounts.mock.calls
                .flatMap(([, fens]) => fens)
                .filter((key) => key === canonical),
        ).toHaveLength(1);
        expect(root.fen).toBe(fen);
    },
);

test.each([false, true])(
    "fractional opponent weights are exactly full only with every significant continuation, missing=%s",
    async (missing) => {
        const builder = createTreeStore(
            undefined,
            defaultTree("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"),
        );
        const replies = ["e5", "c5", "e6", "c6", "d5", "d6", "Nf6", "Nc6", "g6", "b6"];
        for (const san of replies.slice(0, missing ? 9 : 10)) {
            builder.getState().goToStart();
            expect(builder.getState().makeMoves({ payload: [san, "Nf3"] }).success).toBe(true);
        }
        const root = builder.getState().root;
        const stateMoves = repertoireStateMoves(root, "white", []);
        mocks.searchPositionsCounts.mockImplementation(async (_db, fens: string[]) =>
            fens.map((fen) => ({
                fen,
                moves: (fen === getBoardState(root.fen)
                    ? replies
                    : root.children.some((node) => getBoardState(node.fen) === fen)
                      ? ["Nf3"]
                      : []
                ).map((move) => ({ move, white: 10, draw: 0, black: 0 })),
            })),
        );
        const result = await computeTreeCoverage(root, "white", database, 10, [], stateMoves);
        expect(result.coverageMap.get("") === 1).toBe(!missing);
        expect(result.coverageMap.get("")).toBeCloseTo(missing ? 0.9 : 1, 14);
        expect(result.missingGamesMap.get("")).toBe(missing ? 10 : 0);
    },
);

describe("findBiggestGap", () => {
    const TEST_MOVES = {
        e4: {
            san: "e4",
            uci: "e2e4",
            fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        },
        e5: {
            san: "e5",
            uci: "e7e5",
            fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
        },
        c5: {
            san: "c5",
            uci: "c7c5",
            fen: "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
        },
        Nf3: {
            san: "Nf3",
            uci: "g1f3",
            fen: "rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2",
        },
        d6: {
            san: "d6",
            uci: "d7d6",
            fen: "rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3",
        },
        d4: {
            san: "d4",
            uci: "d2d4",
            fen: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1",
        },
    } as const;

    type TestMoveKey = keyof typeof TEST_MOVES;

    function createTestNode(key: TestMoveKey): TreeNode {
        const { san, uci, fen } = TEST_MOVES[key];
        return createNode({
            fen,
            move: parseUci(uci)!,
            san,
            halfMoves: 0,
        });
    }

    function buildStandardLineTree(): { root: TreeNode; nodeE4: TreeNode; nodeE5: TreeNode } {
        const root = defaultTree().root;
        const nodeE4 = createTestNode("e4");
        const nodeE5 = createTestNode("e5");
        nodeE4.children.push(nodeE5);
        root.children.push(nodeE4);
        normalizeTreeHalfMoves(root);
        return { root, nodeE4, nodeE5 };
    }

    function toPathMap(entries: Record<string, number>): Map<string, number> {
        return new Map(Object.entries(entries));
    }

    function createPathMaps(maps: {
        coverage?: Record<string, number>;
        games?: Record<string, number>;
        missing?: Record<string, number>;
    }) {
        return {
            coverageMap: toPathMap(maps.coverage ?? {}),
            gamesMap: toPathMap(maps.games ?? {}),
            missingGamesMap: toPathMap(maps.missing ?? {}),
        };
    }

    test("larger opponent missing count beats smaller descendant", () => {
        const { root } = buildStandardLineTree();
        const { coverageMap, gamesMap, missingGamesMap } = createPathMaps({
            coverage: { "": 0.5, "0": 0.5, "0,0": 0 },
            games: { "": 100, "0": 100, "0,0": 20 },
            missing: { "": 0, "0": 80, "0,0": 20 },
        });

        const result = findBiggestGap(root, "white", coverageMap, gamesMap, missingGamesMap, 10);
        expect(result).toEqual([0]);
    });

    test("larger descendant wins conversely", () => {
        const { root } = buildStandardLineTree();
        const { coverageMap, gamesMap, missingGamesMap } = createPathMaps({
            coverage: { "": 0.5, "0": 0.5, "0,0": 0 },
            games: { "": 100, "0": 100, "0,0": 80 },
            missing: { "": 0, "0": 20, "0,0": 80 },
        });

        const result = findBiggestGap(root, "white", coverageMap, gamesMap, missingGamesMap, 10);
        expect(result).toEqual([0, 0]);
    });

    test("shorter path wins equal counts and traversal order breaks equal-length ties", () => {
        const root = defaultTree().root;
        const nodeE4 = createTestNode("e4");
        const nodeE5 = createTestNode("e5");
        const nodeC5 = createTestNode("c5");
        nodeE4.children.push(nodeE5, nodeC5);
        root.children.push(nodeE4);
        normalizeTreeHalfMoves(root);

        // 1. Shorter path wins between opponent parent [0] and child [0, 0] when counts are equal
        const coverageMap = toPathMap({
            "": 0.5,
            "0": 0.5,
            "0,0": 0,
            "0,1": 0,
        });
        const gamesMap = toPathMap({
            "": 100,
            "0": 100,
            "0,0": 50,
            "0,1": 50,
        });
        const missingEqualParent = toPathMap({
            "": 0,
            "0": 50,
            "0,0": 50,
            "0,1": 30,
        });
        expect(
            findBiggestGap(root, "white", coverageMap, gamesMap, missingEqualParent, 10),
        ).toEqual([0]);

        // 2. Traversal order breaks equal-length ties between siblings [0, 0] and [0, 1]
        const missingEqualSiblings = toPathMap({
            "": 0,
            "0": 10,
            "0,0": 50,
            "0,1": 50,
        });
        expect(
            findBiggestGap(root, "white", coverageMap, gamesMap, missingEqualSiblings, 10),
        ).toEqual([0, 0]);
    });

    test("scoped startPath remains strictly excluded", () => {
        const { root } = buildStandardLineTree();
        const { coverageMap, gamesMap, missingGamesMap } = createPathMaps({
            coverage: { "": 0.5, "0": 0.5, "0,0": 0 },
            games: { "": 200, "0": 200, "0,0": 30 },
            missing: { "": 0, "0": 200, "0,0": 30 },
        });

        // When startPath is [0], node [0] is the start node and must be strictly excluded
        const result = findBiggestGap(
            root,
            "white",
            coverageMap,
            gamesMap,
            missingGamesMap,
            10,
            [0],
        );
        expect(result).toEqual([0, 0]);

        // If the descendant has full coverage, result is null (start node still excluded)
        const coveredDescendantMap = toPathMap({
            "": 0.5,
            "0": 0.5,
            "0,0": 1,
        });
        expect(
            findBiggestGap(root, "white", coveredDescendantMap, gamesMap, missingGamesMap, 10, [0]),
        ).toBeNull();
    });

    test("supports black orientation where white moves are opponent turns", () => {
        // Standard start FEN (halfMoves: 0, White turn). User is black.
        const root = defaultTree().root;
        // [0]: 1. e4 (halfMoves: 1, Black turn = user turn)
        const nodeE4 = createTestNode("e4");
        // [0, 0]: 1... c5 (halfMoves: 2, White turn = opponent turn)
        const nodeC5 = createTestNode("c5");
        // [0, 0, 0]: 2. Nf3 (halfMoves: 3, Black turn = user leaf)
        const nodeNf3 = createTestNode("Nf3");

        nodeC5.children.push(nodeNf3);
        nodeE4.children.push(nodeC5);
        root.children.push(nodeE4);
        normalizeTreeHalfMoves(root);

        const coverageMap = toPathMap({
            "": 0.5,
            "0": 0.5,
            "0,0": 0.5,
            "0,0,0": 0,
        });
        const gamesMap = toPathMap({
            "": 100,
            "0": 100,
            "0,0": 100,
            "0,0,0": 40,
        });

        // Case 1: Larger opponent missing count beats descendant
        const missingOpponentWins = toPathMap({
            "": 0,
            "0": 0,
            "0,0": 90,
            "0,0,0": 40,
        });
        expect(
            findBiggestGap(root, "black", coverageMap, gamesMap, missingOpponentWins, 10),
        ).toEqual([0, 0]);

        // Case 2: Larger descendant missing count wins conversely
        const missingDescendantWins = toPathMap({
            "": 0,
            "0": 0,
            "0,0": 20,
            "0,0,0": 80,
        });
        expect(
            findBiggestGap(root, "black", coverageMap, gamesMap, missingDescendantWins, 10),
        ).toEqual([0, 0, 0]);
    });

    test("anchors halfMoves correctly on black-to-move custom start FEN with black orientation", () => {
        // Custom start: 1. e4 played, Black to move (root halfMoves = 1)
        const btmFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const root = defaultTree(btmFen).root;
        expect(root.halfMoves).toBe(1);

        // Orientation is black (user turn at root: Black)
        // [0]: 1... c5 (halfMoves: 2, White turn = opponent turn)
        // [0, 0]: 2. Nf3 (halfMoves: 3, Black turn = user leaf)
        const nodeC5 = createTestNode("c5");
        const nodeNf3 = createTestNode("Nf3");
        nodeC5.children.push(nodeNf3);
        root.children.push(nodeC5);
        normalizeTreeHalfMoves(root);

        const { coverageMap, gamesMap, missingGamesMap } = createPathMaps({
            coverage: { "": 0.5, "0": 0.5, "0,0": 0 },
            games: { "": 100, "0": 100, "0,0": 25 },
            missing: { "": 0, "0": 70, "0,0": 25 },
        });

        expect(findBiggestGap(root, "black", coverageMap, gamesMap, missingGamesMap, 10)).toEqual([
            0,
        ]);
    });

    test("anchors halfMoves correctly on black-to-move custom start FEN with white orientation", () => {
        // Custom start: 1. e4 played, Black to move (root halfMoves = 1)
        // Fresh tree for white orientation
        const btmFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const root = defaultTree(btmFen).root;
        expect(root.halfMoves).toBe(1);

        // Orientation is white (opponent turn at root: Black)
        // [0]: 1... c5 (halfMoves: 2, White turn = user turn)
        // [0, 0]: 2. Nf3 (halfMoves: 3, Black turn = opponent turn)
        // [0, 0, 0]: 2... d6 (halfMoves: 4, White turn = user leaf)
        const nodeC5 = createTestNode("c5");
        const nodeNf3 = createTestNode("Nf3");
        const nodeD6 = createTestNode("d6");
        nodeNf3.children.push(nodeD6);
        nodeC5.children.push(nodeNf3);
        root.children.push(nodeC5);
        normalizeTreeHalfMoves(root);

        const { coverageMap, gamesMap, missingGamesMap } = createPathMaps({
            coverage: { "": 0.5, "0": 0.5, "0,0": 0.5, "0,0,0": 0 },
            games: { "": 100, "0": 100, "0,0": 100, "0,0,0": 30 },
            missing: { "": 0, "0": 0, "0,0": 85, "0,0,0": 30 },
        });

        expect(findBiggestGap(root, "white", coverageMap, gamesMap, missingGamesMap, 10)).toEqual([
            0, 0,
        ]);
    });

    test("prunes subtrees when games < minGames even with high missing count underneath and selects eligible sibling", () => {
        const root = defaultTree().root;
        const nodeE4 = createTestNode("e4");
        const nodeE5 = createTestNode("e5");
        const nodeD4 = createTestNode("d4");

        nodeE4.children.push(nodeE5);
        root.children.push(nodeE4, nodeD4);
        normalizeTreeHalfMoves(root);

        const { coverageMap, gamesMap, missingGamesMap } = createPathMaps({
            coverage: { "": 0.5, "0": 0.5, "0,0": 0, "1": 0.5 },
            games: { "": 100, "0": 5, "0,0": 100, "1": 50 },
            missing: { "": 0, "0": 200, "0,0": 500, "1": 30 },
        });

        // node [0] has 5 games < minGames 10; neither it nor child [0,0] (missing 500)
        // should be visited or selected. Sibling [1] is eligible and must be chosen.
        const result = findBiggestGap(root, "white", coverageMap, gamesMap, missingGamesMap, 10);
        expect(result).toEqual([1]);
    });

    test("treats games === minGames as eligible at the boundary", () => {
        const root = defaultTree().root;
        const nodeE4 = createTestNode("e4");
        const nodeD4 = createTestNode("d4");
        root.children.push(nodeE4, nodeD4);
        normalizeTreeHalfMoves(root);

        const { coverageMap, gamesMap, missingGamesMap } = createPathMaps({
            coverage: { "": 0.5, "0": 0.5, "1": 0.5 },
            games: { "": 100, "0": 10, "1": 50 },
            missing: { "": 0, "0": 60, "1": 20 },
        });

        // node [0] has exactly games === minGames (10), so it must not be pruned.
        // With higher missing count (60 > 20), [0] must win over [1].
        const result = findBiggestGap(root, "white", coverageMap, gamesMap, missingGamesMap, 10);
        expect(result).toEqual([0]);
    });

    test("prunes fully covered intermediate subtrees even when descendants have missing games, selecting eligible sibling", () => {
        const root = defaultTree().root;
        const nodeE4 = createTestNode("e4");
        const nodeE5 = createTestNode("e5");
        const nodeD4 = createTestNode("d4");

        nodeE4.children.push(nodeE5);
        root.children.push(nodeE4, nodeD4);
        normalizeTreeHalfMoves(root);

        const { coverageMap, gamesMap, missingGamesMap } = createPathMaps({
            coverage: { "": 0.5, "0": 1.0, "0,0": 0, "1": 0.5 },
            games: { "": 100, "0": 100, "0,0": 50, "1": 50 },
            missing: { "": 0, "0": 0, "0,0": 500, "1": 25 },
        });

        // node [0] is fully covered (coverage === 1.0); intermediate pruning must prevent
        // traversal into [0,0] despite missing count 500. Sibling [1] must be selected.
        const result = findBiggestGap(root, "white", coverageMap, gamesMap, missingGamesMap, 10);
        expect(result).toEqual([1]);
    });

    test("structurally excludes prepared non-leaf user nodes even when map supplies a large missing count", () => {
        // Production normally assigns missing count zero to prepared/non-leaf user nodes;
        // this test verifies selector-contract coverage that non-leaf user nodes are structurally
        // ineligible as gaps even if a supplied map carries an artificial missing count (not a claimed production defect).
        const root = defaultTree().root;
        const nodeE4 = createTestNode("e4");
        const nodeC5 = createTestNode("c5");
        const nodeNf3 = createTestNode("Nf3");

        nodeC5.children.push(nodeNf3);
        nodeE4.children.push(nodeC5);
        root.children.push(nodeE4);
        normalizeTreeHalfMoves(root);

        // In white orientation:
        // [0] (1. e4, halfMoves 1): opponent turn -> gap eligible
        // [0, 0] (1... c5, halfMoves 2): user turn with children -> prepared non-leaf user node, structurally NOT a gap
        // [0, 0, 0] (2. Nf3, halfMoves 3): opponent turn -> gap eligible
        const { coverageMap, gamesMap, missingGamesMap } = createPathMaps({
            coverage: { "": 0.5, "0": 0.5, "0,0": 0.5, "0,0,0": 0 },
            games: { "": 100, "0": 100, "0,0": 100, "0,0,0": 50 },
            missing: { "": 0, "0": 5, "0,0": 999, "0,0,0": 15 },
        });

        const result = findBiggestGap(root, "white", coverageMap, gamesMap, missingGamesMap, 10);
        expect(result).toEqual([0, 0, 0]);
    });
});

function addLine(from: TreeNode, moves: string[]): TreeNode {
    const position = Chess.fromSetup(parseFen(from.fen).unwrap()).unwrap();
    let node = from;
    for (const san of moves) {
        const move = parseSan(position, san)!;
        expect(move).toBeDefined();
        position.play(move);
        const existing = node.children.find((child) => child.san === san);
        if (existing) {
            node = existing;
            continue;
        }
        const child = createNode({
            fen: makeFen(position.toSetup()),
            move,
            san,
            halfMoves: node.halfMoves + 1,
        });
        node.children.push(child);
        node = child;
    }
    return node;
}

function recorded(moves: { move: string; games: number }[]) {
    return {
        moves: moves.map((move) => ({
            move: move.move,
            white: move.games,
            draw: 0,
            black: 0,
        })),
        total: moves.reduce((sum, move) => sum + move.games, 0),
    };
}

function statsFor(
    root: TreeNode,
    entries: [string[], { move: string; games: number }[]][],
): Map<string, ReturnType<typeof recorded>> {
    const map = new Map<string, ReturnType<typeof recorded>>();
    for (const [path, moves] of entries) {
        let node = root;
        for (const san of path) {
            const child = node.children.find((candidate) => candidate.san === san);
            expect(child).toBeDefined();
            node = child!;
        }
        map.set(getBoardState(node.fen), recorded(moves));
    }
    return map;
}

function nodeAt(root: TreeNode, sans: string[]): TreeNode {
    let node = root;
    for (const san of sans) {
        const child = node.children.find((candidate) => candidate.san === san);
        expect(child).toBeDefined();
        node = child!;
    }
    return node;
}

describe("coverage laid over a later tree", () => {
    const line = () => openingLine(["e4", "e5", "Nf3"]);
    const stats = () =>
        statsFor(line(), [
            [[], [{ move: "e4", games: 100 }]],
            [
                ["e4"],
                [
                    { move: "e5", games: 80 },
                    { move: "c5", games: 20 },
                ],
            ],
            [["e4", "e5"], [{ move: "Nf3", games: 80 }]],
        ]);

    test("per-position coverage over its own tree gives the figures of coverageFromStatistics", () => {
        const root = line();
        const statistics = stats();
        const byPosition = coverageByPosition(
            "white",
            statistics,
            10,
            repertoireStateMoves(root, "white", []),
        );
        expect(coverageOverTree(root, "white", [], byPosition, statistics)).toEqual(
            coverageFromStatistics(
                root,
                "white",
                statistics,
                10,
                [],
                repertoireStateMoves(root, "white", []),
            ),
        );
    });

    test("an older result over a tree with an added move keeps every older figure and has none for the new position", () => {
        const root = line();
        const statistics = stats();
        const byPosition = coverageByPosition(
            "white",
            statistics,
            10,
            repertoireStateMoves(root, "white", []),
        );
        const before = coverageOverTree(root, "white", [], byPosition, statistics);
        // 1...c5 is added to the tree; its position has no statistics and no coverage yet.
        const edited = line();
        addLine(nodeAt(edited, ["e4"]), ["c5"]);
        const after = coverageOverTree(edited, "white", [], byPosition, statistics);
        for (const [path, coverage] of before.coverageMap) {
            expect(after.coverageMap.get(path)).toBe(coverage);
            expect(after.gamesMap.get(path)).toBe(before.gamesMap.get(path));
        }
        expect(before.coverageMap.get("0")).toBe(0.8);
        expect(after.coverageMap.has("0,1")).toBe(false);
        expect(after.gamesMap.has("0,1")).toBe(false);
    });
});

describe("computeReachWeights", () => {
    test("White repertoire multiplies opponent frequencies and leaves own moves unchanged", () => {
        const root = openingLine(["e4", "e5", "Nf3"]);
        const stats = statsFor(root, [
            [[], [{ move: "e4", games: 100 }]],
            [
                ["e4"],
                [
                    { move: "e5", games: 80 },
                    { move: "c5", games: 20 },
                ],
            ],
        ]);
        const weights = computeReachWeights(root, "white", [], stats)!;
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "e5"]).fen))).toBe(0.8);
    });

    test("Black repertoire uses opponent frequencies from the first move", () => {
        const root = openingLine(["e4", "e5", "Nf3", "Nc6"]);
        const stats = statsFor(root, [
            [
                [],
                [
                    { move: "e4", games: 80 },
                    { move: "d4", games: 20 },
                ],
            ],
            [["e4", "e5"], [{ move: "Nf3", games: 100 }]],
        ]);
        const weights = computeReachWeights(root, "black", [], stats)!;
        expect(weights.get(getBoardState(nodeAt(root, ["e4"]).fen))).toBe(0.8);
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "e5", "Nf3"]).fen))).toBe(0.8);
    });

    test("a Black-to-move custom root has reach 1", () => {
        const root = openingLine(
            ["e5", "Nf3", "Nc6"],
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        );
        const stats = statsFor(root, [
            [
                ["e5"],
                [
                    { move: "Nf3", games: 40 },
                    { move: "Nc3", games: 60 },
                ],
            ],
        ]);
        const weights = computeReachWeights(root, "black", [], stats)!;
        expect(weights.get(getBoardState(root.fen))).toBeUndefined();
        expect(weights.get(getBoardState(nodeAt(root, ["e5", "Nf3"]).fen))).toBe(0.4);
    });

    test("a transposition reached by two opponent move orders sums", () => {
        const root = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
        addLine(root, ["e4", "Nc6", "Nf3", "e5", "Bb5"]);
        const stats = statsFor(root, [
            [
                ["e4"],
                [
                    { move: "e5", games: 60 },
                    { move: "Nc6", games: 40 },
                ],
            ],
            [["e4", "e5", "Nf3"], [{ move: "Nc6", games: 100 }]],
            [
                ["e4", "Nc6", "Nf3"],
                [
                    { move: "e5", games: 50 },
                    { move: "d5", games: 50 },
                ],
            ],
        ]);
        const weights = computeReachWeights(root, "white", [], stats)!;
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "e5", "Nf3", "Nc6"]).fen))).toBe(0.8);
    });

    test("an own-move alternative inherits the parent reach", () => {
        const root = openingLine(["e4", "e5", "Nf3", "Nc6"]);
        addLine(root, ["e4", "e5", "Bc4", "Nc6"]);
        const stats = statsFor(root, [
            [
                ["e4"],
                [
                    { move: "e5", games: 70 },
                    { move: "c5", games: 30 },
                ],
            ],
            [["e4", "e5", "Nf3"], [{ move: "Nc6", games: 100 }]],
            [["e4", "e5", "Bc4"], [{ move: "Nc6", games: 100 }]],
        ]);
        const weights = computeReachWeights(root, "white", [], stats)!;
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "e5"]).fen))).toBe(0.7);
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "e5", "Nf3", "Nc6"]).fen))).toBe(0.7);
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "e5", "Bc4", "Nc6"]).fen))).toBe(0.7);
    });

    test("a move the database does not record counts as one game", () => {
        const root = openingLine(["e4", "a6", "Nf3"]);
        const stats = statsFor(root, [
            [
                ["e4"],
                [
                    { move: "e5", games: 90 },
                    { move: "c5", games: 10 },
                ],
            ],
        ]);
        const weights = computeReachWeights(root, "white", [], stats)!;
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "a6"]).fen))).toBe(0.01);
    });

    test("a position without statistics splits equally among tree replies", () => {
        const root = openingLine(["e4", "e5", "Nf3"]);
        addLine(root, ["e4", "c5", "Nf3"]);
        const weights = computeReachWeights(root, "white", [], new Map())!;
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "e5"]).fen))).toBe(0.5);
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "c5"]).fen))).toBe(0.5);
    });

    test("a Start marker deep in the tree excludes earlier cards", () => {
        const root = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
        const stats = statsFor(root, [
            [
                ["e4"],
                [
                    { move: "e5", games: 50 },
                    { move: "c5", games: 50 },
                ],
            ],
            [["e4", "e5", "Nf3"], [{ move: "Nc6", games: 100 }]],
        ]);
        const startPath = [0, 0, 0];
        const weights = computeReachWeights(root, "white", startPath, stats)!;
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "e5"]).fen))).toBeUndefined();
        expect(weights.get(getBoardState(nodeAt(root, ["e4", "e5", "Nf3", "Nc6"]).fen))).toBe(0.5);
    });

    test("a repetition that returns to the root does not add the out-of-scope reach", () => {
        const root = openingLine(["Nf3", "Nf6", "Ng1", "Ng8"]);
        const stats = statsFor(root, [
            [
                ["Nf3"],
                [
                    { move: "Nf6", games: 50 },
                    { move: "d5", games: 50 },
                ],
            ],
            [
                ["Nf3", "Nf6", "Ng1"],
                [
                    { move: "Ng8", games: 50 },
                    { move: "d5", games: 50 },
                ],
            ],
        ]);
        const weights = computeReachWeights(root, "white", [], stats)!;
        expect(weights.get(getBoardState(root.fen))).toBe(0.25);
        expect(weights.get(getBoardState(nodeAt(root, ["Nf3", "Nf6"]).fen))).toBe(0.5);
    });

    test("a repetition that returns to a position before Start does not add the out-of-scope reach", () => {
        const root = defaultTree().root;
        const before = createNode({
            fen: "before b - - 0 1",
            move: parseUci("e2e4")!,
            san: "e4",
            halfMoves: 1,
        });
        const start = createNode({
            fen: "start w - - 0 1",
            move: parseUci("e7e5")!,
            san: "e5",
            halfMoves: 2,
        });
        const reply = createNode({
            fen: "reply b - - 0 1",
            move: parseUci("g1f3")!,
            san: "Nf3",
            halfMoves: 3,
        });
        const returned = createNode({
            fen: "before b - - 1 2",
            move: parseUci("b8c6")!,
            san: "Nc6",
            halfMoves: 4,
        });
        reply.children = [returned];
        start.children = [reply];
        before.children = [start];
        root.children = [before];
        const stats = new Map([
            [
                getBoardState(before.fen),
                recorded([
                    { move: "e5", games: 50 },
                    { move: "c5", games: 50 },
                ]),
            ],
            [
                getBoardState(reply.fen),
                recorded([
                    { move: "Nc6", games: 50 },
                    { move: "d6", games: 50 },
                ]),
            ],
        ]);
        const weights = computeReachWeights(root, "white", [0, 0], stats)!;
        expect(weights.get(getBoardState(before.fen))).toBe(0.25);
        expect(weights.get(getBoardState(start.fen))).toBe(0.5);
    });

    test("a branch before Start that transposes below Start takes no part", () => {
        const root = defaultTree().root;
        const e4 = createNode({
            fen: "e4 b - - 0 1",
            move: parseUci("e2e4")!,
            san: "e4",
            halfMoves: 1,
        });
        const start = createNode({
            fen: "start w - - 0 1",
            move: parseUci("e7e5")!,
            san: "e5",
            halfMoves: 2,
        });
        const below = createNode({
            fen: "below b - - 0 1",
            move: parseUci("g1f3")!,
            san: "Nf3",
            halfMoves: 3,
        });
        const c5 = createNode({
            fen: "c5 w - - 0 1",
            move: parseUci("c7c5")!,
            san: "c5",
            halfMoves: 2,
        });
        const transpose = createNode({
            fen: "below b - - 0 1",
            move: parseUci("g1f3")!,
            san: "Nf3",
            halfMoves: 3,
        });
        start.children = [below];
        c5.children = [transpose];
        e4.children = [start, c5];
        root.children = [e4];
        const stats = new Map([
            [
                getBoardState(e4.fen),
                recorded([
                    { move: "e5", games: 10 },
                    { move: "c5", games: 90 },
                ]),
            ],
        ]);
        const weights = computeReachWeights(root, "white", [0, 0], stats)!;
        expect(weights.get(getBoardState(below.fen))).toBe(0.1);
    });

    test("an unresolved Start produces no weights", () => {
        const root = openingLine(["e4", "e5"]);
        expect(computeReachWeights(root, "white", [0, 9], new Map())).toBeNull();
    });

    test("the summed reach is capped at 1", () => {
        const root = defaultTree().root;
        const e4 = createNode({
            fen: "e4 b - - 0 1",
            move: parseUci("e2e4")!,
            san: "e4",
            halfMoves: 1,
        });
        const first = createNode({
            fen: "same w - - 0 1",
            move: parseUci("e7e5")!,
            san: "e5",
            halfMoves: 2,
        });
        const d4 = createNode({
            fen: "d4 b - - 0 1",
            move: parseUci("d2d4")!,
            san: "d4",
            halfMoves: 1,
        });
        const second = createNode({
            fen: "same w - - 0 1",
            move: parseUci("d7d5")!,
            san: "d5",
            halfMoves: 2,
        });
        e4.children = [first];
        d4.children = [second];
        root.children = [e4, d4];
        const weights = computeReachWeights(root, "white", [], new Map())!;
        expect(weights.get(getBoardState(first.fen))).toBe(1);
        expect(roundReachWeight(1.6)).toBe(1);
    });
});

test("fetchBatchStatistics forwards the filter and keeps unknown, last_played and year_counts", async () => {
    const startFen = getBoardState(defaultTree().root.fen);
    const filter = { player1: 7, startDate: "2024.01.01", includeUnknownResults: true };
    const signal = new AbortController().signal;
    const openings = [
        {
            move: "e4",
            white: 3,
            draw: 1,
            black: 2,
            unknown: 4,
            last_played: "2026.02.14",
            rating_bands: [],
            year_counts: [
                { year: 2025, count: 6 },
                { year: 2026, count: 4 },
            ],
            recent: [{ date: "2026.02.14", game_id: 9 }],
        },
        {
            move: "*",
            white: 0,
            draw: 1,
            black: 0,
            unknown: 1,
            last_played: "2026.01.05",
            rating_bands: [],
            year_counts: [{ year: 2026, count: 2 }],
            recent: [{ date: "2026.01.05", game_id: 4 }],
        },
    ];
    mocks.searchPositionsStats.mockResolvedValueOnce([{ fen: startFen, openings }]);

    const result = await fetchBatchStatistics([startFen], database, filter, signal, "prep:test");

    expect(mocks.searchPositionsStats).toHaveBeenCalledExactlyOnceWith(
        database,
        [startFen],
        filter,
        false,
        "prep:test",
        { signal },
    );
    expect(result.get(startFen)).toEqual(openings);
    expect(mocks.searchPositionsCounts).not.toHaveBeenCalled();
});

test("fetchBatchCounts turns the counts into entries whose total includes games ending there", async () => {
    const startFen = getBoardState(defaultTree().root.fen);
    const signal = new AbortController().signal;
    mocks.searchPositionsCounts.mockResolvedValueOnce([
        {
            fen: startFen,
            moves: [
                { move: "e4", white: 3, draw: 1, black: 2 },
                { move: "*", white: 0, draw: 4, black: 1 },
                { move: "d4", white: 0, draw: 0, black: 0 },
            ],
        },
    ]);

    const result = await fetchBatchCounts([startFen], database, signal, "coverage-calc:test");

    expect(mocks.searchPositionsCounts).toHaveBeenCalledExactlyOnceWith(
        database,
        [startFen],
        "coverage-calc:test",
        { signal },
    );
    expect(mocks.searchPositionsStats).not.toHaveBeenCalled();
    expect(result.get(startFen)).toEqual({
        moves: [
            { move: "e4", white: 3, draw: 1, black: 2 },
            { move: "d4", white: 0, draw: 0, black: 0 },
        ],
        total: 11,
    });
    expect(await fetchBatchCounts([], database)).toEqual(new Map());
    expect(mocks.searchPositionsCounts).toHaveBeenCalledOnce();
});

test("mergePositionStats merges 8 + 8 recent entries to the 10 newest using compareRecentGames", () => {
    const sourceA = [
        { date: "2026.05.01", game_id: 10 },
        { date: "2026.04.10", game_id: 20 },
        { date: "2025.12.01", game_id: 50 },
        { date: "2025.09.30", game_id: 60 },
        { date: "2025.02.??", game_id: 70 },
        { date: "2024.06.01", game_id: 80 },
        { date: "2024.01.01", game_id: 81 },
        { date: "2023.01.01", game_id: 82 },
    ];
    const sourceB = [
        { date: "2026.05.01", game_id: 15 },
        { date: "2026.04.25", game_id: 5 },
        { date: "2025.10.01", game_id: 11 },
        { date: "2025.9.30", game_id: 65 },
        { date: "2025.02.01", game_id: 75 },
        { date: "2024.05.01", game_id: 90 },
        { date: "2023.06.01", game_id: 91 },
        { date: "2022.01.01", game_id: 92 },
    ];
    const rowA = {
        move: "c5",
        white: 4,
        draw: 2,
        black: 2,
        unknown: 0,
        last_played: "2026.05.01",
        rating_bands: [],
        year_counts: [{ year: 2026, count: 4 }],
        recent: sourceA,
    };
    const rowB = {
        move: "c5",
        white: 3,
        draw: 1,
        black: 4,
        unknown: 0,
        last_played: "2026.05.01",
        rating_bands: [],
        year_counts: [{ year: 2026, count: 4 }],
        recent: sourceB,
    };

    const [merged] = mergePositionStats([[rowA], [rowB]]);

    expect(RECENT_GAMES_LIMIT).toBe(10);
    expect(
        compareRecentGames({ date: "2025.10.01", game_id: 1 }, { date: "2025.9.30", game_id: 2 }),
    ).toBeLessThan(0);
    expect(merged.recent).toEqual([
        { date: "2026.05.01", game_id: 15 },
        { date: "2026.05.01", game_id: 10 },
        { date: "2026.04.25", game_id: 5 },
        { date: "2026.04.10", game_id: 20 },
        { date: "2025.12.01", game_id: 50 },
        { date: "2025.10.01", game_id: 11 },
        { date: "2025.9.30", game_id: 65 },
        { date: "2025.09.30", game_id: 60 },
        { date: "2025.02.01", game_id: 75 },
        { date: "2025.02.??", game_id: 70 },
    ]);
    expect(rowA.recent).toHaveLength(8);
    expect(rowB.recent).toHaveLength(8);
});

test("the statistics a tree needs include the path from the root to Start", () => {
    const root = openingLine(["e4", "e5", "Nf3"]);
    const fens = collectStatisticsFens(root, [0, 0]);
    expect(fens).toEqual(
        expect.arrayContaining([
            getBoardState(root.fen),
            getBoardState(nodeAt(root, ["e4"]).fen),
            getBoardState(nodeAt(root, ["e4", "e5"]).fen),
            getBoardState(nodeAt(root, ["e4", "e5", "Nf3"]).fen),
        ]),
    );
});

test("path-to-Start statistics fill dbMovesMap and leave coverage maps at Start", async () => {
    const root = openingLine(["e4", "e5", "Nf3"]);
    const startPath = [0, 0];
    const start = nodeAt(root, ["e4", "e5"]);
    const below = nodeAt(root, ["e4", "e5", "Nf3"]);
    const stateMoves = new Map([
        [getBoardState(start.fen), new Map([["Nf3", getBoardState(below.fen)]])],
    ]);
    mocks.searchPositionsCounts.mockImplementation(async (_db, fens: string[]) =>
        fens.map((fen) => ({
            fen,
            moves: [{ move: "*", white: 10, draw: 0, black: 0 }],
        })),
    );
    const result = await computeTreeCoverage(root, "white", database, 1, startPath, stateMoves);
    const startKey = startPath.join(",");
    expect(
        [...result.coverageMap.keys()].every(
            (key) => key === startKey || key.startsWith(`${startKey},`),
        ),
    ).toBe(true);
    expect(
        [...result.gamesMap.keys()].every(
            (key) => key === startKey || key.startsWith(`${startKey},`),
        ),
    ).toBe(true);
    expect(result.coverageMap.has("")).toBe(false);
    expect(result.dbMovesMap.has(getBoardState(root.fen))).toBe(true);
    expect(result.dbMovesMap.has(getBoardState(nodeAt(root, ["e4"]).fen))).toBe(true);
    expect(result.dbMovesMap.has(getBoardState(start.fen))).toBe(true);
});

test("applyReachWeights writes only changed in-scope cards", () => {
    const root = openingLine(["e4", "e5", "Nf3"]);
    const fen = nodeAt(root, ["e4", "e5"]).fen;
    const inScope = { fen, answer: "Nf3", card: createEmptyCard() };
    const outOfScope = {
        fen: nodeAt(root, ["e4"]).fen,
        answer: "e5",
        card: createEmptyCard(),
        outOfScope: true as const,
        weight: 0.4,
    };
    const weights = new Map([
        [getBoardState(fen), 0.8],
        [getBoardState(outOfScope.fen), 0.1],
    ]);
    const first = applyReachWeights([inScope, outOfScope], weights);
    expect(reachWeightsChange([inScope, outOfScope], weights)).toBe(true);
    expect(first).toEqual([{ ...inScope, weight: 0.8 }, outOfScope]);
    expect(reachWeightsChange(first!, weights)).toBe(false);
    expect(applyReachWeights(first!, weights)).toBeNull();
});

describe("an opponent move into a position held after another move order", () => {
    // White holds 1. Nf3 d5 2. g3 e6 3. Bg2 and 1. Nf3 e6 2. g3; at 1. Nf3 e6 2. g3 the recorded
    // 2... d5 reaches the position after 2... e6 of the first order (f-20261212-13).
    const fixture = () => {
        const root = openingLine(["Nf3", "d5", "g3", "e6", "Bg2"]);
        addLine(nodeAt(root, ["Nf3"]), ["e6", "g3"]);
        const statistics = statsFor(root, [
            [[], [{ move: "Nf3", games: 100 }]],
            [
                ["Nf3"],
                [
                    { move: "d5", games: 60 },
                    { move: "e6", games: 40 },
                ],
            ],
            [["Nf3", "d5"], [{ move: "g3", games: 60 }]],
            [["Nf3", "d5", "g3"], [{ move: "e6", games: 60 }]],
            [["Nf3", "e6"], [{ move: "g3", games: 40 }]],
            [["Nf3", "e6", "g3"], [{ move: "d5", games: 40 }]],
            [["Nf3", "d5", "g3", "e6"], [{ move: "Bg2", games: 100 }]],
        ]);
        return { root, statistics };
    };

    test("counts as held: coverage continues there and no games go missing", () => {
        const { root, statistics } = fixture();
        const result = coverageFromStatistics(
            root,
            "white",
            statistics,
            10,
            [],
            repertoireStateMoves(root, "white", []),
        );
        expect(result.coverageMap.get("0,1,0")).toBe(1);
        expect(result.missingGamesMap.get("0,1,0")).toBe(0);
        expect(result.coverageMap.get("0")).toBe(1);
        expect(
            findNextGap(
                root,
                [],
                "white",
                result.coverageMap,
                result.gamesMap,
                result.missingGamesMap,
                10,
            ),
        ).toBeNull();
        expect(
            findBiggestGap(
                root,
                "white",
                result.coverageMap,
                result.gamesMap,
                result.missingGamesMap,
                10,
            ),
        ).toBeNull();
    });

    test("carries the coverage of that position, not a full one", () => {
        const { root, statistics } = fixture();
        // 3. Bg2 removed: the position after 2... e6 is a leaf at White's turn, uncovered.
        nodeAt(root, ["Nf3", "d5", "g3", "e6"]).children = [];
        const result = coverageFromStatistics(
            root,
            "white",
            statistics,
            10,
            [],
            repertoireStateMoves(root, "white", []),
        );
        expect(result.coverageMap.get("0,1,0")).toBe(0);
        // The games are missing at the other order's leaf, not counted again at 2. g3.
        expect(result.missingGamesMap.get("0,1,0")).toBe(0);
        expect(result.coverageMap.get("0")).toBe(0);
        const nextGap = (from: number[]) =>
            findNextGap(
                root,
                from,
                "white",
                result.coverageMap,
                result.gamesMap,
                result.missingGamesMap,
                10,
            );
        // The gap is the other order's leaf.
        expect(nextGap([])).toEqual([0, 0, 0, 0]);
        // After 1... e6 nothing is missing on the way: 2... d5 is held, what is open lies there.
        expect(nextGap([0, 1])).toBeNull();
    });
});

test("a line that ends in mate at the user's turn is covered, not a gap", () => {
    const root = defaultTree().root;
    addLine(root, ["f3", "e5", "g4", "Qh4#"]);
    const statistics: Parameters<typeof coverageFromStatistics>[2] = new Map();
    for (let node: TreeNode | undefined = root; node; node = node.children[0]) {
        // The games that ended in the mate count as games of its position.
        const moves = node.children.map((child) => ({
            move: child.san!,
            white: 0,
            draw: 0,
            black: 100,
        }));
        statistics.set(getBoardState(node.fen), { moves, total: 100 });
    }
    const result = coverageFromStatistics(
        root,
        "white",
        statistics,
        10,
        [],
        repertoireStateMoves(root, "white", []),
    );
    expect(result.coverageMap.get("")).toBe(1);
    expect(result.missingGamesMap.get("0,0,0,0")).toBe(0);
});

test("mergePositionStats sums rating bands by band and leaves its sources untouched", () => {
    const band = (min_elo: number, white: number, white_expected: number) => ({
        min_elo,
        white,
        draw: 1,
        black: 2,
        white_expected,
    });
    const row = (rating_bands: ReturnType<typeof band>[]) => ({
        move: "e4",
        white: 1,
        draw: 1,
        black: 1,
        unknown: 0,
        last_played: null,
        rating_bands,
        year_counts: [],
        recent: [],
    });
    const first = row([band(2000, 5, 4.5), band(2400, 1, 1.25)]);
    const second = row([band(1600, 2, 1.5), band(2000, 3, 2.25)]);

    const [merged] = mergePositionStats([[first], [second]]);

    expect(merged.rating_bands).toEqual([
        band(1600, 2, 1.5),
        { min_elo: 2000, white: 8, draw: 2, black: 4, white_expected: 6.75 },
        band(2400, 1, 1.25),
    ]);
    expect(first.rating_bands).toEqual([band(2000, 5, 4.5), band(2400, 1, 1.25)]);
    expect(second.rating_bands).toEqual([band(1600, 2, 1.5), band(2000, 3, 2.25)]);
});

describe("an own move marked as a mistake", () => {
    // White holds 1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 and nothing against 3... Nf6 (600 of 1,000
    // games). The "why not" line is 3. Nxe5 Nxe5 4. d4.
    const NC6 = ["e4", "e5", "Nf3", "Nc6"];
    const GAP = [0, 0, 0, 0, 0];
    // Without a `nag` the line is not there; NAG 1 (`!`) is no mistake.
    const build = (nag: number | null, nxe5Games: number) => {
        const root = openingLine([...NC6, "Bc4", "Bc5", "c3"]);
        const withLine = nag !== null;
        if (withLine) {
            addLine(nodeAt(root, NC6), ["Nxe5", "Nxe5", "d4"]);
            nodeAt(root, [...NC6, "Nxe5"]).nags = [nag];
        }
        const statistics = statsFor(root, [
            [[], [{ move: "e4", games: 9000 }]],
            [["e4"], [{ move: "e5", games: 9000 }]],
            [["e4", "e5"], [{ move: "Nf3", games: 9000 }]],
            [["e4", "e5", "Nf3"], [{ move: "Nc6", games: 9000 }]],
            [NC6, [{ move: "Bc4", games: 1000 }]],
            [
                [...NC6, "Bc4"],
                [
                    { move: "Bc5", games: 400 },
                    { move: "Nf6", games: 600 },
                ],
            ],
            [[...NC6, "Bc4", "Bc5"], [{ move: "c3", games: 400 }]],
            ...(withLine
                ? ([
                      [
                          [...NC6, "Nxe5"],
                          [
                              { move: "Nxe5", games: nxe5Games },
                              { move: "Qe7", games: nxe5Games * 2 },
                          ],
                      ],
                      [[...NC6, "Nxe5", "Nxe5"], [{ move: "d4", games: nxe5Games }]],
                  ] as [string[], { move: string; games: number }[]][])
                : []),
        ]);
        return { root, statistics };
    };
    const figures = (
        { root, statistics }: ReturnType<typeof build>,
        start: number[] = [],
        color: "white" | "black" = "white",
    ) => {
        const result = coverageFromStatistics(
            root,
            color,
            statistics,
            10,
            start,
            repertoireStateMoves(root, color, start),
        );
        const maps = [result.coverageMap, result.gamesMap, result.missingGamesMap] as const;
        return {
            result,
            coverage: result.coverageMap.get(start.join(",")),
            next: findNextGap(root, start, color, ...maps, 10),
            biggest: findBiggestGap(root, color, ...maps, 10, start),
        };
    };

    test("the repertoire without the line has the gap after 3. Bc4", () => {
        expect(figures(build(null, 0))).toMatchObject({ coverage: 0.4, next: GAP, biggest: GAP });
    });

    test.each([
        { name: "rare", games: 2 },
        { name: "played often", games: 5000 },
    ])("a $name marked line changes neither the coverage nor the gap", ({ games }) => {
        for (const nag of [2, 4, 6]) {
            const { result, ...rest } = figures(build(nag, games));
            expect(rest).toEqual({ coverage: 0.4, next: GAP, biggest: GAP });
            // The line itself has no coverage to show.
            expect(result.coverageMap.has("0,0,0,0,1")).toBe(false);
            expect(result.coverageMap.has("0,0,0,0,1,0")).toBe(false);
        }
    });

    test("the same line marked `!` counts as a reply: a rare one is covered", () => {
        expect(figures(build(1, 2))).toMatchObject({ coverage: 1, next: null, biggest: null });
    });

    test("a position whose only reply is marked is itself the gap", () => {
        const { root, statistics } = build(null, 0);
        nodeAt(root, [...NC6, "Bc4"]).nags = [4];
        expect(figures({ root, statistics })).toMatchObject({
            coverage: 0,
            next: [0, 0, 0, 0],
            biggest: [0, 0, 0, 0],
        });
    });

    test("a paused line keeps its figures, but nothing is reached through it for training", () => {
        const { root, statistics } = build(null, 0);
        const before = figures({ root, statistics });
        const weights = () => computeReachWeights(root, "white", [], statistics)!;
        const below = getBoardState(nodeAt(root, [...NC6, "Bc4", "Bc5"]).fen);
        expect(weights().has(below)).toBe(true);
        nodeAt(root, [...NC6, "Bc4"]).trainingPaused = true;
        expect(figures({ root, statistics })).toEqual(before);
        expect(weights().has(below)).toBe(false);
        expect(weights().has(getBoardState(nodeAt(root, NC6).fen))).toBe(true);
        // A Start on the paused line reaches nothing.
        expect(computeReachWeights(root, "white", [0, 0, 0, 0, 0], statistics)).toEqual(new Map());
    });

    test("a marked opponent move stays part of the repertoire", () => {
        const { root, statistics } = build(null, 0);
        nodeAt(root, [...NC6, "Bc4", "Bc5"]).nags = [4];
        expect(figures({ root, statistics })).toMatchObject({ coverage: 0.4, biggest: GAP });
    });

    test.each([
        { name: "on the marked move", start: [0, 0, 0] },
        { name: "below it", start: [0, 0, 0, 0] },
    ])("a Start $name has no figures, no gap and no reach", ({ start }) => {
        const { root, statistics } = build(null, 0);
        nodeAt(root, ["e4", "e5", "Nf3"]).nags = [2];
        const { result, ...rest } = figures({ root, statistics }, start);
        expect(rest).toEqual({ coverage: undefined, next: null, biggest: null });
        expect(result.coverageMap.size).toBe(0);
        expect(computeReachWeights(root, "white", start, statistics)).toEqual(new Map());
    });

    test("in a Black repertoire Black's marked moves count, White's do not", () => {
        // Black holds 1. e4 e5 2. Nf3 Nc6 and, as the "why not" line, 1... f6 2. d4 e6.
        const root = openingLine(["e4", "e5", "Nf3", "Nc6"]);
        addLine(root, ["e4", "f6", "d4", "e6"]);
        nodeAt(root, ["e4"]).nags = [2];
        nodeAt(root, ["e4", "f6"]).nags = [4];
        const statistics = statsFor(root, [
            [[], [{ move: "e4", games: 1000 }]],
            [
                ["e4"],
                [
                    { move: "e5", games: 600 },
                    { move: "f6", games: 400 },
                ],
            ],
            [
                ["e4", "e5"],
                [
                    { move: "Nf3", games: 300 },
                    { move: "Bc4", games: 300 },
                ],
            ],
            [["e4", "e5", "Nf3"], [{ move: "Nc6", games: 300 }]],
            [["e4", "f6"], [{ move: "d4", games: 400 }]],
            [["e4", "f6", "d4"], [{ move: "e6", games: 400 }]],
        ]);
        const { result, ...rest } = figures({ root, statistics }, [], "black");
        // The gap is 2. Bc4 after 1... e5, not hidden by the covered 1... f6.
        expect(rest).toEqual({ coverage: 0.5, next: [0, 0], biggest: [0, 0] });
        expect(result.coverageMap.has("0,1")).toBe(false);
        const weights = computeReachWeights(root, "black", [], statistics)!;
        expect(weights.has(getBoardState(nodeAt(root, ["e4", "f6", "d4"]).fen))).toBe(false);
        expect(weights.has(getBoardState(nodeAt(root, ["e4", "e5", "Nf3"]).fen))).toBe(true);
    });

    test("an opponent move into a position held below the mark and by an unmarked order is covered", () => {
        // 2. d4 after 1. e4 d6 is marked; 1. d4 d6 2. e4 reaches the same position unmarked, or not.
        const tree = (unmarked: boolean) => {
            const root = openingLine(["e4", "d6", "d4", "Nf6", "Nc3"]);
            nodeAt(root, ["e4", "d6", "d4"]).nags = [2];
            addLine(root, ["d4", "Nf6", "e4"]);
            if (unmarked) addLine(root, ["d4", "d6", "e4", "Nf6", "Nc3"]);
            const statistics = statsFor(root, [
                [["d4", "Nf6", "e4"], [{ move: "d6", games: 100 }]],
                [["e4", "d6", "d4", "Nf6"], [{ move: "Nc3", games: 100 }]],
            ]);
            return figures({ root, statistics }).result;
        };
        expect(tree(false).coverageMap.get("1,0,0")).toBe(0);
        expect(tree(false).missingMovesMap.get("1,0,0")).toBe("d6");
        expect(tree(true).coverageMap.get("1,0,0")).toBe(1);
    });

    test("a position below the mark that an unmarked order reaches is still held", () => {
        // 1. e4 e5 2. Nf3 is marked, but 1. Nf3 e5 2. e4 reaches the same position unmarked.
        const root = openingLine(["e4", "e5", "Nf3", "Nc6"]);
        addLine(root, ["Nf3", "e5", "e4", "Nc6", "Bc4"]);
        nodeAt(root, ["e4", "e5", "Nf3"]).nags = [4];
        const moves = repertoireStateMoves(root, "white", []);
        const held = (sans: string[]) => [
            ...(moves.get(getBoardState(nodeAt(root, sans).fen))?.keys() ?? []),
        ];
        expect(held(["e4", "e5"])).toEqual([]);
        expect(held(["e4", "e5", "Nf3"])).toEqual(["Nc6"]);
        expect(held(["e4", "e5", "Nf3", "Nc6"])).toEqual(["Bc4"]);
    });

    test("nothing is reached through the marked move", () => {
        const { root, statistics } = build(4, 5000);
        const weights = computeReachWeights(root, "white", [], statistics)!;
        const weightOf = (sans: string[]) => weights.get(getBoardState(nodeAt(root, sans).fen));
        expect(weightOf([...NC6, "Bc4", "Bc5"])).toBe(0.4);
        expect(weightOf([...NC6, "Nxe5", "Nxe5"])).toBeUndefined();
    });
});
