import { expect, test, vi } from "vitest";
import {
    engineLinePositions,
    PREVIEW_BOARD_SIZE,
    PREVIEW_SIZE,
    previewLeft,
    previewTop,
} from "./EngineLinePreview";

vi.mock("@/state/keybinds", () => ({ keyMapAtom: null }));

test("previewTop places the board below, then above, then inside the window", () => {
    // Room below the line.
    expect(previewTop(100, 140, 800)).toBe(140);
    // A line near the window bottom: the board flips above it.
    expect(previewTop(700, 740, 800)).toBe(700 - PREVIEW_SIZE);
    // An expanded line taller than the space on either side: pinned to the window bottom.
    expect(previewTop(100, 700, 800)).toBe(800 - PREVIEW_SIZE);
    // A window shorter than the board: never above its top edge.
    expect(previewTop(10, 50, 150)).toBe(0);
    // Room below for a 200 px board but not for the framed preview: it flips above.
    expect(previewTop(400, 600, 800)).toBe(400 - PREVIEW_SIZE);
    // Room above for a 200 px board but not for the framed preview: pinned to the bottom.
    expect(previewTop(250, 700, 800)).toBe(800 - PREVIEW_SIZE);
});

test("the framed preview is larger than the notation's diagrams and stays inside the window", () => {
    // The frame adds its padding and border on both sides of the board.
    expect(PREVIEW_BOARD_SIZE).toBe(288);
    expect(PREVIEW_SIZE).toBe(298);
    // A line starting with room to its right: the preview starts at the line.
    expect(previewLeft(40, 1200)).toBe(40);
    // A line starting near the right edge: the preview moves left to stay whole.
    expect(previewLeft(1000, 1200)).toBe(1200 - PREVIEW_SIZE);
    // A window narrower than the preview: never left of the window's edge.
    expect(previewLeft(100, 200)).toBe(0);
});

test("a castling move of the line highlights the king's squares", () => {
    const fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    const positions = engineLinePositions(fen, ["O-O", "O-O-O"]);
    expect(positions.map(({ lastMove }) => lastMove)).toEqual([
        ["e1", "g1"],
        ["e8", "c8"],
    ]);
});
