import type { TFunction } from "i18next";
import { expect, test } from "vitest";
import type { TrainingArea } from "@/bindings";
import { dayTraining } from "@/utils/coach/calendar";
import { dayButtonText, dayMinutesText } from "./TrainingDayParts";

const t = ((key: string, values: Record<string, unknown> = {}) =>
    [key.split(".").at(-1), ...Object.values(values)].join(" ")) as unknown as TFunction;

const DAY = "2026-12-26";
const planned = (minutes: number) =>
    ({ minutes, done: true }) as Parameters<typeof dayTraining>[0][0];
const trained = (areaId: string | null, minutes: number, additionalMinutes = 0) => ({
    date: DAY,
    areaId,
    minutes,
    additionalMinutes,
});
const areas = ["Study", "Calculation"].map(
    (name) => ({ id: name.toLowerCase(), name, activities: [] }) as unknown as TrainingArea,
);

test("the minutes stand against the plan, also before anything was trained", () => {
    expect(dayMinutesText(t, dayTraining([planned(55)], [trained("study", 69)]))).toBe(
        "Minutes 69 / 55",
    );
    expect(dayMinutesText(t, dayTraining([planned(60)], []))).toBe("Minutes 0 / 60");
    expect(dayMinutesText(t, dayTraining([], [trained("study", 20)]))).toBe("Minutes 20");
    expect(dayMinutesText(t, dayTraining([], []))).toBeNull();
});

test("a day's hint names the minutes of each area, the additional ones apart", () => {
    const training = dayTraining(
        [planned(55)],
        [trained("study", 42, 12), trained("calculation", 27), trained(null, 5, 5)],
    );
    const hint =
        "Study Minutes 30, Calculation Minutes 27 · Additional: Study Minutes 12, WithoutArea Minutes 5";
    const text = dayButtonText(t, "en-US", DAY, training, areas);
    expect(text["data-tooltip"]).toBe(hint);
    expect(text["aria-label"]).toMatch(/^DaySummary .*2026 74 55 1 1\. /);
    expect(text["aria-label"].endsWith(hint)).toBe(true);
    expect(dayButtonText(t, "en-US", DAY, training, null)["data-tooltip"]).toBeUndefined();
});
