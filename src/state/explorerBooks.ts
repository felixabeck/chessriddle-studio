import { z } from "zod";
import type { ExplorerBook, OpeningBookHandle } from "@/bindings";
import { capabilityKey, openingBookHandleSchema } from "@/utils/pathCapabilities";

export const EXPLORER_BOOKS_KEY = "explorer-books";
/** The most ChessBase opening books the explorer lists. */
export const MAX_EXPLORER_BOOKS = 32;

/**
 * The ChessBase opening books the user added to the explorer, in the order they were added. Each
 * owns its file's capability. Strict and non-transforming: the startup path-owner snapshot reads
 * the same value.
 */
export const explorerBooksSchema: z.ZodType<ExplorerBook[]> = z
    .array(z.object({ handle: openingBookHandleSchema, name: z.string() }).strict())
    .max(MAX_EXPLORER_BOOKS)
    .refine((books) => new Set(books.map(explorerBookKey)).size === books.length);

export function explorerBookKey(book: ExplorerBook): string {
    return capabilityKey(book.handle);
}

export function findExplorerBook(
    books: readonly ExplorerBook[],
    handle: OpeningBookHandle,
): ExplorerBook | undefined {
    const key = capabilityKey(handle);
    return books.find((book) => explorerBookKey(book) === key);
}

/** The list with `book`; a book already listed keeps its place, and a full list stays as it is. */
export function withExplorerBook(books: ExplorerBook[], book: ExplorerBook): ExplorerBook[] {
    if (findExplorerBook(books, book.handle) || books.length >= MAX_EXPLORER_BOOKS) return books;
    return [...books, book];
}
