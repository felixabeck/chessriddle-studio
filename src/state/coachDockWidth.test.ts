import { expect, test, vi } from "vitest";
import type { SyncStringStorage } from "jotai/vanilla/utils/atomWithStorage";
import {
    COACH_DOCK_WIDTH_KEY,
    clampCoachDockWidthRem,
    DEFAULT_COACH_DOCK_WIDTH_REM,
    maxCoachDockWidthRem,
    MIN_COACH_DOCK_WIDTH_REM,
} from "./coachDockWidth";
import { createPositiveRemStorage } from "./remPreference";

vi.mock("@/platform/native", () => ({
    warn: vi.fn(() => Promise.resolve()),
}));

function memoryStorage(initial: Record<string, string> = {}) {
    const map = new Map(Object.entries(initial));
    const setItem = vi.fn((key: string, value: string) => {
        map.set(key, value);
    });
    const storage: SyncStringStorage = {
        getItem: (key) => map.get(key) ?? null,
        setItem,
        removeItem: (key) => {
            map.delete(key);
        },
    };
    return { map, setItem, storage };
}

test("absent key returns the 24rem default without writing", () => {
    const { map, setItem, storage } = memoryStorage();
    const store = createPositiveRemStorage(storage);

    expect(store.getItem(COACH_DOCK_WIDTH_KEY, DEFAULT_COACH_DOCK_WIDTH_REM)).toBe(24);
    expect(setItem).not.toHaveBeenCalled();
    expect(map.has(COACH_DOCK_WIDTH_KEY)).toBe(false);
});

test.each(['"wide"', "null", "0", "-5", "{}", "not-json"])(
    "invalid stored value %s falls back to 24rem",
    (raw) => {
        const { storage } = memoryStorage({ [COACH_DOCK_WIDTH_KEY]: raw });
        const store = createPositiveRemStorage(storage);

        expect(store.getItem(COACH_DOCK_WIDTH_KEY, DEFAULT_COACH_DOCK_WIDTH_REM)).toBe(24);
    },
);

test("stored values below 20rem or above 42vw remain valid in storage without rewriting", () => {
    for (const stored of ["12", "80"]) {
        const { map, setItem, storage } = memoryStorage({ [COACH_DOCK_WIDTH_KEY]: stored });
        const store = createPositiveRemStorage(storage);

        expect(store.getItem(COACH_DOCK_WIDTH_KEY, DEFAULT_COACH_DOCK_WIDTH_REM)).toBe(
            Number(stored),
        );
        expect(setItem).not.toHaveBeenCalled();
        expect(map.get(COACH_DOCK_WIDTH_KEY)).toBe(stored);
    }
});

test("clampCoachDockWidthRem enforces the 20rem floor and 42vw cap", () => {
    // 1440px * 0.42 / 16px = 37.8rem
    expect(maxCoachDockWidthRem(1440, 16)).toBeCloseTo(37.8, 5);
    expect(clampCoachDockWidthRem(12, 1440, 16)).toBe(MIN_COACH_DOCK_WIDTH_REM);
    expect(clampCoachDockWidthRem(28, 1440, 16)).toBe(28);
    expect(clampCoachDockWidthRem(80, 1440, 16)).toBeCloseTo(37.8, 5);
    // When 42vw is below 20rem (e.g. narrow or 200% font scale), the floor stays 20rem.
    expect(clampCoachDockWidthRem(10, 600, 16)).toBe(MIN_COACH_DOCK_WIDTH_REM);
    expect(clampCoachDockWidthRem(30, 600, 16)).toBe(MIN_COACH_DOCK_WIDTH_REM);
});

test("maxCoachDockWidthRem falls back to default when viewport or root font is non-positive", () => {
    expect(maxCoachDockWidthRem(0, 16)).toBe(DEFAULT_COACH_DOCK_WIDTH_REM);
    expect(maxCoachDockWidthRem(-100, 16)).toBe(DEFAULT_COACH_DOCK_WIDTH_REM);
    expect(maxCoachDockWidthRem(1440, 0)).toBe(DEFAULT_COACH_DOCK_WIDTH_REM);
    expect(maxCoachDockWidthRem(1440, -16)).toBe(DEFAULT_COACH_DOCK_WIDTH_REM);
});
