import { expect, test } from "vitest";
import { hexColorSchema, parseHexColor, parseLenientHexColor } from "./hexColor";

test.each([
    ["#ffff00", "#ffff00"],
    ["#FF9500", "#ff9500"],
    ["  #0095ff ", "#0095ff"],
    ["#3A7F5C", "#3a7f5c"],
    ["#ff9", null],
    ["#ff95", null],
    ["ff9500", null],
    ["#gg9500", null],
    ["", null],
])("parses typed colour %j as %j", (typed, expected) => {
    expect(parseHexColor(typed)).toBe(expected);
});

test("the schema accepts only a colour string", () => {
    expect(hexColorSchema.safeParse(42).success).toBe(false);
    expect(hexColorSchema.safeParse("#3a7f5c").success).toBe(true);
});

test.each([
    ["#ffff00", "#ffff00"],
    ["ff8800", "#ff8800"],
    ["  FF8800 ", "#ff8800"],
    ["#fff", "#ffffff"],
    ["fff", "#ffffff"],
    ["  #AbC ", "#aabbcc"],
    ["#ff", null],
    ["#ff95", null],
    ["#ff950", null],
    ["#ff95000", null],
    ["#gg9500", null],
    ["", null],
])("leniently parses committed colour %j as %j", (typed, expected) => {
    expect(parseLenientHexColor(typed)).toBe(expected);
});
