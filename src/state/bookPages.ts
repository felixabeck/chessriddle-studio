/**
 * Rendered pages of the chess books open in board tabs.
 *
 * One store per tab, keyed by the book's handle and the page, so a rebound book ("Open again…")
 * never shows a page of the file before. Each page request carries an `AbortSignal`; its answer or
 * error is applied only while the tab still shows the same book and the request is still the one
 * on record. At most [`MAX_CACHED_PAGES`] pages are kept per tab, dropping those furthest from the
 * page in view; pages further than [`KEEP_LOADING_DISTANCE`] from it stop loading. Closing the tab
 * aborts and drops everything (`registerTabDisposer`). Nothing here is persisted.
 */
import type { BookInfo, BookPage, PdfBookHandle } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { registerTabDisposer } from "./atoms/tabFamilies";

/** Most rendered pages kept per tab. */
export const MAX_CACHED_PAGES = 24;
/** A page further than this from the page in view stops loading. */
export const KEEP_LOADING_DISTANCE = 3;

export type BookPageEntry =
    | { status: "loading"; controller: AbortController }
    | { status: "ready"; page: BookPage }
    | { status: "failed"; error: unknown };

interface TabPages {
    handleId: string;
    pages: Map<number, BookPageEntry>;
}

const pagesByTab = new Map<string, TabPages>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
    version += 1;
    for (const listener of listeners) listener();
}

/** For `useSyncExternalStore`: a change of any tab's pages. */
export function subscribeBookPages(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** For `useSyncExternalStore`: changes whenever any page entry changes. */
export function bookPagesVersion(): number {
    return version;
}

function abortAll(pages: Map<number, BookPageEntry>): void {
    for (const entry of pages.values()) {
        if (entry.status === "loading") entry.controller.abort();
    }
}

/** The tab's pages for this book; a different book empties them first. */
function pagesFor(tabId: string, handle: PdfBookHandle): Map<number, BookPageEntry> {
    const current = pagesByTab.get(tabId);
    if (current && current.handleId === handle.id.id) return current.pages;
    if (current) abortAll(current.pages);
    const fresh: TabPages = { handleId: handle.id.id, pages: new Map() };
    pagesByTab.set(tabId, fresh);
    return fresh.pages;
}

/** The entry of one page, if the tab holds this book. */
export function bookPageEntry(
    tabId: string,
    handle: PdfBookHandle,
    page: number,
): BookPageEntry | undefined {
    const current = pagesByTab.get(tabId);
    if (!current || current.handleId !== handle.id.id) return undefined;
    return current.pages.get(page);
}

/** Drops pages beyond the bound, furthest from `around` first, never a loading one. */
function trim(pages: Map<number, BookPageEntry>, around: number): void {
    if (pages.size <= MAX_CACHED_PAGES) return;
    const candidates = [...pages.entries()]
        .filter(([, entry]) => entry.status !== "loading")
        .sort(([a], [b]) => Math.abs(b - around) - Math.abs(a - around));
    for (const [page] of candidates) {
        if (pages.size <= MAX_CACHED_PAGES) break;
        pages.delete(page);
    }
}

/**
 * Loads `page` of the tab's book unless it is loading or loaded. `force` loads a failed page again
 * (the player's "Try again"); a failed page is never loaded again on its own.
 */
export function requestBookPage(
    tabId: string,
    handle: PdfBookHandle,
    page: number,
    { force = false }: { force?: boolean } = {},
): void {
    const pages = pagesFor(tabId, handle);
    const existing = pages.get(page);
    if (existing && (existing.status !== "failed" || !force)) return;
    const controller = new AbortController();
    const entry: BookPageEntry = { status: "loading", controller };
    pages.set(page, entry);
    trim(pages, page);
    changed();
    const isCurrent = () =>
        pagesByTab.get(tabId)?.handleId === handle.id.id && pages.get(page) === entry;
    tauri.bookRenderPage(handle, page, { signal: controller.signal }).then(
        (rendered) => {
            if (!isCurrent()) return;
            pages.set(page, { status: "ready", page: rendered });
            trim(pages, page);
            changed();
        },
        (error: unknown) => {
            if (!isCurrent()) return;
            if (controller.signal.aborted) pages.delete(page);
            else pages.set(page, { status: "failed", error });
            changed();
        },
    );
}

/** Stops loading the pages further than [`KEEP_LOADING_DISTANCE`] from `around`. */
export function abortDistantBookPages(tabId: string, around: number): void {
    const current = pagesByTab.get(tabId);
    if (!current) return;
    let removed = false;
    for (const [page, entry] of current.pages) {
        if (entry.status === "loading" && Math.abs(page - around) > KEEP_LOADING_DISTANCE) {
            entry.controller.abort();
            current.pages.delete(page);
            removed = true;
        }
    }
    if (removed) changed();
}

/** Stops every page load of the tab and drops its pages (the panel closed, the tab closed). */
export function disposeBookPages(tabId: string): void {
    const current = pagesByTab.get(tabId);
    if (!current) return;
    abortAll(current.pages);
    pagesByTab.delete(tabId);
    changed();
}

registerTabDisposer(disposeBookPages);

/** Most book descriptions kept (title and page shapes), newest first. */
const MAX_REMEMBERED_BOOKS = 16;
const rememberedBooks = new Map<string, BookInfo>();

/** Test isolation only. */
export function clearBookPagesForTests(): void {
    for (const current of pagesByTab.values()) abortAll(current.pages);
    pagesByTab.clear();
    rememberedBooks.clear();
    changed();
}

/** Drops what is remembered about a book whose file was moved or replaced. */
export function forgetBookInfo(handle: PdfBookHandle): void {
    rememberedBooks.delete(handle.id.id);
}

/**
 * Keeps what `book_open` or `book_info` answered, so the panel does not read the book again. At most
 * [`MAX_REMEMBERED_BOOKS`] books are kept; remembering a book again makes it the newest.
 */
export function rememberBookInfo(info: BookInfo): void {
    rememberedBooks.delete(info.handle.id.id);
    rememberedBooks.set(info.handle.id.id, info);
    while (rememberedBooks.size > MAX_REMEMBERED_BOOKS) {
        const oldest = rememberedBooks.keys().next().value;
        if (oldest === undefined) break;
        rememberedBooks.delete(oldest);
    }
}

/** The kept description of a book, if any. */
export function rememberedBookInfo(handle: PdfBookHandle): BookInfo | undefined {
    return rememberedBooks.get(handle.id.id);
}

/** Stops every page load of the tab and keeps its rendered pages (the panel was unmounted). */
export function abortBookPageLoads(tabId: string): void {
    const current = pagesByTab.get(tabId);
    if (!current) return;
    let removed = false;
    for (const [page, entry] of current.pages) {
        if (entry.status === "loading") {
            entry.controller.abort();
            current.pages.delete(page);
            removed = true;
        }
    }
    if (removed) changed();
}
