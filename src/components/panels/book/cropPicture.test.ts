import { describe, expect, test } from "vitest";
import { cropPlan } from "./cropPicture";

describe("the diagram crop", () => {
    test("keeps 6 % of the box around it and draws a small cut at its own size", () => {
        // A 1000 × 1000 px page: page units are pixels.
        expect(cropPlan({ x0: 200, y0: 300, x1: 500, y1: 600 }, 1000, 1000)).toEqual({
            left: 182,
            top: 282,
            width: 336,
            height: 336,
            outWidth: 336,
            outHeight: 336,
        });
    });

    test("stays inside the picture at its edges", () => {
        const plan = cropPlan({ x0: 0, y0: 0, x1: 1000, y1: 500 }, 1448, 2048);
        expect(plan.left).toBe(0);
        expect(plan.top).toBe(0);
        expect(plan.width).toBe(1448);
    });

    test("draws a large cut at most 1024 px on its long edge", () => {
        const plan = cropPlan({ x0: 100, y0: 100, x1: 900, y1: 900 }, 2048, 2048);
        expect(Math.max(plan.outWidth, plan.outHeight)).toBe(1024);
        expect(plan.outWidth).toBe(plan.outHeight);
    });
});
