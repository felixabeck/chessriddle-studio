import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { timezoneStubTakesEffect } from "@/tests/timezone";
import { dueFrom, MS_PER_DAY, trainingDaysBetween } from "@/utils/trainingDay";

/** A rated card as the scheduler stores it: due whole 24 hours after the review. */
function rated(lastReview: Date, days: number) {
    return {
        due: new Date(lastReview.getTime() + days * MS_PER_DAY),
        scheduled_days: days,
        last_review: lastReview,
    };
}

describe("from when a card is due", () => {
    test("an interval of days ends with the start of its training day", () => {
        expect(dueFrom(rated(new Date(2026, 11, 20, 18, 20), 1))).toEqual(
            new Date(2026, 11, 21, 4),
        );
        expect(dueFrom(rated(new Date(2026, 11, 20, 18, 20), 14))).toEqual(new Date(2027, 0, 3, 4));
    });

    test("an answer after midnight still belongs to the evening before", () => {
        expect(dueFrom(rated(new Date(2026, 11, 20, 23, 50), 1))).toEqual(
            new Date(2026, 11, 21, 4),
        );
        expect(dueFrom(rated(new Date(2026, 11, 21, 0, 10), 1))).toEqual(new Date(2026, 11, 21, 4));
        expect(dueFrom(rated(new Date(2026, 11, 21, 4, 0), 1))).toEqual(new Date(2026, 11, 22, 4));
    });

    test("an interval of minutes ends at its exact time", () => {
        const due = new Date(2026, 11, 20, 18, 30);
        const lastReview = new Date(2026, 11, 20, 18, 20);
        expect(dueFrom({ due, scheduled_days: 0, last_review: lastReview })).toEqual(due);
    });

    test("a stored deck's ISO dates and a card without a last review are read too", () => {
        const { due, last_review } = rated(new Date(2026, 11, 20, 18, 20), 1);
        const start = new Date(2026, 11, 21, 4);
        const stored = JSON.parse(JSON.stringify({ due, scheduled_days: 1, last_review }));
        expect(dueFrom(stored)).toEqual(start);
        expect(dueFrom({ due, scheduled_days: 1 })).toEqual(start);
    });
});

test("training days between two times count the starts passed, not full 24 hours", () => {
    const evening = new Date(2026, 11, 20, 18, 20);
    expect(trainingDaysBetween(evening, new Date(2026, 11, 21, 3, 59))).toBe(0);
    expect(trainingDaysBetween(evening, new Date(2026, 11, 21, 9, 0))).toBe(1);
    expect(trainingDaysBetween(evening, new Date(2026, 11, 24, 18, 0))).toBe(4);
});

describe.skipIf(!timezoneStubTakesEffect())("across a clock change", () => {
    beforeEach(() => {
        vi.stubEnv("TZ", "Europe/Berlin");
    });
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    test("a card answered just after 04:00 waits for the next day when the clock goes back", () => {
        // 24 hours later it is 03:10 on 25 October 2026, still the training day of the answer.
        const answered = new Date(2026, 9, 24, 4, 10);
        expect(dueFrom(rated(answered, 1))).toEqual(new Date(2026, 9, 25, 4));
        expect(trainingDaysBetween(answered, new Date(2026, 9, 25, 9, 0))).toBe(1);
    });

    test("a card answered just before 04:00 does not skip a day when the clock goes forward", () => {
        // 24 hours later it is 04:30 on 29 March 2026, already the training day after the due one.
        const answered = new Date(2026, 2, 28, 3, 30);
        expect(dueFrom(rated(answered, 1))).toEqual(new Date(2026, 2, 28, 4));
        expect(trainingDaysBetween(answered, new Date(2026, 2, 29, 9, 0))).toBe(2);
    });
});
