import { useCallback, useEffect, useMemo, useRef } from "react";
import { normalizeError } from "@/platform/errors";

type PendingRange = { controller: AbortController; start: number; end: number };

/**
 * Shared virtual-list loading contract. A path change invalidates every
 * outstanding response; concurrent requests for the same range share work.
 * `abortOutside` cancels the loads of ranges the list has scrolled past, so
 * fast scrolling never piles up native reads for rows nobody sees.
 */
export function useVirtualPageLoader<T>(
    identity: string,
    load: (start: number, end: number, options?: { signal?: AbortSignal }) => Promise<readonly T[]>,
    merge: (start: number, values: readonly T[]) => void,
) {
    const generation = useRef(0);
    const pending = useRef(new Map<string, Promise<void>>());
    const controllers = useRef(new Map<string, PendingRange>());
    const loadRef = useRef(load);
    const mergeRef = useRef(merge);
    loadRef.current = load;
    mergeRef.current = merge;

    useEffect(() => {
        const pendingControllers = controllers.current;
        const pendingRequests = pending.current;
        generation.current += 1;
        for (const { controller } of pendingControllers.values()) {
            controller.abort();
        }
        pendingControllers.clear();
        pendingRequests.clear();
        return () => {
            generation.current += 1;
            for (const { controller } of pendingControllers.values()) {
                controller.abort();
            }
            pendingControllers.clear();
            pendingRequests.clear();
        };
    }, [identity]);

    const loadRange = useCallback((start: number, end: number) => {
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) return;
        const key = `${start}:${end}`;
        const existing = pending.current.get(key);
        if (existing) return existing;
        const current = generation.current;
        const controller = new AbortController();
        controllers.current.set(key, { controller, start, end });
        const request = loadRef
            .current(start, end, { signal: controller.signal })
            .then((values) => {
                if (generation.current === current && !controller.signal.aborted) {
                    mergeRef.current(start, values);
                }
            })
            .catch((error) => {
                const appError = normalizeError(error);
                if (appError.category !== "cancelled") {
                    throw error;
                }
            })
            .finally(() => {
                if (
                    generation.current === current &&
                    controllers.current.get(key)?.controller === controller
                ) {
                    controllers.current.delete(key);
                }
                if (generation.current === current && pending.current.get(key) === request) {
                    pending.current.delete(key);
                }
            });
        pending.current.set(key, request);
        return request;
    }, []);

    /** Cancels every pending load whose range shares no row with `start`..`end` (inclusive). */
    const abortOutside = useCallback((start: number, end: number) => {
        for (const [key, range] of controllers.current) {
            if (range.end >= start && range.start <= end) continue;
            range.controller.abort();
            controllers.current.delete(key);
            pending.current.delete(key);
        }
    }, []);

    return useMemo(() => ({ loadRange, abortOutside }), [loadRange, abortOutside]);
}
