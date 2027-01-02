/**
 * Pure calendar helpers for Coach Training's Calendar view (step 20): tasks and dates per day,
 * the month grid, the renderer-side checks of tasks and dates, and the "Add to Google Calendar"
 * link. The native store (`src-tauri/src/coach/notebook/calendar.rs`) checks every bound again.
 */

import type {
    CalendarEvent,
    CalendarEventInput,
    CalendarEventKind,
    CalendarRange,
    TrainedMinutes,
    TrainingTask,
} from "@/bindings";
import { charCount } from "./charCount";
import { utf8ByteLength } from "./notebook";
import {
    addCalendarDays,
    type CalendarDate,
    type CalendarDateRange,
    isValidCalendarDate,
    weekdayOfCalendarDate,
    weekOfDate,
} from "./week";

/** Most characters of a task's or a date's title. */
export const CALENDAR_MAX_TITLE_CHARS = 200;
/** Most minutes of one task. */
export const CALENDAR_MAX_TASK_MINUTES = 1_440;
/** Most online games one task asks for. */
export const CALENDAR_MAX_TASK_GAMES = 20;
/** Most bytes of a task's comment. */
export const CALENDAR_MAX_COMMENT_BYTES = 2 * 1024;
/** Most tasks on one day. */
export const CALENDAR_MAX_TASKS_PER_DAY = 30;
/** Most tasks in the notebook. */
export const CALENDAR_MAX_TASKS = 20_000;
/** Most days between a repeat's first and last day (twelve weeks). */
export const CALENDAR_MAX_REPEAT_SPAN_DAYS = 83;
/** Most dates in the notebook. */
export const CALENDAR_MAX_EVENTS = 2_000;
/** Most characters of a date's place. */
export const CALENDAR_MAX_LOCATION_CHARS = 200;
/** Most bytes of a date's note. */
export const CALENDAR_MAX_NOTE_BYTES = 4 * 1024;
/** Most days between a date's first and last day. */
export const CALENDAR_MAX_EVENT_SPAN_DAYS = 30;
/** How long a timed date without an end time lasts (as in the native .ics export). */
export const CALENDAR_DEFAULT_EVENT_MINUTES = 60;
/** The Google link stays below this length; a long note is cut first. */
export const GOOGLE_CALENDAR_URL_MAX_CHARS = 2_000;

const GOOGLE_CALENDAR_TEMPLATE = "https://calendar.google.com/calendar/render";

export const CALENDAR_EVENT_KINDS: readonly CalendarEventKind[] = ["tournament", "club", "other"];

/** How many weeks a new task's repeat runs by default. */
export const CALENDAR_DEFAULT_REPEAT_WEEKS = 4;

/** Days from `start` to `end` (negative when `end` comes first). */
export function daysBetween(start: CalendarDate, end: CalendarDate): number {
    const [sy, sm, sd] = start.split("-").map(Number);
    const [ey, em, ed] = end.split("-").map(Number);
    return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86_400_000);
}

/** Whole weeks from `from` to `to`, for two dates that start a week. */
export function weeksBetween(from: CalendarDate, to: CalendarDate): number {
    return Math.round(daysBetween(from, to) / 7);
}

/** Calendar months from the month of `from` to the month of `to`. */
export function monthsBetween(from: CalendarDate, to: CalendarDate): number {
    return (
        (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
        (Number(to.slice(5, 7)) - Number(from.slice(5, 7)))
    );
}

/** `HH:MM` from `00:00` to `23:59` as minutes after midnight, or `null`. */
export function parseCalendarTime(raw: string): number | null {
    const match = /^(\d{2}):(\d{2})$/.exec(raw);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59) return null;
    return hours * 60 + minutes;
}

