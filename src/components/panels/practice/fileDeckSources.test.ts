import { parseUci } from "chessops";
import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
    buildFromSources,
    buildFromTree,
    syncDeck,
    updateCardPerformance,
} from "@/components/files/opening";
import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import type { TreeStore } from "@/state/store/tree";
import type { Tab } from "@/utils/tabs";
import {
    createNode,
    defaultTree,
    getBoardState,
    type TreeNode,
    type TreeState,
} from "@/utils/treeReducer";
import {
    collectOpenTabTrees,
    currentTabTree,
    fileDeckSources,
    otherGameSources,
    TREE_TAB_GAME,
    type OpenTabTree,
} from "./fileDeckSources";

const trees = vi.hoisted(() => ({ cached: vi.fn(), read: vi.fn(), status: vi.fn() }));
vi.mock("@/state/store/tree", () => ({ getCachedTreeStore: trees.cached }));
vi.mock("@/state/store/tabStorage", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/state/store/tabStorage")>()),
    tabStorage: { readForClone: trees.read, getStatus: trees.status },
}));

function tab(value: string, file = "file-a", gameNumber = 0, treeKey?: string): Tab {
    return {
        value,
        name: value,
        type: "analysis",
        treeKey,
        gameOrigin: {
            kind: "file",
            gameNumber,
            file: {
                type: "file",
                handle: { id: { id: file }, kind: "fileWorkspace" },
                name: "opening.pgn",
                numGames: 2,
                metadata: { type: "repertoire", tags: [] },
                lastModified: 0,
            },
        },
    };
}

function practiceTree() {
    const root = defaultTree().root;
    const node = createNode({
        fen: "8/8/8/8/8/8/4P3/K6k w - - 0 2",
        halfMoves: 2,
        move: parseUci("h2h1")!,
        san: "Kh1",
    });
    node.children.push(
        createNode({
            fen: "8/8/8/8/4P3/8/8/K6k b - - 0 2",
            halfMoves: 3,
            move: parseUci("e2e4")!,
            san: "e4",
        }),
    );
    node.children[0].children.push(
        createNode({
            fen: "8/8/8/8/4P2k/8/8/K7 w - - 1 3",
            halfMoves: 4,
            move: parseUci("h1h4")!,
            san: "Kh4",
        }),
    );
    root.children.push(node);
    return root;
}

beforeEach(() => {
    trees.cached.mockReset();
    trees.read.mockReset().mockReturnValue(null);
    trees.status.mockReset().mockReturnValue({ kind: "available" });
});

function state(root: TreeNode, orientation?: "white" | "black"): TreeState {
    const tree = defaultTree();
    tree.root = root;
    tree.headers = { ...tree.headers, orientation };
    return tree;
}

function lineTree(moves: string[]): TreeNode {
    const root = defaultTree().root;
    addLine(root, moves);
    return root;
}

/** A ready document of the given games, each read as usable unless a reason is given. */
function documentOf(
    games: { root: TreeNode; orientation?: "white" | "black"; reason?: "lossy" }[],
    stop: "games" | null = null,
): RepertoireDocument {
    return buildDocument(
        "r1",
        games.map((game, index) => ({
            index,
            stamp: `s${index}`,
            parsed: { tree: state(game.root, game.orientation), losses: game.reason ? ["x"] : [] },
        })),
        stop,
    );
}

const answers = (sources: ReturnType<typeof fileDeckSources>["sources"]) =>
    buildFromSources(sources).map((card) => card.answer);

test.each(["cached", "storage", "legacy storage"])(
    "collects every other tab of the same file, of any game, from %s",
    (source) => {
        const root = practiceTree();
        const other = tab(
            "other",
            "file-a",
            1,
            source === "legacy storage" ? undefined : "tree-key",
        );
        const absent = tab("absent");
        if (source === "cached") {
            trees.cached.mockImplementation((id: string) =>
                id === other.value ? ({ getState: () => state(root) } as TreeStore) : undefined,
            );
        } else {
            trees.read.mockImplementation((key: string) =>
                key === (other.treeKey ?? other.value) ? state(root) : null,
            );
        }

        const result = collectOpenTabTrees({
            tabs: [
                tab("current"),
                tab("different-file", "file-b"),
                { ...tab("scratch"), gameOrigin: { kind: "none" } },
                other,
                absent,
            ],
            currentTabId: "current",
            file: "file-a",
        });

        expect(result.unreadable).toBe(false);
        expect(result.trees).toHaveLength(1);
        expect(result.trees[0]).toMatchObject({ game: 1, root });
        expect(trees.status.mock.calls).toEqual(source === "cached" ? [["tree-key"]] : []);
    },
);

