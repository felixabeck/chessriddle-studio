import { afterEach, describe, expect, test } from "vitest";
import { defaultTree, type TreeState } from "@/utils/treeReducer";
import { closeTreeStore, createTreeStore, retryTreeStoreStorage, type TreeStore } from "./tree";
import { deserializeStorageValue, serializeStorageValue } from "./debouncedStorage";
import { tabStorage, TREE_STORAGE_VERSION } from "./tabStorage";

const FOOLS_MATE = ["f3", "e5", "g4", "Qh4#"];
const KNIGHTS_OUT_AND_BACK = ["Nf3", "Nf6", "Ng1", "Ng8"];
const REPETITION = [...KNIGHTS_OUT_AND_BACK, ...KNIGHTS_OUT_AND_BACK];
const STALEMATE_IN_ONE = "7k/8/6K1/8/8/8/8/5Q2 w - - 0 1";
const FIFTY_MOVES_IN_ONE = "4k3/8/8/8/8/8/8/R3K3 w - - 99 80";

function play(store: TreeStore, moves: string[]) {
    for (const payload of moves) store.getState().makeMove({ payload });
}
/** A game that ended in mate, as its file holds it. */
function mated(): TreeState {
    const store = createTreeStore();
    play(store, FOOLS_MATE);
    const { root, headers, position, dirty, report } = store.getState();
    return { ...defaultTree(), root, headers, position, dirty, report };
}
const result = (store: TreeStore) => store.getState().headers.result;

const persistedIds: string[] = [];
afterEach(() => {
    for (const id of persistedIds.splice(0)) {
        closeTreeStore(id);
        tabStorage.remove(id);
    }
});

describe("a result Studio wrote by itself", () => {
    test("goes when its final move is deleted, and undo and redo restore both", () => {
        const store = createTreeStore();
        play(store, FOOLS_MATE);
        expect(result(store)).toBe("0-1");

        store.getState().deleteMove();
        expect(result(store)).toBe("*");
        store.getState().undo();
        expect(result(store)).toBe("0-1");
        // Still Studio's own after the undo.
        store.getState().deleteMove();
        expect(result(store)).toBe("*");
        store.getState().undo();
        store.getState().redo();
        expect(result(store)).toBe("*");

        store.getState().makeMove({ payload: "d5" });
        expect(result(store)).toBe("*");
    });

    test.each([
        { edit: "deleteMoves", run: (store: TreeStore) => store.getState().deleteMoves([[0, 0]]) },
        {
            edit: "deleteMovesAfter",
            run: (store: TreeStore) => store.getState().deleteMovesAfter([0]),
        },
        {
            edit: "a variation promoted over it",
            run: (store: TreeStore) => {
                store.getState().goToMove([0]);
                store.getState().makeMove({ payload: "d5" });
                store.getState().promoteVariation([0, 1]);
            },
        },
        {
            edit: "a new start position",
            run: (store: TreeStore) => store.getState().setFen(STALEMATE_IN_ONE),
        },
    ])("goes with $edit", ({ run }) => {
        const store = createTreeStore();
        play(store, FOOLS_MATE);
        run(store);
        expect(result(store)).toBe("*");
    });

    test("stays while the final position is on the main line", () => {
        const store = createTreeStore();
        play(store, REPETITION);
        expect(result(store)).toBe("1/2-1/2");

        // 5. Nf3 repeats a position as well; the result keeps belonging to the first one.
        play(store, ["Nf3", "e6"]);
        store.getState().deleteMove();
        store.getState().setComment("a note");
        expect(result(store)).toBe("1/2-1/2");
        store.getState().deleteMove();
        expect(store.getState().position).toHaveLength(8);
        expect(result(store)).toBe("1/2-1/2");
        store.getState().deleteMove();
        expect(result(store)).toBe("*");
    });

    test("of a second final position on another main line goes with that one", () => {
        const store = createTreeStore();
        play(store, FOOLS_MATE);
        // 1. f3 e5 2. g4 replaced as the main line by 1. f4 e5 2. g4, which ends in the same mate.
        store.getState().goToMove([]);
        store.getState().makeMoves({ payload: ["f4", "e5", "g4", "Qh4#"], mainline: true });
        expect(result(store)).toBe("0-1");
        store.getState().deleteMove();
        expect(result(store)).toBe("*");
    });

    test("of a replaced main line gives way to an unclaimed draw of the new one", () => {
        const store = createTreeStore();
        play(store, FOOLS_MATE);
        store.getState().goToMove([]);
        store.getState().makeMoves({ payload: REPETITION, mainline: true });
        expect(result(store)).toBe("1/2-1/2");
        store.getState().deleteMove();
        expect(result(store)).toBe("*");
    });

    test("becomes the player's when they choose it or edit it with the headers", () => {
        const chosen = createTreeStore();
        play(chosen, FOOLS_MATE);
        chosen.getState().setResult("0-1");
        chosen.getState().deleteMove();
        expect(result(chosen)).toBe("0-1");

        const edited = createTreeStore();
        play(edited, FOOLS_MATE);
        edited.getState().setHeaders({ ...edited.getState().headers, result: "1-0" });
        edited.getState().deleteMove();
        expect(result(edited)).toBe("1-0");

        // Another header leaves it Studio's own.
        const named = createTreeStore();
        play(named, FOOLS_MATE);
        named.getState().setHeaders({ ...named.getState().headers, white: "Someone" });
        named.getState().deleteMove();
        expect(result(named)).toBe("*");
    });

    test("is written over by mate, also after an unclaimed draw", () => {
        const store = createTreeStore();
        play(store, [...REPETITION, ...FOOLS_MATE]);
        expect(result(store)).toBe("0-1");
    });

    test.each([
        {
            install: "another game",
            run: (store: TreeStore, tree: ReturnType<typeof mated>) =>
                store.getState().setState({ ...tree, linkedSource: null }),
        },
        {
            install: "the edited PGN text",
            run: (store: TreeStore, tree: ReturnType<typeof mated>) =>
                store.getState().applyPgnEdit({ ...tree, linkedSource: null }),
        },
        {
            install: "the stored game after a change of its file",
            run: (store: TreeStore, tree: ReturnType<typeof mated>) =>
                store.getState().installStoredGame({ ...tree, linkedSource: null }),
        },
    ])("does not pass to $install", ({ run }) => {
        const store = createTreeStore();
        play(store, FOOLS_MATE);
        run(store, mated());
        expect(result(store)).toBe("0-1");
        store.getState().deleteMove([0, 0, 0, 0]);
        expect(result(store)).toBe("0-1");
    });

    test("is left out of the tab's storage", () => {
        const id = crypto.randomUUID();
        persistedIds.push(id);
        play(createTreeStore(id), FOOLS_MATE);
        tabStorage.flush();
        const payload = deserializeStorageValue<{ state: Record<string, unknown> }>(
            sessionStorage.getItem(id)!,
        )!;
        expect(payload.state).toHaveProperty("headers.result", "0-1");
        expect(payload.state).not.toHaveProperty("ownResultLine");
    });

    test("reads as the file's once its tab is read from storage again", async () => {
        const id = crypto.randomUUID();
        persistedIds.push(id);
        const store = createTreeStore(id);
        play(store, FOOLS_MATE);
        sessionStorage.setItem(
            id,
            serializeStorageValue({ version: TREE_STORAGE_VERSION, state: store.getState() }),
        );
        await retryTreeStoreStorage(id);
        expect(result(store)).toBe("0-1");
        store.getState().deleteMove();
        expect(store.getState().position).toHaveLength(3);
        expect(result(store)).toBe("0-1");
    });
});

