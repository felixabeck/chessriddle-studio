import { expect, test } from "vitest";
import { normalizeEngineOptions } from "./engineOptions";

test("normalizeEngineOptions drops empty string values the native launch refuses", () => {
    const resource = {
        type: "resource" as const,
        name: "SyzygyPath",
        resources: [{ id: { id: "tb" }, kind: "directory" as const, displayName: "tb" }],
    };
    expect(
        normalizeEngineOptions([
            { type: "string", name: "Hash", value: "" },
            { type: "string", name: "Threads", value: "4" },
            resource,
        ]),
    ).toEqual([{ type: "string", name: "Threads", value: "4" }, resource]);
});

test("normalizeEngineOptions cuts a fractional Hash saved by older builds and no other text", () => {
    const option = (name: string, value: string) => ({ type: "string" as const, name, value });
    expect(
        normalizeEngineOptions([
            option("Hash", "46967.99999999999"),
            option("Threads", "8"),
            option("Contempt Factor", "0.75"),
        ]),
    ).toEqual([option("Hash", "46967"), option("Threads", "8"), option("Contempt Factor", "0.75")]);
});
