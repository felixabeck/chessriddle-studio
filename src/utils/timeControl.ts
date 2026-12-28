import type { TFunction } from "i18next";

export type TimeControlField = {
    seconds: number;
    increment?: number;
    moves?: number;
};

export type TimeControl = TimeControlField[];

const TIME_CONTROL_FIELD_PATTERN = /^(?:(\d{1,6})\/)?(\d{1,8})(?:\+(\d{1,6}))?$/;
const MAX_TIME_CONTROL_MOVES = 500;
/**
 * A period's base time may run to a year: Chess.com writes its daily games as `1/<seconds per
 * move>`, up to `1/1209600` (14 days), and correspondence controls run longer still.
 */
const MAX_TIME_CONTROL_PERIOD_SECONDS = 31_536_000;
/** An increment above a day is not a clock any site writes. */
const MAX_TIME_CONTROL_INCREMENT_SECONDS = 86_400;

/** PGN's `TimeControl` value for a side that plays without a clock. */
export const NO_TIME_CONTROL_TAG = "-";

/**
 * Parses a PGN `TimeControl` tag strictly. Every `:`-separated period must match
 * `[moves/]seconds[+increment]` within range; any invalid period invalidates the whole control.
 */
export function parseTimeControl(timeControl: string): TimeControl | null {
    const fields = timeControl.split(":");
    const timeControlFields: TimeControl = [];
    for (const field of fields) {
        const matched = field.match(TIME_CONTROL_FIELD_PATTERN);
        if (!matched) return null;

        let moves: number | undefined;
        if (matched[1] !== undefined) {
            moves = Number(matched[1]);
            if (!Number.isInteger(moves) || moves < 1 || moves > MAX_TIME_CONTROL_MOVES) {
                return null;
            }
        }

        const seconds = Number(matched[2]);
        if (
            !Number.isInteger(seconds) ||
            seconds < 0 ||
            seconds > MAX_TIME_CONTROL_PERIOD_SECONDS
        ) {
            return null;
        }

        let increment: number | undefined;
        if (matched[3] !== undefined) {
            increment = Number(matched[3]);
            if (
                !Number.isInteger(increment) ||
                increment < 0 ||
                increment > MAX_TIME_CONTROL_INCREMENT_SECONDS
            ) {
                return null;
            }
        }

        if (seconds < 1 && (increment ?? 0) < 1) return null;

        const timeControlField: TimeControlField = {
            seconds: seconds * 1000,
        };
        if (increment !== undefined) {
            timeControlField.increment = increment * 1000;
        }
        if (moves !== undefined) {
            timeControlField.moves = moves;
        }
        timeControlFields.push(timeControlField);
    }
    return timeControlFields.length > 0 ? timeControlFields : null;
}

/** Whole seconds as "45 s", "3 min" or "3 min 20 s". */
export function formatDuration(seconds: number, t: TFunction): string {
    if (seconds < 60) return t("Common.SecondsShort", { value: seconds });
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    const minutesText = t("TimeControl.MinutesShort", { minutes });
    if (remainingSeconds === 0) return minutesText;
    return `${minutesText} ${t("Common.SecondsShort", { value: remainingSeconds })}`;
}

function formatPeriodBase(field: TimeControlField, index: number, t: TFunction): string {
    const time = formatDuration(field.seconds / 1000, t);
    if (index === 0) {
        return field.moves !== undefined
            ? t("TimeControl.MovesInTime", { count: field.moves, time })
            : time;
    }
    return field.moves !== undefined
        ? t("TimeControl.ThenMovesInTime", { count: field.moves, time })
        : t("TimeControl.ThenTime", { time });
}

