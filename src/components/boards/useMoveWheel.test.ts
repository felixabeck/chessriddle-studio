import { describe, expect, test } from "vitest";
import { createMoveStepper } from "./useMoveWheel";

describe("stepping through moves with the wheel", () => {
    /** The steps of `count` equal events, `interval` ms apart. */
    function steps(pixels: number, count: number, interval: number) {
        const step = createMoveStepper();
        return Array.from({ length: count }, (_, index) => step(pixels, index * interval));
    }

    // 62 px is WebKitGTK's notch in a 500 px high window, 125 px in a 1400 px high one; lower
    // windows have smaller ones.
    test.each([52, 62, 86, 100, 125])("every quick notch of %i px is one step", (notch) => {
        expect(steps(notch, 5, 30)).toEqual([1, 1, 1, 1, 1]);
        expect(steps(-notch, 3, 30)).toEqual([-1, -1, -1]);
    });

    test("a touchpad's stream steps at once, then once per notch's distance", () => {
        const taken = steps(4, 60, 10);
        expect(taken[0]).toBe(1);
        expect(taken.filter((step) => step === 1)).toHaveLength(3);
        expect(taken.filter((step) => step === -1)).toHaveLength(0);
    });

    test("a slow steady stream is one movement: the pause counts from the last event", () => {
        expect(steps(1, 90, 10).filter((step) => step !== 0)).toEqual([1]);
    });

    test("a pause or a change of direction starts a new movement", () => {
        const step = createMoveStepper();
        expect(step(4, 0)).toBe(1);
        expect(step(4, 200)).toBe(0);
        expect(step(4, 401)).toBe(1);
        expect(step(-4, 410)).toBe(-1);
        expect(step(-4, 420)).toBe(0);
    });

    test("an event without vertical movement steps nothing", () => {
        const step = createMoveStepper();
        expect(step(0, 0)).toBe(0);
        expect(step(0, 1000)).toBe(0);
    });
});
