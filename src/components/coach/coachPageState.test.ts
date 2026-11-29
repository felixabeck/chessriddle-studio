import { describe, expect, test } from "vitest";
import { formatCalendarDate } from "./coachPageState";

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
