import type { CalendarAriaLabels, DateStringValue } from "@mantine/dates";
import type { TFunction } from "i18next";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

export interface LocalizedCalendarProps {
    monthLabelFormat: (date: DateStringValue) => string;
    weekdayFormat: (date: DateStringValue) => string;
    getDayAriaLabel: (date: DateStringValue) => string;
    getMonthControlProps: (month: DateStringValue) => { children: string };
    ariaLabels: Required<
        Pick<
            CalendarAriaLabels,
            | "previousMonth"
            | "nextMonth"
            | "previousYear"
            | "nextYear"
            | "previousDecade"
            | "nextDecade"
        >
    >;
}

/**
 * Parses a `YYYY-MM-DD` string as local noon so formatting never shifts to the previous day west
 * of Greenwich and years below 100 are not shifted into the 1900s.
 */
export function parseLocalNoon(dateStr: string): Date | null {
    const match = /^(\d+)-(\d{1,2})-(\d{1,2})$/.exec(dateStr);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const date = new Date(2000, 0, 1, 12, 0, 0);
    date.setFullYear(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
        return null;
    }
    return date;
}

function createDateFormatter(
    locale: string | undefined,
    options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
    try {
        return new Intl.DateTimeFormat(locale || undefined, options);
    } catch {
        return new Intl.DateTimeFormat(undefined, options);
    }
}

function formatDateString(formatter: Intl.DateTimeFormat, dateStr: DateStringValue): string {
    const parsed = parseLocalNoon(dateStr);
    return parsed ? formatter.format(parsed) : dateStr;
}

/** Builds Mantine Calendar / DateInput localization and arrow aria-label props for a locale. */
export function buildLocalizedCalendarProps(
    locale: string | undefined,
    t: TFunction,
): LocalizedCalendarProps {
    const monthLabelFormatter = createDateFormatter(locale, { month: "long", year: "numeric" });
    // CLDR pt-PT "short" weekdays are full words ("segunda".."domingo"); generic "pt" gives the
    // standard 3-letter Portuguese calendar abbreviations ("seg.".."dom.").
    const weekdayLocale = locale?.toLowerCase() === "pt-pt" ? "pt" : locale;
    const weekdayFormatter = createDateFormatter(weekdayLocale, { weekday: "short" });
    const dayAriaFormatter = createDateFormatter(locale, {
        day: "numeric",
        month: "long",
        year: "numeric",
    });
    const shortMonthFormatter = createDateFormatter(locale, { month: "short" });

    return {
        monthLabelFormat: (date) => formatDateString(monthLabelFormatter, date),
        weekdayFormat: (date) => formatDateString(weekdayFormatter, date),
        getDayAriaLabel: (date) => formatDateString(dayAriaFormatter, date),
        getMonthControlProps: (month) => ({
            children: formatDateString(shortMonthFormatter, month),
        }),
        ariaLabels: {
            previousMonth: t("Common.Calendar.PreviousMonth"),
            nextMonth: t("Common.Calendar.NextMonth"),
            previousYear: t("Common.Calendar.PreviousYear"),
            nextYear: t("Common.Calendar.NextYear"),
            previousDecade: t("Common.Calendar.PreviousDecade"),
            nextDecade: t("Common.Calendar.NextDecade"),
        },
    };
}

/** Mantine calendar props localized to the active i18next language, updated on language switch. */
export function useLocalizedCalendarProps(): LocalizedCalendarProps {
    const { t, i18n } = useTranslation();
    const language = i18n?.language;
    return useMemo(() => buildLocalizedCalendarProps(language, t), [language, t]);
}
