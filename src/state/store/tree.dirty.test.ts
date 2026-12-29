import { parseUci } from "chessops";
import { produce } from "immer";
import { describe, expect, test } from "vitest";
import { defaultTree, getNodeAtPath } from "@/utils/treeReducer";
import { createTreeStore, type TreeStore, type TreeStoreState, UNDOABLE_EDITS } from "./tree";

type Edit = (typeof UNDOABLE_EDITS)[number];
type Call = (state: TreeStoreState) => unknown;

/**
 * 1. e4 e5 2. Nf3 (2. Bc4) Nc6 and 1. d4, saved, with one of everything an edit can write on the
 * cursor's move 1... e5. The game ends at 2... Nc6.
 */
function savedGame(): TreeStore {
    const store = createTreeStore();
    const state = store.getState();
    state.makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6"] });
    state.goToMove([0, 0]);
    state.makeMove({ payload: "Bc4" });
    state.setStartingComment("Before");
    state.goToMove([]);
    state.makeMove({ payload: "d4" });
    state.setGameEnd([0, 0, 0, 0]);
    state.setTermination("Normal");
    state.setStart([0]);
    state.setPositionName([0], "King's pawn");
    state.setPositionName([1], "Queen's pawn");
    state.setPositionOrder([[1], [0]]);
    state.setFolderMarks([{ path: [0], folder: "Open games" }]);
    state.goToMove([0, 0]);
    state.setComment("A comment");
    state.setClock(5400);
    state.setShapes([{ orig: "e2", dest: "e4", brush: "green" }]);
    store.setState(
        produce((draft: TreeStoreState) => {
            getNodeAtPath(draft.root, [0, 0]).coachComment = "From the Coach";
        }),
    );
    state.save();
    return store;
}

const atRoot =
    (call: Call): Call =>
    (state) => {
        state.goToMove([]);
        return call(state);
    };
const inLine =
    (call: Call): Call =>
    (state) => {
        state.goToMove([0, 0, 1]);
        return call(state);
    };

test("a repertoire's tree takes no other start position, in its place no empty tree", () => {
    const store = savedGame();
    const { fen } = store.getState().root;
    const starts: Call[] = [
        (state) => state.setFen(fen),
        (state) => state.setFen("8/8/8/8/8/8/8/K6k w - - 0 1"),
        (state) => state.setHeaders({ ...state.headers, fen: fen.replace("0 1", "3 7") }),
    ];
    store.getState().setEditMode("edit");
    const { root, headers } = store.getState();
    for (const start of starts) {
        start(store.getState());
        expect(store.getState().root).toBe(root);
        expect(store.getState().headers).toBe(headers);
        expect(store.getState().dirty).toBe(false);
    }
    // The tree's own FEN is no other start, and a game takes each of them.
    store.getState().setHeaders({ ...headers, orientation: "black" });
    expect(store.getState().headers.orientation).toBe("black");
    for (const start of starts) {
        const game = savedGame();
        start(game.getState());
        expect(game.getState().root.children).toEqual([]);
    }
});

/** Calls that change nothing. `setFen` and `applyPgnEdit` always install another document. */
const WITHOUT_EFFECT: Record<Exclude<Edit, "setFen" | "applyPgnEdit">, Call> = {
    makeMove: (state) => state.makeMove({ payload: "Nf3" }),
    appendMove: (state) => state.appendMove({ payload: parseUci("a1a8")! }),
    makeMoves: (state) => state.makeMoves({ payload: ["Nf3", "Nc6"] }),
    addReadMoves: (state) => state.addReadMoves("line"),
    deleteMove: atRoot((state) => state.deleteMove()),
    deleteMoves: (state) => state.deleteMoves([[], [7]]),
    deleteVariation: (state) => state.deleteVariation([0, 0]),
    deleteMovesAfter: (state) => state.deleteMovesAfter([0, 0, 1]),
    promoteVariation: (state) => state.promoteVariation([0, 0]),
    promoteToMainline: (state) => state.promoteToMainline([0, 0]),
    continueScoresheet: (state) => state.continueScoresheet(),
    fixScoresheetStop: (state) => state.fixScoresheetStop("e4"),
    setStart: (state) => state.setStart([0]),
    setAnnotation: atRoot((state) => state.setAnnotation("!")),
    setClock: (state) => state.setClock(5400),
    setComment: (state) => state.setComment("A comment"),
    deleteCoachComment: atRoot((state) => state.deleteCoachComment()),
    moveCoachCommentToNote: atRoot((state) => state.moveCoachCommentToNote()),
    setStartingComment: inLine((state) => state.setStartingComment("Before")),
    toggleDiagram: (state) => state.toggleDiagram([7]),
    setGameEnd: (state) => state.setGameEnd([0, 0, 0, 0]),
    clearGameEnd: (state) => {
        state.clearGameEnd();
        state.save();
        state.clearGameEnd();
    },
    setTermination: (state) => state.setTermination("Normal"),
    setHeaders: (state) =>
        state.setHeaders({ ...state.headers, start: [0], fen: state.headers.fen }),
    setResult: (state) => state.setResult("*"),
    finishGame: (state) => state.finishGame("*", "Normal"),
    setShapes: (state) => state.setShapes([{ orig: "e2", dest: "e4", brush: "green" }]),
    applyReport: (state) => state.applyReport({} as never, { operationId: "another" } as never),
    saveShownReview: (state) => state.saveShownReview(),
    clearShapes: atRoot((state) => state.clearShapes()),
    setPositionName: (state) => state.setPositionName([0], "King's pawn"),
    setPositionOrder: (state) => state.setPositionOrder([[1], [0]]),
    setFolderMarks: (state) => state.setFolderMarks([{ path: [0], folder: "Open games" }]),
    setTrainingPaused: (state) => state.setTrainingPaused([0], false),
    setTrainingPauses: (state) => state.setTrainingPauses([{ path: [0], paused: false }]),
};

