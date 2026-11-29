import { describe, expect, test } from "vitest";
import { formatCalendarDate, formatCalendarDateRange } from "./coachPageState";

/** ICU sets thin spaces around a range's dash; compare with plain ones. */
const plain = (text: string) => text.replace(/\u2009/g, " ");

describe("formatCalendarDate", () => {
    test("formats both date spellings as a medium date in the given language", () => {
        expect(formatCalendarDate("20261128", "en-US")).toBe("Nov 28, 2026");
        expect(formatCalendarDate("2026-11-28", "en-US")).toBe("Nov 28, 2026");
        expect(formatCalendarDate("20261128", "de-DE")).toBe("28.11.2026");
        // Read in UTC: the first of a month never becomes the last day of the one before.
        expect(formatCalendarDate("20260101", "en-US")).toBe("Jan 1, 2026");
    });

    test("prints only the known part of a review date key with an unknown day or month", () => {
        expect(formatCalendarDate("20261100", "en-US")).toBe("Nov 2026");
        expect(formatCalendarDate("20260000", "en-US")).toBe("2026");
    });

    test("returns anything else unchanged", () => {
        expect(formatCalendarDate("2026.11.28", "en-US")).toBe("2026.11.28");
        expect(formatCalendarDate("20261128", "not a language tag!")).toBe("20261128");
    });
});

describe("formatCalendarDateRange", () => {
    test("prints a range in the given language, and one date when both ends print the same", () => {
        expect(plain(formatCalendarDateRange("20261116", "20261118", "en-US"))).toBe(
            "Nov 16 – 18, 2026",
        );
        expect(plain(formatCalendarDateRange("20261030", "20261118", "en-US"))).toBe(
            "Oct 30 – Nov 18, 2026",
        );
        expect(formatCalendarDateRange("20261116", "20261118", "de-DE")).toBe("16.–18.11.2026");
        expect(formatCalendarDateRange("20261116", "20261116", "en-US")).toBe("Nov 16, 2026");
    });

    test("prints both ends to the precision of the less precise one", () => {
        expect(plain(formatCalendarDateRange("20261000", "20261118", "en-US"))).toBe(
            "Oct – Nov 2026",
        );
        expect(formatCalendarDateRange("20260000", "20261118", "en-US")).toBe("2026");
    });

    test("joins the ends as they are when a date cannot be read", () => {
        expect(formatCalendarDateRange("2026.11.16", "20261118", "en-US")).toBe(
            "2026.11.16 – Nov 18, 2026",
        );
    });
});
