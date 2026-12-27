import type { Card } from "ts-fsrs";

/** The local hour a training day begins at: training after midnight still belongs to the evening. */
const TRAINING_DAY_START_HOUR = 4;
export const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The start of the local training day `days` after the one `time` lies in, across clock changes. */
function trainingDayStart(time: Date, days = 0): Date {
    const beforeStart = time.getHours() < TRAINING_DAY_START_HOUR ? 1 : 0;
    return new Date(
        time.getFullYear(),
        time.getMonth(),
        time.getDate() - beforeStart + days,
        TRAINING_DAY_START_HOUR,
    );
}

/** How many training days lie between two times: 0 within one day, whatever the hours. */
export function trainingDaysBetween(from: Date, to: Date): number {
    // Rounded, because the day of a clock change has 23 or 25 hours.
    return Math.round(
        (trainingDayStart(to).getTime() - trainingDayStart(from).getTime()) / MS_PER_DAY,
    );
}

/**
 * From when a rated card counts as due (f-20261225-07): an interval of days ends with the start of
 * its training day, so a day's cards are all there whatever time the player trained last; an
 * interval of minutes ends at its exact time. The stored `due` stays the scheduler's.
 */
export function dueFrom({
    due,
    scheduled_days: days,
    last_review: lastReview,
}: Pick<Card, "due" | "scheduled_days" | "last_review">): Date {
    const dueTime = new Date(due);
    if (!(days >= 1)) return dueTime;
    // Counted from the review: `due` lies whole 24 hours later, which a clock change can put into
    // the day before or after.
    return lastReview ? trainingDayStart(new Date(lastReview), days) : trainingDayStart(dueTime);
}
