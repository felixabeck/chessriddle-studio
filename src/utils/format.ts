/**
 * A signed difference to one decimal with a real minus sign, zero without a sign: "+0.8", "−1.1"
 * and "0.0" in English, "+0,8", "−1,1" and "0,0" in German.
 *
 * Like every helper here that writes a number, it takes the language from its caller: the React
 * Compiler caches a call by its arguments, so a language read inside would go stale.
 */
export function formatSignedTenths(difference: number, locale: string): string {
    const rounded = Math.round(difference * 10) / 10;
    const magnitude = formatDecimal(Math.abs(rounded), locale);
    if (rounded === 0) return magnitude;
    return `${rounded > 0 ? "+" : "\u2212"}${magnitude}`;
}

function numberText(value: number, locale: string, options?: Intl.NumberFormatOptions): string {
    return new Intl.NumberFormat(locale, options).format(value);
}

export function formatNumber(value: number | undefined, locale: string): string {
    return value ? numberText(value, locale) : "0";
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
    return numberText(value, locale, {
        style: "unit",
        unit,
        unitDisplay: "short",
    });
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

/** Formats `value` with a fixed number of decimal places, one by default, in `locale`. */
export function formatDecimal(
    value: number,
    locale: string,
    fractionDigits = DECIMAL_FRACTION_DIGITS,
): string {
    return numberText(value, locale, {
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
    });
}

/**
 * Formats the share `fraction` (0 to 1) as a percentage with one decimal place ("50.0%" in
 * English); with `minimumFractionDigits` 0 a whole percentage has none ("50%").
 */
export function formatPercent(
    fraction: number,
    locale: string,
    minimumFractionDigits = DECIMAL_FRACTION_DIGITS,
): string {
    return numberText(fraction, locale, {
        style: "percent",
        minimumFractionDigits,
        maximumFractionDigits: DECIMAL_FRACTION_DIGITS,
    });
}

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;
const BYTES_PER_STEP = 1024;

/**
 * A file or memory size in steps of 1024, with the unit as `locale` writes it: "2.6 GB" in English,
 * "2,6 Go" in French. Plain bytes take the long unit, the only one with a plural: "3 bytes".
 */
export function formatBytes(bytes: bigint | number | string, locale: string, decimals = 2): string {
    let value = Number(bytes);
    let step = 0;
    while (value >= BYTES_PER_STEP && step < BYTE_UNITS.length - 1) {
        value /= BYTES_PER_STEP;
        step += 1;
    }
    return numberText(value, locale, {
        style: "unit",
        unit: BYTE_UNITS[step],
        unitDisplay: step === 0 ? "long" : "short",
        maximumFractionDigits: Math.max(decimals, 0),
    });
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
    return numberText(seconds + tenths / TENTHS_PER_SECOND, locale, {
        style: "unit",
        unit: "second",
        unitDisplay: "narrow",
        minimumFractionDigits: DECIMAL_FRACTION_DIGITS,
        maximumFractionDigits: DECIMAL_FRACTION_DIGITS,
    });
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
