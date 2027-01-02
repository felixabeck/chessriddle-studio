import { Chessground } from "@lichess-org/chessground";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
    afterLanding,
    MAX_LANDING_WAIT_MS,
    pieceIsMoving,
    trackPieceMovement,
} from "./pieceMovement";

const E2 = "8/8/8/8/8/8/4P3/8";
const E4 = "8/8/8/8/4P3/8/8/8";
const DURATION = 250;

let untrack: () => void;
let api: ReturnType<typeof Chessground>;

beforeEach(() => {
    vi.useFakeTimers();
    const element = document.createElement("div");
    document.body.append(element);
    api = Chessground(element, { fen: E2, animation: { enabled: true, duration: DURATION } });
    untrack = trackPieceMovement(api);
});

afterEach(() => {
    untrack();
    api.destroy();
    document.body.replaceChildren();
    vi.useRealTimers();
});

test("work waits until the real board has drawn its piece on the target square", () => {
    const work = vi.fn(() => expect(document.querySelector("piece.anim")).toBeNull());
    api.set({ fen: E4 });
    expect(pieceIsMoving()).toBe(true);
    afterLanding(work);
    vi.advanceTimersByTime(DURATION - 20);
    expect(document.querySelector("piece.anim")).not.toBeNull();
    expect(work).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(pieceIsMoving()).toBe(false);
    expect(work).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
});

test("the work runs behind the landing frame, never inside it", () => {
    const order: string[] = [];
    api.set({ fen: E4 });
    afterLanding(() => order.push("work"));
    const watch = () => {
        order.push(pieceIsMoving() ? "moving" : "landed");
        if (pieceIsMoving()) requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
    vi.advanceTimersByTime(DURATION + 60);
    expect(order.slice(-3)).toEqual(["moving", "landed", "work"]);
});

test("a new step during the movement extends the wait", () => {
    const work = vi.fn();
    api.set({ fen: E4 });
    afterLanding(work);
    vi.advanceTimersByTime(DURATION / 2);
    api.set({ fen: E2 });
    vi.advanceTimersByTime(DURATION - 20);
    expect(work).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(work).toHaveBeenCalledOnce();
});

test("a window that draws no frames lets the work run after the limit", () => {
    vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(1);
    const work = vi.fn();
    api.set({ fen: E4 });
    afterLanding(work);
    vi.advanceTimersByTime(MAX_LANDING_WAIT_MS - 1);
    expect(work).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(work).toHaveBeenCalledOnce();
    vi.mocked(requestAnimationFrame).mockRestore();
});

test("work cancelled between the landing frame and the task behind it never runs", () => {
    const work = vi.fn();
    api.set({ fen: E4 });
    const cancel = afterLanding(work);
    while (pieceIsMoving()) vi.advanceTimersToNextFrame();
    expect(work).not.toHaveBeenCalled();
    cancel();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(2 * MAX_LANDING_WAIT_MS);
    expect(work).not.toHaveBeenCalled();
});

test("cancelled work never runs, and a board no longer tracked holds nothing up", () => {
    const work = vi.fn();
    api.set({ fen: E4 });
    afterLanding(work)();
    untrack();
    expect(pieceIsMoving()).toBe(false);
    vi.advanceTimersByTime(2 * MAX_LANDING_WAIT_MS);
    expect(work).not.toHaveBeenCalled();
});