function formatCalendarTime(minutes: number): string {
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * The end of a timed one-day date: its end time, or an hour after the start cut at 23:59.
 * `null` for a date without a start time (all day). Mirrors the native `effective_end_time`.
 */
export function effectiveEventEndTime(
    event: Pick<CalendarEvent, "startTime" | "endTime">,
): string | null {
    if (!event.startTime) return null;
    const start = parseCalendarTime(event.startTime);
    if (start === null) return null;
    if (event.endTime) return event.endTime;
    return formatCalendarTime(Math.min(start + CALENDAR_DEFAULT_EVENT_MINUTES, 23 * 60 + 59));
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export type TaskDraftErrors = {
    title?: "required" | "tooLong";
    date?: "invalid";
    minutes?: "invalid" | "outOfRange";
    games?: "invalid" | "outOfRange";
    repeat?: "noWeekday" | "untilInvalid" | "tooLong" | "noDayInRange";
};

export type TaskDraft = {
    title: string;
    date: string;
    minutesText: string;
    /** Empty for a task that does not go by a number of games. */
    gamesText: string;
    repeat: { weekdays: number[]; until: string } | null;
};

/** An optional whole number from 1 to `max`; `null` when the field is empty. */
function parseOptionalCount(
    raw: string,
    max: number,
): { value: number | null; error?: "invalid" | "outOfRange" } {
    const text = raw.trim();
    if (text.length === 0) return { value: null };
    if (!/^\d+$/.test(text)) return { value: null, error: "invalid" };
    const value = Number(text);
    return value < 1 || value > max ? { value, error: "outOfRange" } : { value };
}

/** Checks a task draft; `minutes` and `games` are `null` when their field is empty. */
export function validateTaskDraft(draft: TaskDraft): {
    errors: TaskDraftErrors;
    minutes: number | null;
    games: number | null;
    hasErrors: boolean;
} {
    const errors: TaskDraftErrors = {};
    const title = draft.title.trim();
    if (title.length === 0) {
        errors.title = "required";
    } else if (charCount(title) > CALENDAR_MAX_TITLE_CHARS) {
        errors.title = "tooLong";
    }
    if (!isValidCalendarDate(draft.date.trim())) {
        errors.date = "invalid";
    }
    const minutes = parseOptionalCount(draft.minutesText, CALENDAR_MAX_TASK_MINUTES);
    if (minutes.error) errors.minutes = minutes.error;
    const games = parseOptionalCount(draft.gamesText, CALENDAR_MAX_TASK_GAMES);
    if (games.error) errors.games = games.error;
    if (draft.repeat) {
        if (draft.repeat.weekdays.length === 0) {
            errors.repeat = "noWeekday";
        } else if (!isValidCalendarDate(draft.repeat.until) || errors.date) {
            errors.repeat = "untilInvalid";
        } else {
            const span = daysBetween(draft.date.trim(), draft.repeat.until);
            if (span < 0) errors.repeat = "untilInvalid";
            else if (span > CALENDAR_MAX_REPEAT_SPAN_DAYS) errors.repeat = "tooLong";
            else if (
                !Array.from({ length: Math.min(span + 1, 7) }, (_, i) =>
                    weekdayOfCalendarDate(addCalendarDays(draft.date.trim(), i)),
                ).some((weekday) => draft.repeat?.weekdays.includes(weekday))
            ) {
                errors.repeat = "noDayInRange";
            }
        }
    }
    return {
        errors,
        minutes: minutes.value,
        games: games.value,
        hasErrors: Object.keys(errors).length > 0,
    };
}

export function isCommentTooLong(comment: string): boolean {
    return utf8ByteLength(comment) > CALENDAR_MAX_COMMENT_BYTES;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

export type EventDraftErrors = {
    title?: "required" | "tooLong";
    startDate?: "invalid";
    endDate?: "invalid" | "beforeStart" | "tooLong";
    startTime?: "invalid";
    endTime?: "invalid" | "beforeStart";
    location?: "tooLong";
    note?: "tooLong";
    repeatUntil?: "invalid" | "noWeekLeft";
};

/** Checks a date draft the way the store will; the input is what the dialog sends. */
export function validateEventDraft(input: CalendarEventInput): {
    errors: EventDraftErrors;
    hasErrors: boolean;
} {
    const errors: EventDraftErrors = {};
    const title = input.title.trim();
    if (title.length === 0) errors.title = "required";
    else if (charCount(title) > CALENDAR_MAX_TITLE_CHARS) errors.title = "tooLong";
    const startOk = isValidCalendarDate(input.startDate);
    if (!startOk) errors.startDate = "invalid";
    if (!isValidCalendarDate(input.endDate)) {
        errors.endDate = "invalid";
    } else if (startOk) {
        const span = daysBetween(input.startDate, input.endDate);
        if (span < 0) errors.endDate = "beforeStart";
        else if (span > CALENDAR_MAX_EVENT_SPAN_DAYS) errors.endDate = "tooLong";
    }
    const start = input.startTime ? parseCalendarTime(input.startTime) : null;
    if (input.startTime && start === null) errors.startTime = "invalid";
    if (input.endTime) {
        const end = parseCalendarTime(input.endTime);
        if (end === null) errors.endTime = "invalid";
        else if (start === null || end <= start) errors.endTime = "beforeStart";
    }
    if (charCount(input.location.trim()) > CALENDAR_MAX_LOCATION_CHARS) {
        errors.location = "tooLong";
    }
    if (utf8ByteLength(input.note) > CALENDAR_MAX_NOTE_BYTES) errors.note = "tooLong";
    if (
        input.repeatWeekly &&
        input.repeatUntil &&
        (!isValidCalendarDate(input.repeatUntil) ||
            (startOk && daysBetween(input.startDate, input.repeatUntil) < 0))
    ) {
        errors.repeatUntil = "invalid";
    } else if (input.repeatWeekly && input.repeatUntil && startOk) {
        const weeks = Math.floor(daysBetween(input.startDate, input.repeatUntil) / 7) + 1;
        if (keptSkippedDays(input).length >= weeks) errors.repeatUntil = "noWeekLeft";
    }
    return { errors, hasErrors: Object.keys(errors).length > 0 };
}

/** The left-out days of a weekly date that it still falls on; the store drops the others on save. */
export function keptSkippedDays(
    input: Pick<CalendarEventInput, "startDate" | "repeatWeekly" | "repeatUntil" | "skippedDays">,
): CalendarDate[] {
    const { startDate, repeatWeekly, repeatUntil, skippedDays } = input;
    if (!repeatWeekly || !isValidCalendarDate(startDate)) return [];
    return skippedDays.filter(
        (day) =>
            day >= startDate &&
            (!repeatUntil || day <= repeatUntil) &&
            daysBetween(startDate, day) % 7 === 0,
    );
}

/** One appearance of a date on a day, with the date it belongs to. */
export type DayEvent = { event: CalendarEvent; firstDay: CalendarDate; lastDay: CalendarDate };

/** Every day of `range` that a date covers, with the dates on it in the read's order. */
export function eventsByDay(
    range: Pick<CalendarRange, "events" | "occurrences">,
    first: CalendarDate,
    last: CalendarDate,
): Map<CalendarDate, DayEvent[]> {
    const byId = new Map(range.events.map((event) => [event.id, event]));
    const out = new Map<CalendarDate, DayEvent[]>();
    for (const occurrence of range.occurrences) {
        const event = byId.get(occurrence.eventId);
        if (!event) continue;
        let day = occurrence.startDate < first ? first : occurrence.startDate;
        const end = occurrence.endDate > last ? last : occurrence.endDate;
        while (day <= end) {
            const list = out.get(day) ?? [];
            list.push({ event, firstDay: occurrence.startDate, lastDay: occurrence.endDate });
            out.set(day, list);
            day = addCalendarDays(day, 1);
        }
    }
    return out;
}

function byDay<Row extends { date: string }>(rows: Row[]): Map<CalendarDate, Row[]> {
    const out = new Map<CalendarDate, Row[]>();
    for (const row of rows) {
        const list = out.get(row.date) ?? [];
        list.push(row);
        out.set(row.date, list);
    }
    return out;
}

/**
 * A day's plan beside its training. The minutes trained come from the store per area, by the rules
 * the week's summary counts with, so the days and the week's rows always agree.
 */
export type DayTraining = {
    done: number;
    total: number;
    plannedMinutes: number;
    trainedMinutes: number;
    additionalMinutes: number;
    trained: TrainedMinutes[];
};

export function dayTraining(tasks: TrainingTask[], trained: TrainedMinutes[]): DayTraining {
    return {
        done: tasks.filter((task) => task.done).length,
        total: tasks.length,
        plannedMinutes: tasks.reduce((sum, task) => sum + (task.minutes ?? 0), 0),
        trainedMinutes: trained.reduce((sum, { minutes }) => sum + minutes, 0),
        additionalMinutes: trained.reduce((sum, row) => sum + row.additionalMinutes, 0),
        trained,
    };
}

/** {@link dayTraining} of every day of `range` that has a task or was trained on. */
export function trainingByDay(
    range: Pick<CalendarRange, "tasks" | "trained">,
): Map<CalendarDate, DayTraining> {
    const tasks = byDay(range.tasks);
    const trained = byDay(range.trained);
    return new Map(
        [...new Set([...tasks.keys(), ...trained.keys()])].map((day) => [
            day,
            dayTraining(tasks.get(day) ?? [], trained.get(day) ?? []),
        ]),
    );
}

/** One area's part of a day's column; `area` is `null` for training in none of the plan's areas. */
export type DayPart<Area> = { area: Area | null; minutes: number; additional: boolean };

/**
 * A day's training from the bottom of its column up: the planned part, then the additional one,
 * each in the plan's order of areas with training without an area last.
 */
export function dayParts<Area extends { id: string }>(
    trained: TrainedMinutes[],
    areas: readonly Area[],
): DayPart<Area>[] {
    const known = new Set(areas.map(({ id }) => id));
    const partOf = (area: Area | null, rows: TrainedMinutes[]) => ({
        area,
        minutes: rows.reduce((sum, row) => sum + row.minutes, 0),
        additionalMinutes: rows.reduce((sum, row) => sum + row.additionalMinutes, 0),
    });
    const rows = [
        ...areas.map((area) =>
            partOf(
                area,
                trained.filter(({ areaId }) => areaId === area.id),
            ),
        ),
        partOf(
            null,
            trained.filter(({ areaId }) => areaId === null || !known.has(areaId)),
        ),
    ];
    return [false, true].flatMap((additional) =>
        rows.flatMap(({ area, ...row }) => {
            const minutes = additional
                ? row.additionalMinutes
                : row.minutes - row.additionalMinutes;
            return minutes > 0 ? [{ area, minutes, additional }] : [];
        }),
    );
}

/**
 * The weeks a month grid shows: from the week (by `firstWeekday`) holding the month's first day
 * to the week holding its last day; 4 to 6 rows of 7 days.
 */
export function monthGridWeeks(month: CalendarDateRange, firstWeekday: number): CalendarDate[][] {
    const start = weekOfDate(month.startDate, firstWeekday).startDate;
    const end = weekOfDate(month.endDate, firstWeekday).endDate;
    const weeks: CalendarDate[][] = [];
    let day = start;
    while (day <= end) {
        const week: CalendarDate[] = [];
        for (let i = 0; i < 7; i += 1) {
            week.push(day);
            day = addCalendarDays(day, 1);
        }
        weeks.push(week);
    }
    return weeks;
}

// ---------------------------------------------------------------------------
// Google Calendar
// ---------------------------------------------------------------------------

function compactDate(date: CalendarDate): string {
    return date.replaceAll("-", "");
}

function compactDateTime(date: CalendarDate, time: string): string {
    return `${compactDate(date)}T${time.replace(":", "")}00`;
}

/**
 * The address of Google Calendar's own add-event page, filled with one date. Nothing is sent by
 * the app: the player's browser opens the page and the player saves the event there. The page takes
 * a weekly rule but no exceptions, so `skippedDays` stays out and Google shows every week.
 */
export function googleCalendarUrl(event: CalendarEvent, timeZone: string | null): string {
    const params = new URLSearchParams();
    params.set("action", "TEMPLATE");
    params.set("text", event.title);
    const endTime = effectiveEventEndTime(event);
    if (event.startTime && endTime) {
        params.set(
            "dates",
            `${compactDateTime(event.startDate, event.startTime)}/${compactDateTime(event.startDate, endTime)}`,
        );
        if (timeZone) params.set("ctz", timeZone);
    } else {
        params.set(
            "dates",
            `${compactDate(event.startDate)}/${compactDate(addCalendarDays(event.endDate, 1))}`,
        );
    }
    if (event.location) params.set("location", event.location);
    if (event.repeatWeekly) {
        const until = event.repeatUntil
            ? `;UNTIL=${compactDate(event.repeatUntil)}${event.startTime ? "T235959" : ""}`
            : "";
        params.set("recur", `RRULE:FREQ=WEEKLY${until}`);
    }
    const note = event.note.trim();
    if (note.length === 0) return `${GOOGLE_CALENDAR_TEMPLATE}?${params.toString()}`;

    const withoutNote = `${GOOGLE_CALENDAR_TEMPLATE}?${params.toString()}`;
    // Cut the note until the address fits; an encoded character takes at most 12 characters.
    let kept = [...note];
    for (;;) {
        params.set("details", kept.length < [...note].length ? `${kept.join("")}…` : kept.join(""));
        const url = `${GOOGLE_CALENDAR_TEMPLATE}?${params.toString()}`;
        if (url.length <= GOOGLE_CALENDAR_URL_MAX_CHARS) return url;
        if (kept.length === 0) return withoutNote;
        const over = url.length - GOOGLE_CALENDAR_URL_MAX_CHARS;
        kept = kept.slice(0, Math.max(0, kept.length - Math.max(1, Math.ceil(over / 12))));
    }
}

/** A day's short weekday name in `locale` ("Mon", "Mo."). */
export function formatWeekdayShort(day: CalendarDate, locale: string | undefined): string {
    const [y, m, d] = day.split("-").map(Number);
    return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
        new Date(Date.UTC(y, m - 1, d)),
    );
}

/** The system's time zone name, or `null` when the platform does not say. */
export function systemTimeZone(): string | null {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
    } catch {
        return null;
    }
}
