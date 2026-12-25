import { useEffect, useState } from "react";
import { MAX_CLOCK_WAIT_MS, onWindowReturn } from "@/hooks/windowReturn";

/**
 * Advances `tick` once `nextDueTime` has passed by the clock: one timer, re-armed until then and
 * after every advance, and a look at the clock whenever the player comes back to the window.
 */
function useDueTimer(nextDueTime: number | undefined, resetKey: string | undefined) {
    const [tick, setTick] = useState(0);

    useEffect(() => {
        if (nextDueTime === undefined) return;
        const advanceOncePassed = () => {
            const passed = Date.now() >= nextDueTime;
            if (passed) setTick((value) => value + 1);
            return passed;
        };
        let timer: ReturnType<typeof setTimeout>;
        const arm = () => {
            const delay = Math.min(Math.max(nextDueTime - Date.now() + 1, 1), MAX_CLOCK_WAIT_MS);
            timer = setTimeout(() => {
                if (!advanceOncePassed()) arm();
            }, delay);
        };
        arm();
        const stopWatching = onWindowReturn(advanceOncePassed);
        return () => {
            clearTimeout(timer);
            stopWatching();
        };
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
