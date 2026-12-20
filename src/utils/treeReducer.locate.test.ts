import { describe, expect, test } from "vitest";
import { createTreeStore } from "@/state/store/tree";
import {
    defaultTree,
    getBoardState,
    getNodeAtPath,
    locateBoardState,
    locatePositionAt,
    pathOfSanLine,
    type TreeNode,
} from "@/utils/treeReducer";

/** Where a line that starts from `fen` can go in the tree now, as the Coach's insert asks it. */
function resolveCoachInsertPath(
    root: Parameters<typeof locateBoardState>[0],
    path: readonly number[],
    fen: string,
) {
    return locateBoardState(root, path, getBoardState(fen))?.position ?? null;
}

function game(fen?: string) {
    const store = createTreeStore();
    store.getState().setState(defaultTree(fen));
    return store;
}

test("the remembered path is used while it still leads to the question's position", () => {
    const store = game();
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
    const { root } = store.getState();
    const fen = getNodeAtPath(root, [0, 0]).fen;
    expect(resolveCoachInsertPath(root, [0, 0], fen)).toEqual([0, 0]);
    // Clocks differ between the stored FEN and the node: the position is what counts.
    expect(resolveCoachInsertPath(root, [0, 0], fen.replace(/ \d+ \d+$/, " 9 30"))).toEqual([0, 0]);
});

test("a path that no longer resolves completely falls back to a search for the position", () => {
    const store = game();
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
    const fen = store.getState().currentNode().fen;
    const path = [...store.getState().position];
    store.getState().deleteMove([0, 0, 0]);
    expect(resolveCoachInsertPath(store.getState().root, path, fen)).toBeNull();

    // The same position is reached again elsewhere in the tree: the line can go there.
    store.getState().goToMove([]);
    store.getState().makeMoves({ payload: ["Nf3", "e5", "e4"] });
    const found = resolveCoachInsertPath(store.getState().root, path, fen);
    expect(found).toEqual([1, 0, 0]);
});

test("a path that resolves to another position is not trusted", () => {
    const store = game();
    store.getState().makeMoves({ payload: ["e4", "e5"] });
    const fen = store.getState().currentNode().fen;
    // The first move is replaced: index 0 now leads somewhere else.
    store.getState().deleteMove([0]);
    store.getState().makeMoves({ payload: ["d4", "d5"] });
    const { root } = store.getState();
    expect(getNodeAtPath(root, [0, 0]).san).toBe("d5");
    expect(resolveCoachInsertPath(root, [0, 0], fen)).toBeNull();
});

test("a game that starts with Black to move resolves like any other", () => {
    const start = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const store = game(start);
    store.getState().makeMoves({ payload: ["e5", "Nf3"] });
    const { root } = store.getState();
    expect(resolveCoachInsertPath(root, [], start)).toEqual([]);
    expect(resolveCoachInsertPath(root, [0, 0], getNodeAtPath(root, [0, 0]).fen)).toEqual([0, 0]);
});

test("a node the caller does not accept is passed over, on the remembered path and in the search", () => {
    const store = game();
    // The same position twice: once as the end of a line, once with a move after it.
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Nc3"] });
    store.getState().goToMove([]);
    store.getState().makeMoves({ payload: ["Nc3", "e5", "Nf3", "Nc6", "e4", "Bc5"] });
    const { root } = store.getState();
    const leaf = getNodeAtPath(root, [0, 0, 0, 0, 0]);
    expect(leaf.children).toHaveLength(0);
    const state = getBoardState(leaf.fen);
    expect(locateBoardState(root, [0, 0, 0, 0, 0], state)?.position).toEqual([0, 0, 0, 0, 0]);
    const continued = locateBoardState(
        root,
        [0, 0, 0, 0, 0],
        state,
        (node) => node.children.length > 0,
    );
    expect(continued?.position).toEqual([1, 0, 0, 0, 0]);
    expect(continued?.node.children[0].san).toBe("Bc5");
});

