import { useCallback, useEffect, useRef, useState } from "react";
import type { NotebookError } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { addCalendarDays, type CalendarDate, type CalendarDateRange } from "@/utils/coach/week";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";

const covers = (range: CalendarDateRange, start: CalendarDate, end: CalendarDate) =>
    range.startDate <= start && range.endDate >= end;

/** `week` with the week before and after it, so a step to a neighbour needs no wait. */
export function withNeighbourWeeks(week: CalendarDateRange): CalendarDateRange {
    return {
        startDate: addCalendarDays(week.startDate, -7),
        endDate: addCalendarDays(week.endDate, 7),
    };
}

/**
 * What `read` answers for the days `readStart..readEnd`, read again when they, `reloadKey` or
 * `retry` change. The answer before stays while it covers `start..end`, the days the view
 * shows, so a step inside the days already read never blanks the view. An answer for an older
 * request is dropped; a cancelled read is ignored; a fatal store error goes to `onStoreFatal`, any
 * other error is returned for the view to show and stays through a retry until the next answer.
 * `read` and `onStoreFatal` must keep their identity between renders. A `read` of several pages may
 * stop and answer `null` once `isCurrent` is false.
 */
export function useRangeRead<T>({
    start,
    end,
    readStart,
    readEnd,
    reloadKey,
    read,
    onStoreFatal,
}: {
    start: CalendarDate;
    end: CalendarDate;
    readStart: CalendarDate;
    readEnd: CalendarDate;
    reloadKey: number;
    read: (range: CalendarDateRange, isCurrent: () => boolean) => Promise<T | null>;
    onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}): {
    data: T | null;
    loading: boolean;
    error: NotebookError | null;
    retry: () => void;
    /**
     * Changes everything read, also the days around the shown ones, for what the store already gave.
     * A read under way at that moment is started again, as it may have missed the change.
     */
    update: (change: (data: T) => T) => void;
} {
    const [loaded, setLoaded] = useState<{ range: CalendarDateRange; data: T } | null>(null);
    const [retryNonce, setRetryNonce] = useState(0);
    const request = `${readStart}..${readEnd}|${reloadKey}|${retryNonce}`;
    // Which request ended last, and how. Compared with the current one while rendering, so a new request
    // reads as loading in its very first frame.
    const [settled, setSettled] = useState<{
        request: string;
        range: CalendarDateRange;
        error: NotebookError | null;
    } | null>(null);
    const loading = settled?.request !== request;

    const inFlightRef = useRef(false);
    useEffect(() => {
        let live = true;
        const isCurrent = () => live;
        const range = { startDate: readStart, endDate: readEnd };
        const settle = (error: NotebookError | null) => {
            inFlightRef.current = false;
            setSettled({ request, range, error });
        };
        inFlightRef.current = true;
        read(range, isCurrent)
            .then((data) => {
                if (!live) return;
                if (data !== null) setLoaded({ range, data });
                settle(null);
            })
            .catch((cause: unknown) => {
                if (!live) return;
                const code = notebookErrorCode(cause);
                const fatal = isNotebookStoreFatalError(code);
                settle(code === "cancelled" || fatal ? null : code);
                if (fatal) onStoreFatal(code);
            });
        return () => {
            live = false;
            inFlightRef.current = false;
        };
    }, [readStart, readEnd, request, read, onStoreFatal]);

    const retry = useCallback(() => setRetryNonce((n) => n + 1), []);
    const update = useCallback((change: (data: T) => T) => {
        setLoaded((prev) => prev && { ...prev, data: change(prev.data) });
        if (inFlightRef.current) setRetryNonce((n) => n + 1);
    }, []);

    return {
        data: loaded && covers(loaded.range, start, end) ? loaded.data : null,
        loading,
        error: settled && covers(settled.range, start, end) ? settled.error : null,
        retry,
        update,
    };
}

/** How long a view keeps its last answer for a period not read yet, before it shows a loader. */
export const HOLD_ANSWER_MS = 400;

/**
 * `current`, or for a moment the answer before it while the next one is `waiting`: a local read
 * takes a few milliseconds, and blanking the view for them makes everything below it jump. `held`
 * is true while the older answer shows; the view then draws it `inert`, under the period it is
 * about. `current` must keep its identity between renders.
 */
export function useHeldAnswer<T>(
    current: T | null,
    waiting: boolean,
): { shown: T | null; held: boolean } {
    const [last, setLast] = useState(current);
    if (current !== last && (current !== null || !waiting)) setLast(current);
    const held = current === null && waiting && last !== null;
    useEffect(() => {
        if (!held) return;
        const id = setTimeout(() => setLast(null), HOLD_ANSWER_MS);
        return () => clearTimeout(id);
    }, [held]);
    return { shown: held ? last : current, held };
}
