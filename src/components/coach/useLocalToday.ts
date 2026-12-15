import { useEffect, useState } from "react";
import { type CalendarDate, localTodayCalendarDate } from "@/utils/coach/week";

// Fire a moment after local midnight, so the re-read lands on the new date even if the timer
// runs slightly early.
const AFTER_MIDNIGHT_MS = 1_000;
// Platform setTimeout maximum; a day is far below it, but a clock change must not overflow it.
const MAX_TIMEOUT_DELAY_MS = 2_147_483_647;

function delayUntilNextLocalMidnight(now: Date): number {
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const delay = nextMidnight.getTime() - now.getTime() + AFTER_MIDNIGHT_MS;
    return Math.min(Math.max(delay, AFTER_MIDNIGHT_MS), MAX_TIMEOUT_DELAY_MS);
}

/**
 * The local calendar date, kept current while the page stays open: read again at every local
 * midnight and whenever the window regains focus or becomes visible (a suspended machine does not
 * run the midnight timer on time). A `pinned` date (tests, e2e) wins and the clock is not watched.
 */
export function useLocalToday(pinned?: CalendarDate): CalendarDate {
    const [today, setToday] = useState(() => localTodayCalendarDate());

    useEffect(() => {
        if (pinned !== undefined) return;
        const refresh = () => setToday(localTodayCalendarDate());
        const refreshWhenVisible = () => {
            if (document.visibilityState === "visible") refresh();
        };
        let timer: ReturnType<typeof setTimeout>;
        const armMidnight = () => {
            timer = setTimeout(() => {
                refresh();
                armMidnight();
            }, delayUntilNextLocalMidnight(new Date()));
        };

        refresh();
        armMidnight();
        window.addEventListener("focus", refresh);
        document.addEventListener("visibilitychange", refreshWhenVisible);
        return () => {
            clearTimeout(timer);
            window.removeEventListener("focus", refresh);
            document.removeEventListener("visibilitychange", refreshWhenVisible);
        };
    }, [pinned]);

    return pinned ?? today;
}
