import { describe, expect, test } from "vitest";
import {
    formatDateTime,
    localTimestamp,
    capitalize,
    formatNumber,
    formatNumberedLine,
    formatBytes,
    formatDecimal,
    formatMoveNumber,
    formatNumberedMove,
    formatPercent,
    MOVE_NUMBER_NO_BREAK,
    formatRelativeTime,
    formatSignedTenths,
    formatSkippedAndFailed,
    formatReviewInterval,
    formatThemeLabel,
    formatTime,
    numberMoves,
    roundKeepSum,
} from "./format";

describe("formatRelativeTime", () => {
    const now = Date.UTC(2026, 10, 11, 12);
    test.each([
        [0, "now", "jetzt"],
        [-45, "45 seconds ago", "vor 45 Sekunden"],
        [45, "in 45 seconds", "in 45 Sekunden"],
        [-60, "1 minute ago", "vor 1 Minute"],
        [120, "in 2 minutes", "in 2 Minuten"],
        [-3600, "1 hour ago", "vor 1 Stunde"],
        [3 * 3600, "in 3 hours", "in 3 Stunden"],
        [-24 * 3600, "yesterday", "gestern"],
        [24 * 3600, "tomorrow", "morgen"],
        [-29 * 24 * 3600, "29 days ago", "vor 29 Tagen"],
        [-30 * 24 * 3600, "last month", "letzten Monat"],
        [60 * 24 * 3600, "in 2 months", "in 2 Monaten"],
        [-360 * 24 * 3600, "last year", "letztes Jahr"],
        [720 * 24 * 3600, "in 2 years", "in 2 Jahren"],
    ])("formats offset %i seconds in English and German", (seconds, english, german) => {
        expect(formatRelativeTime(now + seconds * 1000, now, "en-US")).toBe(english);
        expect(formatRelativeTime(now + seconds * 1000, now, "de-DE")).toBe(german);
    });
});

describe("formatReviewInterval", () => {
    const now = Date.UTC(2026, 10, 11, 12);
    test.each([
        [20_000, "< 1 min", "< 1 Min."],
        [59_999, "1 min", "1 Min."],
        [10 * 60_000, "10 min", "10 Min."],
        [5 * 3600_000, "5 hr", "5 Std."],
        [3 * 24 * 3600_000, "3 days", "3 Tg."],
        [90 * 24 * 3600_000, "3 mths", "3 Mon."],
    ])("formats interval %i ms in en-US and de-DE", (ms, english, german) => {
        expect(formatReviewInterval(now + ms, now, "en-US")).toBe(english);
        expect(formatReviewInterval(now + ms, now, "de-DE")).toBe(german);
    });
});

/** Languages differ in which no-break space they put before a unit. */
const plainSpaces = (text: string) => text.replace(/\s/g, " ");

describe("formatNumber", () => {
    test("groups by the given language", () => {
        expect(formatNumber(9570564, "de-DE")).toBe("9.570.564");
        expect(formatNumber(9570564, "en-US")).toBe("9,570,564");
        expect(formatNumber(undefined, "de-DE")).toBe("0");
    });
});

describe("formatSignedTenths", () => {
    test.each([
        ["en-US", "+0.8", "\u22121.1", "0.0"],
        ["de-DE", "+0,8", "\u22121,1", "0,0"],
    ])("writes the decimal sign of %s", (locale, positive, negative, zero) => {
        expect(formatSignedTenths(0.84, locale)).toBe(positive);
        expect(formatSignedTenths(-1.1, locale)).toBe(negative);
        expect(formatSignedTenths(-0.04, locale)).toBe(zero);
    });
});

describe("formatPercent", () => {
    test("writes a share with the decimal sign and percent spacing of the language", () => {
        expect(formatPercent(0.528, "en-US")).toBe("52.8%");
        expect(plainSpaces(formatPercent(0.528, "de-DE"))).toBe("52,8 %");
    });

    test("leaves out a trailing zero on request", () => {
        expect(formatPercent(0.5, "en-US")).toBe("50.0%");
        expect(formatPercent(0.5, "en-US", 0)).toBe("50%");
        expect(formatPercent(0.625, "en-US", 0)).toBe("62.5%");
    });
});

