import type { TFunction } from "i18next";
import type { NotebookError } from "@/bindings";

export function formatNotebookErrorMessage(t: TFunction, code: NotebookError): string {
    switch (code) {
        case "unavailable":
            return t("Coach.Notebook.Error.Unavailable");
        case "damaged":
            return t("Coach.Notebook.Error.Damaged");
        case "tooNew":
            return t("Coach.Notebook.Error.TooNew");
        case "invalidInput":
            return t("Coach.Notebook.Error.InvalidInput");
        case "notFound":
            return t("Coach.Notebook.Error.NotFound");
        case "full":
            return t("Coach.Notebook.Error.Full");
        case "focusLimit":
            return t("Coach.Notebook.Error.FocusLimit");
        case "storage":
            return t("Coach.Notebook.Error.Storage");
        case "writeFailed":
            return t("Coach.Notebook.Error.WriteFailed");
        case "cancelled":
            return t("Coach.Notebook.Error.Cancelled");
        case "gameNotRestored":
            return t("Coach.Notebook.Error.GameNotRestored");
        case "conflict":
            return t("Coach.Notebook.Error.Conflict");
    }
}

/**
 * The notebook's reason for a failure on a screen without form fields (an import's check or
 * load): its text, except for `invalidInput`, whose text points at highlighted fields such a
 * screen does not have, so the screen's own sentence stands alone.
 */
export function formatNotebookFailureDetail(t: TFunction, code: NotebookError | null): string {
    return code && code !== "invalidInput" ? ` ${formatNotebookErrorMessage(t, code)}` : "";
}
