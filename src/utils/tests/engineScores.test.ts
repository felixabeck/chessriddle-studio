import { parseUci } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import { expect, test } from "vitest";
import type { Score } from "@/bindings";
import { createTreeStore } from "@/state/store/tree";
import { defaultTree, getNodeAtPath } from "@/utils/treeReducer";
import { displayedScore } from "../displayedScore";
import { engineScoreKeyAt, MAX_ENGINE_SCORE_KEY_CHARS, withEngineScore } from "../engineScores";

const cp = (value: number): Score => ({ value: { type: "cp", value }, wdl: null });

/** 1. e4 e5 (1... c5) and 1. d4, with a live score on 1. e4 c5. */
function scoredStore() {
    const store = createTreeStore();
    const play = (from: number[], san: string) => {
        store.getState().goToMove(from);
        store.getState().makeMove({ payload: san });
    };
    play([], "e4");
    play([0], "e5");
    play([0], "c5");
    play([], "d4");
    store.getState().goToMove([0, 1]);
    store.getState().setEngineScore(cp(33));
    return store;
}

function shown(store: ReturnType<typeof createTreeStore>, position: number[]) {
    const { root, engineScores } = store.getState();
    return displayedScore(root, engineScores, getNodeAtPath(root, position));
}

test("a live score leaves the tree as it is; a comment replaces it", () => {
    const store = scoredStore();
    const { root } = store.getState();
    store.getState().setEngineScore(cp(34));
    expect(store.getState().root).toBe(root);
    expect(shown(store, [0, 1])).toEqual(cp(34));
    store.getState().setComment("an edit");
    expect(store.getState().root).not.toBe(root);
    expect(shown(store, [0, 1])).toEqual(cp(34));
});

test("a live score stays with its line when a promotion or a deletion moves the path", () => {
    const store = scoredStore();
    store.getState().promoteVariation([0, 1]);
    expect(shown(store, [0, 0])).toEqual(cp(33));
    expect(shown(store, [0, 1])).toBeNull();
    store.getState().promoteVariation([1]);
    expect(shown(store, [1, 0])).toEqual(cp(33));
    expect(shown(store, [0])).toBeNull();
    store.getState().deleteMove([0]);
    expect(shown(store, [0, 0])).toEqual(cp(33));
});

test("scores resolve whatever order they were written in, and only from their start position", () => {
    const store = scoredStore();
    store.getState().goToMove([0]);
    store.getState().setEngineScore(cp(20));
    store.getState().goToStart();
    store.getState().setEngineScore(cp(15));
    expect([[], [0], [0, 0], [0, 1], [1]].map((path) => shown(store, path))).toEqual([
        cp(15),
        cp(20),
        null,
        cp(33),
        null,
    ]);
    const { root, engineScores } = store.getState();
    const other = { ...root, fen: "4k3/8/8/8/8/8/8/4K3 w - - 0 1" };
    expect(displayedScore(other, engineScores, other.children[0])).toBeNull();
});

test("another document starts without the live scores", () => {
    const store = scoredStore();
    const { root, headers, position, dirty, sourceStamp, appendAttempted, report } =
        store.getState();
    store
        .getState()
        .setState({ root, headers, position, dirty, sourceStamp, appendAttempted, report });
    expect(shown(store, [0, 1])).toBeNull();
});

test("undoing an edit keeps the live scores written since", () => {
    const store = scoredStore();
    store.getState().setComment("an edit");
    store.getState().setEngineScore(cp(50));
    store.getState().undo();
    expect(store.getState().currentNode().comment).toBe("");
    expect(shown(store, [0, 1])).toEqual(cp(50));
    store.getState().redo();
    expect(shown(store, [0, 1])).toEqual(cp(50));
});

type Store = ReturnType<typeof createTreeStore>;
test.each([
    {
        edit: "a new start position",
        apply: (store: Store) => store.getState().setFen("4k3/8/8/8/8/8/8/4K3 w - - 0 1"),
    },
    {
        edit: "the game edited as PGN text",
        apply: (store: Store) => {
            const root = { ...store.getState().root, comment: "edited" };
            store.getState().applyPgnEdit({ ...defaultTree(), root });
        },
    },
])("$edit drops the live scores, its undo brings them back", ({ apply }) => {
    const store = scoredStore();
    apply(store);
    expect(store.getState().engineScores).toBeUndefined();
    store.getState().undo();
    expect(shown(store, [0, 1])).toEqual(cp(33));
    store.getState().redo();
    expect(store.getState().engineScores).toBeUndefined();
});

test("a live score survives castling again in the other move encoding", () => {
    const store = createTreeStore();
    store.getState().setFen("4k3/8/8/8/8/8/8/4K2R w K - 0 1");
    store.getState().makeMove({ payload: parseUci("e1g1")! });
    store.getState().setEngineScore(cp(500));
    store.getState().deleteMove();
    store.getState().makeMove({ payload: parseUci("e1h1")! });
    expect(store.getState().currentNode().san).toBe("O-O");
    expect(shown(store, [0])).toEqual(cp(500));
});

test("the oldest scores go first when the keys exceed the bound", () => {
    const long = "x".repeat(MAX_ENGINE_SCORE_KEY_CHARS / 2);
    let scores = withEngineScore(undefined, `${long}a`.slice(1), cp(1));
    scores = withEngineScore(scores, `${long}b`.slice(1), cp(2));
    // Written again, the first is the newest.
    scores = withEngineScore(scores, `${long}a`.slice(1), cp(3));
    scores = withEngineScore(scores, "c", cp(4));
    expect(Object.values(scores)).toEqual([cp(3), cp(4)]);
});

test("the key names the start position and the moves", () => {
    const store = scoredStore();
    expect(engineScoreKeyAt(store.getState().root, [0, 1])).toBe(`${INITIAL_FEN}>e4>c5`);
});