/** Formats a parsed or raw PGN time-control tag in plain localized words; unparseable tags stay raw. */
export function formatTimeControl(timeControl: string | TimeControl, t: TFunction): string {
    const fields = typeof timeControl === "string" ? parseTimeControl(timeControl) : timeControl;
    if (!fields || fields.length === 0) {
        return typeof timeControl === "string" ? timeControl : "";
    }

    const increments = fields.map((field) => (field.increment ?? 0) / 1000);
    const allSameIncrement = increments.every((inc) => inc === increments[0]);

    if (fields.length > 1 && allSameIncrement) {
        const periods = fields.map((field, index) => formatPeriodBase(field, index, t)).join(", ");
        if (increments[0] > 0) {
            return t("TimeControl.PeriodsWithIncrement", {
                periods,
                increment: t("Common.SecondsShort", { value: increments[0] }),
            });
        }
        return periods;
    }

    return fields
        .map((field, index) => {
            const base = formatPeriodBase(field, index, t);
            const inc = increments[index];
            return inc > 0
                ? t("TimeControl.WithIncrement", {
                      base,
                      increment: t("Common.SecondsShort", { value: inc }),
                  })
                : base;
        })
        .join(", ");
}

export const REVIEW_TIME_CLASSES = ["bullet", "blitz", "rapid", "classical"] as const;
export type ReviewTimeClass = (typeof REVIEW_TIME_CLASSES)[number];

/** The translation key of each class's name. */
export const TIME_CLASS_NAME_KEYS = {
    bullet: "TimeControl.Bullet",
    blitz: "TimeControl.Blitz",
    rapid: "TimeControl.Rapid",
    classical: "TimeControl.Classical",
} as const satisfies Record<ReviewTimeClass, string>;

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
/** Nobody starts a game with less than this, so a smaller base time is in minutes. */
const SHORTEST_BASE_MS = 15 * SECOND_MS;
/** Below this base time an increment of `LONG_INCREMENT_MS` or more shows that it is in minutes. */
const BLITZ_BASE_MS = 3 * MINUTE_MS;
const LONG_INCREMENT_MS = 5 * SECOND_MS;

/**
 * Whether a PGN base time, meant to be seconds, was written in minutes, as over-the-board
 * databases often do: "3+2", "15+10" and "90+30", while "60+1" and "30+0" are the bullet games
 * they say they are. `is_base_in_minutes` in `src-tauri/src/db/time_class.rs`.
 */
function isBaseInMinutes(baseMs: number, incrementMs: number): boolean {
    if (baseMs === 0) return false;
    return (
        baseMs < SHORTEST_BASE_MS || (baseMs < BLITZ_BASE_MS && incrementMs >= LONG_INCREMENT_MS)
    );
}

