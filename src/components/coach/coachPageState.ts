import type { TFunction } from "i18next";
import { atom } from "jotai";
import type { NotebookEntryKind } from "@/bindings";
import type { CoachSection } from "@/routes/coach";
import { DEFAULT_INSIGHTS_FILTERS, type InsightsFilters } from "@/utils/coach/insights";
import { formatMistakeKind, type MistakeKind } from "@/utils/gameReview";
import type { ReviewTimeClass } from "@/utils/timeControl";

/**
 * Session-only active section on the Coach page (N3).
 * Survives navigation within the run and is deliberately not persisted.
 */
export const coachSectionAtom = atom<CoachSection>("games");

/**
 * Session-only active kind tab in the Coach Notebook section.
 */
export const coachNotebookKindAtom = atom<NotebookEntryKind>("principle");

/**
 * Session-only "Show archived" switch in the Coach Notebook section.
 */
export const coachNotebookShowArchivedAtom = atom<boolean>(false);

/**
 * Session-only Insights filter state for the Coach page (O9).
 * Survives navigation within the run and is deliberately not persisted.
 */
export const coachInsightsFiltersAtom = atom<InsightsFilters>(DEFAULT_INSIGHTS_FILTERS);

/**
 * Readable translated name for a mistake kind, delegating the six `MISTAKE_KINDS`
 * to the shared Game Review helper and handling `"other"` for Insights.
 */
export function formatCoachMistakeKind(t: TFunction, kind: MistakeKind | "other"): string {
    if (kind === "other") {
        return t("Coach.Insights.MistakeKind.Other");
    }
    return formatMistakeKind(t, kind);
}

/** Readable translated name for a review time class. */
export function formatReviewTimeClass(t: TFunction, timeClass: ReviewTimeClass): string {
    switch (timeClass) {
        case "bullet":
            return t("Coach.Filters.TimeClass.Bullet");
        case "blitz":
            return t("Coach.Filters.TimeClass.Blitz");
        case "rapid":
            return t("Coach.Filters.TimeClass.Rapid");
        case "classical":
            return t("Coach.Filters.TimeClass.Classical");
    }
}
