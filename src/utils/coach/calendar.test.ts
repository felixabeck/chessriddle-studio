import { describe, expect, test } from "vitest";
import type { CalendarEvent, TrainingTask } from "@/bindings";
import {
    dayParts,
    dayTraining,
    effectiveEventEndTime,
    eventsByDay,
    GOOGLE_CALENDAR_URL_MAX_CHARS,
    googleCalendarUrl,
    isCommentTooLong,
    keptSkippedDays,
    monthGridWeeks,
    trainingByDay,
    validateEventDraft,
    validateTaskDraft,
} from "./calendar";

function event(fields: Partial<CalendarEvent>): CalendarEvent {
    return {
        coachWritten: false,
        id: "e1",
        kind: "tournament",
        title: "Open",
        startDate: "2026-12-27",
        endDate: "2026-12-27",
        startTime: null,
        endTime: null,
        location: "",
        note: "",
        repeatWeekly: false,
        repeatUntil: null,
        skippedDays: [],
        createdAt: 0,
        updatedAt: 0,
        ...fields,
    };
}

function task(fields: Partial<TrainingTask>): TrainingTask {
    return {
        coachWritten: false,
        id: "t1",
        date: "2026-12-07",
        title: "Tactics",
        minutes: null,
        areaId: null,
        areaName: null,
        materialId: null,
        materialTitle: null,
        done: false,
        comment: "",
        seriesId: null,
        activity: null,
        games: null,
        loggedGames: 0,
        loggedMinutes: null,
        doneMinutes: null,
        createdAt: 0,
        updatedAt: 0,
        ...fields,
    };
}

function params(url: string): URLSearchParams {
    expect(url.startsWith("https://calendar.google.com/calendar/render?")).toBe(true);
    return new URL(url).searchParams;
}

describe("googleCalendarUrl", () => {
    test("an all-day date of several days ends the day after its last day", () => {
        const p = params(
            googleCalendarUrl(
                event({ startDate: "2026-12-27", endDate: "2026-12-31", location: "Hamburg" }),
                "Europe/Berlin",
            ),
        );
        expect(p.get("action")).toBe("TEMPLATE");
        expect(p.get("text")).toBe("Open");
        expect(p.get("dates")).toBe("20261227/20270101");
        expect(p.get("location")).toBe("Hamburg");
        expect(p.has("ctz")).toBe(false);
        expect(p.has("recur")).toBe(false);
    });

    test("a timed date carries the system zone and lasts an hour without an end time", () => {
        const p = params(
            googleCalendarUrl(
                event({
                    kind: "club",
                    startDate: "2026-12-03",
                    endDate: "2026-12-03",
                    startTime: "19:30",
                }),
                "Europe/Berlin",
            ),
        );
        expect(p.get("dates")).toBe("20261203T193000/20261203T203000");
        expect(p.get("ctz")).toBe("Europe/Berlin");
        const late = params(googleCalendarUrl(event({ startTime: "23:30" }), null));
        expect(late.get("dates")).toBe("20261227T233000/20261227T235900");
        expect(late.has("ctz")).toBe(false);
    });

    test("a weekly date carries its rule, with the last day when it has one", () => {
        const open = params(googleCalendarUrl(event({ repeatWeekly: true }), null));
        expect(open.get("recur")).toBe("RRULE:FREQ=WEEKLY");
        const timed = params(
            googleCalendarUrl(
                event({
                    repeatWeekly: true,
                    repeatUntil: "2027-03-25",
                    startTime: "19:00",
                    endTime: "22:00",
                }),
                null,
            ),
        );
        expect(timed.get("recur")).toBe("RRULE:FREQ=WEEKLY;UNTIL=20270325T235959");
        const allDay = params(
            googleCalendarUrl(event({ repeatWeekly: true, repeatUntil: "2027-03-25" }), null),
        );
        expect(allDay.get("recur")).toBe("RRULE:FREQ=WEEKLY;UNTIL=20270325");
    });

    test("a long note is cut so the address stays below the limit", () => {
        const short = params(googleCalendarUrl(event({ note: "  Bring the scoresheet.  " }), null));
        expect(short.get("details")).toBe("Bring the scoresheet.");
        const url = googleCalendarUrl(event({ note: "ä".repeat(3_000) }), null);
        expect(url.length).toBeLessThanOrEqual(GOOGLE_CALENDAR_URL_MAX_CHARS);
        const details = params(url).get("details") ?? "";
        expect(details.endsWith("…")).toBe(true);
        expect(details.length).toBeGreaterThan(50);
    });

    test("a note that cannot fit at all is left out rather than sent cut to nothing", () => {
        const url = googleCalendarUrl(
            event({ title: "x".repeat(1_990), note: "Bring pens" }),
            null,
        );
        expect(params(url).has("details")).toBe(false);
        expect(params(url).get("text")).toBe("x".repeat(1_990));
    });
});

