import { parseUci } from "chessops";
import { produce } from "immer";
import { afterEach, describe, expect, test } from "vitest";
import type { GameAnalysis } from "@/bindings";
import { defaultTree, getBoardState, getNodeAtPath } from "@/utils/treeReducer";
import {
    closeTreeStore,
    createTreeStore,
    READ_ACCESS,
    type ReadTakeBackPoint,
    retryTreeStoreStorage,
    type TreeStore,
    type TreeStoreState,
} from "./tree";
import { tabStorage } from "./tabStorage";

const persistedIds: string[] = [];

afterEach(() => {
    for (const id of persistedIds.splice(0)) {
        closeTreeStore(id);
        tabStorage.remove(id);
    }
});

/**
 * 1. e4 e5 2. Nf3 (2. Bc4) Nc6, and 1. d4 at the root: a repertoire with side lines, saved and
 * shown in Read at 1... e5.
 */
function readRepertoire(): TreeStore {
    const store = createTreeStore();
    const state = store.getState();
    state.makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6"] });
    state.goToMove([0, 0]);
    state.makeMove({ payload: "Bc4" });
    state.goToMove([]);
    state.makeMove({ payload: "d4" });
    state.setGameEnd([0, 0, 0, 0]);
    state.goToMove([0, 0]);
    // Shapes on the cursor's node, so clearing them would be an edit.
    state.setShapes([{ orig: "e2", dest: "e4", brush: "green" }]);
    // A Coach comment on the cursor's node, so removing or moving it would be an edit.
    store.setState(
        produce((draft: TreeStoreState) => {
            getNodeAtPath(draft.root, [0, 0]).coachComment = "From the Coach";
        }),
    );
    state.save();
    expect(store.getState().setEditMode("read")).toBe(true);
    return store;
}

function documentOf(state: TreeStoreState) {
    return { root: state.root, headers: state.headers, dirty: state.dirty, history: state.history };
}

const refusedReport = {} as GameAnalysis;

/** One call of every action Read refuses, on the store of `readRepertoire`. */
const EDIT_CALLS: Record<string, (state: TreeStoreState) => unknown> = {
    appendMove: (state) => state.appendMove({ payload: parseUci("f1b5")! }),
    setFen: (state) => state.setFen("8/8/8/8/8/8/8/K6k w - - 0 1"),
    applyPgnEdit: (state) => state.applyPgnEdit({ ...defaultTree(), linkedSource: null }),
    promoteVariation: (state) => state.promoteVariation([0, 0, 1]),
    promoteToMainline: (state) => state.promoteToMainline([0, 0, 1]),
    continueScoresheet: (state) => state.continueScoresheet(),
    fixScoresheetStop: (state) => state.fixScoresheetStop("e4"),
    setStart: (state) => state.setStart([0]),
    setAnnotation: (state) => state.setAnnotation("!"),
    setClock: (state) => state.setClock(30),
    setComment: (state) => state.setComment("A comment"),
    deleteCoachComment: (state) => state.deleteCoachComment(),
    moveCoachCommentToNote: (state) => state.moveCoachCommentToNote(),
    setStartingComment: (state) => {
        // 2. Bc4 starts a side line, so it takes a comment before its move.
        state.goToMove([0, 0, 1]);
        state.setStartingComment("Before");
    },
    toggleDiagram: (state) => state.toggleDiagram([0]),
    setGameEnd: (state) => state.setGameEnd([0, 0]),
    clearGameEnd: (state) => state.clearGameEnd(),
    setTermination: (state) => state.setTermination("Time"),
    setHeaders: (state) => state.setHeaders({ ...state.headers, white: "Someone" }),
    setResult: (state) => state.setResult("1-0"),
    setShapes: (state) => state.setShapes([{ orig: "d2", dest: "d4", brush: "red" }]),
    applyReport: (state) =>
        state.applyReport(refusedReport, {
            operationId: "x",
            documentId: state.documentId,
        } as never),
    applyStoredReview: (state) => state.applyStoredReview({} as never, {} as never),
    clearShapes: (state) => state.clearShapes(),
    clearUnsureMark: (state) => state.clearUnsureMark(),
    clearScoresheetLayout: (state) => state.clearScoresheetLayout(),
};

