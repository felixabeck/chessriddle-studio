import { createStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { coordinatesOnBoard } from "./boardSurround";

vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/native")>()),
    warn: vi.fn().mockResolvedValue(undefined),
}));

beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
});

afterEach(() => {
    localStorage.clear();
});

test.each([
    ["no", false, false],
    ["edge", true, false],
    ["all", true, true],
    ["outside", false, false],
] as const)("with %s the board itself draws labels: %s, on every square: %s", (mode, edge, all) => {
    expect(coordinatesOnBoard(mode)).toEqual({ coordinates: edge, coordinatesOnSquares: all });
});

test("the border is off and brown until the user chooses otherwise", async () => {
    const { boardBorderAtom, boardBorderColorAtom, showCoordinatesAtom } = await import("./atoms");
    const store = createStore();
    expect(store.get(boardBorderAtom)).toBe(false);
    expect(store.get(boardBorderColorAtom)).toBe("#5d4037");
    expect(store.get(showCoordinatesAtom)).toBe("no");
});

test("stored outside coordinates and border colour are read back", async () => {
    localStorage.setItem("show-coordinates-v2", JSON.stringify("outside"));
    localStorage.setItem("board-border", "true");
    localStorage.setItem("board-border-color", JSON.stringify("#2E7D32"));
    const { boardBorderAtom, boardBorderColorAtom, showCoordinatesAtom } = await import("./atoms");
    const store = createStore();
    const unsubscribes = [boardBorderAtom, boardBorderColorAtom].map((item) =>
        store.sub(item, () => {}),
    );
    try {
        expect(store.get(showCoordinatesAtom)).toBe("outside");
        expect(store.get(boardBorderAtom)).toBe(true);
        expect(store.get(boardBorderColorAtom)).toBe("#2e7d32");
    } finally {
        for (const unsubscribe of unsubscribes) unsubscribe();
    }
});

test("an invalid stored border colour falls back to the default", async () => {
    localStorage.setItem("board-border-color", JSON.stringify("red"));
    const { boardBorderColorAtom } = await import("./atoms");
    const store = createStore();
    const unsubscribe = store.sub(boardBorderColorAtom, () => {});
    try {
        expect(store.get(boardBorderColorAtom)).toBe("#5d4037");
    } finally {
        unsubscribe();
    }
});