describe("effectiveEventEndTime", () => {
    test("all day, own end, one hour, cut at 23:59", () => {
        expect(effectiveEventEndTime({ startTime: null, endTime: null })).toBeNull();
        expect(effectiveEventEndTime({ startTime: "19:00", endTime: "22:15" })).toBe("22:15");
        expect(effectiveEventEndTime({ startTime: "09:45", endTime: null })).toBe("10:45");
        expect(effectiveEventEndTime({ startTime: "23:10", endTime: null })).toBe("23:59");
    });
});

describe("isCommentTooLong", () => {
    test("counts bytes, not characters", () => {
        expect(isCommentTooLong("a".repeat(2_048))).toBe(false);
        expect(isCommentTooLong("a".repeat(2_049))).toBe(true);
        expect(isCommentTooLong("ü".repeat(1_024))).toBe(false);
        expect(isCommentTooLong("ü".repeat(1_025))).toBe(true);
    });
});

describe("validateTaskDraft", () => {
    const base = {
        title: "Tactics",
        date: "2026-12-07",
        minutesText: "",
        gamesText: "",
        repeat: null,
    };

    test("title, date and minutes", () => {
        expect(validateTaskDraft(base)).toEqual({
            errors: {},
            minutes: null,
            games: null,
            hasErrors: false,
        });
        expect(validateTaskDraft({ ...base, minutesText: " 45 " }).minutes).toBe(45);
        expect(validateTaskDraft({ ...base, title: "   " }).errors.title).toBe("required");
        expect(validateTaskDraft({ ...base, title: "x".repeat(201) }).errors.title).toBe("tooLong");
        expect(validateTaskDraft({ ...base, date: "2026-02-30" }).errors.date).toBe("invalid");
        expect(validateTaskDraft({ ...base, minutesText: "1.5" }).errors.minutes).toBe("invalid");
        expect(validateTaskDraft({ ...base, minutesText: "0" }).errors.minutes).toBe("outOfRange");
        expect(validateTaskDraft({ ...base, minutesText: "1441" }).errors.minutes).toBe(
            "outOfRange",
        );
    });

    test("a number of games from 1 to 20", () => {
        expect(validateTaskDraft({ ...base, gamesText: " 2 " }).games).toBe(2);
        expect(validateTaskDraft({ ...base, gamesText: "two" }).errors.games).toBe("invalid");
        expect(validateTaskDraft({ ...base, gamesText: "0" }).errors.games).toBe("outOfRange");
        expect(validateTaskDraft({ ...base, gamesText: "21" }).errors.games).toBe("outOfRange");
    });

    test("a repeat needs a weekday and a last day within twelve weeks", () => {
        const repeat = (weekdays: number[], until: string) =>
            validateTaskDraft({ ...base, repeat: { weekdays, until } }).errors.repeat;
        expect(repeat([1, 3], "2027-02-28")).toBeUndefined();
        expect(repeat([], "2026-12-20")).toBe("noWeekday");
        expect(repeat([1], "2026-12-06")).toBe("untilInvalid");
        expect(repeat([1], "")).toBe("untilInvalid");
        expect(repeat([1], "2027-03-01")).toBe("tooLong");
        // 2026-12-07 is a Monday: a Friday-only repeat ending on Wednesday has no day.
        expect(repeat([5], "2026-12-09")).toBe("noDayInRange");
        expect(repeat([5], "2026-12-11")).toBeUndefined();
    });
});

