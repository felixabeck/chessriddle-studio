import type { TFunction } from "i18next";
import type { CalendarDate } from "@/utils/coach/week";

export function formatWeekdayName(t: TFunction, weekday: number): string {
    switch (weekday) {
        case 1:
            return t("Coach.Training.Weekday.Monday");
        case 2:
            return t("Coach.Training.Weekday.Tuesday");
        case 3:
            return t("Coach.Training.Weekday.Wednesday");
        case 4:
            return t("Coach.Training.Weekday.Thursday");
        case 5:
            return t("Coach.Training.Weekday.Friday");
        case 6:
            return t("Coach.Training.Weekday.Saturday");
        case 7:
            return t("Coach.Training.Weekday.Sunday");
        default:
            return t("Coach.Training.Weekday.Monday");
    }
}

export function weekdaySelectOptions(t: TFunction): Array<{ value: string; label: string }> {
    return [1, 2, 3, 4, 5, 6, 7].map((day) => ({
        value: String(day),
        label: formatWeekdayName(t, day),
    }));
}

/** The day of the month without a leading zero. */
export function dayNumber(day: CalendarDate): string {
    return String(Number(day.slice(8, 10)));
}

/** The month a day falls in, such as "December 2026". */
export function formatMonth(day: CalendarDate, language: string | undefined): string {
    return new Intl.DateTimeFormat(language, {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
    }).format(new Date(`${day}T00:00:00Z`));
}
