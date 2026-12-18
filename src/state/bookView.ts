import { z } from "zod";

/** A 1-based page of a book (the native page index is a u32). */
export const bookPageSchema = z.number().int().min(1).max(4_294_967_295);

/** How a book's pages are fitted: one whole page at a time, or a list as wide as the panel. */
export type BookFit = "page" | "width";

export const MIN_BOOK_ZOOM = 0.5;
export const MAX_BOOK_ZOOM = 4;

/** `zoom` is relative to the fit (1 = fitted). Non-transforming: a stored view parses to itself. */
export const bookViewSchema = z
    .object({
        fit: z.enum(["page", "width"]),
        zoom: z.number().min(MIN_BOOK_ZOOM).max(MAX_BOOK_ZOOM),
    })
    .strict();

export type BookView = z.infer<typeof bookViewSchema>;

export const DEFAULT_BOOK_VIEW: BookView = { fit: "page", zoom: 1 };