describe("formatDecimal", () => {
    test("writes as many places as asked", () => {
        expect(formatDecimal(0.25, "de-DE", 2)).toBe("0,25");
    });

    test("formats numbers according to locale", () => {
        expect(formatDecimal(21, "en-US")).toBe("21.0");
        expect(formatDecimal(21, "de-DE")).toBe("21,0");
    });
});

describe("formatTime", () => {
    test.each([
        ["en-US", 2_549, "2.5s"],
        ["de-DE", 2_549, "2,5 Sek."],
    ])("truncates sub-minute elapsed time in %s", (locale, ms, expected) => {
        expect(formatTime(ms, locale)).toBe(expected);
    });

    test.each([
        ["en-US", 65_349, "1:05.3"],
        ["de-DE", 65_349, "1:05,3"],
    ])(
        "formats minute-plus elapsed time in %s with locale decimal separator",
        (locale, ms, expected) => {
            expect(formatTime(ms, locale)).toBe(expected);
        },
    );
});

describe("formatBytes", () => {
    const EN = "en-US";

    test.each([
        ["en-US", "2.6 GB", "3 bytes"],
        ["de-DE", "2,6 GB", "3 Byte"],
        ["fr-FR", "2,6 Go", "3 octets"],
    ])("writes the decimal sign and the unit of %s", (locale, gigabytes, bytes) => {
        expect(plainSpaces(formatBytes(2.6 * 1024 ** 3, locale))).toBe(gigabytes);
        expect(plainSpaces(formatBytes(3, locale))).toBe(bytes);
    });

    test.each([
        [0, "0 bytes"],
        [1, "1 byte"],
        [1023, "1,023 bytes"],
        [1024, "1 kB"],
        [1536, "1.5 kB"],
        [1024 ** 2 - 1, "1,024 kB"],
        [1024 ** 2, "1 MB"],
        [1024 ** 3, "1 GB"],
        [1024 ** 4, "1 TB"],
        [1024 ** 5, "1,024 TB"],
    ])("formats %i consistently for number, bigint and decimal string", (bytes, expected) => {
        expect(formatBytes(bytes, EN)).toBe(expected);
        expect(formatBytes(BigInt(bytes), EN)).toBe(expected);
        expect(formatBytes(bytes.toString(), EN)).toBe(expected);
    });

    test.each(["9007199254740991", "9007199254740992", "9007199254740993", "18446744073709551615"])(
        "keeps a finite TB label for the native byte count %s",
        (bytes) => {
            const formatted = formatBytes(bytes, EN);
            expect(formatted).toMatch(/^[\d,]+(\.\d+)? TB$/);
            expect(formatted).toBe(formatBytes(BigInt(bytes), EN));
            expect(formatted).toBe(formatBytes(Number(bytes), EN));
        },
    );

    test("preserves rounding and the existing decimals argument", () => {
        expect(formatBytes("1264", EN)).toBe("1.23 kB");
        expect(formatBytes("1264", EN, 3)).toBe("1.234 kB");
        expect(formatBytes("1536", EN, -1)).toBe("2 kB");
        expect(formatBytes("18446744073709551615", EN)).toBe("16,777,216 TB");
    });
});

describe("formatMoveNumber", () => {
    test.each([
        [1, "1."],
        [2, "1..."],
        [3, "2."],
        [40, "20..."],
    ])("formats ply %i as %s", (halfMoves, expected) => {
        expect(formatMoveNumber(halfMoves)).toBe(expected);
    });
});

describe("roundKeepSum", () => {
    test("whole shares that already sum to 100 stay unchanged", () => {
        expect(roundKeepSum([50, 30, 20])).toEqual([50, 30, 20]);
    });

    test("the floored remainder goes to the largest decimal parts", () => {
        expect(roundKeepSum([45.6, 30.3, 24.1])).toEqual([46, 30, 24]);
        expect(roundKeepSum([10.2, 10.9, 78.9])).toEqual([10, 11, 79]);
    });

    test("a decimal tie gives the remainder to the earlier share", () => {
        expect(roundKeepSum([100 / 3, 100 / 3, 100 / 3])).toEqual([34, 33, 33]);
    });

    test("all-zero shares stay zero instead of inventing 100", () => {
        expect(roundKeepSum([0, 0, 0])).toEqual([0, 0, 0]);
    });

    test("a custom target is respected", () => {
        expect(roundKeepSum([0.5, 0.5], 1)).toEqual([1, 0]);
    });

    test("shares whose floored sum already exceeds the target are only floored", () => {
        expect(roundKeepSum([60.7, 50.2])).toEqual([60, 50]);
    });
});

