import type { TFunction } from "i18next";

type AreaMinutes = { name: string; logged: number; target: number | null };

/** Closer to its target than this, an area counts as on it. */
const ON_TARGET_MINUTES = 10;

/**
 * A week in plain words: the minutes trained of the target, then the area furthest over its target
 * and the one furthest from it. While the week still runs, what is missing is still open, never
 * short. Without targets only the minutes are said.
 */
export function weekSentence(
    t: TFunction,
    areas: readonly AreaMinutes[],
    trained: number,
    over: boolean,
): string {
    const withTarget = areas.flatMap(({ name, logged, target }) =>
        target ? [{ area: name, ahead: logged - target, target }] : [],
    );
    if (withTarget.length === 0) return t("Coach.Training.Week.Sentence.Trained", { trained });

    const target = withTarget.reduce((sum, area) => sum + area.target, 0);
    const sorted = [...withTarget].sort((a, b) => b.ahead - a.ahead);
    const most = sorted[0];
    const least = sorted[sorted.length - 1];
    const parts = [t("Coach.Training.Week.Sentence.OfTarget", { trained, target })];
    if (most.ahead >= ON_TARGET_MINUTES) {
        parts.push(
            t("Coach.Training.Week.Sentence.Over", { area: most.area, minutes: most.ahead }),
        );
    }
    if (least.ahead <= -ON_TARGET_MINUTES) {
        const values = { area: least.area, minutes: -least.ahead };
        parts.push(
            over
                ? t("Coach.Training.Week.Sentence.Short", values)
                : t("Coach.Training.Week.Sentence.Open", values),
        );
    }
    return parts.join(" ");
}
