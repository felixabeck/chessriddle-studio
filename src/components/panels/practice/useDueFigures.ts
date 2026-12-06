import { useEffect, useState } from "react";

// Platform setTimeout maximum. Longer delays re-arm after firing.
const MAX_TIMEOUT_DELAY_MS = 2_147_483_647;

/** One timer that advances `tick` once `nextDueTime` has passed, re-armed after every advance. */
function useDueTimer(nextDueTime: number | undefined, resetKey: string | undefined) {
    const [tick, setTick] = useState(0);

    useEffect(() => {
        if (nextDueTime === undefined) return;
        const delay = Math.min(Math.max(nextDueTime - Date.now() + 1, 1), MAX_TIMEOUT_DELAY_MS);
        const timer = setTimeout(() => setTick((value) => value + 1), delay);
        return () => clearTimeout(timer);
    }, [nextDueTime, tick, resetKey]);

    return tick;
}

/**
 * Figures that depend on the clock (which cards are due now), computed again once their next due
 * time has passed. `compute` receives the timer's tick: the React Compiler memoizes a call by its
 * inputs, so a computation that reads the clock without the tick would keep its first result.
 */
export function useDueFigures<T>(
    compute: (tick: number) => T,
    nextDueOf: (figures: T) => Date | null | undefined,
    resetKey?: string,
): T {
    const [tick, setTick] = useState(0);
    const figures = compute(tick);
    const timerTick = useDueTimer(nextDueOf(figures)?.getTime(), resetKey);
    if (timerTick !== tick) setTick(timerTick);
    return figures;
}