describe("formatThemeLabel", () => {
    test.each([
        ["mateIn2", "Mate In 2"],
        ["back_rank-mate", "Back Rank Mate"],
        ["advancedPawn", "Advanced Pawn"],
        ["XMLParser", "Xml Parser"],
        ["mate2moves", "Mate 2 Moves"],
        ["  fork  ", "Fork"],
    ])("formats %j as %j", (theme, expected) => {
        expect(formatThemeLabel(theme)).toBe(expected);
    });

    test("returns the raw slug when nothing is left after normalizing", () => {
        expect(formatThemeLabel("")).toBe("");
        expect(formatThemeLabel("__-")).toBe("__-");
    });
});

describe("capitalize", () => {
    test("capitalize uppercases only the first character", () => {
        expect(capitalize("knight")).toBe("Knight");
        expect(capitalize("eN")).toBe("EN");
        expect(capitalize("")).toBe("");
    });
});

describe("numberMoves", () => {
    test("numbers the first move and every White move", () => {
        expect(numberMoves(["e4", "c6", "d4", "d5"], 0).map((m) => formatNumberedMove(m))).toEqual([
            "1. e4",
            "c6",
            "2. d4",
            "d5",
        ]);
    });

    test("a line starting with Black's move opens with the ellipsis number", () => {
        expect(numberMoves(["Bd7", "Nc3"], 21).map((m) => formatNumberedMove(m))).toEqual([
            "11... Bd7",
            "12. Nc3",
        ]);
    });

    test("formatNumberedMove applies the piece notation to the move only", () => {
        expect(formatNumberedMove({ moveNumber: "3.", san: "Nf3" }, (san) => `[${san}]`)).toBe(
            "3. [Nf3]",
        );
    });

    test("formatNumberedMove applies the piece notation to a move without a number", () => {
        expect(formatNumberedMove({ san: "Nc6" }, (san) => `[${san}]`)).toBe("[Nc6]");
    });

    test("a no-break separator keeps the number on the move's line", () => {
        expect(
            formatNumberedMove({ moveNumber: "3.", san: "Bb5+" }, undefined, MOVE_NUMBER_NO_BREAK),
        ).toBe("3.\u00a0Bb5+");
    });
});

test("skipped and failed files are separate sentences, and none means no message", () => {
    const sentence = {
        skipped: (count: number) => `${count} skipped.`,
        failed: (count: number) => `${count} failed.`,
    };
    expect(formatSkippedAndFailed({ skipped: 3, failed: 2 }, sentence)).toBe(
        "3 skipped. 2 failed.",
    );
    expect(formatSkippedAndFailed({ skipped: 3, failed: 0 }, sentence)).toBe("3 skipped.");
    expect(formatSkippedAndFailed({ skipped: 0, failed: 2 }, sentence)).toBe("2 failed.");
    expect(formatSkippedAndFailed({ skipped: 0, failed: 0 }, sentence)).toBeNull();
});

describe("formatNumberedLine", () => {
    test("numbers from the root's own ply, so a Black-to-move or middlegame root reads right", () => {
        expect(formatNumberedLine(["e4", "c5", "Nf3"], 0)).toBe("1. e4 c5 2. Nf3");
        expect(formatNumberedLine(["c5", "Nf3"], 1)).toBe("1... c5 2. Nf3");
        expect(formatNumberedLine(["Rd8", "Qe2"], 45)).toBe("23... Rd8 24. Qe2");
        expect(formatNumberedLine([], 10)).toBe("");
    });
});

test("a date and time is local, in the player's language or the same in every one", () => {
    const time = new Date(2026, 11, 9, 7, 5).getTime();
    expect(formatDateTime(time, "de-DE")).toBe("09.12.2026, 07:05");
    expect(formatDateTime(time, "en-US")).toMatch(/^Dec 9, 2026, 7:05\sAM$/);
    expect(localTimestamp(time)).toBe("2026-12-09 07:05");
});
