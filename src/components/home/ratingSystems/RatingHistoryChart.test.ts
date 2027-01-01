import { expect, test } from "vitest";
import { ratingTimeAxisProps } from "@/components/home/PersonalCardPanels/RatingsPanel.styles";
import { ratingDomain, ratingTicks, yearTicks } from "./RatingHistoryChart";

test("the time axis names each year once, at its first published month", () => {
    expect(
        yearTicks([
            { month: "2023-01", rating: 1902 },
            { month: "2023-04", rating: 1925 },
            { month: "2024-01", rating: 1941 },
            { month: "2024-07", rating: 1987 },
            { month: "2026-02", rating: 2001 },
        ]),
    ).toEqual(["2023-01", "2024-01", "2026-02"]);
});

test("the rating axis ends on round values beyond the lowest and highest rating", () => {
    expect(
        ratingDomain([
            { month: "2023-01", rating: 1902 },
            { month: "2024-07", rating: 1987 },
        ]),
    ).toEqual([1850, 2000]);
    expect(ratingDomain([{ month: "2023-01", rating: 2000 }])).toEqual([1950, 2050]);
});

test("rating ticks are round and at most five", () => {
    expect(ratingTicks([1850, 2000])).toEqual([1850, 1900, 1950, 2000]);
    expect(ratingTicks([1950, 2050])).toEqual([1950, 2000, 2050]);
    expect(ratingTicks([1000, 2850])).toEqual([1000, 1500, 2000, 2500]);
});

test("ratingTimeAxisProps scales tickMargin, height, and extra chart height with text size", () => {
    expect(ratingTimeAxisProps(100)).toEqual({ tickMargin: 12, height: 42, extraChartHeight: 0 });
    expect(ratingTimeAxisProps(200)).toEqual({ tickMargin: 24, height: 78, extraChartHeight: 36 });
});
