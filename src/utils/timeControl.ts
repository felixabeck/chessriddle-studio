import type { TFunction } from "i18next";
import {
    formatTimeControl,
    NO_TIME_CONTROL_TAG,
    parseTimeControl,
    type TimeControl,
    type TimeControlField,
} from "./clock";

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

/**
 * Reads a PGN `TimeControl` tag as a person wrote it; `null` when it tells nothing ("?", "-",
 * anything malformed). The one reading of the tag for the Coach, the game list's Time column, the
 * read-only game info, the board explorer (in Rust,
 * `classify_time_control` in `src-tauri/src/db/time_class.rs`) and the FIDE rating kinds:
 * - PGN notation, with blanks allowed around "+" ("90 + 30"). A lone period without a move count
 *   whose base is clearly minutes (`isBaseInMinutes`) gets its base in minutes.
 * - Minutes in words ("90 min + 30 sec", "90' + 30''"): one period.
 * - A word naming a speed ("Rapid"): the class alone.
 */
export function readTimeControl(timeControl: string | null | undefined): StatedTimeControl | null {
    if (!timeControl) return null;
    const control = timeControl.trim().replace(/^(\d+)\s*\+\s*(\d+)$/, "$1+$2");
    if (control === "") return null;
    const periods = parseTimeControl(control);
    if (periods && periods.length > 0) {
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
    const minutes = MINUTES_IN_WORDS.exec(control);
    if (minutes) {
        const seconds = Number(SECONDS_IN_WORDS.exec(control)?.[1] ?? 0);
        return {
            periods: [{ seconds: Number(minutes[1]) * MINUTE_MS, increment: seconds * SECOND_MS }],
        };
    }
    const named = TIME_CONTROL_WORDS.find(([, words]) => words.test(control));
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