test("the file's tree tab is collected with whether it holds unsaved changes (f-20261212-08)", () => {
    const root = practiceTree();
    const game = tab("tree");
    const treeTab: Tab = {
        ...game,
        gameOrigin: {
            kind: "repertoireTree",
            file: (game.gameOrigin as Extract<Tab["gameOrigin"], { kind: "file" }>).file,
        },
    };
    trees.cached.mockImplementation((id: string) =>
        id === "tree"
            ? ({ getState: () => ({ ...state(root), dirty: true }) } as TreeStore)
            : undefined,
    );
    const result = collectOpenTabTrees({
        tabs: [treeTab],
        currentTabId: "current",
        file: "file-a",
    });
    expect(result.trees).toHaveLength(1);
    expect(result.trees[0]).toMatchObject({ root, tree: { dirty: true } });
});

test.each(["cached", "storage"])("an unreadable %s tree makes the tabs unreadable", (source) => {
    const fail = () => {
        throw new Error("tree unavailable");
    };
    if (source === "cached") trees.cached.mockReturnValue({ getState: fail });
    else trees.read.mockImplementation(fail);

    const result = collectOpenTabTrees({
        tabs: [tab("other")],
        currentTabId: "current",
        file: "file-a",
    });

    expect(result.unreadable).toBe(true);
});

test("an unreadable tab does not hide the readable tabs after it", () => {
    const root = practiceTree();
    trees.cached.mockImplementation((id: string) =>
        id === "broken"
            ? {
                  getState: () => {
                      throw new Error("tree unavailable");
                  },
              }
            : { getState: () => state(root) },
    );
    const result = collectOpenTabTrees({
        tabs: [tab("broken"), tab("after", "file-a", 1, "tree-after")],
        currentTabId: "current",
        file: "file-a",
    });
    expect(result.unreadable).toBe(true);
    expect(result.trees.map((tree) => tree.game)).toEqual([1]);
});

test("without a ready document a tab of a game without its own colour gives no cards", () => {
    const coloured = lineTree(["e4", "e5", "Nf3"]);
    const uncoloured = lineTree(["d4", "d5", "c4"]);
    const { sources, complete } = fileDeckSources({
        document: { status: "unavailable", error: { category: "unexpected", message: "x" } },
        current: { game: 0, root: coloured, headers: state(coloured, "white").headers },
        others: {
            trees: [{ game: 1, root: uncoloured, headers: state(uncoloured).headers }],
            unreadable: false,
        },
    });
    expect(sources.map((source) => source.root)).toEqual([coloured]);
    expect(complete).toBe(false);
});

test.each(["unreadable", "not-read", "unavailable"])(
    "a cached tree whose storage is %s is not inspected and makes the tabs unreadable",
    (kind) => {
        const getState = vi.fn(() => defaultTree());
        trees.cached.mockReturnValue({ getState });
        trees.status.mockReturnValue({ kind });

        const result = collectOpenTabTrees({
            tabs: [tab("A", "file-a", 0, "tree-A")],
            currentTabId: "B",
            file: "file-a",
        });

        expect(result.unreadable).toBe(true);
        expect(getState).not.toHaveBeenCalled();
    },
);

test("sources run in file order, each game's open tabs before its copy on disk, the current tab first", () => {
    const disk0 = lineTree(["e4", "e5", "Nf3"]);
    const disk1 = lineTree(["d4", "d5", "c4"]);
    const current: OpenTabTree = {
        game: 1,
        root: lineTree(["d4", "d5", "Bf4"]),
        headers: state(disk0).headers,
    };
    const otherOfGame1: OpenTabTree = { ...current, root: lineTree(["d4", "d5", "Nf3"]) };
    const { sources, complete } = fileDeckSources({
        document: documentOf([{ root: disk0 }, { root: disk1 }]),
        current,
        others: { trees: [otherOfGame1], unreadable: false },
    });

    expect(sources.map((source) => source.root)).toEqual([
        disk0,
        current.root,
        otherOfGame1.root,
        disk1,
    ]);
    // The answer at the position after 1. d4 d5 comes from the current tab, not the disk copy.
    expect(answers(sources)).toEqual(["Nf3", "Bf4"]);
    expect(complete).toBe(true);
});

test("an uncoloured open tab of a black file asks black's moves", () => {
    const black = lineTree(["e4", "c5"]);
    const uncoloured = lineTree(["d4", "Nf6"]);
    const { sources } = fileDeckSources({
        document: documentOf([{ root: black, orientation: "black" }, { root: uncoloured }]),
        current: { game: 1, root: uncoloured, headers: state(uncoloured).headers },
        others: { trees: [], unreadable: false },
    });

    expect(sources.map((source) => source.color)).toEqual(["black", "black", "black"]);
    expect(answers(sources).sort()).toEqual(["Nf6", "c5"]);
});

