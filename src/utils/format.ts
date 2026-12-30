/** A signed difference to one decimal with a real minus sign ("+0.8", "−1.1"); zero is "0.0". */
export function formatSignedTenths(difference: number): string {
    const rounded = Math.round(difference * 10) / 10;
    if (rounded === 0) return "0.0";
    return `${rounded > 0 ? "+" : "\u2212"}${Math.abs(rounded).toFixed(1)}`;
}

export function formatNumber(value?: number, locale?: string): string {
    if (!value) return "0";
    return new Intl.NumberFormat(locale).format(value);
}

/** A local date and time as the player's language writes it. */
export function formatDateTime(time: number | string, locale: string): string {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(time),
    );
}

/** A local date and time that reads the same in every language ("2026-12-01 14:05"). */
export function localTimestamp(time: number | string): string {
    const date = new Date(time);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const MILLISECONDS_PER_SECOND = 1000;
const TENTHS_PER_SECOND = 10;
const MILLISECONDS_PER_TENTH = MILLISECONDS_PER_SECOND / TENTHS_PER_SECOND;
const SECONDS_PER_MINUTE = 60;
export const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const SECONDS_PER_HOUR = MINUTES_PER_HOUR * SECONDS_PER_MINUTE;
const SECONDS_PER_DAY = HOURS_PER_DAY * SECONDS_PER_HOUR;
// Months and years are approximations for display.
const DAYS_PER_MONTH = 30;
const MONTHS_PER_YEAR = 12;
const SECONDS_PER_MONTH = DAYS_PER_MONTH * SECONDS_PER_DAY;
const SECONDS_PER_YEAR = MONTHS_PER_YEAR * SECONDS_PER_MONTH;

export function formatRelativeTime(time: number, now: number, locale: string): string {
    const seconds = (time - now) / MILLISECONDS_PER_SECOND;
    const magnitude = Math.abs(seconds);
    const [unit, divisor]: [Intl.RelativeTimeFormatUnit, number] =
        magnitude < SECONDS_PER_MINUTE
            ? ["second", 1]
            : magnitude < SECONDS_PER_HOUR
              ? ["minute", SECONDS_PER_MINUTE]
              : magnitude < SECONDS_PER_DAY
                ? ["hour", SECONDS_PER_HOUR]
                : magnitude < SECONDS_PER_MONTH
                  ? ["day", SECONDS_PER_DAY]
                  : magnitude < SECONDS_PER_YEAR
                    ? ["month", SECONDS_PER_MONTH]
                    : ["year", SECONDS_PER_YEAR];
    return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
        Math.trunc(seconds / divisor),
        unit,
    );
}

function formatShortUnit(
    value: number,
    unit: "minute" | "hour" | "day" | "month",
    locale: string,
): string {
    return new Intl.NumberFormat(locale, {
        style: "unit",
        unit,
        unitDisplay: "short",
    }).format(value);
}

export function formatReviewInterval(due: number, now: number, locale: string): string {
    const diffSeconds = (due - now) / MILLISECONDS_PER_SECOND;
    const diffMinutes = Math.round(diffSeconds / SECONDS_PER_MINUTE);
    if (diffMinutes < 1) {
        return `< ${formatShortUnit(1, "minute", locale)}`;
    }
    if (diffMinutes < MINUTES_PER_HOUR) {
        return formatShortUnit(diffMinutes, "minute", locale);
    }
    const diffHours = Math.round(diffSeconds / SECONDS_PER_HOUR);
    if (diffHours < HOURS_PER_DAY) {
        return formatShortUnit(diffHours, "hour", locale);
    }
    const diffDays = Math.round(diffSeconds / SECONDS_PER_DAY);
    if (diffDays < DAYS_PER_MONTH) {
        return formatShortUnit(diffDays, "day", locale);
    }
    return formatShortUnit(Math.round(diffDays / DAYS_PER_MONTH), "month", locale);
}

const DECIMAL_FRACTION_DIGITS = 1;

/** Formats `value` with one decimal place in `locale`. */
export function formatDecimal(value: number, locale: string): string {
    return new Intl.NumberFormat(locale, {
        minimumFractionDigits: DECIMAL_FRACTION_DIGITS,
        maximumFractionDigits: DECIMAL_FRACTION_DIGITS,
    }).format(value);
}

export function formatBytes(bytes: bigint | number | string, decimals = 2) {
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ["Bytes", "KB", "MB", "GB", "TB"];

    const value = Number(bytes);
    const i =
        value === 0 ? 0 : Math.min(Math.floor(Math.log(value) / Math.log(k)), sizes.length - 1);

    return `${Number.parseFloat((value / k ** i).toFixed(dm))} ${sizes[i]}`;
}

/** "12." before a White move, "12..." before a Black one; `halfMoves` is the ply the move completes. */
export function formatMoveNumber(halfMoves: number): string {
    return `${Math.ceil(halfMoves / 2)}${halfMoves % 2 === 1 ? "." : "..."}`;
}

/**
 * The number an inline notation prints before a move: every White move and the first move of a
 * line or after an interruption (`first`); `undefined` where none is printed.
 */
