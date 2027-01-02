import { i18nKey } from "@/utils/i18nKey";
import { translateOrEnglish } from "@/utils/translateOrEnglish";

/** The storage refused a write because it is full. */
export function isStorageFullError(cause: unknown): boolean {
    return (
        typeof cause === "object" &&
        cause !== null &&
        "name" in cause &&
        String((cause as { name: unknown }).name) === "QuotaExceededError"
    );
}

/** The error of a game that could not be opened, because its tree could not be stored. */
export function persistStorageWriteError(cause: unknown): Error {
    if (isStorageFullError(cause)) {
        return new Error(translateOrEnglish(i18nKey("Tab.Storage.Full")), { cause });
    }
    // jsdom's DOMException is not an Error; the browser one is, so the first arm covers WebKit.
    if (cause instanceof Error || cause instanceof DOMException) return cause;
    return new Error(translateOrEnglish(i18nKey("Tab.Storage.Rejected")), { cause });
}

/** The error of changes to an open game that could not be stored. */
export function persistTreeSaveError(cause: unknown): Error {
    if (isStorageFullError(cause)) {
        return new Error(translateOrEnglish(i18nKey("Tab.Storage.SaveFull")), { cause });
    }
    return persistStorageWriteError(cause);
}
