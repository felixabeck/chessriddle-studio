import { useEffect, useSyncExternalStore } from "react";
import { isMissingOrReplacedFile } from "@/platform/errors";
import {
    abortBookPageLoads,
    abortDistantBookPages,
    bookPageEntry,
    bookPagesVersion,
    keepSharpBookPages,
    requestBookPage,
    requestSharpBookPage,
    subscribeBookPages,
} from "@/state/bookPages";
import type { TabBook } from "@/state/workspaceTypes";
import { sizeAt } from "@/utils/bookLayout";

/** The long edge of a page's ordinary picture, in device pixels (native `MAX_LONG_EDGE`). */
const ORDINARY_LONG_EDGE = 2048;
/** A page drawn up to this much larger than its picture still looks sharp. */
const SHARP_FROM = 1.1;

/**
 * Loads the pages in view and their neighbours, stops loading those far away, and fetches a sharp
 * picture of each page in view that is drawn larger than its ordinary one. A missing or replaced
 * book seen by any page in view leads to "Open again…".
 */
export function useVisibleBookPages({
    tabId,
    book,
    ratios,
    first,
    last,
    pageInView,
    width,
    onUnavailable,
}: {
    tabId: string;
    book: TabBook;
    ratios: readonly number[];
    first: number;
    last: number;
    pageInView: number;
    /** A page's drawn width, 0 while the panel has no size. */
    width: number;
    onUnavailable: () => void;
}) {
    const { handle } = book;
    const version = useSyncExternalStore(subscribeBookPages, bookPagesVersion);
    const pageCount = ratios.length;

    useEffect(() => {
        if (width <= 0) return;
        for (let page = Math.max(1, first - 1); page <= Math.min(pageCount, last + 1); page++) {
            requestBookPage(tabId, handle, page);
        }
        abortDistantBookPages(tabId, pageInView);
    }, [first, handle, last, pageCount, pageInView, tabId, width]);

    useEffect(() => {
        if (width <= 0) return;
        keepSharpBookPages(tabId, first - 1, last + 1);
        for (let page = first; page <= last; page++) {
            const size = sizeAt(width, ratios[page - 1]);
            const drawn = Math.max(size.width, size.height) * window.devicePixelRatio;
            // The ordinary picture comes first: it is what the player waits for.
            if (
                drawn > ORDINARY_LONG_EDGE * SHARP_FROM &&
                bookPageEntry(tabId, handle, page)?.status === "ready"
            ) {
                requestSharpBookPage(tabId, handle, page);
            }
        }
    }, [first, handle, last, ratios, tabId, version, width]);

    useEffect(() => () => abortBookPageLoads(tabId), [tabId]);

    const bookGone = useSyncExternalStore(subscribeBookPages, () => {
        for (let page = first; page <= last; page++) {
            const entry = bookPageEntry(tabId, handle, page);
            if (entry?.status === "failed" && isMissingOrReplacedFile(entry.error)) return true;
        }
        return false;
    });
    useEffect(() => {
        if (bookGone) onUnavailable();
    }, [bookGone, onUnavailable]);
}
