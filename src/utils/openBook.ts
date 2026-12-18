import type { getDefaultStore } from "jotai";
import type { BookInfo, PdfBookHandle } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { bookViewAtom, recentBooksAtom } from "@/state/atoms";
import { rememberBookInfo } from "@/state/bookPages";
import { findRecentBook } from "@/state/recentBooks";
import type { TabBook } from "@/state/workspaceTypes";

/**
 * Lets the player pick a chess book (PDF). A dismissed picker rejects with the native
 * `Cancellation`, which callers keep silent (`notifyUnlessCancelled`). The call always carries a
 * signal, so it runs under a ticket owned by this window: closing the window cancels it, as does
 * `signal` when the caller passes its own.
 */
export async function pickBook(
    signal: AbortSignal = new AbortController().signal,
): Promise<BookInfo> {
    const info = await tauri.bookOpen({ signal });
    rememberBookInfo(info);
    return info;
}

/**
 * The tab field that opens a book: where the player left it, or on its first page in the view used
 * last.
 */
export function bookForTab(
    store: Pick<ReturnType<typeof getDefaultStore>, "get">,
    handle: PdfBookHandle,
): TabBook {
    const recent = findRecentBook(store.get(recentBooksAtom), handle);
    return {
        handle,
        page: recent?.page ?? 1,
        view: recent?.view ?? store.get(bookViewAtom),
    };
}

/** [`pickBook`] for a tab of its own: the tab's name and book. */
export async function pickBookForTab(
    store: Pick<ReturnType<typeof getDefaultStore>, "get">,
): Promise<{ name: string; book: TabBook }> {
    const info = await pickBook();
    return { name: info.title, book: bookForTab(store, info.handle) };
}
