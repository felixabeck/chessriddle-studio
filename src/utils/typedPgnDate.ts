import { canonicalPgnDate } from "./pgnDate";

/** Days of a month (1-12); an unknown year counts as a leap year, so 29 February stays possible. */
function daysInMonth(year: number | null, month: number): number {
    return new Date(Date.UTC(year ?? 2000, month, 0)).getUTCDate();
}

/**
 * Reads a date a player typed as a PGN date, or `null` when the text is not clearly one date.
 * Year first takes `.`, `-` or `/` (`2024.05.12`); the month and day may be left out, and unknown
 * parts, also the last digits of the year, may be question marks (`1972`, `1972.05`,
 * `197?.??.??`). Day first takes dots only (`24.12.2024`): a slash date with the day first is
 * refused, because it may be month first.
 * Never falls back to `new Date(text)`, which guesses differently in every engine.
 */
export function parseTypedPgnDate(text: string): string | null {
    const typed = text.trim();
    const dayFirst = /^(\d{1,2})\.(\d{1,2})\.([1-9]\d{3})$/.exec(typed);
    const yearFirst =
        /^([1-9][\d?]{3})(?:([.\-/])(\d{1,2}|\?{1,2})(?:\2(\d{1,2}|\?{1,2}))?)?$/.exec(typed);
    const [year, month = "??", day = "??"] = dayFirst
        ? [dayFirst[3], dayFirst[2], dayFirst[1]]
        : yearFirst
          ? [yearFirst[1], yearFirst[3], yearFirst[4]]
          : [];
    if (year === undefined || !/^\d+\?*$/.test(year)) return null;
    const known = (part: string) => (part.includes("?") ? null : Number(part));
    const monthNumber = known(month);
    const dayNumber = known(day);
    if (monthNumber !== null && (monthNumber < 1 || monthNumber > 12)) return null;
    const lastDay = monthNumber === null ? 31 : daysInMonth(known(year), monthNumber);
    if (dayNumber !== null && (dayNumber < 1 || dayNumber > lastDay)) return null;
    return canonicalPgnDate(`${year}.${month}.${day}`);
}

/** A complete PGN date as the `YYYY-MM-DD` value of a date picker; `null` for a partial one. */
export function pgnDateToCalendarDate(date: string | null): string | null {
    return date !== null && /^\d{4}\.\d{2}\.\d{2}$/.test(date) ? date.replaceAll(".", "-") : null;
}

/** The `dateParser` of a date field that holds only complete dates, such as a From/To filter. */
export function parseTypedFullDate(text: string): string | null {
    return pgnDateToCalendarDate(parseTypedPgnDate(text));
}