test.each([
    { name: "the document is unknown", document: null, unreadable: false },
    {
        name: "the document is unavailable",
        document: { status: "unavailable", error: { message: "x" } } as RepertoireDocument,
        unreadable: false,
    },
    {
        name: "the document stopped at a bound",
        document: documentOf([], "games"),
        unreadable: false,
    },
    {
        name: "a game is not usable",
        document: documentOf([{ root: lineTree(["e4"]), reason: "lossy" }]),
        unreadable: false,
    },
    { name: "an open tab cannot be inspected", document: documentOf([]), unreadable: true },
])("nothing may be removed when $name", ({ document, unreadable }) => {
    const root = lineTree(["e4", "e5", "Nf3"]);
    const { complete } = fileDeckSources({
        document,
        current: { game: 0, root, headers: state(root).headers },
        others: { trees: [], unreadable },
    });
    expect(complete).toBe(false);
});

function addLine(root: TreeNode, moves: string[]) {
    const position = Chess.fromSetup(parseFen(root.fen).unwrap()).unwrap();
    let node = root;
    for (const san of moves) {
        const move = parseSan(position, san)!;
        expect(move).toBeDefined();
        position.play(move);
        const child = createNode({
            fen: makeFen(position.toSetup()),
            halfMoves: node.halfMoves + 1,
            move,
            san,
        });
        node.children.push(child);
        node = child;
    }
}

function ratedBb5Deck(root: TreeNode) {
    const deck = buildFromTree(root, "white", []);
    const index = deck.findIndex(({ answer }) => answer === "Bb5");
    expect(index).toBeGreaterThanOrEqual(0);
    const rated = updateCardPerformance(deck, index, deck[index].card, 3)!.positions;
    expect(rated[index].card.reps).toBeGreaterThan(0);
    return { rated, bb5: rated[index] };
}

