import type { TFunction } from "i18next";
import type { PracticeSurface, TrainingSessionNote } from "@/bindings";

/** The trainers a task can name (#21), in the order the task dialog offers them. */
export const TRAINING_ACTIVITIES: readonly PracticeSurface[] = [
    "chessriddle",
    "practice",
    "offlinePuzzles",
    "endgames",
    "coordinates",
];

/** A trainer's name as the training page shows it. */
export function activityLabel(t: TFunction, activity: PracticeSurface): string {
    switch (activity) {
        case "chessriddle":
            return t("Coach.Training.Activity.Chessriddle");
        case "practice":
            return t("Coach.Training.Activity.Practice");
        case "offlinePuzzles":
            return t("Coach.Training.Activity.OfflinePuzzles");
        case "endgames":
            return t("Coach.Training.Activity.Endgames");
        case "coordinates":
            return t("Coach.Training.Activity.Coordinates");
    }
}

/** The line under an entry Studio logged by itself (#21); `null` for one logged by hand. */
export function automaticEntryLine(
    t: TFunction,
    note: Pick<TrainingSessionNote, "source" | "solvedElsewhere" | "exercises">,
): string | null {
    if (!note.source) return null;
    return t("Coach.Training.Session.Automatic", {
        trainer: note.solvedElsewhere
            ? t("Coach.Training.Activity.ChessriddleElsewhere")
            : activityLabel(t, note.source),
        count: note.exercises ?? 0,
    });
}