describe("validateEventDraft", () => {
    const base = {
        kind: "tournament" as const,
        title: "Open",
        startDate: "2026-12-27",
        endDate: "2026-12-31",
        startTime: null,
        endTime: null,
        location: "",
        note: "",
        repeatWeekly: false,
        repeatUntil: null,
        skippedDays: [],
    };

    test("dates, times, place and note", () => {
        expect(validateEventDraft(base).hasErrors).toBe(false);
        expect(validateEventDraft({ ...base, title: " " }).errors.title).toBe("required");
        expect(validateEventDraft({ ...base, endDate: "2026-12-26" }).errors.endDate).toBe(
            "beforeStart",
        );
        expect(validateEventDraft({ ...base, endDate: "2027-01-27" }).errors.endDate).toBe(
            "tooLong",
        );
        const oneDay = { ...base, endDate: base.startDate };
        expect(validateEventDraft({ ...oneDay, startTime: "7:00" }).errors.startTime).toBe(
            "invalid",
        );
        expect(
            validateEventDraft({ ...oneDay, startTime: "19:00", endTime: "18:00" }).errors.endTime,
        ).toBe("beforeStart");
        expect(validateEventDraft({ ...oneDay, endTime: "18:00" }).errors.endTime).toBe(
            "beforeStart",
        );
        expect(validateEventDraft({ ...base, location: "x".repeat(201) }).errors.location).toBe(
            "tooLong",
        );
        expect(validateEventDraft({ ...base, note: "ü".repeat(2_049) }).errors.note).toBe(
            "tooLong",
        );
        expect(
            validateEventDraft({ ...oneDay, repeatWeekly: true, repeatUntil: "2026-12-01" }).errors
                .repeatUntil,
        ).toBe("invalid");
        expect(validateEventDraft({ ...base, startDate: "2026-13-01" }).errors.startDate).toBe(
            "invalid",
        );
        expect(validateEventDraft({ ...base, title: "x".repeat(201) }).errors.title).toBe(
            "tooLong",
        );
        expect(
            validateEventDraft({ ...oneDay, startTime: "19:00", endTime: "25:00" }).errors.endTime,
        ).toBe("invalid");
        expect(
            validateEventDraft({ ...oneDay, repeatWeekly: true, repeatUntil: "2027-01-10" })
                .hasErrors,
        ).toBe(false);
    });
});

test("a last day that leaves only left-out weeks is refused", () => {
    const weekly = {
        kind: "club" as const,
        title: "Club",
        startDate: "2026-12-03",
        endDate: "2026-12-03",
        startTime: null,
        endTime: null,
        location: "",
        note: "",
        repeatWeekly: true,
        skippedDays: ["2026-12-03", "2026-12-10"],
    };
    const until = (repeatUntil: string | null) =>
        validateEventDraft({ ...weekly, repeatUntil }).errors.repeatUntil;
    expect(until("2026-12-16")).toBe("noWeekLeft");
    expect(until("2026-12-17")).toBeUndefined();
    expect(until(null)).toBeUndefined();
});

test("a weekly date keeps the left-out days it still falls on", () => {
    const weekly = {
        startDate: "2026-12-03",
        repeatWeekly: true,
        repeatUntil: "2026-12-31",
        skippedDays: ["2026-11-26", "2026-12-24", "2026-12-25", "2027-01-07"],
    };
    expect(keptSkippedDays(weekly)).toEqual(["2026-12-24"]);
    expect(keptSkippedDays({ ...weekly, repeatUntil: null })).toEqual(["2026-12-24", "2027-01-07"]);
    expect(keptSkippedDays({ ...weekly, startDate: "2026-12-04" })).toEqual(["2026-12-25"]);
    expect(keptSkippedDays({ ...weekly, repeatWeekly: false })).toEqual([]);
    expect(keptSkippedDays({ ...weekly, startDate: "2026-12-0" })).toEqual([]);
});

