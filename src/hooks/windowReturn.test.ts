import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { onClockReached } from "./windowReturn";

const MINUTE = 60_000;

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

test("a reached time is reported once, whatever happens to the window afterwards", () => {
    const onReached = vi.fn();
    onClockReached(Date.now() + 3 * MINUTE, onReached);
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(2 * MINUTE);
    expect(onReached).not.toHaveBeenCalled();
    vi.advanceTimersByTime(MINUTE + 1);
    expect(onReached).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(5 * MINUTE);
    expect(onReached).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
});

test("a stopped watch reports nothing", () => {
    const onReached = vi.fn();
    const stop = onClockReached(Date.now() + MINUTE, onReached);
    stop();
    vi.advanceTimersByTime(2 * MINUTE);
    window.dispatchEvent(new Event("focus"));
    expect(onReached).not.toHaveBeenCalled();
});
