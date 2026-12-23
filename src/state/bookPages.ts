/**
 * Rendered pages of the chess books open in board tabs.
 *
 * One store per tab, keyed by the book's handle and the page, so a rebound book ("Open again…")
 * never shows a page of the file before. Each page request carries an `AbortSignal`; its answer or
 * error is applied only while the tab still shows the same book and the request is still the one
 * on record. At most [`MAX_CACHED_PAGES`] pages are kept per tab, dropping those furthest from the
 * page asked for; pages further than [`KEEP_LOADING_DISTANCE`] from those in view stop loading.
 * Closing the tab aborts and drops everything (`registerTabDisposer`). Nothing here is persisted.
 *
 * A page drawn larger than its ordinary picture also gets a sharp one. Sharp pictures are large, so
 * only those [`keepSharpBookPages`] names are kept, and a failed one leaves the ordinary in place.
 */
import type { BookInfo, BookPage, PdfBookHandle } from "@/bindings";
import { isMissingOrReplacedFile } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { registerTabDisposer } from "./atoms/tabFamilies";

/** Most rendered pages kept per tab. */
export const MAX_CACHED_PAGES = 24;
/** A page further than this from the pages in view stops loading. */
export const KEEP_LOADING_DISTANCE = 3;

export type BookPageEntry =
    | { status: "loading"; controller: AbortController }
    | { status: "ready"; page: BookPage }
    | { status: "failed"; error: unknown };

type SharpEntry =
    | { status: "loading"; controller: AbortController }
    | { status: "ready"; picture: string }
    | { status: "failed" };

interface TabPages {
    handleId: string;
    pages: Map<number, BookPageEntry>;
    sharp: Map<number, SharpEntry>;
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

function abortAll({ pages, sharp }: TabPages): void {
    for (const entry of [...pages.values(), ...sharp.values()]) {
        if (entry.status === "loading") entry.controller.abort();
    }
}

/** The tab's pages for this book; a different book empties them first. */
function pagesFor(tabId: string, handle: PdfBookHandle): TabPages {
    const current = pagesByTab.get(tabId);
    if (current && current.handleId === handle.id.id) return current;
    if (current) abortAll(current);
    const fresh: TabPages = {
        handleId: handle.id.id,
        pages: new Map(),
        sharp: new Map(),
    };
    pagesByTab.set(tabId, fresh);
    return fresh;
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
    const { pages } = pagesFor(tabId, handle);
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

/** The sharp picture of a page, once it is there. */
export function sharpBookPicture(
    tabId: string,
    handle: PdfBookHandle,
    page: number,
): string | undefined {
    const current = pagesByTab.get(tabId);
    if (!current || current.handleId !== handle.id.id) return undefined;
    const entry = current.sharp.get(page);
    return entry?.status === "ready" ? entry.picture : undefined;
}

/**
 * Loads the sharp picture of `page` once. A failure is not shown and not repeated: the page stays
 * readable in its ordinary picture.
 */
export function requestSharpBookPage(tabId: string, handle: PdfBookHandle, page: number): void {
    const { sharp } = pagesFor(tabId, handle);
    if (sharp.has(page)) return;
    const controller = new AbortController();
    const entry: SharpEntry = { status: "loading", controller };
    sharp.set(page, entry);
    tauri.bookRenderSharpPage(handle, page, { signal: controller.signal }).then(
        (picture) => {
            if (sharp.get(page) !== entry) return;
            sharp.set(page, { status: "ready", picture });
            changed();
        },
        () => {
            if (sharp.get(page) === entry) sharp.set(page, { status: "failed" });
        },
    );
}

function dropSharpBookPages({ sharp }: TabPages, drop: (page: number) => boolean): void {
    for (const [page, entry] of sharp) {
        if (!drop(page)) continue;
        if (entry.status === "loading") entry.controller.abort();
        sharp.delete(page);
    }
}

/** Keeps the sharp pictures of pages `from` to `to` and drops all others, loading ones included. */
export function keepSharpBookPages(tabId: string, from: number, to: number): void {
    const current = pagesByTab.get(tabId);
    if (current) dropSharpBookPages(current, (page) => page < from || page > to);
}

/** Drops the pages `drop` names, ending the load of those still loading. */
function dropBookPages(
    { pages }: TabPages,
    drop: (page: number, entry: BookPageEntry) => boolean,
): void {
    let removed = false;
    for (const [page, entry] of pages) {
        if (!drop(page, entry)) continue;
        if (entry.status === "loading") entry.controller.abort();
        pages.delete(page);
        removed = true;
    }
    if (removed) changed();
}

/** Stops loading the pages further than [`KEEP_LOADING_DISTANCE`] from pages `first` to `last`. */
export function abortDistantBookPages(tabId: string, first: number, last: number): void {
    const current = pagesByTab.get(tabId);
    if (!current) return;
    dropBookPages(
        current,
        (page, entry) =>
            entry.status === "loading" &&
            (page < first - KEEP_LOADING_DISTANCE || page > last + KEEP_LOADING_DISTANCE),
    );
}

/**
 * Forgets the pages outside `first` to `last` that failed because the book's file was away, so
 * they are asked for again when they come into view.
 */
export function forgetGoneBookPagesOutside(tabId: string, first: number, last: number): void {
    const current = pagesByTab.get(tabId);
    if (!current) return;
    dropBookPages(
        current,
        (page, entry) =>
            entry.status === "failed" &&
            (page < first || page > last) &&
            isMissingOrReplacedFile(entry.error),
    );
}

/** Stops every page load of the tab and drops its pages (the panel closed, the tab closed). */
export function disposeBookPages(tabId: string): void {
    const current = pagesByTab.get(tabId);
    if (!current) return;
    abortAll(current);
    pagesByTab.delete(tabId);
    changed();
}

registerTabDisposer(disposeBookPages);

/** Most book descriptions kept (title and page shapes), newest first. */
const MAX_REMEMBERED_BOOKS = 16;
const rememberedBooks = new Map<string, BookInfo>();

/** Test isolation only. */
export function clearBookPagesForTests(): void {
    for (const current of pagesByTab.values()) abortAll(current);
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

/**
 * Stops every page load of the tab and keeps its rendered pages (the panel was unmounted); the
 * sharp pictures go, as nothing shows them.
 */
export function abortBookPageLoads(tabId: string): void {
    const current = pagesByTab.get(tabId);
    if (!current) return;
    dropSharpBookPages(current, () => true);
    dropBookPages(current, (_page, entry) => entry.status === "loading");
}