export function inlineMoveNumber(
    halfMoves: number,
    first: boolean | undefined,
): string | undefined {
    return halfMoves > 0 && (first || halfMoves % 2 === 1)
        ? formatMoveNumber(halfMoves)
        : undefined;
}

/** One move of a numbered SAN line; `moveNumber` is present where the line prints a number. */
export type NumberedMove = {
    moveNumber?: string;
    san: string;
};

/**
 * Numbers consecutive SAN moves whose first move completes ply `startHalfMoves + 1`: the first move
 * and every White move carry a number ("1.", "11..."), as in "1. e4 c6 2. d4".
 */
export function numberMoves(sans: readonly string[], startHalfMoves: number): NumberedMove[] {
    return sans.map((san, index) => {
        const halfMoves = startHalfMoves + index + 1;
        return index === 0 || halfMoves % 2 === 1
            ? { moveNumber: formatMoveNumber(halfMoves), san }
            : { san };
    });
}

/** No-break space: a wrapping line never separates a move number from its move. */
export const MOVE_NUMBER_NO_BREAK = "\u00a0";

/**
 * Text of one numbered move, `formatSan` applying the reader's piece notation and `separator`
 * standing between number and move.
 */
export function formatNumberedMove(
    move: NumberedMove,
    formatSan: (san: string) => string = (san) => san,
    separator = " ",
): string {
    return move.moveNumber
        ? `${move.moveNumber}${separator}${formatSan(move.san)}`
        : formatSan(move.san);
}

/** Moves after `startHalfMoves` as one numbered line. */
export function formatNumberedLine(
    sans: readonly string[],
    startHalfMoves: number,
    formatSan?: (san: string) => string,
    separator?: string,
): string {
    return numberMoves(sans, startHalfMoves)
        .map((move) => formatNumberedMove(move, formatSan, separator))
        .join(" ");
}

export function capitalize(str: string) {
    return `${str.charAt(0).toUpperCase()}${str.slice(1)}`;
}

export function formatThemeLabel(theme: string) {
    const normalized = theme
        .replace(/[_-]+/g, " ")
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .replace(/([a-zA-Z])([0-9])/g, "$1 $2")
        .replace(/([0-9])([a-zA-Z])/g, "$1 $2")
        .trim();

    if (!normalized) return theme;

    return normalized
        .split(" ")
        .filter(Boolean)
        .map((word) => {
            if (/^\d+$/.test(word)) return word;
            return capitalize(word.toLowerCase());
        })
        .join(" ");
}

export function formatTime(ms: number, locale: string): string {
    const totalSeconds = Math.floor(ms / MILLISECONDS_PER_SECOND);
    const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
    const seconds = totalSeconds % SECONDS_PER_MINUTE;
    const tenths = Math.floor((ms % MILLISECONDS_PER_SECOND) / MILLISECONDS_PER_TENTH);
    if (minutes > 0) {
        const decimalSeparator =
            new Intl.NumberFormat(locale).formatToParts(1.1).find((part) => part.type === "decimal")
                ?.value ?? ".";
        return `${minutes}:${seconds.toString().padStart(2, "0")}${decimalSeparator}${tenths}`;
    }
    return new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "second",
        unitDisplay: "narrow",
        minimumFractionDigits: DECIMAL_FRACTION_DIGITS,
        maximumFractionDigits: DECIMAL_FRACTION_DIGITS,
    }).format(seconds + tenths / TENTHS_PER_SECOND);
}

export function getInitials(name: string) {
    const names = name.split(" ");
    const initials = names.map((n) => n.charAt(0).toUpperCase()).join("");
    return initials;
}

export function roundKeepSum(numbers: number[], targetSum = 100): number[] {
    if (numbers.every((num) => num === 0)) return numbers;
    const mappedNumbers = numbers.map((num, i) => ({
        originalValue: num,
        decimalPart: num - Math.floor(num),
        index: i,
        flooredValue: Math.floor(num),
    }));

    const currentSum = mappedNumbers.reduce((sum, item) => sum + item.flooredValue, 0);

    const remainder = Math.round(targetSum - currentSum);

    mappedNumbers.sort((a, b) => b.decimalPart - a.decimalPart);

    for (let i = 0; i < remainder; i++) {
        mappedNumbers[i].flooredValue += 1;
    }

    return mappedNumbers.sort((a, b) => a.index - b.index).map((item) => item.flooredValue);
}

/**
 * The skipped and failed files of one intake as separate sentences, or `null` when every file
 * was taken. The caller writes each sentence, so its message key stays literal for extraction.
 */
export function formatSkippedAndFailed(
    counts: { skipped: number; failed: number },
    sentence: { skipped: (count: number) => string; failed: (count: number) => string },
): string | null {
    const parts: string[] = [];
    if (counts.skipped > 0) parts.push(sentence.skipped(counts.skipped));
    if (counts.failed > 0) parts.push(sentence.failed(counts.failed));
    return parts.length > 0 ? parts.join(" ") : null;
}
