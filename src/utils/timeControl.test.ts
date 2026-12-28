import type { TFunction } from "i18next";
import { beforeAll, describe, expect, test } from "vitest";
import i18n, { initializeI18n } from "@/i18n";
import eventNameCases from "./eventName.cases.json";
import timeControlCases from "./timeControl.cases.json";
import {
    classifyReviewTimeControl,
    eventNameClasses,
    getTimeControl,
    reviewTimeClassesOf,
    timeControlLabel,
} from "./timeControl";

test.each([
    ["179", "bullet"],
    ["180", "blitz"],
    ["599", "blitz"],
    ["600", "rapid"],
    ["540", "blitz"],
    ["480+2", "blitz"],
    ["180+10", "blitz"],
    ["120+12", "rapid"],
    ["300+5", "blitz"],
    ["1/86400", "daily"],
    ["", "not_stated"],
    ["?", "not_stated"],
] as const)("classifies Chess.com time control %s as %s", (timeControl, expected) => {
    expect(getTimeControl("Chess.com", timeControl)).toBe(expected);
});

describe("classifyReviewTimeControl", () => {
    test.each([
        [null, null],
        [undefined, null],
    ] as const)("classifies %j as %j", (raw, expected) => {
        expect(classifyReviewTimeControl(raw)).toBe(expected);
    });

    // Shared with `classify_time_control` in src-tauri/src/db/time_class.rs.
    test.each(timeControlCases)("classifies $timeControl as $timeClass", (row) => {
        expect(classifyReviewTimeControl(row.timeControl)).toBe(row.timeClass);
    });
});

describe("eventNameClasses", () => {
    // Shared with `event_name_mask` in src-tauri/src/db/time_class.rs.
    test.each(eventNameCases)("$eventName names $timeClasses", (row) => {
        expect(eventNameClasses(row.eventName)).toEqual(row.timeClasses);
    });

    test("a game without an event names none", () => {
        expect(eventNameClasses(undefined)).toEqual([]);
        expect(eventNameClasses(null)).toEqual([]);
    });
});

describe("getTimeControl", () => {
    test.each([
        ["15+0", "ultra_bullet"],
        ["60+1", "bullet"],
        ["90+30", "classical"],
        ["15+10", "rapid"],
        ["Rapid", "rapid"],
        ["-", "correspondence"],
        ["?", "not_stated"],
        ["", "not_stated"],
    ] as const)(
        "classifies an over-the-board or Lichess time control %s as %s",
        (raw, expected) => {
            expect(getTimeControl("Berlin GER", raw)).toBe(expected);
        },
    );
});

test("the board's four time classes cover every category of the player card", () => {
    expect(reviewTimeClassesOf([])).toEqual([]);
    expect(reviewTimeClassesOf(["classical", "rapid"])).toEqual(["rapid", "classical"]);
    expect(reviewTimeClassesOf(["ultra_bullet"])).toEqual(["bullet"]);
    expect(reviewTimeClassesOf(["not_stated", "daily", "correspondence"])).toEqual(["classical"]);
});

describe("timeControlLabel", () => {
    let t: TFunction;
    beforeAll(async () => {
        await initializeI18n();
        t = i18n.getFixedT("en-US");
    });

    test.each([null, undefined, "", " ", "?", "-"])("%j states no time control", (tag) => {
        expect(timeControlLabel(tag, t)).toBeNull();
    });

    test.each([
        ["180+2", "3+2", "3 min + 2 s per move"],
        ["900+10", "15+10", "15 min + 10 s per move"],
        ["300", "5+0", "5 min"],
        ["600+0", "10+0", "10 min"],
        ["30+0", "½+0", "30 s"],
        ["15", "¼+0", "15 s"],
        ["90+1", "1.5+1", "1 min 30 s + 1 s per move"],
        ["0+5", "0+5", "0 s + 5 s per move"],
        // Written in minutes, as over-the-board databases do.
        ["3+2", "3+2", "3 min + 2 s per move"],
        ["90 min + 30 sec", "90+30", "90 min + 30 s per move"],
        ["1/86400", "1 day", "1 move in 1440 min"],
        ["1/259200", "3 days", "1 move in 4320 min"],
        ["40/5400:1800", "40 moves in 90 min, then 30 min", "40 moves in 90 min, then 30 min"],
        ["40/7200", "40 moves in 120 min", "40 moves in 120 min"],
        ["Rapid", "Rapid", "Rapid"],
        ["*180", "*180", "*180"],
    ])("%s is listed as %s", (tag, short, full) => {
        expect(timeControlLabel(tag, t)).toEqual({ short, full });
    });
});