// A number of one to three digits, then a unit. `number_before_unit` in time_class.rs.
const MINUTES_IN_WORDS = /(?<!\d)(\d{1,3})\s*(?:min|m\b|['’′](?!['’′]))/i;
const SECONDS_IN_WORDS = /(?<!\d)(\d{1,3})\s*(?:sec|s\b|["”″]|''|’’|′′)/i;

/** Words that name a class in a `TimeControl` tag, checked in this order. */
const TIME_CONTROL_WORDS: readonly (readonly [ReviewTimeClass, RegExp])[] = [
    ["bullet", /bullet/i],
    ["blitz", /blitz|armageddon/i],
    ["rapid", /rapid|schnell/i],
    ["classical", /classical|standard/i],
];

/** What a PGN `TimeControl` tag tells: its periods, with real lengths, or only a class. */
export type StatedTimeControl =
    | { periods: TimeControl; timeClass?: never }
    | { timeClass: ReviewTimeClass; periods?: never };

/** `parseTimeControl` of a tag as people type it: blanks around the tag and its "+" are allowed. */
export function parseTimeControlTag(timeControl: string): TimeControl | null {
    return parseTimeControl(timeControl.trim().replace(/^(\d+)\s*\+\s*(\d+)$/, "$1+$2"));
}

/**
 * Reads a PGN `TimeControl` tag as a person wrote it; `null` when it tells nothing ("?", "-",
 * anything malformed). The one reading of the tag for the Coach, the game list's Time column, the
 * board clocks, move times and game info (through `resolveTimeControl`, which also looks at the
 * recorded clocks), the board explorer (in Rust, `classify_time_control` in
 * `src-tauri/src/db/time_class.rs`) and the FIDE rating kinds:
 * - PGN notation, with blanks allowed around "+" ("90 + 30"). A lone period without a move count
 *   whose base is clearly minutes (`isBaseInMinutes`) gets its base in minutes.
 * - Minutes in words ("90 min + 30 sec", "90' + 30''"): one period.
 * - A word naming a speed ("Rapid"): the class alone.
 */
export function readTimeControl(timeControl: string | null | undefined): StatedTimeControl | null {
    if (!timeControl) return null;
    const periods = parseTimeControlTag(timeControl);
    if (periods) {
        const [first] = periods;
        const increment = first.increment ?? 0;
        if (
            periods.length === 1 &&
            first.moves === undefined &&
            isBaseInMinutes(first.seconds, increment)
        ) {
            // `seconds` is milliseconds, so a base in minutes is 60 times as long.
            return { periods: [{ ...first, seconds: first.seconds * 60 }] };
        }
        return { periods };
    }
    const minutes = MINUTES_IN_WORDS.exec(timeControl);
    if (minutes) {
        const seconds = Number(SECONDS_IN_WORDS.exec(timeControl)?.[1] ?? 0);
        return {
            periods: [{ seconds: Number(minutes[1]) * MINUTE_MS, increment: seconds * SECOND_MS }],
        };
    }
    const named = TIME_CONTROL_WORDS.find(([, words]) => words.test(timeControl));
    return named ? { timeClass: named[0] } : null;
}

const DAY_MS = 24 * 60 * MINUTE_MS;

/** Base times under a minute, as Lichess writes them. */
const MINUTE_FRACTIONS: Record<number, string> = { 15: "¼", 30: "½", 45: "¾" };

/** "3+2", "5+0" or "½+0": minutes plus the seconds added per move. */
function minutesPlusIncrement({ seconds, increment = 0 }: TimeControlField): string {
    const base =
        MINUTE_FRACTIONS[seconds / SECOND_MS] ?? String(Number((seconds / MINUTE_MS).toFixed(2)));
    return `${base}+${increment / SECOND_MS}`;
}

/** A time control for a list: `short` as players say it ("3+2"), `full` in words. */
export type TimeControlLabel = { short: string; full: string };

/**
 * Labels a PGN `TimeControl` tag for a list; `null` when the game states none. A daily game's
 * `short` is its days per move, a control with several periods or a move count stays in words, and
 * a tag nobody can read stays as it is.
 */
export function timeControlLabel(
    timeControl: string | null | undefined,
    t: TFunction,
): TimeControlLabel | null {
    const tag = timeControl?.trim();
    if (!tag || tag === "?" || tag === NO_TIME_CONTROL_TAG) return null;
    const periods = readTimeControl(tag)?.periods;
    if (!periods) return { short: tag, full: tag };
    const full = formatTimeControl(periods, t);
    const [first] = periods;
    if (periods.length > 1) return { short: full, full };
    if (first.moves === undefined) return { short: minutesPlusIncrement(first), full };
    if (first.moves === 1 && !first.increment && first.seconds % DAY_MS === 0) {
        return {
            short: t("Home.Personal.DateRange.Days", { count: first.seconds / DAY_MS }),
            full,
        };
    }
    return { short: full, full };
}

/** The moves the first period's increment is counted for. */
const MOVES_FOR_INCREMENT = 40;

/**
 * The estimated length of a game in seconds: the base seconds of all periods plus 40 times the
 * increment of the first period.
 */
function estimatedSeconds(periods: TimeControl): number {
    let totalSeconds = 0;
    for (const period of periods) {
        totalSeconds += period.seconds / SECOND_MS;
    }
    const firstIncrementSeconds = (periods[0]?.increment ?? 0) / SECOND_MS;
    return totalSeconds + MOVES_FOR_INCREMENT * firstIncrementSeconds;
}

function classForSeconds(totalSeconds: number): ReviewTimeClass {
    if (totalSeconds < 180) return "bullet";
    if (totalSeconds < 480) return "blitz";
    if (totalSeconds < 1500) return "rapid";
    return "classical";
}

/**
 * Classifies a PGN `TimeControl` tag for stored game reviews and Coach insights (O6), read by
 * `readTimeControl`; a tag that tells nothing has no class (`null`). A tag in words gives the class
 * it names. Otherwise the estimated length (`estimatedSeconds`) decides:
 * - below 180 s: `"bullet"`
 * - below 480 s: `"blitz"`
 * - below 1,500 s: `"rapid"`
 * - 1,500 s and above: `"classical"`
 */
export function classifyReviewTimeControl(
    timeControl: string | null | undefined,
): ReviewTimeClass | null {
    const stated = readTimeControl(timeControl);
    if (!stated) return null;
    if (stated.timeClass) return stated.timeClass;
    return classForSeconds(estimatedSeconds(stated.periods));
}

/** Case-insensitive event-name words per class. `EVENT_NAME_WORDS` in time_class.rs. */
const EVENT_NAME_WORDS: readonly (readonly [ReviewTimeClass, readonly string[]])[] = [
    ["bullet", ["bullet"]],
    ["blitz", ["blitz", "armageddon", "titled tue"]],
    ["rapid", ["rapid", "schnell"]],
];

/**
 * The time classes an event's name names, in display order; none when it names none. The same rule
 * as `event_name_mask` in `src-tauri/src/db/time_class.rs`, for a game whose headers are still
 * being edited; both are tested with the cases in `src/utils/eventName.cases.json`.
 */
export function eventNameClasses(eventName: string | null | undefined): ReviewTimeClass[] {
    const name = eventName?.toLowerCase() ?? "";
    return EVENT_NAME_WORDS.filter(([, words]) => words.some((word) => name.includes(word))).map(
        ([timeClass]) => timeClass,
    );
}

/** The player card's time-control categories; "not_stated" is a tag that tells nothing. */
export type PlayerTimeControl =
    | ReviewTimeClass
    | "ultra_bullet"
    | "correspondence"
    | "daily"
    | "not_stated";

const REVIEW_TIME_CLASS: Record<PlayerTimeControl, ReviewTimeClass> = {
    ultra_bullet: "bullet",
    bullet: "bullet",
    blitz: "blitz",
    rapid: "rapid",
    classical: "classical",
    correspondence: "classical",
    daily: "classical",
    not_stated: "classical",
};

/**
 * The time classes the board explorer files these categories under. It has four: games without
 * a stated time control count as classical there unless their event's name says otherwise.
 */
export function reviewTimeClassesOf(categories: readonly PlayerTimeControl[]): ReviewTimeClass[] {
    return REVIEW_TIME_CLASSES.filter((timeClass) =>
        categories.some((category) => REVIEW_TIME_CLASS[category] === timeClass),
    );
}

/**
 * The player card's time-control category of a game. Chess.com games keep Chess.com's own bounds
 * and daily games. Every other source reads the tag through `readTimeControl`, so an
 * over-the-board "90+30" is classical; "-" is correspondence and a game under 30 s ultra-bullet.
 */
export function getTimeControl(website: string | null, timeControl: string): PlayerTimeControl {
    if (website === "Chess.com") {
        const [initial, increment = 0] = timeControl.split("+").map(Number);
        if (timeControl.startsWith("1/")) {
            return "daily";
        }
        const total = initial + increment * 40;
        // A missing tag reads as 0, an unreadable one as NaN.
        if (!(total > 0)) return "not_stated";
        return total < 180 ? "bullet" : total < 600 ? "blitz" : "rapid";
    }
    if (timeControl === "-") {
        return "correspondence";
    }
    const stated = readTimeControl(timeControl);
    if (!stated) return "not_stated";
    if (stated.timeClass) return stated.timeClass;
    const total = estimatedSeconds(stated.periods);
    return total < 30 ? "ultra_bullet" : classForSeconds(total);
}
