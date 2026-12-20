import { Chessground } from "@lichess-org/chessground";
import { expect, test, vi } from "vitest";
import { BOARD_ANIMATION_DURATION_MS } from "@/state/atoms";
import { installPatchedChessgroundHarness, SQUARE } from "@/tests/patchedChessground";

// The app renders the rest of the window after it sets a position. With the clock started at that
// moment, a render longer than the duration made the piece jump to its square with no movement.
const flushFrames = installPatchedChessgroundHarness();

const DURATION = BOARD_ANIMATION_DURATION_MS.normal;
/**
 * Just after a movement's end. At exactly `DURATION` after a start with decimals, as the clock
 * gives it, rounding can leave the movement a hair short of its end.
 */
const PAST_END = DURATION + 1;
/** One frame at 60 Hz. */
const FRAME = 1000 / 60;
/** What the first frame may count of the wait since the position was set. */
const HEAD_START = FRAME;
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

/** The share of its path a piece has covered after `elapsed` ms: slow, faster, slow again. */
const covered = (elapsed: number) => (1 - Math.cos((Math.PI * elapsed) / DURATION)) / 2;

/** The time of a frame that comes long after the position was set, as behind a slow render. */
const lateFrameTime = () => performance.now() + 10 * DURATION;

test("a late first frame shows movement but skips no more than one frame of it", () => {
    const { api, row, animating } = mountBoard();
    api.set({ fen: E4 });
    expect(row()).toBeCloseTo(6);

    const first = lateFrameTime();
    flushFrames(first);
    expect(row()).toBeCloseTo(6 - 2 * covered(HEAD_START), 4);
    expect(animating()).toBe(true);

    const start = first - HEAD_START;
    flushFrames(start + DURATION / 2);
    expect(row()).toBeCloseTo(5);

    flushFrames(start + DURATION - 1);
    expect(animating()).toBe(true);

    flushFrames(start + PAST_END);
    expect(row()).toBeCloseTo(4);
    expect(animating()).toBe(false);
    api.destroy();
});

test("a first frame that comes at once counts only the wait there was", () => {
    const { api, row } = mountBoard();
    const requested = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(requested);
    api.set({ fen: E4 });
    clock.mockRestore();
    const wait = HEAD_START / 2;
    flushFrames(requested + wait);
    expect(row()).toBeCloseTo(6 - 2 * covered(wait), 4);
    flushFrames(requested + DURATION / 2);
    expect(row()).toBeCloseTo(5);
    api.destroy();
});

test("a frame timed before the position was set starts the movement at its origin", () => {
    const { api, row, animating } = mountBoard();
    const early = performance.now() - 5;
    api.set({ fen: E4 });
    flushFrames(early);
    expect(row()).toBe(6);

    flushFrames(early + DURATION - 1);
    expect(animating()).toBe(true);
    flushFrames(early + PAST_END);
    expect(row()).toBeCloseTo(4);
    expect(animating()).toBe(false);
    api.destroy();
});

// At 60 frames per second a movement that rushes through its middle shows as jumps.
test("no frame covers more than about a tenth of the path at Normal and 60 frames per second", () => {
    const { api, row } = mountBoard();
    api.set({ fen: E4 });
    const first = lateFrameTime();
    const rows = [6];
    for (let elapsed = 0; elapsed <= DURATION + FRAME; elapsed += FRAME) {
        flushFrames(first + elapsed);
        rows.push(row());
    }
    expect(rows.at(-1)).toBeCloseTo(4);
    const steps = rows.slice(1).map((value, index) => (rows[index] - value) / 2);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...steps)).toBeLessThan(0.11);
    api.destroy();
});

test("a move set during a running animation gets its own duration", () => {
    const { api, row, animating } = mountBoard();
    api.set({ fen: E3 });
    const first = lateFrameTime();
    flushFrames(first);
    flushFrames(first + DURATION / 2);
    api.set({ fen: E4 });

    const second = first + 10 * DURATION;
    flushFrames(second);
    expect(row()).toBeCloseTo(5 - covered(HEAD_START), 4);
    expect(animating()).toBe(true);

    flushFrames(second - HEAD_START + DURATION / 2);
    expect(row()).toBeCloseTo(4.5);

    flushFrames(second - HEAD_START + PAST_END);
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
    expect(row()).toBeCloseTo(5 - covered(HEAD_START), 4);
    flushFrames(first - HEAD_START + PAST_END);
    expect(row()).toBeCloseTo(4);
    expect(animating()).toBe(false);
    api.destroy();
});
