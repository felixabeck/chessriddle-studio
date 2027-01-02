import { useEffect, useRef, useState } from "react";
import { afterLanding } from "@/chessground/pieceMovement";

/**
 * `value`, for a reader whose every render is expensive: a change reaches it `intervalMs` after the
 * last one at the earliest and never while a piece is moving; the newest value always does in the
 * end. Under another `scope` the value is about something else and shows at once.
 */
export function useUnhurriedValue<T>(value: T, scope: unknown, intervalMs: number): T {
    const [shown, setShown] = useState({ value, scope });
    // React renders again with the new state before anything is drawn.
    if (shown.scope !== scope) setShown({ value, scope });
    const newest = useRef(shown);
    const shownAt = useRef(0);
    useEffect(() => {
        newest.current = { value, scope };
    });
    useEffect(() => {
        shownAt.current = performance.now();
    }, [shown]);
    const pending = value !== shown.value;
    useEffect(() => {
        if (!pending) return;
        let cancel = () => {};
        const timer = window.setTimeout(
            () => {
                cancel = afterLanding(() => setShown(newest.current));
            },
            Math.max(0, shownAt.current + intervalMs - performance.now()),
        );
        return () => {
            window.clearTimeout(timer);
            cancel();
        };
        // `shown` as well: a value that changes together with an arrival leaves `pending` true.
    }, [pending, shown, intervalMs]);
    return shown.value;
}
