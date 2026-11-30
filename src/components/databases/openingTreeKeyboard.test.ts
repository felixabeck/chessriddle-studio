import { describe, expect, test } from "vitest";
import {
    EMPTY_OPENING_KEY_STATE,
    type OpeningCandidate,
    type OpeningKeyState,
    openingKeyAction,
    shownOpeningHighlight,
} from "./openingTreeKeyboard";

const FEN = "start";
const OTHER_FEN = "after-e4";
const primary = (san: string): OpeningCandidate => ({ section: "primary", san });
const online = (san: string): OpeningCandidate => ({ section: "online", san });
const two = [primary("c4"), primary("e4")];
const highlighted = (candidate: OpeningCandidate, fen = FEN): OpeningKeyState => ({
    highlight: { ...candidate, fen },
    returnMove: null,
});

describe("openingKeyAction", () => {
    test("← goes back, does nothing at the start and clears a shown highlight", () => {
        expect(openingKeyAction("ArrowLeft", EMPTY_OPENING_KEY_STATE, FEN, two, false)).toEqual({
            kind: "back",
        });
        expect(openingKeyAction("ArrowLeft", EMPTY_OPENING_KEY_STATE, FEN, two, true)).toEqual({
            kind: "none",
        });
        expect(openingKeyAction("ArrowLeft", highlighted(primary("e4")), FEN, two, false)).toEqual({
            kind: "clear",
        });
    });

    test("→ does nothing without continuations or while a table loads", () => {
        expect(openingKeyAction("ArrowRight", EMPTY_OPENING_KEY_STATE, FEN, [], false)).toEqual({
            kind: "none",
        });
        expect(openingKeyAction("ArrowRight", EMPTY_OPENING_KEY_STATE, FEN, null, false)).toEqual({
            kind: "none",
        });
    });

    test("→ plays the only continuation, also when both tables list it", () => {
        expect(
            openingKeyAction("ArrowRight", EMPTY_OPENING_KEY_STATE, FEN, [primary("c4")], false),
        ).toEqual({ kind: "play", san: "c4" });
        expect(
            openingKeyAction(
                "ArrowRight",
                EMPTY_OPENING_KEY_STATE,
                FEN,
                [primary("c4"), online("c4")],
                false,
            ),
        ).toEqual({ kind: "play", san: "c4" });
    });

    test("→ with several continuations highlights the first row, or the move gone back from", () => {
        expect(openingKeyAction("ArrowRight", EMPTY_OPENING_KEY_STATE, FEN, two, false)).toEqual({
            kind: "highlight",
            highlight: { section: "primary", san: "c4", fen: FEN },
        });
        expect(
            openingKeyAction("ArrowRight", { highlight: null, returnMove: "e4" }, FEN, two, false),
        ).toEqual({ kind: "highlight", highlight: { section: "primary", san: "e4", fen: FEN } });
        expect(
            openingKeyAction("ArrowRight", { highlight: null, returnMove: "d4" }, FEN, two, false),
        ).toEqual({ kind: "highlight", highlight: { section: "primary", san: "c4", fen: FEN } });
    });

    test("→ and Enter play the highlighted move", () => {
        const state = highlighted(primary("e4"));
        expect(openingKeyAction("ArrowRight", state, FEN, two, false)).toEqual({
            kind: "play",
            san: "e4",
        });
        expect(openingKeyAction("Enter", state, FEN, two, false)).toEqual({
            kind: "play",
            san: "e4",
        });
    });

    test("↓/↑ start the highlight, move it across tables and stop at both ends", () => {
        const rows = [primary("c4"), primary("e4"), online("c4")];
        expect(openingKeyAction("ArrowDown", EMPTY_OPENING_KEY_STATE, FEN, rows, false)).toEqual({
            kind: "highlight",
            highlight: { section: "primary", san: "c4", fen: FEN },
        });
        expect(
            openingKeyAction("ArrowUp", { highlight: null, returnMove: "e4" }, FEN, rows, false),
        ).toEqual({ kind: "highlight", highlight: { section: "primary", san: "e4", fen: FEN } });
        expect(openingKeyAction("ArrowDown", highlighted(primary("e4")), FEN, rows, false)).toEqual(
            {
                kind: "highlight",
                highlight: { section: "online", san: "c4", fen: FEN },
            },
        );
        expect(openingKeyAction("ArrowDown", highlighted(online("c4")), FEN, rows, false)).toEqual({
            kind: "none",
        });
        expect(openingKeyAction("ArrowUp", highlighted(primary("c4")), FEN, rows, false)).toEqual({
            kind: "none",
        });
        expect(openingKeyAction("ArrowUp", highlighted(primary("e4")), FEN, rows, false)).toEqual({
            kind: "highlight",
            highlight: { section: "primary", san: "c4", fen: FEN },
        });
    });

    test("↓/↑ do nothing without candidates", () => {
        expect(openingKeyAction("ArrowDown", EMPTY_OPENING_KEY_STATE, FEN, [], false)).toEqual({
            kind: "none",
        });
        expect(openingKeyAction("ArrowUp", EMPTY_OPENING_KEY_STATE, FEN, null, false)).toEqual({
            kind: "none",
        });
    });

    test("Enter and Esc are left to the page without a highlight; Esc clears one", () => {
        expect(openingKeyAction("Enter", EMPTY_OPENING_KEY_STATE, FEN, two, false)).toEqual({
            kind: "ignore",
        });
        expect(openingKeyAction("Escape", EMPTY_OPENING_KEY_STATE, FEN, two, false)).toEqual({
            kind: "ignore",
        });
        expect(openingKeyAction("Escape", highlighted(primary("c4")), FEN, two, false)).toEqual({
            kind: "clear",
        });
    });

    test("a highlight from another position or a vanished row counts as no highlight", () => {
        const stale = highlighted(primary("e4"), OTHER_FEN);
        expect(openingKeyAction("Enter", stale, FEN, two, false)).toEqual({ kind: "ignore" });
        expect(openingKeyAction("ArrowLeft", stale, FEN, two, false)).toEqual({ kind: "back" });
        const vanished = highlighted(primary("d4"));
        expect(openingKeyAction("ArrowRight", vanished, FEN, two, false)).toEqual({
            kind: "highlight",
            highlight: { section: "primary", san: "c4", fen: FEN },
        });
    });

    test("other keys are left to the page", () => {
        expect(openingKeyAction("Home", highlighted(primary("c4")), FEN, two, false)).toEqual({
            kind: "ignore",
        });
    });
});

describe("shownOpeningHighlight", () => {
    test("shows a highlight only at its position, among loaded candidates", () => {
        const state = highlighted(primary("e4"));
        expect(shownOpeningHighlight(state, FEN, two)).toEqual(state.highlight);
        expect(shownOpeningHighlight(state, OTHER_FEN, two)).toBeNull();
        expect(shownOpeningHighlight(state, FEN, null)).toBeNull();
        expect(shownOpeningHighlight(state, FEN, [online("e4")])).toBeNull();
        expect(shownOpeningHighlight(EMPTY_OPENING_KEY_STATE, FEN, two)).toBeNull();
    });
});