describe("days of a range", () => {
    test("a date of several days appears on each of its days inside the range", () => {
        const open = event({ id: "open", startDate: "2026-11-28", endDate: "2026-12-02" });
        const club = event({
            id: "club",
            kind: "club",
            startDate: "2026-12-03",
            endDate: "2026-12-03",
        });
        const map = eventsByDay(
            {
                events: [open, club],
                occurrences: [
                    { eventId: "open", startDate: "2026-11-28", endDate: "2026-12-02" },
                    { eventId: "club", startDate: "2026-12-03", endDate: "2026-12-03" },
                    { eventId: "missing", startDate: "2026-12-04", endDate: "2026-12-04" },
                ],
            },
            "2026-12-01",
            "2026-12-07",
        );
        expect([...map.keys()]).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
        expect(map.get("2026-12-01")?.[0]).toMatchObject({
            firstDay: "2026-11-28",
            lastDay: "2026-12-02",
        });
        expect(map.get("2026-12-03")?.[0].event.id).toBe("club");
        const cut = eventsByDay(
            {
                events: [open],
                occurrences: [{ eventId: "open", startDate: "2026-11-28", endDate: "2026-12-02" }],
            },
            "2026-11-25",
            "2026-11-29",
        );
        expect([...cut.keys()]).toEqual(["2026-11-28", "2026-11-29"]);
    });

    test("the month grid starts on the plan's first weekday", () => {
        const december = { startDate: "2026-12-01", endDate: "2026-12-31" };
        const mondays = monthGridWeeks(december, 1);
        expect(mondays[0][0]).toBe("2026-11-30");
        expect(mondays.at(-1)?.[6]).toBe("2027-01-03");
        expect(mondays.length).toBe(5);
        const sundays = monthGridWeeks(december, 7);
        expect(sundays[0][0]).toBe("2026-11-29");
        expect(sundays.at(-1)?.[6]).toBe("2027-01-02");
        expect(sundays.flat().length).toBe(35);
    });

    const trained = (
        areaId: string | null,
        minutes: number,
        additionalMinutes = 0,
        date = "2026-12-26",
    ) => ({ date, areaId, minutes, additionalMinutes });

    test("a day's plan in numbers beside what was trained", () => {
        const rows = [trained("study", 42, 12), trained(null, 5)];
        expect(
            dayTraining(
                [
                    task({ done: true, minutes: 30 }),
                    task({ done: false, minutes: 45 }),
                    task({ done: true, minutes: null }),
                ],
                rows,
            ),
        ).toEqual({
            done: 2,
            total: 3,
            plannedMinutes: 75,
            trainedMinutes: 47,
            additionalMinutes: 12,
            trained: rows,
        });
    });

    test("every day with a task or training has its own numbers", () => {
        const days = trainingByDay({
            tasks: [task({ date: "2026-12-25", minutes: 20 })],
            trained: [
                trained("study", 10),
                trained("play", 15),
                trained("play", 7, 7, "2026-12-27"),
            ],
        });
        expect(
            [...days].map(([day, d]) => [
                day,
                d.plannedMinutes,
                d.trainedMinutes,
                d.trained.length,
            ]),
        ).toEqual([
            ["2026-12-25", 20, 0, 0],
            ["2026-12-26", 0, 25, 2],
            ["2026-12-27", 0, 7, 1],
        ]);
    });

    test("a column stacks the planned part, then the additional one, in the plan's order", () => {
        const areas = [{ id: "study" }, { id: "play" }, { id: "fix" }];
        expect(
            dayParts(
                [
                    trained(null, 5, 4),
                    trained("removed", 4),
                    trained("fix", 8, 8),
                    trained("play", 20),
                    trained("study", 42, 12),
                ],
                areas,
            ).map(({ area, minutes, additional }) => [area?.id ?? null, minutes, additional]),
        ).toEqual([
            ["study", 30, false],
            ["play", 20, false],
            [null, 5, false],
            ["study", 12, true],
            ["fix", 8, true],
            [null, 4, true],
        ]);
    });
});
