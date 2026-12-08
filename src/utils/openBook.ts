import type { BookInfo } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { rememberBookInfo } from "@/state/bookPages";
import type { TabBook } from "@/state/workspaceTypes";

/**
 * Lets the player pick a chess book (PDF) and answers it with the tab field that opens it on its
 * first page. A dismissed picker rejects with the native `Cancellation`, which callers keep silent
 * (`notifyUnlessCancelled`). The call always carries a signal, so it runs under a ticket owned by
 * this window: closing the window cancels it, as does `signal` when the caller passes its own.
 */
export async function pickBook(
    signal: AbortSignal = new AbortController().signal,
): Promise<{ info: BookInfo; book: TabBook }> {
    const info = await tauri.bookOpen({ signal });
    rememberBookInfo(info);
    return { info, book: { handle: info.handle, page: 1 } };
}
