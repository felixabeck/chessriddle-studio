import type { TFunction } from "i18next";
import { inlineFailureMessage } from "@/components/files/notifyError";

/** The sentence for a book, or a part of it, that could not be read. */
export function bookFailureMessage(error: unknown, t: TFunction): string {
    const fallback = t("Book.Unreadable");
    return inlineFailureMessage(error, undefined, fallback) ?? fallback;
}
