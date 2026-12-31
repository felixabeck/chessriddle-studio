import { expect, test } from "vitest";
import { guideSearchSchema } from "./guide";

test("the Guide's search keeps a topic id and drops anything else instead of failing", () => {
    expect(guideSearchSchema.parse({ topic: "puzzles" })).toEqual({ topic: "puzzles" });
    expect(guideSearchSchema.parse({})).toEqual({});
    expect(guideSearchSchema.parse({ topic: 7 })).toEqual({ topic: undefined });
    expect(guideSearchSchema.parse("puzzles")).toEqual({});
});
