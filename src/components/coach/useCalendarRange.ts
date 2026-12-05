import { useCallback, useEffect, useRef, useState } from "react";
import type { CalendarRange, NotebookError } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import type { CalendarDate } from "@/utils/coach/week";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";

type Loaded = { key: string; range: CalendarRange };

/**
 * The dates and tasks of `start..end`, read again when the range, `reloadKey` or `retry` changes.
 * An answer for an older range or request is dropped; a cancelled read is ignored; a fatal store
 * error goes to `onStoreFatal`, any other error is returned for the view to show.
 */
export function useCalendarRange({
    start,
    end,
    reloadKey,
    onStoreFatal,
}: {
    start: CalendarDate;
    end: CalendarDate;
    reloadKey: number;
    onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}): {
    range: CalendarRange | null;
    loading: boolean;
    error: NotebookError | null;
    retry: () => void;
    /** Changes the shown range in place, for an answer the store already gave. */
    update: (change: (range: CalendarRange) => CalendarRange) => void;
} {
    const key = `${start}..${end}`;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<NotebookError | null>(null);
    const [retryNonce, setRetryNonce] = useState(0);

    const tokenRef = useRef(0);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            tokenRef.current += 1;
        };
    }, []);

    useEffect(() => {
        void reloadKey;
        void retryNonce;
        const token = ++tokenRef.current;
        const current = mountedRef;
        setLoading(true);
        setError(null);
        tauri
            .notebookListCalendar({ startDate: start, endDate: end })
            .then((range) => {
                if (!current.current || tokenRef.current !== token) return;
                setLoaded({ key, range });
            })
            .catch((cause: unknown) => {
                if (!current.current || tokenRef.current !== token) return;
                const code = notebookErrorCode(cause);
                if (code === "cancelled") return;
                if (isNotebookStoreFatalError(code)) {
                    onStoreFatal(code);
                    return;
                }
                setError(code);
            })
            .finally(() => {
                if (current.current && tokenRef.current === token) setLoading(false);
            });
    }, [start, end, key, reloadKey, retryNonce, onStoreFatal]);

    const update = useCallback(
        (change: (range: CalendarRange) => CalendarRange) => {
            setLoaded((prev) =>
                prev && prev.key === key ? { key, range: change(prev.range) } : prev,
            );
        },
        [key],
    );

    return {
        range: loaded?.key === key ? loaded.range : null,
        loading,
        error,
        retry: () => setRetryNonce((n) => n + 1),
        update,
    };
}