/**
 * Calls that change the game. The four left out need a scoresheet review or a report; their own
 * tests check the unsaved flag.
 */
const WITH_EFFECT: Record<
    Exclude<Edit, "continueScoresheet" | "fixScoresheetStop" | "applyReport" | "saveShownReview">,
    Call
> = {
    setFen: (state) => state.setFen("8/8/8/8/8/8/8/K6k w - - 0 1"),
    applyPgnEdit: (state) => state.applyPgnEdit({ ...defaultTree(), linkedSource: null }),
    makeMove: (state) => state.makeMove({ payload: "d4" }),
    appendMove: (state) => state.appendMove({ payload: parseUci("f1b5")! }),
    makeMoves: (state) => state.makeMoves({ payload: ["Nf3", "Nf6"] }),
    addReadMoves: (state) => {
        state.setEditMode("read");
        state.makeMove({ payload: "a3" });
        return state.addReadMoves("line");
    },
    deleteMove: (state) => state.deleteMove(),
    deleteMoves: (state) => state.deleteMoves([[1]]),
    deleteVariation: (state) => state.deleteVariation([0, 0, 1]),
    deleteMovesAfter: (state) => state.deleteMovesAfter([0, 0]),
    promoteVariation: (state) => state.promoteVariation([0, 0, 1]),
    promoteToMainline: (state) => state.promoteToMainline([0, 0, 1]),
    setStart: (state) => state.setStart([0, 0]),
    setAnnotation: (state) => state.setAnnotation("!"),
    setClock: (state) => state.setClock(5300),
    setComment: (state) => state.setComment("Another"),
    deleteCoachComment: (state) => state.deleteCoachComment(),
    moveCoachCommentToNote: (state) => state.moveCoachCommentToNote(),
    setStartingComment: inLine((state) => state.setStartingComment("Changed")),
    toggleDiagram: (state) => state.toggleDiagram([0]),
    setGameEnd: (state) => state.setGameEnd([0, 0]),
    clearGameEnd: (state) => state.clearGameEnd(),
    setTermination: (state) => state.setTermination("Time forfeit"),
    setHeaders: (state) => state.setHeaders({ ...state.headers, white: "Someone" }),
    setResult: (state) => state.setResult("1-0"),
    finishGame: (state) => state.finishGame("1-0", "Time forfeit"),
    setShapes: (state) => state.setShapes([]),
    clearShapes: (state) => state.clearShapes(),
    setPositionName: (state) => state.setPositionName([0], "Renamed"),
    setPositionOrder: (state) => state.setPositionOrder([[0], [1]]),
    setFolderMarks: (state) => state.setFolderMarks([{ path: [0], folder: undefined }]),
    setTrainingPaused: (state) => state.setTrainingPaused([0], true),
    setTrainingPauses: (state) => state.setTrainingPauses([{ path: [0], paused: true }]),
};

describe("the unsaved flag of an edit", () => {
    test.each(Object.entries(WITHOUT_EFFECT))(
        "%s without effect leaves it and the undo history alone",
        (_, call) => {
            const store = savedGame();
            // The setup of a call may take steps of its own; none of them is the call's.
            const steps = store.getState().history.past.length;
            call(store.getState());
            expect(store.getState().dirty).toBe(false);
            expect(store.getState().history.past.length - steps).toBe(
                call === WITHOUT_EFFECT.clearGameEnd ? 1 : 0,
            );
        },
    );

    test.each(Object.entries(WITH_EFFECT))("%s with an effect sets it", (_, call) => {
        const store = savedGame();
        const steps = store.getState().history.past.length;
        call(store.getState());
        expect(store.getState().dirty).toBe(true);
        expect(store.getState().history.past).toHaveLength(steps + 1);
    });

    test("makeMoves along the game sets it when the last move gives the game its result", () => {
        const store = createTreeStore();
        const moves = ["f3", "e5", "g4", "Qh4#"];
        store.getState().makeMoves({ payload: moves, changeHeaders: false });
        store.getState().goToMove([]);
        store.getState().save();
        store.getState().makeMoves({ payload: moves });
        expect(store.getState().headers.result).toBe("0-1");
        expect(store.getState().dirty).toBe(true);
    });

    test("turning the board sets it without an undo step", () => {
        const store = savedGame();
        const steps = store.getState().history.past.length;
        const { headers } = store.getState();
        store.getState().setHeaders({ ...headers, orientation: "black" });
        expect(store.getState().dirty).toBe(true);
        expect(store.getState().history.past).toHaveLength(steps);
    });
});
