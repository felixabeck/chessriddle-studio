import type { TFunction } from "i18next";
import { atom } from "jotai";
import type { NotebookError } from "@/bindings";
import type { CoachNotebookKind, CoachSection } from "@/routes/coach";
import { DEFAULT_INSIGHTS_FILTERS, type InsightsFilters } from "@/utils/coach/insights";
import { formatMistakeKind, type MistakeKind } from "@/utils/gameReview";
import type { ReviewTimeClass } from "@/utils/timeControl";

export type NotebookStoreFatalState = "unavailable" | "damaged" | "tooNew";

export function isNotebookStoreFatalError(code: NotebookError): code is NotebookStoreFatalState {
    return code === "unavailable" || code === "damaged" || code === "tooNew";
}

/**
 * Session-only active section on the Coach page (N3).
 * Survives navigation within the run and is deliberately not persisted.
 */
export const coachSectionAtom = atom<CoachSection>("games");

/**
 * Session-only active kind tab in the Coach Notebook section.
 */
export const coachNotebookKindAtom = atom<CoachNotebookKind>("principle");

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

/**
 * A calendar date given as `YYYY-MM-DD` or `YYYYMMDD`, formatted in the interface language as a
 * medium date. A review date key marks an unknown month or day as `00` (`computeReviewDateKey`):
 * an unknown day prints the month and year, an unknown month the year alone. The date is read and
 * printed in UTC, so no time zone can move it by a day. Anything else, or a language `Intl`
 * rejects, comes back unchanged.
 */
export function formatCalendarDate(date: string, locale: string | undefined): string {
    const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(date);
    if (!match) return date;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const options: Intl.DateTimeFormatOptions =
        month === 0
            ? { year: "numeric" }
            : day === 0
              ? { year: "numeric", month: "short" }
              : { dateStyle: "medium" };
    try {
        return new Intl.DateTimeFormat(locale || undefined, { ...options, timeZone: "UTC" }).format(
            new Date(Date.UTC(year, Math.max(month, 1) - 1, Math.max(day, 1))),
        );
    } catch {
        return date;
    }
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
