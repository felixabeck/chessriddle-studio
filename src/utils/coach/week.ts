/**
 * Pure calendar-date week and month arithmetic for Coach Training (T5, T6).
 *
 * Every function works on calendar dates (`yyyy-mm-dd`) without local time-of-day
 * arithmetic (using UTC calendar dates internally), so daylight-saving transitions
 * can never shift a week or month boundary.
 */

export type CalendarDate = string;

export type CalendarDateRange = {
    startDate: CalendarDate;
    endDate: CalendarDate;
};

export const MIN_CALENDAR_YEAR = 1970;
export const MAX_CALENDAR_YEAR = 2199;

const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(value: number): string {
    return String(value).padStart(2, "0");
}

function pad4(value: number): string {
    return String(value).padStart(4, "0");
}

function formatParts(year: number, month: number, day: number): CalendarDate {
    return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Parses a `yyyy-mm-dd` calendar date and checks that it is a real Gregorian calendar
 * date within `[MIN_CALENDAR_YEAR, MAX_CALENDAR_YEAR]` (1970..=2199).
 */
export function parseCalendarDate(
    raw: string,
): { year: number; month: number; day: number } | null {
    const match = CALENDAR_DATE_RE.exec(raw);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < MIN_CALENDAR_YEAR || year > MAX_CALENDAR_YEAR) return null;
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
        check.getUTCFullYear() !== year ||
        check.getUTCMonth() !== month - 1 ||
        check.getUTCDate() !== day
    ) {
        return null;
    }
    return { year, month, day };
}

export function isValidCalendarDate(raw: string): boolean {
    return parseCalendarDate(raw) !== null;
}

/**
 * Returns the local calendar date (`yyyy-mm-dd`) for the given instant (defaults to now).
 * Components accept `today` as an injectable prop derived from this source so tests and
 * e2e specs pin a fixed calendar date.
 */
export function localTodayCalendarDate(now: Date = new Date()): CalendarDate {
    return formatParts(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** Normalises a first-weekday value into ISO 1..=7 (Monday = 1 .. Sunday = 7), defaulting to 1. */
function normalizeFirstWeekday(firstWeekday: number): number {
    if (!Number.isInteger(firstWeekday) || firstWeekday < 1 || firstWeekday > 7) {
        return 1;
    }
    return firstWeekday;
}

/** Adds `days` (positive or negative) to a calendar date using UTC calendar arithmetic. */
export function addCalendarDays(date: CalendarDate, days: number): CalendarDate {
    const parsed = parseCalendarDate(date);
    if (!parsed) {
        throw new RangeError(`Invalid calendar date: ${date}`);
    }
    const utc = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days));
    return formatParts(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate());
}

/** Returns the ISO weekday of a calendar date: 1 = Monday .. 7 = Sunday. */
export function weekdayOfCalendarDate(date: CalendarDate): number {
    const parsed = parseCalendarDate(date);
    if (!parsed) {
        throw new RangeError(`Invalid calendar date: ${date}`);
    }
    const dow = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay();
    return dow === 0 ? 7 : dow;
}

/**
 * Returns the inclusive 7-day week containing `date` for the given `firstWeekday`
 * (1 = Monday .. 7 = Sunday; defaults to Monday).
 */
export function weekOfDate(date: CalendarDate, firstWeekday = 1): CalendarDateRange {
    const startDow = normalizeFirstWeekday(firstWeekday);
    const dow = weekdayOfCalendarDate(date);
    const offsetFromStart = (dow - startDow + 7) % 7;
    const startDate = addCalendarDays(date, -offsetFromStart);
    const endDate = addCalendarDays(startDate, 6);
    return { startDate, endDate };
}

/** Shifts a week range by `deltaWeeks` (e.g. `-1` for the previous week, `+1` for the next). */
export function shiftWeek(week: CalendarDateRange, deltaWeeks: number): CalendarDateRange {
    const startDate = addCalendarDays(week.startDate, deltaWeeks * 7);
    const endDate = addCalendarDays(startDate, 6);
    return { startDate, endDate };
}

/** Returns the number of days in a Gregorian calendar month (`month` is 1..=12). */
export function daysInMonth(year: number, month: number): number {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Returns the inclusive calendar month range containing `date`. */
export function monthOfDate(date: CalendarDate): CalendarDateRange {
    const parsed = parseCalendarDate(date);
    if (!parsed) {
        throw new RangeError(`Invalid calendar date: ${date}`);
    }
    const lastDay = daysInMonth(parsed.year, parsed.month);
    return {
        startDate: formatParts(parsed.year, parsed.month, 1),
        endDate: formatParts(parsed.year, parsed.month, lastDay),
    };
}

/** Shifts a month range by `deltaMonths` (e.g. `-1` for the previous month, `+1` for the next). */
export function shiftMonth(month: CalendarDateRange, deltaMonths: number): CalendarDateRange {
    const parsed = parseCalendarDate(month.startDate);
    if (!parsed) {
        throw new RangeError(`Invalid calendar date: ${month.startDate}`);
    }
    const shifted = new Date(Date.UTC(parsed.year, parsed.month - 1 + deltaMonths, 1));
    const year = shifted.getUTCFullYear();
    const nextMonth = shifted.getUTCMonth() + 1;
    const lastDay = daysInMonth(year, nextMonth);
    return {
        startDate: formatParts(year, nextMonth, 1),
        endDate: formatParts(year, nextMonth, lastDay),
    };
}

/**
 * Counts how many weeks (defined by `firstWeekday`, 1 = Monday .. 7 = Sunday) have their
 * final day (`endDate`) inside the given Gregorian month (`month` 1..=12). Always 4 or 5.
 */
export function weeksEndingInMonth(year: number, month: number, firstWeekday = 1): number {
    const startDow = normalizeFirstWeekday(firstWeekday);
    const endDow = ((startDow + 5) % 7) + 1;
    const totalDays = daysInMonth(year, month);
    const firstDayDow = weekdayOfCalendarDate(formatParts(year, month, 1));
    const firstMatchDay = 1 + ((endDow - firstDayDow + 7) % 7);
    return Math.floor((totalDays - firstMatchDay) / 7) + 1;
}

/**
 * Converts a full calendar date (`yyyy-mm-dd`) into its eight-digit review date key (`yyyymmdd`).
 */
export function dateKeyOfCalendarDate(date: CalendarDate): string {
    const parsed = parseCalendarDate(date);
    if (!parsed) {
        throw new RangeError(`Invalid calendar date: ${date}`);
    }
    return `${pad4(parsed.year)}${pad2(parsed.month)}${pad2(parsed.day)}`;
}

/** Returns the most recently ended week before the week containing `today`. */
export function lastEndedWeek(today: CalendarDate, firstWeekday = 1): CalendarDateRange {
    return shiftWeek(weekOfDate(today, firstWeekday), -1);
}

/** Returns the most recently ended calendar month before the month containing `today`. */
export function lastEndedMonth(today: CalendarDate): CalendarDateRange {
    return shiftMonth(monthOfDate(today), -1);
}
