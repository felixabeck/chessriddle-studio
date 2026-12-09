import { parseTimeControl } from "./clock";

export const REVIEW_TIME_CLASSES = ["bullet", "blitz", "rapid", "classical"] as const;
export type ReviewTimeClass = (typeof REVIEW_TIME_CLASSES)[number];

/** The translation key of each class's name. */
export const TIME_CLASS_NAME_KEYS = {
    bullet: "TimeControl.Bullet",
    blitz: "TimeControl.Blitz",
    rapid: "TimeControl.Rapid",
    classical: "TimeControl.Classical",
} as const satisfies Record<ReviewTimeClass, string>;

/**
 * Classifies a PGN `TimeControl` tag for stored game reviews and Coach insights (O6).
 *
 * Uses `parseTimeControl` directly; when that yields nothing the game has no class (`null`).
 * Otherwise the estimated length is the sum of the base seconds of all periods plus 40 times
 * the increment of the first period:
 * - below 180 s: `"bullet"`
 * - below 480 s: `"blitz"`
 * - below 1,500 s: `"rapid"`
 * - 1,500 s and above: `"classical"`
 */
export function classifyReviewTimeControl(
    timeControl: string | null | undefined,
): ReviewTimeClass | null {
    if (!timeControl) return null;
    const periods = parseTimeControl(timeControl.trim());
    if (!periods || periods.length === 0) return null;
    let totalSeconds = 0;
    for (const period of periods) {
        totalSeconds += period.seconds / 1000;
    }
    const firstIncrementSeconds = (periods[0]?.increment ?? 0) / 1000;
    totalSeconds += 40 * firstIncrementSeconds;
    if (totalSeconds < 180) return "bullet";
    if (totalSeconds < 480) return "blitz";
    if (totalSeconds < 1500) return "rapid";
    return "classical";
}

export function getTimeControl(website: string | null, timeControl: string) {
    const [initial, increment = 0] = timeControl.split("+").map(Number);
    if (website === "Chess.com") {
        if (timeControl.startsWith("1/")) {
            return "daily";
        }
        const total = initial + increment * 40;
        return total < 180 ? "bullet" : total < 600 ? "blitz" : "rapid";
    }
    if (timeControl === "-") {
        return "correspondence";
    }
    const total = initial + increment * 40;
    return total < 30
        ? "ultra_bullet"
        : total < 180
          ? "bullet"
          : total < 480
            ? "blitz"
            : total < 1500
              ? "rapid"
              : "classical";
}
