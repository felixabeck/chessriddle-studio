/** The chess books opened last, with the page and view each was left in, and the view used last. */
import { atom } from "jotai";
import type { PdfBookHandle } from "@/bindings";
import {
    RECENT_BOOKS_KEY,
    recentBooksSchema,
    withoutRecentBook,
    withRecentBook,
    type RecentBook,
} from "../recentBooks";
import { bookViewSchema, DEFAULT_BOOK_VIEW, type BookView } from "../bookView";
import { createZodStorage } from "../utils";
import { documentPreferences } from "./rendererState";

export const recentBooksAtom = documentPreferences.atomWithStorage<RecentBook[]>(
    RECENT_BOOKS_KEY,
    [],
    createZodStorage(recentBooksSchema, localStorage),
);

/** What a book not read before opens in. */
export const bookViewAtom = documentPreferences.atomWithStorage<BookView>(
    "book-view",
    DEFAULT_BOOK_VIEW,
    createZodStorage(bookViewSchema, localStorage),
);

export const recordRecentBookAtom = atom(null, (get, set, book: Omit<RecentBook, "lastOpened">) => {
    set(recentBooksAtom, withRecentBook(get(recentBooksAtom), { ...book, lastOpened: Date.now() }));
});

export const forgetRecentBookAtom = atom(null, (get, set, handle: PdfBookHandle) => {
    set(recentBooksAtom, withoutRecentBook(get(recentBooksAtom), handle));
});
