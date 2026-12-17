import type { TFunction } from "i18next";

/** The kinds of mistakes a notebook starts with, in the reader's language. */
export function getDefaultMistakeCategoryNames(t: TFunction): string[] {
    return [
        t("Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed"),
        t("Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed"),
        t("Coach.Notebook.GameNote.DefaultCategory.CalculationError"),
        t("Coach.Notebook.GameNote.DefaultCategory.EvaluationError"),
    ];
}
