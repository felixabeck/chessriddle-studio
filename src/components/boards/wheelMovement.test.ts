import { expect, test } from "vitest";
import { wheelPixels } from "./wheelMovement";

test("wheel units", () => {
    expect(wheelPixels({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 800)).toBe(60);
    expect(wheelPixels({ deltaX: 0, deltaY: -1, deltaMode: 2 }, 800)).toBe(-800);
    expect(wheelPixels({ deltaX: 50, deltaY: 10, deltaMode: 0 }, 800)).toBe(0);
});
