import type { TFunction } from "i18next";
import type { NotebookError } from "@/bindings";
import {
    CALENDAR_MAX_EVENTS,
    CALENDAR_MAX_TASKS,
    CALENDAR_MAX_TASKS_PER_DAY,
} from "@/utils/coach/calendar";
import { TRAINING_MAX_MATERIALS, TRAINING_MAX_SESSION_NOTES } from "@/utils/coach/training";
import { TRAINING_MAX_REVIEWS } from "@/utils/coach/trainingReview";

export type TrainingFullKind =
    | "plan"
    | "materials"
    | "sessionNotes"
    | "reviews"
    | "tasks"
    | "events";

/**
 * Training's own top-of-dialog / top-of-view error messages (Contract check difference 2).
 *
 * - `invalidInput` never claims highlighted fields (the renderer checks every visible rule first;
 *   a native `invalidInput` is always shown at the top).
 * - `full` names the limit of what was being saved (500 materials, 20,000 session notes,
 *   1,000 reviews, 30 tasks per day and 20,000 in all, 2,000 dates), never the notebook's
 *   5,000-entry message.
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
            if (fullKind === "sessionNotes") {
                return t("Coach.Training.Error.SessionNotesFull", {
                    max: TRAINING_MAX_SESSION_NOTES,
                });
            }
            if (fullKind === "reviews") {
                return t("Coach.Training.Error.ReviewsFull", {
                    max: TRAINING_MAX_REVIEWS,
                });
            }
            if (fullKind === "tasks") {
                return t("Coach.Training.Error.TasksFull", {
                    perDay: CALENDAR_MAX_TASKS_PER_DAY,
                    max: CALENDAR_MAX_TASKS,
                });
            }
            if (fullKind === "events") {
                return t("Coach.Training.Error.EventsFull", { max: CALENDAR_MAX_EVENTS });
            }
            return t("Coach.Training.Error.InvalidInput");
        case "focusLimit":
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
