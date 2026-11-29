import type { TFunction } from "i18next";
import type { NotebookError } from "@/bindings";
import { TRAINING_MAX_MATERIALS } from "@/utils/coach/training";

export type TrainingFullKind = "plan" | "materials";

/**
 * Training's own top-of-dialog / top-of-view error messages (Contract check difference 2).
 *
 * - `invalidInput` never claims highlighted fields (the renderer checks every visible rule first;
 *   a native `invalidInput` is always shown at the top).
 * - `full` names the limit of what was being saved (500 materials), never the notebook's 5,000-entry
 *   message.
 */
export function formatTrainingErrorMessage(
    t: TFunction,
    code: NotebookError,
    fullKind: TrainingFullKind = "plan",
): string {
    switch (code) {
        case "unavailable":
            return t("Coach.Notebook.Error.Unavailable");
        case "damaged":
            return t("Coach.Notebook.Error.Damaged");
        case "tooNew":
            return t("Coach.Notebook.Error.TooNew");
        case "invalidInput":
            return t("Coach.Training.Error.InvalidInput");
        case "notFound":
            return t("Coach.Training.Error.NotFound");
        case "full":
            if (fullKind === "materials") {
                return t("Coach.Training.Error.MaterialsFull", { max: TRAINING_MAX_MATERIALS });
            }
            return t("Coach.Training.Error.InvalidInput");
        case "focusLimit":
        case "storage":
            return t("Coach.Notebook.Error.Storage");
        case "writeFailed":
            return t("Coach.Notebook.Error.WriteFailed");
        case "cancelled":
            return t("Coach.Notebook.Error.Cancelled");
    }
}
