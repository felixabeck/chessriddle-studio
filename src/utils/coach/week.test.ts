import { describe, expect, test } from "vitest";
import {
    addCalendarDays,
    dateKeyOfCalendarDate,
    isValidCalendarDate,
    lastEndedMonth,
    lastEndedWeek,
    localTodayCalendarDate,
    monthOfDate,
    shiftMonth,
    shiftWeek,
    weekdayOfCalendarDate,
    weekOfDate,
    weeksEndingInMonth,
} from "./week";

describe("coach training week calendar arithmetic", () => {
    test("validates calendar dates, leap days, and year bounds 1970..2199", () => {
        expect(isValidCalendarDate("1970-01-01")).toBe(true);
        expect(isValidCalendarDate("2024-02-29")).toBe(true);
        expect(isValidCalendarDate("2199-12-31")).toBe(true);

        expect(isValidCalendarDate("1969-12-31")).toBe(false);
        expect(isValidCalendarDate("2200-01-01")).toBe(false);
        expect(isValidCalendarDate("2025-02-29")).toBe(false);
        expect(isValidCalendarDate("2026-04-31")).toBe(false);
        expect(isValidCalendarDate("2026-13-01")).toBe(false);
        expect(isValidCalendarDate("2026-11-2")).toBe(false);
        expect(isValidCalendarDate("not-a-date")).toBe(false);
    });

    test("computes weekOfDate for every firstWeekday (1..7)", () => {
        // 2026-11-29 is a Sunday (ISO weekday 7).
        expect(weekdayOfCalendarDate("2026-11-29")).toBe(7);

        const expected: Record<number, { startDate: string; endDate: string }> = {
            1: { startDate: "2026-11-23", endDate: "2026-11-29" }, // Monday..Sunday
            2: { startDate: "2026-11-24", endDate: "2026-11-30" }, // Tuesday..Monday
            3: { startDate: "2026-11-25", endDate: "2026-12-01" }, // Wednesday..Tuesday
            4: { startDate: "2026-11-26", endDate: "2026-12-02" }, // Thursday..Wednesday
            5: { startDate: "2026-11-27", endDate: "2026-12-03" }, // Friday..Thursday
            6: { startDate: "2026-11-28", endDate: "2026-12-04" }, // Saturday..Friday
            7: { startDate: "2026-11-29", endDate: "2026-12-05" }, // Sunday..Saturday
        };

        for (let firstWeekday = 1; firstWeekday <= 7; firstWeekday += 1) {
            expect(weekOfDate("2026-11-29", firstWeekday)).toEqual(expected[firstWeekday]);
            // Every day inside that week maps back to the exact same week.
            for (let offset = 0; offset < 7; offset += 1) {
                const day = addCalendarDays(expected[firstWeekday].startDate, offset);
                expect(weekOfDate(day, firstWeekday)).toEqual(expected[firstWeekday]);
            }
        }
    });

    test("handles year-end, leap-day, and both daylight-saving transitions without shifting boundaries", () => {
        // Across year-end: 2025-12-31 (Wednesday) -> Mon 2025-12-29 .. Sun 2026-01-04
        expect(weekOfDate("2025-12-31", 1)).toEqual({
            startDate: "2025-12-29",
            endDate: "2026-01-04",
        });
        expect(weekOfDate("2026-01-01", 1)).toEqual({
            startDate: "2025-12-29",
            endDate: "2026-01-04",
        });

        // Leap day: 2024-02-29 (Thursday)
        expect(weekOfDate("2024-02-29", 1)).toEqual({
            startDate: "2024-02-26",
            endDate: "2024-03-03",
        });
        expect(shiftWeek(weekOfDate("2024-02-29", 1), -1)).toEqual({
            startDate: "2024-02-19",
            endDate: "2024-02-25",
        });
        expect(shiftWeek(weekOfDate("2024-02-29", 1), 1)).toEqual({
            startDate: "2024-03-04",
            endDate: "2024-03-10",
        });

        // Non-leap February: 2025-02-28 (Friday)
        expect(weekOfDate("2025-02-28", 1)).toEqual({
            startDate: "2025-02-24",
            endDate: "2025-03-02",
        });

        // Spring DST transitions (US 2026-03-08, EU 2026-03-29)
        const usSpring = weekOfDate("2026-03-08", 1);
        expect(usSpring).toEqual({ startDate: "2026-03-02", endDate: "2026-03-08" });
        expect(shiftWeek(usSpring, 1)).toEqual({ startDate: "2026-03-09", endDate: "2026-03-15" });

        const euSpring = weekOfDate("2026-03-29", 1);
        expect(euSpring).toEqual({ startDate: "2026-03-23", endDate: "2026-03-29" });
        expect(shiftWeek(euSpring, 1)).toEqual({ startDate: "2026-03-30", endDate: "2026-04-05" });

        // Autumn DST transitions (EU 2026-10-25, US 2026-11-01)
        const euFall = weekOfDate("2026-10-25", 1);
        expect(euFall).toEqual({ startDate: "2026-10-19", endDate: "2026-10-25" });
        expect(shiftWeek(euFall, 1)).toEqual({ startDate: "2026-10-26", endDate: "2026-11-01" });
        expect(shiftWeek(euFall, -1)).toEqual({ startDate: "2026-10-12", endDate: "2026-10-18" });
    });

    test("computes monthOfDate, shiftMonth, and weeksEndingInMonth", () => {
        expect(monthOfDate("2024-02-15")).toEqual({
            startDate: "2024-02-01",
            endDate: "2024-02-29",
        });
        expect(monthOfDate("2025-02-15")).toEqual({
            startDate: "2025-02-01",
            endDate: "2025-02-28",
        });
        expect(shiftMonth(monthOfDate("2026-01-15"), -1)).toEqual({
            startDate: "2025-12-01",
            endDate: "2025-12-31",
        });
        expect(shiftMonth(monthOfDate("2026-12-15"), 1)).toEqual({
            startDate: "2027-01-01",
            endDate: "2027-01-31",
        });

        // November 2026 has 5 Sundays (1, 8, 15, 22, 29) and 4 Saturdays (7, 14, 21, 28).
        expect(weeksEndingInMonth(2026, 11, 1)).toBe(5); // Monday-start weeks end on Sunday
        expect(weeksEndingInMonth(2026, 11, 7)).toBe(4); // Sunday-start weeks end on Saturday
        // February 2026 has 4 of every weekday (28 days).
        for (let firstWeekday = 1; firstWeekday <= 7; firstWeekday += 1) {
            expect(weeksEndingInMonth(2026, 2, firstWeekday)).toBe(4);
        }
        // February 2024 (29 days, starts Thursday): 5 Thursdays -> Friday-start weeks end on Thursday.
        expect(weeksEndingInMonth(2024, 2, 5)).toBe(5);
        expect(weeksEndingInMonth(2024, 2, 1)).toBe(4);
    });

    test("computes eight-digit dateKey, lastEndedWeek, lastEndedMonth, and localTodayCalendarDate", () => {
        expect(dateKeyOfCalendarDate("2026-11-29")).toBe("20261129");
        expect(dateKeyOfCalendarDate("2024-02-29")).toBe("20240229");

        // Today is Sunday 2026-11-29: current Monday-start week is 11-23..11-29 -> last ended is 11-16..11-22.
        expect(lastEndedWeek("2026-11-29", 1)).toEqual({
            startDate: "2026-11-16",
            endDate: "2026-11-22",
        });
        // On Monday 2026-11-30, 11-23..11-29 has just ended.
        expect(lastEndedWeek("2026-11-30", 1)).toEqual({
            startDate: "2026-11-23",
            endDate: "2026-11-29",
        });
        // With Sunday as first weekday, on Sunday 2026-11-29 the week 11-22..11-28 has ended.
        expect(lastEndedWeek("2026-11-29", 7)).toEqual({
            startDate: "2026-11-22",
            endDate: "2026-11-28",
        });

        expect(lastEndedMonth("2026-11-29")).toEqual({
            startDate: "2026-10-01",
            endDate: "2026-10-31",
        });
        expect(lastEndedMonth("2026-01-01")).toEqual({
            startDate: "2025-12-01",
            endDate: "2025-12-31",
        });

        expect(localTodayCalendarDate(new Date(2026, 10, 29, 23, 59, 59))).toBe("2026-11-29");
    });
});
