import { i18nKey } from "@/utils/i18nKey";
import { translateOrEnglish } from "@/utils/translateOrEnglish";

function createTabStorageQuotaError(cause: unknown): Error {
    return new Error(translateOrEnglish(i18nKey("Tab.Storage.Full")), { cause });
}

export function persistStorageWriteError(cause: unknown): Error {
    if (
        typeof cause === "object" &&
        cause !== null &&
        "name" in cause &&
        String((cause as { name: unknown }).name) === "QuotaExceededError"
    ) {
        return createTabStorageQuotaError(cause);
    }
    // jsdom's DOMException is not an Error; the browser one is, so the first arm covers WebKit.
    if (cause instanceof Error || cause instanceof DOMException) return cause;
    return new Error(translateOrEnglish(i18nKey("Tab.Storage.Rejected")), { cause });
}