describe("Read mode", () => {
    test("every edit action outside the allow-list leaves document, unsaved flag and history alone", () => {
        const refused = Object.entries(READ_ACCESS)
            .filter(([, access]) => access === "edit")
            .map(([name]) => name)
            .sort();
        expect(Object.keys(EDIT_CALLS).sort()).toEqual(refused);

        // The same calls in Edit change the document, so the assertions below are not vacuous.
        const edited = Object.entries(EDIT_CALLS).filter(([, call]) => {
            const store = readRepertoire();
            store.getState().setEditMode("edit");
            const before = documentOf(store.getState());
            call(store.getState());
            const after = documentOf(store.getState());
            return after.root !== before.root || after.headers !== before.headers || after.dirty;
        });
        // These need a scoresheet review or a finished report to change anything; the table
        // still classifies them, and the loop below checks that Read leaves them without effect.
        expect(
            Object.keys(EDIT_CALLS).filter((name) => !edited.some(([edit]) => edit === name)),
        ).toEqual([
            "continueScoresheet",
            "fixScoresheetStop",
            "applyReport",
            "applyStoredReview",
            "clearUnsureMark",
            "clearScoresheetLayout",
        ]);

        const refusedValues: Record<string, unknown> = {};
        for (const [name, call] of Object.entries(EDIT_CALLS)) {
            const store = readRepertoire();
            const before = documentOf(store.getState());
            refusedValues[name] = call(store.getState());
            expect({ name, document: documentOf(store.getState()) }).toEqual({
                name,
                document: before,
            });
            expect({ name, sameRoot: store.getState().root === before.root }).toEqual({
                name,
                sameRoot: true,
            });
        }
        expect(refusedValues.applyReport).toBe(false);
        expect(refusedValues.applyStoredReview).toBe(false);
    });

    test("commands change the repertoire in Read and can be undone and redone", () => {
        const store = readRepertoire();
        store.getState().deleteMove([1]);
        expect(store.getState().root.children.map((child) => child.san)).toEqual(["e4"]);
        expect(store.getState().dirty).toBe(true);
        store.getState().undo();
        expect(store.getState().root.children.map((child) => child.san)).toEqual(["e4", "d4"]);
        store.getState().redo();
        expect(store.getState().root.children.map((child) => child.san)).toEqual(["e4"]);

        store.getState().setPositionName([0], "King's pawn");
        expect(store.getState().getNode([0])?.positionName).toBe("King's pawn");
        expect(store.getState().deleteMoves([[0, 0, 1]])).toBe(1);
    });

    test("setFolderMarks is a command in Read: one undo step, all or nothing", () => {
        const store = readRepertoire();
        const steps = store.getState().history.past.length;
        const folders = () => [
            store.getState().getNode([0])?.folder,
            store.getState().getNode([1])?.folder,
        ];
        const refused = (changes: Parameters<TreeStoreState["setFolderMarks"]>[0]) => {
            store.getState().setFolderMarks(changes);
            expect(folders()).toEqual([undefined, undefined]);
            expect(store.getState().dirty).toBe(false);
            expect(store.getState().history.past).toHaveLength(steps);
        };
        // A stale or empty path, or an invalid mark, refuses the whole change.
        refused([
            { path: [0], folder: "Smith" },
            { path: [5, 0], folder: "Smith" },
        ]);
        refused([
            { path: [0], folder: "Smith" },
            { path: [], folder: "Smith" },
        ]);
        refused([{ path: [0], folder: "Main" }]);
        refused([{ path: [0], folder: "a  b" }]);
        refused([]);

        store.getState().setFolderMarks([
            { path: [0], folder: "Smith" },
            { path: [1], folder: "" },
        ]);
        expect(folders()).toEqual(["Smith", ""]);
        expect(store.getState().dirty).toBe(true);
        expect(store.getState().history.past).toHaveLength(steps + 1);
        // Setting the same marks again changes nothing.
        store.getState().setFolderMarks([{ path: [0], folder: "Smith" }]);
        expect(store.getState().history.past).toHaveLength(steps + 1);
        store.getState().setFolderMarks([{ path: [1], folder: undefined }]);
        expect(folders()).toEqual(["Smith", undefined]);
        store.getState().undo();
        expect(folders()).toEqual(["Smith", ""]);
        store.getState().undo();
        expect(folders()).toEqual([undefined, undefined]);
    });

    test("an edit made in Edit is neither undone nor redone in Read, a command made before it is", () => {
        const store = readRepertoire();
        store.getState().deleteMove([1]);
        store.getState().setEditMode("edit");
        store.getState().setComment("Edit-mode comment");
        store.getState().save();
        store.getState().setEditMode("read");
        const before = documentOf(store.getState());
        store.getState().undo();
        expect(documentOf(store.getState())).toEqual(before);

        // Undone in Edit, the comment is the next redo: Read refuses it too.
        store.getState().setEditMode("edit");
        store.getState().undo();
        store.getState().save();
        store.getState().setEditMode("read");
        const undone = documentOf(store.getState());
        store.getState().redo();
        expect(documentOf(store.getState())).toEqual(undone);

        store.getState().undo();
        expect(store.getState().root.children.map((child) => child.san)).toEqual(["e4", "d4"]);
    });

    test("a move the repertoire holds moves the cursor and nothing else", () => {
        const store = readRepertoire();
        const before = documentOf(store.getState());
        store.getState().makeMove({ payload: "Bc4" });
        expect(store.getState().position).toEqual([0, 0, 1]);
        store.getState().goToMove([0, 0]);
        store.getState().makeMoves({ payload: ["Nf3", "Nc6"] });
        expect(store.getState().position).toEqual([0, 0, 0, 0]);
        expect(documentOf(store.getState())).toEqual(before);
        expect(store.getState().readRefusal).toBeNull();
    });

    test("a held move that would end the game adjudicates nothing in Read", () => {
        const store = createTreeStore();
        store.getState().makeMoves({ payload: ["f3", "e5", "g4"] });
        store.getState().goToMove([0, 0, 0]);
        store.getState().makeMove({ payload: "Qh4#" });
        store.getState().goToMove([0, 0, 0]);
        store.getState().setResult("*");
        // The mate ends the main line and the result was reset to "*": in Edit, playing it again
        // would adjudicate 0-1.
        store.getState().save();
        store.getState().setEditMode("read");
        const before = documentOf(store.getState());
        store.getState().makeMove({ payload: "Qh4#" });
        expect(store.getState().position).toEqual([0, 0, 0, 0]);
        expect(documentOf(store.getState())).toEqual(before);
        expect(store.getState().headers.result).toBe("*");
    });

    test("an unknown move is refused, recorded for the notice and adds no node", () => {
        const store = readRepertoire();
        const before = documentOf(store.getState());
        store.getState().makeMove({ payload: "Qh5" });
        expect(documentOf(store.getState())).toEqual(before);
        expect(store.getState().position).toEqual([0, 0]);
        expect(store.getState().readRefusal).toMatchObject({
            position: [0, 0],
            missing: 0,
            missingSan: "Qh5",
        });
        // Moving the cursor ends the refusal.
        store.getState().goToMove([0]);
        expect(store.getState().readRefusal).toBeNull();
    });

    test("a call whose second move is missing moves nothing and names that move", () => {
        const store = readRepertoire();
        store.getState().goToMove([]);
        const result = store.getState().makeMoves({ payload: ["e4", "c5"] });
        expect(result.success).toBe(false);
        expect(store.getState().position).toEqual([]);
        expect(store.getState().readRefusal).toMatchObject({
            position: [],
            missing: 1,
            missingSan: "c5",
        });
        expect(store.getState().readRefusal?.moves).toHaveLength(2);
    });

    test("an illegal move records no refusal", () => {
        const store = readRepertoire();
        store.getState().makeMove({ payload: parseUci("e2e4")! });
        store.getState().makeMove({ payload: "Ke3" });
        expect(store.getState().readRefusal).toBeNull();
        expect(store.getState().position).toEqual([0, 0]);
    });

    test("a move held only after another move order is followed, not refused", () => {
        const store = createTreeStore();
        store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] });
        store.getState().goToMove([]);
        store.getState().makeMoves({ payload: ["Nf3", "Nc6", "e4", "e5"] });
        store.getState().save();
        store.getState().setEditMode("read");
        store.getState().makeMove({ payload: "Bb5" });
        expect(store.getState().readRefusal).toBeNull();
        expect(store.getState().position).toEqual([0, 0, 0, 0, 0]);
        expect(store.getState().dirty).toBe(false);
        // The step went through the transposition, so the left arrow goes back along it.
        store.getState().goToPrevious();
        expect(store.getState().position).toEqual([1, 0, 0, 0]);
    });

    test("a move held at another occurrence is followed although the cursor's node has moves", () => {
        const store = createTreeStore();
        store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] });
        store.getState().goToMove([]);
        store.getState().makeMoves({ payload: ["Nf3", "Nc6", "e4", "e5", "Bc4"] });
        store.getState().save();
        store.getState().setEditMode("read");
        store.getState().goToMove([1, 0, 0, 0]);
        store.getState().makeMove({ payload: "Bb5" });
        expect(store.getState().readRefusal).toBeNull();
        expect(store.getState().position).toEqual([0, 0, 0, 0, 0]);
        expect(
            store.getState().root.children[1].children[0].children[0].children[0].children,
        ).toHaveLength(1);
        expect(store.getState().dirty).toBe(false);
        store.getState().goToPrevious();
        expect(store.getState().position).toEqual([1, 0, 0, 0]);
    });

    test("during a drill a move held only at another occurrence is refused", () => {
        const store = createTreeStore();
        store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] });
        store.getState().goToMove([]);
        store.getState().makeMoves({ payload: ["Nf3", "Nc6", "e4", "e5", "Bc4"] });
        store.getState().save();
        store.getState().setEditMode("read");
        store.getState().goToMove([1, 0, 0, 0]);
        store.getState().setPracticePath([1, 0, 0, 0, 0]);
        store.getState().makeMove({ payload: "Bb5" });
        expect(store.getState().readRefusal?.missingSan).toBe("Bb5");
        expect(store.getState().position).toEqual([1, 0, 0, 0]);
    });

    test("an undone command clears a refusal it made out of date", () => {
        const store = readRepertoire();
        store.getState().deleteMove([0, 0, 1]);
        store.getState().makeMove({ payload: "Bc4" });
        expect(store.getState().readRefusal?.missingSan).toBe("Bc4");
        store.getState().undo();
        expect(store.getState().readRefusal).toBeNull();
    });

    test("while a command is being saved, commands, undo, redo and a mode change are refused", () => {
        const store = readRepertoire();
        // Two commands, the second undone: Read could undo the first and redo the second.
        store.getState().deleteMove([1]);
        store.getState().deleteMove([0, 0, 1]);
        store.getState().undo();
        expect(store.getState().history.future).toHaveLength(1);
        expect(store.getState().getNode([0, 0, 1])?.san).toBe("Bc4");
        const token = store.getState().beginReadCommandSave();
        expect(token).not.toBeNull();
        expect(store.getState().beginReadCommandSave()).toBeNull();
        const before = documentOf(store.getState());
        const state = store.getState();
        state.deleteMove([0, 0, 1]);
        expect(state.deleteMoves([[0, 0, 0]])).toBe(0);
        state.deleteVariation([0, 0, 1]);
        state.deleteMovesAfter([0]);
        state.setPositionName([0], "Name");
        expect(documentOf(store.getState())).toEqual(before);
        // Each alone, so an undo and a redo cannot cancel each other out.
        state.undo();
        expect(documentOf(store.getState())).toEqual(before);
        state.redo();
        expect(documentOf(store.getState())).toEqual(before);
        expect(store.getState().setEditMode("edit")).toBe(false);
        expect(store.getState().editMode).toBe("read");
        store.getState().endReadCommandSave(token!);
        expect(store.getState().setEditMode("edit")).toBe(true);
    });

    test("each command runs in Read once no save is pending", () => {
        for (const run of [
            (state: TreeStoreState) => state.deleteVariation([0, 0, 1]),
            (state: TreeStoreState) => state.deleteMovesAfter([0]),
        ]) {
            const store = readRepertoire();
            const before = store.getState().root;
            run(store.getState());
            expect(store.getState().root).not.toBe(before);
            expect(store.getState().dirty).toBe(true);
        }
    });

    test("a take-back restores the document, cursor, drill and history, keeping the orientation", () => {
        const store = readRepertoire();
        store.getState().setPracticePath([1]);
        const state = store.getState();
        const before: ReadTakeBackPoint = {
            documentId: state.documentId,
            root: state.root,
            headers: state.headers,
            position: state.position,
            practicePath: state.practicePath,
            history: state.history,
            dirty: state.dirty,
        };
        store.getState().deleteMove([0]);
        expect(store.getState().practicePath).toEqual([0]);
        // The board was flipped meanwhile (a view choice, outside the document).
        store.setState({ headers: { ...store.getState().headers, orientation: "black" } });
        const token = store.getState().beginReadCommandSave()!;
        expect(store.getState().takeBackReadCommand(token + 1, before)).toBe(false);
        expect(store.getState().takeBackReadCommand(token, before)).toBe(true);
        expect(store.getState().root).toBe(before.root);
        expect(store.getState().position).toEqual([0, 0]);
        expect(store.getState().practicePath).toEqual([1]);
        expect(store.getState().history).toBe(before.history);
        expect(store.getState().headers.orientation).toBe("black");
        expect(store.getState().dirty).toBe(false);
        expect(store.getState().readCommandSave).toBeNull();
    });

    test("a take-back is refused after another document, a reload or leaving Read", () => {
        const takeBackAfter = (change: (store: TreeStore) => void) => {
            const store = readRepertoire();
            const before: ReadTakeBackPoint = { ...store.getState() };
            store.getState().deleteMove([1]);
            const token = store.getState().beginReadCommandSave()!;
            change(store);
            return store.getState().takeBackReadCommand(token, before);
        };
        expect(takeBackAfter((store) => store.getState().setState(other()))).toBe(false);
        // A reload of the same game keeps the document's identity but ends the save.
        expect(
            takeBackAfter((store) => {
                const reloaded = { ...other(), root: store.getState().root };
                store.getState().installStoredGame(reloaded);
            }),
        ).toBe(false);
        expect(takeBackAfter((store) => store.setState({ editMode: "edit" }))).toBe(false);
    });

    test("a stale end of a save does not end the next one", () => {
        const store = readRepertoire();
        store.getState().deleteMove([1]);
        const first = store.getState().beginReadCommandSave()!;
        store.getState().installStoredGame({ ...other(), root: store.getState().root });
        const second = store.getState().beginReadCommandSave()!;
        store.getState().endReadCommandSave(first);
        expect(store.getState().readCommandSave).toBe(second);
    });

    test("a tree tab's reload of its own file keeps the document though the main line grew (f-20261212-07)", () => {
        const store = readRepertoire();
        const documentId = store.getState().documentId;
        // The file gained a game that extends the main line: another game for the store's rule.
        const longer = createTreeStore(undefined, { ...other(), root: store.getState().root });
        longer.getState().goToMove([0, 0, 0, 0]);
        expect(longer.getState().makeMoves({ payload: ["Bb5"] }).success).toBe(true);
        const reloaded = { ...other(), root: longer.getState().root };
        store.getState().installStoredGame(reloaded, { sameDocument: true });
        expect(store.getState().documentId).toBe(documentId);
        expect(
            store.getState().root.children[0].children[0].children[0].children[0].children,
        ).toHaveLength(1);
        // Without the option the longer main line is another game: a new document.
        const plain = readRepertoire();
        const plainId = plain.getState().documentId;
        plain.getState().installStoredGame({ ...other(), root: longer.getState().root });
        expect(plain.getState().documentId).not.toBe(plainId);
        // A tree that now starts from another position is another document, cursor at its start.
        const moved = readRepertoire();
        const movedId = moved.getState().documentId;
        const later = defaultTree("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2");
        moved
            .getState()
            .installStoredGame(
                { ...other(), root: later.root, position: [] },
                { sameDocument: true },
            );
        expect(moved.getState().documentId).not.toBe(movedId);
        expect(moved.getState().position).toEqual([]);
    });

    test("a save starts only in Read", () => {
        const store = readRepertoire();
        store.getState().setEditMode("edit");
        expect(store.getState().beginReadCommandSave()).toBeNull();
    });
});

