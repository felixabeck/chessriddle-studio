import { expect, test } from "vitest";
import { defaultTree } from "@/utils/treeReducer";
import { createTreeStore } from "@/state/store/tree";
import {
    boardTurnGame,
    coachGameContext,
    commentedGameText,
    MAX_COACH_GAME_BYTES,
} from "./coachContext";

function game(moves: string[]) {
    const store = createTreeStore();
    store.getState().setState(defaultTree());
    const result = store.getState().makeMoves({ payload: moves });
    expect(result.success).toBe(true);
    return store;
}

test("a game that fits is sent whole, with comments and variations", () => {
    const store = game(["e4", "e5", "Nf3"]);
    store.getState().setComment("King's knight.");
    store.getState().goToMove([0, 0]);
    store.getState().makeMoves({ payload: ["Bc4"] });
    const state = store.getState();
    const text = coachGameContext(
        state.root,
        state.headers,
        state.position,
        MAX_COACH_GAME_BYTES,
        "readable",
    );
    expect(text).toContain("1. e4 e5 2. Nf3");
    expect(text).toContain("King's knight.");
    expect(text).toContain("(2. Bc4");
});

test("a game that is too large keeps the board's line whole and drops the rest", () => {
    const store = game(["e4", "e5"]);
    // A side line off the first move with a huge comment, and the line the board is on.
    store.getState().goToMove([0]);
    store.getState().makeMoves({ payload: ["c5", "Nf3"] });
    store.getState().setComment("x".repeat(MAX_COACH_GAME_BYTES));
    store.getState().goToMove([0, 0]);
    store.getState().makeMoves({ payload: ["Nf3", "Nc6"] });
    store.getState().setComment("On the board's line.");
    const state = store.getState();
    expect(state.position).toEqual([0, 0, 0, 0]);
    const text = coachGameContext(
        state.root,
        state.headers,
        state.position,
        MAX_COACH_GAME_BYTES,
        "readable",
    );
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(MAX_COACH_GAME_BYTES);
    expect(text).toContain("1. e4 e5 2. Nf3 Nc6");
    expect(text).toContain("On the board's line.");
    expect(text).not.toContain("c5");
});

test("comments go before the line does, and a line that cannot fit is left out", () => {
    const store = game(["e4", "e5"]);
    store.getState().setComment("y".repeat(MAX_COACH_GAME_BYTES));
    let state = store.getState();
    const text = coachGameContext(
        state.root,
        state.headers,
        state.position,
        MAX_COACH_GAME_BYTES,
        "readable",
    );
    expect(text).toContain("1. e4 e5");
    expect(text).not.toContain("yyyy");

    store.getState().setHeaders({ ...state.headers, event: "z".repeat(MAX_COACH_GAME_BYTES) });
    state = store.getState();
    expect(
        coachGameContext(
            state.root,
            state.headers,
            state.position,
            MAX_COACH_GAME_BYTES,
            "readable",
        ),
    ).toBe("");
});

test("a caller that keeps comments gets the whole game, then the commented line, never the bare line", () => {
    const store = game(["e4", "e5", "Nf3"]);
    store.getState().setComment("My plan was the king's knight.");
    store.getState().goToMove([0]);
    store.getState().makeMoves({ payload: ["c5"] });
    store.getState().setComment("A side line I looked at.");
    let state = store.getState();
    const whole = commentedGameText(state.root, state.headers, "readable");
    expect(whole?.variations).toBe(true);
    expect(whole?.text).toContain("(1... c5");
    expect(whole?.text).toContain("A side line I looked at.");
    // Within the bound, the board's own text is the same game.
    expect(coachGameContext(state.root, state.headers, [], MAX_COACH_GAME_BYTES, "readable")).toBe(
        whole?.text,
    );

    // Above the bound only because of the side line: the main line with every comment.
    store.getState().setComment("s".repeat(MAX_COACH_GAME_BYTES));
    state = store.getState();
    const line = commentedGameText(state.root, state.headers, "readable");
    expect(line?.variations).toBe(false);
    expect(line?.text).toContain("1. e4 e5 2. Nf3");
    expect(line?.text).toContain("My plan was the king's knight.");
    expect(line?.text).not.toContain("c5");

    // The main line's own comments above the bound: too long, never sent without them.
    store.getState().goToMove([0, 0, 0]);
    store.getState().setComment("m".repeat(MAX_COACH_GAME_BYTES));
    state = store.getState();
    expect(commentedGameText(state.root, state.headers, "readable")).toBeNull();
    // The board's own use still drops the comments to keep the line.
    expect(
        coachGameContext(state.root, state.headers, [], MAX_COACH_GAME_BYTES, "readable"),
    ).toContain("1. e4 e5 2. Nf3");
});

test("the Coach reads its own comments as prose; the player's words leave them out", () => {
    const store = game(["e4", "e5"]);
    store.getState().goToMove([0]);
    store.getState().setComment("Mine.");
    store.getState().goToMove([0]);
    store.getState().makeMoves({ payload: ["c5"] });
    const state = store.getState();
    // The store's tree is frozen; a copy carries the Coach's marks.
    const root = structuredClone(state.root);
    const e4 = root.children[0];
    e4.coachComment = "Takes the centre {now}.";
    const c5 = e4.children[1];
    c5.coachComment = "Sharper.";
    c5.coachLine = true;
    const readable = coachGameContext(root, state.headers, [], MAX_COACH_GAME_BYTES, "readable");
    expect(readable).toContain("1. e4 {Mine. Coach: Takes the centre {now.}");
    expect(readable).toMatch(/\(1\.\.\. c5 \{Coach: Sharper\.\}\s*\)/);
    expect(readable).not.toContain("crcoach");
    const omitted = coachGameContext(root, state.headers, [], MAX_COACH_GAME_BYTES, "omit");
    expect(omitted).toContain("1. e4 {Mine.}");
    expect(omitted).toMatch(/\(1\.\.\. c5\s*\)/);
    expect(omitted).not.toMatch(/Coach|crcoach|Sharper|centre/);
    expect(commentedGameText(root, state.headers, "omit")?.text).toBe(omitted);
    // The board's turn tells the Coach the readable form.
    expect(boardTurnGame(root, state.headers, []).game).toBe(readable);
});
