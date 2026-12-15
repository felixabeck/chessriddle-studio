import { describe, expect, test } from "vitest";
import { classifyReviewTimeControl, getTimeControl } from "./timeControl";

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
] as const)("classifies Chess.com time control %s as %s", (timeControl, expected) => {
    expect(getTimeControl("Chess.com", timeControl)).toBe(expected);
});

describe("classifyReviewTimeControl", () => {
    test.each([
        // Exact boundaries without increment
        ["179", "bullet"],
        ["180", "blitz"],
        ["479", "blitz"],
        ["480", "rapid"],
        ["1499", "rapid"],
        ["1500", "classical"],
        // Usual controls with increment (base + 40 * first increment)
        ["60+1", "bullet"], // 100s
        ["120+1", "bullet"], // 160s
        ["140+1", "blitz"], // 180s
        ["180+0", "blitz"], // 180s
        ["180+2", "blitz"], // 260s
        ["300+3", "blitz"], // 420s
        ["300+5", "rapid"], // 500s
        ["600+0", "rapid"], // 600s
        ["600+5", "rapid"], // 800s
        ["900+10", "rapid"], // 1300s
        ["900+15", "classical"], // 1500s
        ["1800+0", "classical"], // 1800s
        ["0+5", "blitz"], // 200s
        // Moves per period
        ["40/179", "bullet"],
        ["40/180", "blitz"],
        ["40/600", "rapid"],
        ["40/5400+30", "classical"],
        ["1/86400", "classical"],
        // Chess.com daily games of two or more days per move
        ["1/172800", "classical"],
        ["1/259200", "classical"],
        ["1/604800", "classical"],
        ["1/1209600", "classical"],
        // Multiple periods: sum of all base seconds + 40 * increment of FIRST period only
        ["40/100:79", "bullet"], // 179s
        ["40/100:80", "blitz"], // 180s
        ["40/300:300+5", "rapid"], // 600s (second period increment ignored)
        ["40/300+10:300", "rapid"], // 600 + 400 = 1000s
        ["40/600+15:300", "classical"], // 900 + 600 = 1500s
        ["40/100+2:200", "blitz"], // 300 + 80 = 380s
        // Empty, absent, and malformed controls -> null
        [null, null],
        [undefined, null],
        ["", null],
        ["   ", null],
        ["-", null],
        ["?", null],
        ["0+0", null],
        ["abc", null],
        ["300+", null],
        ["40/300:bad", null],
        ["1/31536001", null],
        ["1800+86401", null],
    ] as const)("classifies %j as %j", (raw, expected) => {
        expect(classifyReviewTimeControl(raw)).toBe(expected);
    });
});