function other() {
    return { ...defaultTree(), linkedSource: null };
}

describe("right arrow in Read", () => {
    function forkAtRoot() {
        const store = createTreeStore();
        for (const san of ["e4", "d4", "c4"]) {
            store.getState().goToMove([]);
            store.getState().makeMove({ payload: san });
        }
        store.getState().goToMove([]);
        store.getState().save();
        return store;
    }
    const rootBoard = getBoardState(defaultTree().root.fen);

    test("without a drill follows the most played move although it is not the first", () => {
        const store = forkAtRoot();
        store.getState().setEditMode("read");
        store
            .getState()
            .setNextMoveFigures({ boardState: rootBoard, games: { e4: 5, d4: 9, c4: 2 } });
        store.getState().goToNext();
        expect(store.getState().position).toEqual([1]);
    });

    test("takes the first move when the figures belong to another position", () => {
        const store = forkAtRoot();
        store.getState().setEditMode("read");
        store.getState().setNextMoveFigures({ boardState: "other", games: { d4: 9 } });
        store.getState().goToNext();
        expect(store.getState().position).toEqual([0]);
    });

    test("during a drill follows the drill's path", () => {
        const store = forkAtRoot();
        store.getState().setEditMode("read");
        store
            .getState()
            .setNextMoveFigures({ boardState: rootBoard, games: { e4: 5, d4: 1, c4: 9 } });
        store.getState().setPracticePath([1]);
        store.getState().goToNext();
        expect(store.getState().position).toEqual([1]);
    });

    test("in Edit takes the first move as before", () => {
        const store = forkAtRoot();
        store.getState().setEditMode("edit");
        store.getState().setNextMoveFigures({ boardState: rootBoard, games: { d4: 9 } });
        store.getState().goToNext();
        expect(store.getState().position).toEqual([0]);
    });
});

