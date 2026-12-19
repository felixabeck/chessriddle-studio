import { Chessground } from "@lichess-org/chessground";
import { expect, test, vi } from "vitest";
import { installPatchedChessgroundHarness, SQUARE } from "@/tests/patchedChessground";

// The app renders the rest of the window after it sets a position. With the clock started at that
// moment, a render longer than the duration made the piece jump to its square with no movement.
const flushFrames = installPatchedChessgroundHarness();

const DURATION = 300;
const E2 = "8/8/8/8/8/8/4P3/8";
const E3 = "8/8/8/8/8/4P3/8/8";
const E4 = "8/8/8/8/4P3/8/8/8";

function mountBoard() {
    const element = document.createElement("div");
    document.body.append(element);
    const api = Chessground(element, {
        fen: E2,
        animation: { enabled: true, duration: DURATION },
    });
    flushFrames();
    const piece = () => element.querySelector<HTMLElement>("piece")!;
    return {
        api,
        /** The pawn's distance from the top of the board, in squares. */
        row: () => {
            const y = /^translate\([^,]+,\s*([\d.]+)px\)$/.exec(piece().style.transform)?.[1];
            if (y === undefined) throw new Error(`unexpected position ${piece().style.transform}`);
            return Number(y) / SQUARE;
        },
        animating: () => piece().classList.contains("anim"),
    };
}

/** The time of a frame that comes long after the position was set, as behind a slow render. */
const lateFrameTime = () => performance.now() + 10 * DURATION;

test("a move keeps its whole duration when the first frame comes late", () => {
    const { api, row, animating } = mountBoard();
    api.set({ fen: E4 });
    expect(row()).toBeCloseTo(6);

    const first = lateFrameTime();
    flushFrames(first);
    expect(row()).toBeCloseTo(6);
    expect(animating()).toBe(true);

    flushFrames(first + DURATION / 2);
    expect(row()).toBeCloseTo(5);

    flushFrames(first + DURATION - 1);
    expect(animating()).toBe(true);

    flushFrames(first + DURATION);
    expect(row()).toBeCloseTo(4);
    expect(animating()).toBe(false);
    api.destroy();
});

test("a move set during a running animation gets its own whole duration", () => {
    const { api, row, animating } = mountBoard();
    api.set({ fen: E3 });
    const first = lateFrameTime();
    flushFrames(first);
    flushFrames(first + DURATION / 2);
    api.set({ fen: E4 });

    const second = first + 10 * DURATION;
    flushFrames(second);
    expect(row()).toBeCloseTo(5);
    expect(animating()).toBe(true);

    flushFrames(second + DURATION / 2);
    expect(row()).toBeCloseTo(4.5);

    flushFrames(second + DURATION);
    expect(row()).toBeCloseTo(4);
    expect(animating()).toBe(false);
    api.destroy();
});

test("two moves set before the first frame share one frame loop and start at the newer move", () => {
    const { api, row, animating } = mountBoard();
    const frameRequests = vi.mocked(window.requestAnimationFrame).mock.calls;
    const before = frameRequests.length;
    api.set({ fen: E3 });
    api.set({ fen: E4 });
    expect(frameRequests.length - before).toBe(1);

    const first = lateFrameTime();
    flushFrames(first);
    expect(row()).toBeCloseTo(5);
    flushFrames(first + DURATION);
    expect(row()).toBeCloseTo(4);
    expect(animating()).toBe(false);
    api.destroy();
});
