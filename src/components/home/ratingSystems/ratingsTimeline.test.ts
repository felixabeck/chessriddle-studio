import { expect, test } from "vitest";
import { mergeRatingSeries, monthStart, officialRatingSeries } from "./ratingsTimeline";

const history = [
    { month: "2024-01", rating: 1800 },
    { month: "2024-04", rating: 1820 },
    { month: "2024-07", rating: 1790 },
];

test("a month starts on its first day at local midnight; any other shape is no date", () => {
    expect(monthStart("2024-04")).toBe(new Date(2024, 3, 1).getTime());
    expect(monthStart("2024-4")).toBeNaN();
    expect(monthStart("")).toBeNaN();
});

test("the official line spans the window: the rating in effect at its start and its end", () => {
    const start = new Date(2024, 1, 15).getTime();
    const end = new Date(2024, 5, 30).getTime();
    expect(officialRatingSeries(history, start, end)).toEqual([
        { date: start, rating: 1800 },
        { date: monthStart("2024-04"), rating: 1820 },
        { date: end, rating: 1820 },
    ]);
});

test("a window without a published month still shows the rating in effect", () => {
    const start = new Date(2024, 4, 3).getTime();
    const end = new Date(2024, 4, 10).getTime();
    expect(officialRatingSeries(history, start, end)).toEqual([
        { date: start, rating: 1820 },
        { date: end, rating: 1820 },
    ]);
});

test("the whole history keeps every month and the last rating up to the window's end", () => {
    const end = new Date(2026, 11, 9).getTime();
    expect(officialRatingSeries(history, monthStart("2024-01"), end)).toEqual([
        { date: monthStart("2024-01"), rating: 1800 },
        { date: monthStart("2024-04"), rating: 1820 },
        { date: monthStart("2024-07"), rating: 1790 },
        { date: end, rating: 1790 },
    ]);
});

test("nothing published by the window's end, or unreadable months only, gives no line", () => {
    const start = new Date(2023, 0, 1).getTime();
    const end = new Date(2023, 11, 31).getTime();
    expect(officialRatingSeries(history, start, end)).toEqual([]);
    expect(officialRatingSeries([{ month: "bad", rating: 1500 }], start, end)).toEqual([]);
});

test("official and game ratings share one row per date, in date order", () => {
    expect(
        mergeRatingSeries(
            [
                { date: 10, rating: 1800 },
                { date: 30, rating: 1820 },
            ],
            [
                { date: 30, rating: 1835 },
                { date: 20, rating: 1790 },
            ],
        ),
    ).toEqual([
        { date: 10, official: 1800 },
        { date: 20, game: 1790 },
        { date: 30, official: 1820, game: 1835 },
    ]);
});
