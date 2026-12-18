import { useAtom } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { bookViewAtom } from "@/state/atoms";
import type { BookFit, BookView } from "@/state/bookView";
import type { TabBook } from "@/state/workspaceTypes";
import { snappedZoom, wheelZoom } from "@/utils/bookLayout";
import type { Tab } from "@/utils/tabs";

/** A zoom is stored once it has rested this long. */
const SETTLE_MS = 300;

/**
 * How the tab's book is shown. The panel follows at once; the tab and the view a next book starts
 * with are written when the zoom settles, and a write still waiting is made when the panel or the
 * page goes away. `onStored` is told in the same moment, as no later render may come.
 */
export function useBookView(
    book: TabBook,
    setTab: (update: Tab | ((tab: Tab) => Tab)) => boolean,
    onStored: (view: BookView) => void,
) {
    const [preferred, setPreferred] = useAtom(bookViewAtom);
    const [view, setView] = useState<BookView>(() => book.view ?? preferred);
    // The newest view, for wheel events that arrive before the next render.
    const latest = useRef(view);
    // The wheel's own zoom, which passes through the fit where the shown one rests on it.
    const wheelZoomRef = useRef<number | null>(null);
    const timer = useRef<number | undefined>(undefined);

    const store = useCallback(
        (next: BookView) =>
            setTab((current) =>
                current.book ? { ...current, book: { ...current.book, view: next } } : current,
            ),
        [setTab],
    );
    const flush = useCallback(() => {
        if (timer.current === undefined) return;
        window.clearTimeout(timer.current);
        timer.current = undefined;
        wheelZoomRef.current = null;
        store(latest.current);
        setPreferred(latest.current);
        onStored(latest.current);
    }, [onStored, setPreferred, store]);

    // A tab without a view of its own gets one, so a choice in another tab never changes it.
    const hasView = book.view !== undefined;
    useEffect(() => {
        if (!hasView) store(latest.current);
    }, [hasView, store]);

    useEffect(() => {
        window.addEventListener("pagehide", flush);
        window.addEventListener("beforeunload", flush);
        return () => {
            window.removeEventListener("pagehide", flush);
            window.removeEventListener("beforeunload", flush);
            flush();
        };
    }, [flush]);

    const show = useCallback(
        (next: BookView) => {
            latest.current = next;
            setView(next);
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(flush, SETTLE_MS);
        },
        [flush],
    );
    const setFit = useCallback(
        (fit: BookFit) => {
            wheelZoomRef.current = null;
            show({ fit, zoom: 1 });
        },
        [show],
    );
    const setZoom = useCallback(
        (zoom: number) => {
            wheelZoomRef.current = null;
            show({ ...latest.current, zoom });
        },
        [show],
    );
    const wheelZoomBy = useCallback(
        (pixels: number) => {
            const next = wheelZoom(wheelZoomRef.current ?? latest.current.zoom, pixels);
            wheelZoomRef.current = next;
            const zoom = snappedZoom(next);
            if (zoom === latest.current.zoom) return false;
            show({ ...latest.current, zoom });
            return true;
        },
        [show],
    );
    return { view, setFit, setZoom, wheelZoomBy };
}