describe("session-only state", () => {
    test("the mode, refusal, figures and save flag are never written to tab storage", () => {
        const id = crypto.randomUUID();
        persistedIds.push(id);
        const store = createTreeStore(id);
        store.getState().makeMove({ payload: "e4" });
        store.getState().save();
        store.getState().setEditMode("read");
        store.getState().makeMove({ payload: "e5" });
        store.getState().setNextMoveFigures({ boardState: "b", games: { e5: 1 } });
        tabStorage.flush();
        const stored = tabStorage.read<Record<string, unknown>>(id)?.state;
        expect(stored).toBeDefined();
        const sessionFields = ["editMode", "readRefusal", "nextMoveFigures", "readCommandSave"];
        expect(Object.keys(stored ?? {}).filter((key) => sessionFields.includes(key))).toEqual([]);
        closeTreeStore(id);
        const restored = createTreeStore(id);
        expect(restored.getState().editMode).toBeNull();
        expect(restored.getState().readRefusal).toBeNull();
        expect(getNodeAtPath(restored.getState().root, [0]).san).toBe("e4");
    });

    test("a change after the tab closed writes no orphan tree", () => {
        const id = crypto.randomUUID();
        persistedIds.push(id);
        const store = createTreeStore(id);
        store.getState().makeMove({ payload: "e4" });
        tabStorage.flush();
        expect(sessionStorage.getItem(id)).not.toBeNull();
        // The close order of a tab: its storage is reclaimed, then its store is closed, then
        // its panels unmount and clear their session fields.
        tabStorage.remove(id);
        closeTreeStore(id);
        store.getState().setNextMoveFigures(null);
        store.getState().endReadCommandSave(0);
        tabStorage.flush();
        expect(sessionStorage.getItem(id)).toBeNull();
    });

    test("a rehydrated tree leaves the mode undecided, so its arrival is no Read command", async () => {
        const id = crypto.randomUUID();
        persistedIds.push(id);
        const store = createTreeStore(id);
        store.getState().makeMove({ payload: "e4" });
        tabStorage.flush();
        const stored = sessionStorage.getItem(id);
        expect(stored).not.toBeNull();
        store.getState().save();
        store.getState().goToMove([]);
        store.getState().deleteMove([0]);
        store.getState().save();
        expect(store.getState().setEditMode("read")).toBe(true);
        const seen: (string | null)[] = [];
        const unsubscribe = store.subscribe((state, previous) => {
            if (state.root !== previous.root) seen.push(state.editMode);
        });
        tabStorage.flush();
        sessionStorage.setItem(id, stored!);
        await retryTreeStoreStorage(id);
        unsubscribe();
        expect(store.getState().dirty).toBe(true);
        expect(getNodeAtPath(store.getState().root, [0]).san).toBe("e4");
        expect(seen).toEqual([null]);
        expect(store.getState().editMode).toBeNull();
    });
});
