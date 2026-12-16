import type { TFunction } from "i18next";
import type { OpeningBookFailure } from "@/bindings";

/** The translated sentence for a ChessBase opening book that cannot be used. */
export function openingBookFailureMessage(t: TFunction, failure: OpeningBookFailure): string {
    switch (failure) {
        case "unreadable":
            return t("OpeningBook.Unreadable");
        case "missingFile":
            return t("OpeningBook.MissingFile");
        case "indexMismatch":
            return t("OpeningBook.IndexMismatch");
    }
}
