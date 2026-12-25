import { useEffect, useState } from "react";
import { type CalendarDate, localTodayCalendarDate } from "@/utils/coach/week";
import { MAX_CLOCK_WAIT_MS, onWindowReturn } from "@/hooks/windowReturn";

// Fire a moment after local midnight, so the re-read lands on the new date even if the timer
// runs slightly early.
const AFTER_MIDNIGHT_MS = 1_000;

/** Until just after local midnight, or the longest wait before the clock is read again. */
function delayUntilNextRead(now: Date): number {
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const delay = nextMidnight.getTime() - now.getTime() + AFTER_MIDNIGHT_MS;
    return Math.min(Math.max(delay, AFTER_MIDNIGHT_MS), MAX_CLOCK_WAIT_MS);
}

/**
 * The local calendar date, kept current while the page stays open: read again at every local
 * midnight, at least once a minute (a suspended machine does not run the midnight timer on time)
 * and whenever the window regains focus or becomes visible. A `pinned` date (tests, e2e) wins and
 * the clock is not watched.
 */
export function useLocalToday(pinned?: CalendarDate): CalendarDate {
    const [today, setToday] = useState(() => localTodayCalendarDate());

    useEffect(() => {
        if (pinned !== undefined) return;
        const refresh = () => setToday(localTodayCalendarDate());
        let timer: ReturnType<typeof setTimeout>;
        const armRead = () => {
            timer = setTimeout(() => {
                refresh();
                armRead();
            }, delayUntilNextRead(new Date()));
        };

        refresh();
        armRead();
        const stopWatching = onWindowReturn(refresh);
        return () => {
            clearTimeout(timer);
            stopWatching();
        };
    }, [pinned]);

    return pinned ?? today;
}
