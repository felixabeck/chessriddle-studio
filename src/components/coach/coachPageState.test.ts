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

describe("the Training open targets (area 3)", () => {
    test("a tab opens with its lists reloaded; a day opens the Calendar on that day", async () => {
        const { createStore } = await import("jotai");
        const state = await import("./coachPageState");
        const { coachRouteSearch } = await import("@/routes/coach");
        const store = createStore();
        const navigated: unknown[] = [];
        const navigate = (options: unknown) => navigated.push(options);

        state.openTrainingView(store, navigate, "reviews");
        expect(store.get(state.coachSectionAtom)).toBe("training");
        expect(store.get(state.coachTrainingViewAtom)).toBe("reviews");
        expect(store.get(state.coachNotebookRevisionAtom)).toBe(1);
        expect(navigated.at(-1)).toEqual({
            to: "/coach",
            search: coachRouteSearch("training", undefined, "reviews"),
        });

        state.openTrainingCalendarDay(store, navigate, "2026-12-16");
        expect(store.get(state.coachTrainingCalendarDayRequestAtom)).toBe("2026-12-16");
        expect(store.get(state.coachTrainingViewAtom)).toBe("week");
        expect(store.get(state.coachNotebookRevisionAtom)).toBe(2);
    });
});

describe("Open on a Coach change of the training side (area 3)", () => {
    test("each kind opens its tab, and an item with a day the Calendar on it", async () => {
        const { createStore } = await import("jotai");
        const state = await import("./coachPageState");
        const cases = [
            { entryKind: "plan", entryDate: null, view: "plan", day: null },
            { entryKind: "review", entryDate: "2026-12-07", view: "reviews", day: null },
            { entryKind: "material", entryDate: null, view: "materials", day: null },
            { entryKind: "task", entryDate: "2026-12-17", view: "week", day: "2026-12-17" },
            { entryKind: "event", entryDate: "2026-12-16", view: "week", day: "2026-12-16" },
            { entryKind: "sessionNote", entryDate: null, view: "week", day: null },
        ] as const;
        for (const { entryKind, entryDate, view, day } of cases) {
            const store = createStore();
            const handled = state.openTrainingChange(store, () => {}, { entryKind, entryDate });
            expect(handled).toBe(true);
            expect(store.get(state.coachTrainingViewAtom)).toBe(view);
            expect(store.get(state.coachTrainingCalendarDayRequestAtom)).toBe(day);
            expect(store.get(state.coachNotebookRevisionAtom)).toBe(1);
        }
        const store = createStore();
        expect(
            state.openTrainingChange(store, () => {}, { entryKind: "gameNote", entryDate: null }),
        ).toBe(false);
        expect(store.get(state.coachNotebookRevisionAtom)).toBe(0);
    });
});

describe("reanchorTrainingCalendar (f-20261215-01)", () => {
    async function setup(
        anchor: string | null,
        view: { selected?: string | null; weekOffset?: number; monthOffset?: number },
    ) {
        const { createStore } = await import("jotai");
        const state = await import("./coachPageState");
        const store = createStore();
        store.set(state.coachTrainingOffsetsTodayAtom, anchor);
        store.set(state.coachTrainingSelectedDayAtom, view.selected ?? null);
        store.set(state.coachTrainingWeekOffsetAtom, view.weekOffset ?? 0);
        store.set(state.coachTrainingMonthOffsetAtom, view.monthOffset ?? 0);
        const read = () => ({
            anchor: store.get(state.coachTrainingOffsetsTodayAtom),
            selected: store.get(state.coachTrainingSelectedDayAtom),
            weekOffset: store.get(state.coachTrainingWeekOffsetAtom),
            monthOffset: store.get(state.coachTrainingMonthOffsetAtom),
        });
        return { store, state, read };
    }

    test("the first call only records the anchor", async () => {
        const { store, state, read } = await setup(null, { weekOffset: -1 });
        state.reanchorTrainingCalendar(store, "2026-12-14", 1);
        expect(read()).toEqual({
            anchor: "2026-12-14",
            selected: null,
            weekOffset: -1,
            monthOffset: 0,
        });
    });

    test("a view on today keeps following today", async () => {
        const { store, state, read } = await setup("2026-12-13", {});
        state.reanchorTrainingCalendar(store, "2026-12-14", 1);
        expect(read()).toEqual({
            anchor: "2026-12-14",
            selected: null,
            weekOffset: 0,
            monthOffset: 0,
        });
    });

    test("a selected day keeps its week and month on screen", async () => {
        const { store, state, read } = await setup("2026-12-13", { selected: "2026-12-10" });
        state.reanchorTrainingCalendar(store, "2026-12-14", 1);
        expect(read()).toEqual({
            anchor: "2026-12-14",
            selected: "2026-12-10",
            weekOffset: -1,
            monthOffset: 0,
        });
    });

    test("a browsed week or month stays the same dates", async () => {
        const { store, state, read } = await setup("2026-11-30", {
            weekOffset: -1,
            monthOffset: -1,
        });
        // Monday 2026-11-30 -> Monday 2026-12-07: a week and a month boundary later.
        state.reanchorTrainingCalendar(store, "2026-12-07", 1);
        expect(read()).toEqual({
            anchor: "2026-12-07",
            selected: null,
            weekOffset: -2,
            monthOffset: -2,
        });
    });

    test("a selected day that has become today is named today again", async () => {
        const { store, state, read } = await setup("2026-12-13", {
            selected: "2026-12-14",
            weekOffset: 1,
        });
        state.reanchorTrainingCalendar(store, "2026-12-14", 1);
        expect(read()).toEqual({
            anchor: "2026-12-14",
            selected: null,
            weekOffset: 0,
            monthOffset: 0,
        });
    });
});