describe("a result from the player or the file", () => {
    test("stays when the last move is deleted, also a mate's", () => {
        const store = createTreeStore(undefined, mated());
        expect(result(store)).toBe("0-1");
        // Entered again, the mate confirms the result without making it Studio's own.
        store.getState().goToPrevious();
        store.getState().makeMove({ payload: "Qh4#" });
        store.getState().deleteMove();
        expect(result(store)).toBe("0-1");
    });

    test.each([
        { kind: "a third repetition", fen: undefined, moves: REPETITION },
        { kind: "50 moves", fen: FIFTY_MOVES_IN_ONE, moves: ["Ra2"] },
    ])("is not replaced by $kind, which needs a claim", ({ fen, moves }) => {
        const chosen = createTreeStore(undefined, defaultTree(fen));
        chosen.getState().setResult("1-0");
        play(chosen, moves);
        expect(result(chosen)).toBe("1-0");

        const open = createTreeStore(undefined, defaultTree(fen));
        play(open, moves);
        expect(result(open)).toBe("1/2-1/2");
    });

    test.each([
        { kind: "mate", fen: undefined, moves: FOOLS_MATE, final: "0-1" },
        { kind: "stalemate", fen: STALEMATE_IN_ONE, moves: ["Qf7"], final: "1/2-1/2" },
    ])("is replaced by $kind, which ends the game", ({ fen, moves, final }) => {
        const store = createTreeStore(undefined, defaultTree(fen));
        store.getState().setResult("1-0");
        play(store, moves);
        expect(result(store)).toBe(final);
    });
});

test("a repertoire's tree tab gets no result from a line that ends in mate or a draw", () => {
    for (const moves of [FOOLS_MATE, REPETITION]) {
        const single = createTreeStore();
        expect(single.getState().setEditMode("edit")).toBe(true);
        play(single, moves);
        expect(single.getState().root.children).toHaveLength(1);
        expect(result(single)).toBe("*");

        const batch = createTreeStore();
        batch.getState().setEditMode("edit");
        expect(batch.getState().makeMoves({ payload: moves }).success).toBe(true);
        expect(result(batch)).toBe("*");

        const last = batch.getState().currentNode().move!;
        batch.getState().deleteMove();
        batch.getState().appendMove({ payload: last });
        expect(batch.getState().position).toHaveLength(moves.length);
        expect(result(batch)).toBe("*");
    }
});
