import { Chessground } from "@lichess-org/chessground";
import type { DrawShape } from "@lichess-org/chessground/draw";
import { squareMarkBox } from "@lichess-org/chessground/svg";
import { expect, test, vi } from "vitest";
import { pgnDrawingBrushes } from "@/utils/drawings";
import { SQUARE, installPatchedChessgroundHarness } from "@/tests/patchedChessground";

// A marked square is a rounded-square outline along the square's edge, not a circle: a circle
// crosses the base of the piece on the square, the outline only cuts into the corners. Drives the
// real, patched chessground (patches/@lichess-org__chessground@10.1.1.patch).
const flushFrames = installPatchedChessgroundHarness();

/** Board units: 1 is a square, (0, 0) the board's centre. */
const INSET = 1 / 64;
const OUTER_CORNER = 10 / 64;
const DRAWN_STROKE = 4 / 64;
const DRAWING_STROKE = 3 / 64;

function mount(shapes: DrawShape[]) {
    const element = document.createElement("div");
    document.body.append(element);
    const api = Chessground(element, { drawable: { brushes: pgnDrawingBrushes } });
    api.setShapes(shapes);
    flushFrames();
    return { element, api };
}

function numbers(mark: Element, ...names: string[]): number[] {
    return names.map((name) => Number(mark.getAttribute(name)));
}

/** Expects the outline's outer edge 1/64 inside the square whose top-left corner is (left, top). */
function expectOutline(mark: Element, left: number, top: number, stroke: number) {
    const [x, y, width, height, rx, ry] = numbers(mark, "x", "y", "width", "height", "rx", "ry");
    expect(x - stroke / 2).toBeCloseTo(left + INSET, 10);
    expect(y - stroke / 2).toBeCloseTo(top + INSET, 10);
    expect(width + stroke).toBeCloseTo(1 - 2 * INSET, 10);
    expect(height + stroke).toBeCloseTo(1 - 2 * INSET, 10);
    expect(rx + stroke / 2).toBeCloseTo(OUTER_CORNER, 10);
    expect(ry).toBe(rx);
}

test("a square mark, with or without a destination, is a rounded outline along the square's edge", () => {
    const { element, api } = mount([
        { orig: "e4", brush: "green" },
        { orig: "a8", dest: "a8", brush: "red" },
        { orig: "e2", dest: "e4", brush: "blue" },
    ]);
    const marks = element.querySelectorAll("svg.cg-shapes g[cgHash] rect.cg-square-mark");
    expect(marks).toHaveLength(2);
    expect(element.querySelectorAll("svg.cg-shapes circle")).toHaveLength(0);
    // The arrow is still a line.
    expect(element.querySelectorAll("svg.cg-shapes g[cgHash] line")).toHaveLength(1);

    const [e4, a8] = marks;
    // White at the bottom: e4 spans x and y 0..1 from the centre, a8 the top-left square.
    expectOutline(e4, 0, 0, DRAWN_STROKE);
    expectOutline(a8, -4, -4, DRAWN_STROKE);
    for (const mark of marks) {
        expect(mark.getAttribute("fill")).toBe("none");
        expect(Number(mark.getAttribute("stroke-width"))).toBeCloseTo(DRAWN_STROKE, 10);
    }
    expect(e4.getAttribute("stroke")).toBe(pgnDrawingBrushes.green.color);
    expect(a8.getAttribute("stroke")).toBe(pgnDrawingBrushes.red.color);
    api.destroy();
});

test("while a mark is being drawn its line is thinner but its outer edge stays where it lands", () => {
    const element = document.createElement("div");
    document.body.append(element);
    const api = Chessground(element, { drawable: { brushes: pgnDrawingBrushes } });
    const board = element.querySelector("cg-board");
    if (!board) throw new Error("chessground rendered no board");
    // Right button down on e4, held without moving: the current shape is the mark.
    const e4 = { clientX: 4 * SQUARE + SQUARE / 2, clientY: 4 * SQUARE + SQUARE / 2 };
    board.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2, ...e4 }));
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, ...e4 }));
    flushFrames();
    const drawing = element.querySelector("svg.cg-shapes rect.cg-square-mark");
    if (!drawing) throw new Error("no mark while drawing");
    expect(Number(drawing.getAttribute("stroke-width"))).toBeCloseTo(DRAWING_STROKE, 10);
    // The box is placed for the drawn width, so it does not move when the mark lands.
    expectOutline(drawing, 0, 0, DRAWN_STROKE);
    api.destroy();
});

test("the box keeps its outer edge for any stroke width", () => {
    for (const stroke of [DRAWN_STROKE, 10 / 64, 15 / 64]) {
        const box = squareMarkBox([2.5, 2.5], 1, 1, stroke);
        expect(box.x - stroke / 2).toBeCloseTo(2 + INSET, 10);
        expect(box.width + stroke).toBeCloseTo(1 - 2 * INSET, 10);
        expect(box.rx + stroke / 2).toBeCloseTo(OUTER_CORNER, 10);
        expect(box.rx).toBeGreaterThan(0);
    }
    expect(squareMarkBox([0, 0], 1, 1)).toEqual(squareMarkBox([0, 0], 1, 1, DRAWN_STROKE));
});

test("a board that is not laid out yet draws an empty mark, never a negative size", () => {
    // The browser rejects a negative width with a console error; a 0-wide board measured this way.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 8 * SQUARE }),
    );
    const { element, api } = mount([{ orig: "e4", brush: "green" }]);
    const mark = element.querySelector("svg.cg-shapes rect.cg-square-mark");
    if (!mark) throw new Error("no mark");
    for (const value of numbers(mark, "x", "y", "width", "height")) {
        expect(Number.isFinite(value)).toBe(true);
    }
    expect(numbers(mark, "width", "height").every((size) => size >= 0)).toBe(true);
    expect(squareMarkBox([0, 0], 0, 0).width).toBe(0);
    api.destroy();
});
