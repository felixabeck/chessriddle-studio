import { z } from "zod";
import type { PdfBookHandle } from "@/bindings";
import { capabilityKey, pdfBookHandleSchema } from "@/utils/pathCapabilities";
import { bookPageSchema, bookViewSchema } from "./bookView";

export const RECENT_BOOKS_KEY = "recent-books";
/** The most chess books remembered with the page the player was on. */
export const MAX_RECENT_BOOKS = 10;

const recentBookSchema = z
    .object({
        handle: pdfBookHandleSchema,
        title: z.string(),
        page: bookPageSchema,
        pageCount: bookPageSchema,
        view: bookViewSchema,
        lastOpened: z.number(),
    })
    .strict();

/**
 * The chess books (PDF) opened last, newest first, one entry per file. Each owns its file's
 * capability, so a closed book opens again without the picker. Strict and non-transforming: the
 * startup path-owner snapshot reads the same value.
 */
export const recentBooksSchema = z.array(recentBookSchema).max(MAX_RECENT_BOOKS);

export type RecentBook = z.infer<typeof recentBookSchema>;

export function findRecentBook(
    books: readonly RecentBook[],
    handle: PdfBookHandle,
): RecentBook | undefined {
    return books.find((book) => capabilityKey(book.handle) === capabilityKey(handle));
}

export function withoutRecentBook(
    books: readonly RecentBook[],
    handle: PdfBookHandle,
): RecentBook[] {
    return books.filter((book) => capabilityKey(book.handle) !== capabilityKey(handle));
}

/** The list with `book` in front; the oldest falls out of a full list. */
export function withRecentBook(books: readonly RecentBook[], book: RecentBook): RecentBook[] {
    return [book, ...withoutRecentBook(books, book.handle)].slice(0, MAX_RECENT_BOOKS);
}