test("the remembered path wins over an earlier node with the same position", () => {
    const store = game();
    // The same position at the end of two lines; the remembered path is the later one.
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Nc3"] });
    store.getState().goToMove([]);
    store.getState().makeMoves({ payload: ["Nc3", "e5", "Nf3", "Nc6", "e4"] });
    const { root } = store.getState();
    const remembered = [1, 0, 0, 0, 0];
    const node = getNodeAtPath(root, remembered);
    const state = getBoardState(node.fen);
    expect(getBoardState(getNodeAtPath(root, [0, 0, 0, 0, 0]).fen)).toBe(state);

    const found = locateBoardState(root, remembered, state);
    expect(found?.position).toEqual(remembered);
    expect(found?.node).toBe(node);
    // The answer is a path of its own, not the caller's array.
    expect(found?.position).not.toBe(remembered);
});

test("a path that runs past the end of its line is not returned, even where the line ends on the position", () => {
    const store = game();
    store.getState().makeMoves({ payload: ["e4", "e5"] });
    const { root } = store.getState();
    const end = getNodeAtPath(root, [0, 0]);
    expect(end.children).toHaveLength(0);
    // `[0, 0, 7]` no longer resolves; walking it stops on the node the search finds at `[0, 0]`.
    const found = locateBoardState(root, [0, 0, 7], getBoardState(end.fen));
    expect(found?.position).toEqual([0, 0]);
    expect(found?.node).toBe(end);
});

test("a position is found at the half-move asked for, on the main line before a variation", () => {
    const store = game();
    // The knights go out and back, so the starting position stands at half-moves 0 and 4.
    store.getState().makeMoves({ payload: ["Nf3", "Nf6", "Ng1", "Ng8", "e4"] });
    store.getState().goToMove([]);
    store.getState().makeMoves({ payload: ["Nc3", "Nc6", "Nb1", "Nb8", "d4"] });
    const { root } = store.getState();
    expect(locatePositionAt(root, root.fen, 0)).toEqual([]);
    // Both lines hold it at half-move 4.
    expect(locatePositionAt(root, root.fen, 4)).toEqual([0, 0, 0, 0]);
    const variation = [1, 0, 0, 0, 0];
    expect(locatePositionAt(root, getNodeAtPath(root, variation).fen, 5)).toEqual(variation);
    expect(locatePositionAt(root, root.fen, 2)).toBeNull();
    expect(locatePositionAt(root, root.fen, -1)).toBeNull();
});

describe("pathOfSanLine", () => {
    const node = (san: string | null, children: TreeNode[] = []): TreeNode => ({
        ...defaultTree().root,
        san,
        children,
    });
    const root = node(null, [
        node("d4", [node("d5")]),
        node("e4", [node("e5"), node("e5"), node("e5")]),
        node("d4", [node("f5"), node("d5")]),
    ]);

    test("follows the moves, also past a first move held twice that does not go on", () => {
        expect(pathOfSanLine(root, [])).toEqual([]);
        expect(pathOfSanLine(root, ["e4"])).toEqual([1]);
        expect(pathOfSanLine(root, ["d4", "f5"])).toEqual([2, 0]);
        expect(pathOfSanLine(root, ["d4", "c5"])).toBeNull();
    });

    test("takes the preferred one of two places with the same moves while it plays them", () => {
        expect(pathOfSanLine(root, ["d4", "d5"])).toEqual([0, 0]);
        expect(pathOfSanLine(root, ["d4", "d5"], [2, 1])).toEqual([2, 1]);
        expect(pathOfSanLine(root, ["d4", "d5"], [1, 0])).toEqual([0, 0]);
        expect(pathOfSanLine(root, ["d4", "d5"], [2, 0])).toEqual([2, 1]);
        expect(pathOfSanLine(root, ["e4", "e5"], [1, 2])).toEqual([1, 2]);
    });

    test("drops the preferred path below a move that left it", () => {
        expect(pathOfSanLine(root, ["e4", "e5"], [0, 1])).toEqual([1, 0]);
    });
});
