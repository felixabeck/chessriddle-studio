import { expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { buildFromTree } from "@/components/files/opening";
import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { createTreeStore } from "@/state/store/tree";
import type { TreeStatistics } from "@/utils/repertoire";
import { getBoardState, type TreeState } from "@/utils/treeReducer";
import type { Position } from "@/utils/practicePosition";
import { prepareTimedRunWeights, type TimedRunPrepareDeps } from "./prepareTimedRun";

const database: DatabaseHandle = { id: { id: "reference" }, kind: "database" };

function game(moves: string[], orientation: "white" | "black"): TreeState {
    const store = createTreeStore();
    expect(store.getState().makeMoves({ payload: moves }).success).toBe(true);
    const state = store.getState();
    return { ...state, headers: { ...state.headers, orientation } };
}

function documentOf(...games: TreeState[]): RepertoireDocument {
    return buildDocument(
        "r1",
        games.map((tree, index) => ({ index, stamp: `s${index}`, parsed: { tree, losses: [] } })),
        null,
    );
}

/** After 1.e4 the opponent answers e5 in 30 of 100 games. */
function e5Stats(): TreeStatistics {
    const tree = game(["e4"], "white");
    return new Map([
        [
            getBoardState(tree.root.children[0].fen),
            {
                moves: [
                    { move: "e5", white: 30, draw: 0, black: 0 },
                    { move: "c5", white: 70, draw: 0, black: 0 },
                ],
                total: 100,
            },
        ],
    ]);
}

test("one batch over the merged trees of the files that lack weights; written before returning", async () => {
    const italian = documentOf(game(["e4", "e5", "Nf3"], "white"));
    const positionsA = buildFromTree(game(["e4", "e5", "Nf3"], "white").root, "white", []);
    const positionsB = positionsA.map((position) => ({ ...position, weight: 0.4 }));
    const writeOrder: string[] = [];
    const writeDeck = vi.fn(async (file: string, _positions: Position[]) => {
        writeOrder.push(`${file}:start`);
        await new Promise((resolve) => setTimeout(resolve, 0));
        writeOrder.push(`${file}:done`);
    });
    const fetchStatistics = vi.fn<NonNullable<TimedRunPrepareDeps["fetchStatistics"]>>(
        async (trees) => {
            expect(trees).toHaveLength(2);
            expect(trees.every((tree) => tree.startPath.length === 0)).toBe(true);
            return e5Stats();
        },
    );
    const result = await prepareTimedRunWeights({
        files: [
            { file: "a", positions: positionsA, document: italian },
            { file: "b", positions: positionsB, document: italian },
            { file: "c", positions: [...positionsA], document: italian },
        ],
        referenceDb: database,
        signal: new AbortController().signal,
        deps: { writeDeck, fetchStatistics },
    });
    expect(result).toEqual({ status: "ready", statsFailed: false });
    expect(fetchStatistics).toHaveBeenCalledOnce();
    expect(writeOrder).toEqual(["a:start", "a:done", "c:start", "c:done"]);
    expect(writeDeck.mock.calls[0][1][0].weight).toBe(0.3);
});

test("the merged tree's weight goes onto its own cards; a black game's card keeps its weight", async () => {
    const white = game(["e4", "e5", "Nf3"], "white");
    const black = game(["e4", "e5", "Nf3", "Nc6"], "black");
    const document = documentOf(white, game(["d4", "d5", "c4"], "white"), black);
    const positions = [
        ...buildFromTree(white.root, "white", []),
        ...buildFromTree(black.root, "black", []).map((card) => ({ ...card, weight: 0.7 })),
    ];
    const writeDeck = vi.fn<TimedRunPrepareDeps["writeDeck"]>(async () => undefined);
    await prepareTimedRunWeights({
        files: [{ file: "a", positions, document }],
        referenceDb: database,
        signal: new AbortController().signal,
        deps: { writeDeck, fetchStatistics: async () => e5Stats() },
    });
    const written = new Map(writeDeck.mock.calls[0][1].map((card) => [card.answer, card.weight]));
    expect(written.get("Nf3")).toBe(0.3);
    expect(written.get("e5")).toBe(0.7);
    expect(written.get("Nc6")).toBe(0.7);
});

test("a file without a merged tree asks nothing and gets no weight", async () => {
    const positions = buildFromTree(game(["e4", "e5", "Nf3"], "white").root, "white", []);
    const fetchStatistics = vi.fn(async () => e5Stats());
    const writeDeck = vi.fn(async () => undefined);
    const result = await prepareTimedRunWeights({
        files: [{ file: "a", positions, document: buildDocument("r1", [], "games") }],
        referenceDb: database,
        signal: new AbortController().signal,
        deps: { writeDeck, fetchStatistics },
    });
    expect(result).toEqual({ status: "ready", statsFailed: false });
    expect(fetchStatistics).not.toHaveBeenCalled();
    expect(writeDeck).not.toHaveBeenCalled();
});

test("a failed statistics request reports statsFailed and writes nothing", async () => {
    const tree = game(["e4", "e5", "Nf3"], "white");
    const writeDeck = vi.fn(async () => undefined);
    const result = await prepareTimedRunWeights({
        files: [
            {
                file: "a",
                positions: buildFromTree(tree.root, "white", []),
                document: documentOf(tree),
            },
        ],
        referenceDb: database,
        signal: new AbortController().signal,
        deps: {
            writeDeck,
            fetchStatistics: async () => {
                throw new Error("stats down");
            },
        },
    });
    expect(result).toMatchObject({ status: "ready", statsFailed: true });
    expect(result.status === "ready" && result.statsError).toBeInstanceOf(Error);
    expect(writeDeck).not.toHaveBeenCalled();
});

test("an abort during the request writes nothing", async () => {
    const tree = game(["e4", "e5", "Nf3"], "white");
    const controller = new AbortController();
    const writeDeck = vi.fn(async () => undefined);
    const result = await prepareTimedRunWeights({
        files: [
            {
                file: "a",
                positions: buildFromTree(tree.root, "white", []),
                document: documentOf(tree),
            },
        ],
        referenceDb: database,
        signal: controller.signal,
        deps: {
            writeDeck,
            fetchStatistics: async () => {
                controller.abort();
                throw new DOMException("Cancellation", "AbortError");
            },
        },
    });
    expect(result).toEqual({ status: "aborted" });
    expect(writeDeck).not.toHaveBeenCalled();
});
