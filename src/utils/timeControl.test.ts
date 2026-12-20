import { describe, expect, test } from "vitest";
import timeControlCases from "./timeControl.cases.json";
import { classifyReviewTimeControl, getTimeControl, reviewTimeClassesOf } from "./timeControl";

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
