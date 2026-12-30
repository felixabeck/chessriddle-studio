import { atomWithStorage } from "jotai/utils";
import { createPositiveRemStorage } from "./remPreference";

export const COACH_DOCK_WIDTH_KEY = "assistant-dock-width";
export const DEFAULT_COACH_DOCK_WIDTH_REM = 24;
export const MIN_COACH_DOCK_WIDTH_REM = 20;
const MAX_COACH_DOCK_VIEWPORT_FRACTION = 0.42;

/** Remembered width of the docked Coach in rem. The key keeps its first name, so set widths stay. */
export const coachDockWidthAtom = atomWithStorage<number>(
    COACH_DOCK_WIDTH_KEY,
    DEFAULT_COACH_DOCK_WIDTH_REM,
    createPositiveRemStorage(localStorage),
    { getOnInit: true },
);

export function maxCoachDockWidthRem(viewportWidthPx: number, rootFont: number): number {
    if (viewportWidthPx <= 0 || rootFont <= 0) return DEFAULT_COACH_DOCK_WIDTH_REM;
    return Math.max(
        MIN_COACH_DOCK_WIDTH_REM,
        (viewportWidthPx * MAX_COACH_DOCK_VIEWPORT_FRACTION) / rootFont,
    );
}

export function clampCoachDockWidthRem(
    widthRem: number,
    viewportWidthPx: number,
    rootFont: number,
): number {
    const maxRem = maxCoachDockWidthRem(viewportWidthPx, rootFont);
    return Math.min(maxRem, Math.max(MIN_COACH_DOCK_WIDTH_REM, widthRem));
}