test("a sync keeps a card only another game holds and removes one no game holds", () => {
    const gameA = lineTree(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    const gameB = lineTree(["e4", "e5", "Nf3", "Nc6"]);
    const { rated, bb5 } = ratedBb5Deck(gameA);
    const document = documentOf([{ root: gameA }, { root: gameB }]);
    const { sources } = fileDeckSources({
        document,
        current: { game: 1, root: gameB, headers: state(gameB).headers },
        others: { trees: [], unreadable: false },
    });

    const kept = syncDeck(rated, sources);
    expect(kept.removed).toBe(0);
    expect(
        kept.positions.find(({ fen }) => getBoardState(fen) === getBoardState(bb5.fen))?.card,
    ).toEqual(bb5.card);

    const alone = fileDeckSources({
        document: documentOf([{ root: gameB }]),
        current: { game: 0, root: gameB, headers: state(gameB).headers },
        others: { trees: [], unreadable: false },
    });
    const removed = syncDeck(rated, alone.sources);
    expect(removed.removed).toBe(1);
});

describe("a tree tab as a source of the file deck (f-20261212-08)", () => {
    /** One white game 1. e4 e5 2. Nf3 Nc6 3. Bb5 with its Start mark on 2. Nf3. */
    function startMarkedDocument() {
        const root = lineTree(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
        const tree = state(root, "white");
        tree.headers = { ...tree.headers, start: [0, 0, 0] };
        return buildDocument("r1", [{ index: 0, stamp: "s0", parsed: { tree, losses: [] } }], null);
    }

    function treeTab(root: TreeNode, dirty: boolean): OpenTabTree {
        return { game: -1, root, headers: state(root, "white").headers, tree: { dirty } };
    }

    test("a clean tree tab adds no card; the games on disk keep their Start", () => {
        const document = startMarkedDocument();
        const edited = structuredClone(document.tree!.root);
        const result = fileDeckSources({
            document,
            current: treeTab(edited, false),
            others: { trees: [], unreadable: false },
        });
        expect(answers(result.sources)).toEqual(["Bb5"]);
    });

    test("a dirty tree tab adds only its unsaved positions, never one before a game's Start", () => {
        const document = startMarkedDocument();
        const edited = structuredClone(document.tree!.root);
        // 3... a6 4. Ba4 below the game's last move; the position after 1... e5 stays the game's.
        let bb5 = edited;
        for (let ply = 0; ply < 5; ply++) bb5 = bb5.children[0];
        addLine(bb5, ["a6", "Ba4"]);
        const result = fileDeckSources({
            document,
            current: treeTab(edited, true),
            others: { trees: [], unreadable: false },
        });
        expect(answers(result.sources).sort()).toEqual(["Ba4", "Bb5"]);
    });

    test("a mark taken off in the tree tab gives its line's cards before the save", () => {
        const root = lineTree(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"]);
        let bb5 = root;
        for (let ply = 0; ply < 5; ply++) bb5 = bb5.children[0];
        bb5.nags = [2];
        const document = documentOf([{ root, orientation: "white" }]);
        if (document.status !== "ready") throw new Error("not ready");
        const cards = (dirtyRoot: TreeNode) =>
            answers(
                fileDeckSources({
                    document,
                    current: treeTab(dirtyRoot, true),
                    others: { trees: [], unreadable: false },
                }).sources,
            ).sort();
        const edited = structuredClone(document.tree!.root);
        expect(cards(edited)).toEqual(["Nf3"]);
        let unmarked = edited;
        for (let ply = 0; ply < 5; ply++) unmarked = unmarked.children[0];
        unmarked.nags = [];
        expect(cards(edited)).toEqual(["Ba4", "Bb5", "Nf3"]);
    });

    test("a reply added to a leaf of the document's tree is a card", () => {
        const document = documentOf([{ root: lineTree(["e4", "e5"]), orientation: "white" }]);
        if (document.status !== "ready") throw new Error("not ready");
        const edited = structuredClone(document.tree!.root);
        addLine(edited.children[0].children[0], ["Nf3"]);
        const result = fileDeckSources({
            document,
            current: treeTab(edited, true),
            others: { trees: [], unreadable: false },
        });
        // The root is never a card; 1... e5, a leaf on disk, becomes one with its new reply.
        expect(answers(result.sources)).toEqual(["Nf3"]);
    });
});

test("the current tab's tree says whether a tree tab is unsaved, never for a game tab", () => {
    const root = lineTree(["e4"]);
    const headers = defaultTree().headers;
    expect(currentTabTree(TREE_TAB_GAME, { root, headers, dirty: false })).toEqual({
        game: TREE_TAB_GAME,
        root,
        headers,
        tree: { dirty: false },
    });
    // An unknown state counts as unsaved: its additions stay cards until the save.
    expect(currentTabTree(TREE_TAB_GAME, { root, headers }).tree).toEqual({ dirty: true });
    expect(currentTabTree(2, { root, headers, dirty: true })).toEqual({ game: 2, root, headers });
});

describe("otherGameSources", () => {
    const fen = lineTree(["e4"]).children[0].fen;
    const roots = (document: RepertoireDocument | null, game: number) =>
        otherGameSources(document, game, fen).map((source) => source.root);

    test("the tab's own game, unusable games and games without the position are left out", () => {
        const own = lineTree(["e4", "e5"]);
        const other = lineTree(["e4", "c5"]);
        const document = documentOf([
            { root: own },
            { root: other },
            { root: lineTree(["e4", "e6"]), reason: "lossy" },
            { root: lineTree(["d4", "d5"]) },
        ]);
        expect(roots(document, 0)).toEqual([other]);
        expect(roots(document, 1)).toEqual([own]);
        expect(roots(documentOf([{ root: own }, { root: other }], "games"), 0)).toEqual([other]);
        expect(roots(null, 0)).toEqual([]);
    });

    test("each game comes under its own colour and Start", () => {
        const other = state(lineTree(["e4", "c5"]), "black");
        other.headers.start = [0];
        const white = state(lineTree(["e4", "e5"]), "white");
        const document = buildDocument(
            "r1",
            [white, white, other].map((tree, index) => ({
                index,
                stamp: `s${index}`,
                parsed: { tree, losses: [] },
            })),
            null,
        );
        expect(
            otherGameSources(document, 0, fen).map(({ color, start }) => ({ color, start })),
        ).toEqual([
            { color: "white", start: [] },
            { color: "black", start: [0] },
        ]);
    });

    test("the tree tab shows every game of the tree, so only games outside it are left", () => {
        const white = lineTree(["e4", "e5"]);
        const black = lineTree(["e4", "c5"]);
        const document = documentOf([
            { root: white, orientation: "white" },
            { root: lineTree(["e4", "e6"]), orientation: "white" },
            { root: black, orientation: "black" },
        ]);
        expect(roots(document, TREE_TAB_GAME)).toEqual([black]);
        // Without a merged tree nobody can tell which games the tab shows.
        expect(roots(documentOf([{ root: white }], "games"), TREE_TAB_GAME)).toEqual([]);
    });
});
