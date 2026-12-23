import { useCallback, useEffect, useRef, useState } from "react";
import type { BookHit, BookSearch, PdfBookHandle } from "@/bindings";
import { errorUnlessCancelled, isMissingOrReplacedFile, normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";

/** The fewest and most characters searched for (native `MIN_QUERY_CHARS`, `MAX_QUERY_CHARS`). */
const MIN_SEARCH_CHARS = 2;
export const MAX_SEARCH_CHARS = 100;
/** The search starts once the typing rests this long. */
const TYPING_PAUSE_MS = 300;

export type BookSearchState =
    | { status: "idle" }
    | { status: "searching" }
    | { status: "done"; found: BookSearch; current: number }
    | { status: "failed"; message: string };

const IDLE: BookSearchState = { status: "idle" };

/**
 * The nearest hit on `page` or after it, else the first in the book, so a search goes on from where
 * the player reads. The hits of a cut search are not in page order: they begin at the page it was
 * asked from.
 */
function firstFrom(hits: readonly BookHit[], page: number): number {
    const pages = hits.map((hit) => hit.page);
    const ahead = pages.filter((at) => at >= page);
    return Math.max(0, pages.indexOf(Math.min(...(ahead.length > 0 ? ahead : pages))));
}

/**
 * The search in the open book: a newer text ends the search before it, and closing the search or
 * the panel ends a running one. `onShow` brings a hit into view.
 */
export function useBookSearch({
    handle,
    pageInView,
    onShow,
    onUnavailable,
}: {
    handle: PdfBookHandle;
    pageInView: number;
    onShow: (hit: BookHit) => void;
    onUnavailable: () => void;
}) {
    const [opened, setOpened] = useState(false);
    const [query, setQueryText] = useState("");
    const [state, setState] = useState<BookSearchState>(IDLE);
    const running = useRef<AbortController | null>(null);
    // Where the player reads: the page they last went to. A page the search itself led to while they
    // were typing is not one, so a longer text still starts from where they were.
    const readingAt = useRef(pageInView);
    const ledTo = useRef<number | null>(null);
    useEffect(() => {
        if (pageInView === ledTo.current) return;
        readingAt.current = pageInView;
        ledTo.current = null;
    }, [pageInView]);

    const setQuery = useCallback(
        (text: string) => {
            setQueryText(text);
            running.current?.abort();
            const wanted = text.trim();
            if ([...wanted].length < MIN_SEARCH_CHARS) {
                running.current = null;
                setState(IDLE);
                return;
            }
            const controller = new AbortController();
            running.current = controller;
            setState({ status: "searching" });
            const timer = window.setTimeout(() => {
                const options = { signal: controller.signal };
                tauri.bookSearch(handle, wanted, readingAt.current, options).then(
                    (found) => {
                        if (controller.signal.aborted) return;
                        const current = firstFrom(found.hits, readingAt.current);
                        setState({ status: "done", found, current });
                        const hit = found.hits[current];
                        if (!hit) return;
                        ledTo.current = hit.page;
                        onShow(hit);
                    },
                    (error: unknown) => {
                        if (controller.signal.aborted || errorUnlessCancelled(error) === null)
                            return;
                        if (isMissingOrReplacedFile(error)) onUnavailable();
                        else setState({ status: "failed", message: normalizeError(error).message });
                    },
                );
            }, TYPING_PAUSE_MS);
            controller.signal.addEventListener("abort", () => window.clearTimeout(timer));
        },
        [handle, onShow, onUnavailable],
    );
    useEffect(() => () => running.current?.abort(), []);

    /** The next (`1`) or previous (`-1`) hit, from the last to the first and back. */
    const step = useCallback(
        (direction: 1 | -1) => {
            if (state.status !== "done" || state.found.hits.length === 0) return;
            const count = state.found.hits.length;
            const current = (state.current + direction + count) % count;
            setState({ ...state, current });
            const hit = state.found.hits[current]!;
            readingAt.current = hit.page;
            ledTo.current = hit.page;
            onShow(hit);
        },
        [onShow, state],
    );
    const toggle = useCallback(() => {
        if (opened) setQuery("");
        else {
            readingAt.current = pageInView;
            ledTo.current = null;
        }
        setOpened(!opened);
    }, [opened, pageInView, setQuery]);

    return { opened, toggle, query, setQuery, state, step };
}
