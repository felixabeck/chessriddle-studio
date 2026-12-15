import { describe, expect, test } from "vitest";
import type { EngineConfig, EngineOption } from "@/bindings";
import { engineStrengthRange, readEngineStrength, withEngineStrength } from "./engineStrength";

function config(options: EngineConfig["options"]): EngineConfig {
    return { name: "Engine", options };
}

const stockfishStrength: EngineConfig["options"] = [
    { type: "spin", value: { name: "Threads", default: 1n, min: 1n, max: 1024n } },
    { type: "check", value: { name: "UCI_LimitStrength", default: false } },
    { type: "spin", value: { name: "UCI_Elo", default: 1320n, min: 1320n, max: 3190n } },
];

describe("engineStrengthRange", () => {
    test("reads the range of an engine that advertises both strength options", () => {
        expect(engineStrengthRange(config(stockfishStrength))).toEqual({
            limitName: "UCI_LimitStrength",
            limitDefault: false,
            eloName: "UCI_Elo",
            min: 1320,
            max: 3190,
            default: 1320,
        });
    });

    test("keeps the engine's own spelling of the option names", () => {
        const range = engineStrengthRange(
            config([
                { type: "check", value: { name: "uci_limitstrength", default: false } },
                {
                    type: "spin",
                    value: { name: "uci_elo", default: 2000n, min: 1000n, max: 3000n },
                },
            ]),
        );
        expect(range).toMatchObject({ limitName: "uci_limitstrength", eloName: "uci_elo" });
    });

    test("an engine that only advertises a rating always plays at it", () => {
        expect(engineStrengthRange(config([stockfishStrength[0], stockfishStrength[2]]))).toEqual({
            limitName: null,
            limitDefault: true,
            eloName: "UCI_Elo",
            min: 1320,
            max: 3190,
            default: 1320,
        });
    });

    test("is null without a config, without a rating option, or without usable bounds", () => {
        expect(engineStrengthRange(undefined)).toBeNull();
        expect(engineStrengthRange(config(stockfishStrength.slice(0, 2)))).toBeNull();
        expect(
            engineStrengthRange(
                config([
                    stockfishStrength[1],
                    {
                        type: "spin",
                        value: { name: "UCI_Elo", default: null, min: null, max: 3000n },
                    },
                ]),
            ),
        ).toBeNull();
        expect(
            engineStrengthRange(
                config([
                    stockfishStrength[1],
                    {
                        type: "spin",
                        value: { name: "UCI_Elo", default: null, min: 2000n, max: 2000n },
                    },
                ]),
            ),
        ).toBeNull();
    });

    test("an Elo option that is not a spin does not count", () => {
        expect(
            engineStrengthRange(
                config([
                    stockfishStrength[1],
                    { type: "string", value: { name: "UCI_Elo", default: "1500" } },
                ]),
            ),
        ).toBeNull();
    });

    test("a default outside the bounds is pulled into them, and a missing one is the minimum", () => {
        const outside = engineStrengthRange(
            config([
                stockfishStrength[1],
                {
                    type: "spin",
                    value: { name: "UCI_Elo", default: 9000n, min: 1000n, max: 3000n },
                },
            ]),
        );
        expect(outside?.default).toBe(3000);
        const missing = engineStrengthRange(
            config([
                stockfishStrength[1],
                { type: "spin", value: { name: "UCI_Elo", default: null, min: 1000n, max: 3000n } },
            ]),
        );
        expect(missing?.default).toBe(1000);
    });
});

describe("reading and writing the strength", () => {
    const range = engineStrengthRange(config(stockfishStrength))!;
    const others: EngineOption[] = [
        { type: "string", name: "Threads", value: "4" },
        { type: "string", name: "Hash", value: "256" },
    ];

    test("no stored strength means full strength at the engine's default rating", () => {
        expect(readEngineStrength(others, range)).toEqual({ limited: false, elo: 1320 });
    });

    test("reads a stored limit and rating, matching names without regard to case", () => {
        expect(
            readEngineStrength(
                [
                    ...others,
                    { type: "string", name: "uci_limitstrength", value: "TRUE" },
                    { type: "string", name: "uci_elo", value: "1500" },
                ],
                range,
            ),
        ).toEqual({ limited: true, elo: 1500 });
    });

    test("no stored limit follows the engine's own default for it", () => {
        const limitedByDefault = engineStrengthRange(
            config([
                { type: "check", value: { name: "UCI_LimitStrength", default: true } },
                stockfishStrength[2],
            ]),
        )!;
        expect(limitedByDefault.limitDefault).toBe(true);
        expect(readEngineStrength(others, limitedByDefault)).toEqual({ limited: true, elo: 1320 });
        expect(
            readEngineStrength(
                [{ type: "string", name: "UCI_LimitStrength", value: "false" }],
                limitedByDefault,
            ).limited,
        ).toBe(false);
    });

    test("a stored rating outside the range or unreadable falls back inside it", () => {
        const stored = (value: string): EngineOption[] => [
            { type: "string", name: "UCI_Elo", value },
        ];
        expect(readEngineStrength(stored("400"), range).elo).toBe(1320);
        expect(readEngineStrength(stored("5000"), range).elo).toBe(3190);
        expect(readEngineStrength(stored("strong"), range).elo).toBe(1320);
    });

    test("writing keeps every other option and replaces both strength options once", () => {
        const next = withEngineStrength(
            [...others, { type: "string", name: "uci_elo", value: "2000" }],
            range,
            { limited: true, elo: 1503 },
        );
        expect(next).toEqual([
            ...others,
            { type: "string", name: "UCI_LimitStrength", value: "true" },
            { type: "string", name: "UCI_Elo", value: "1503" },
        ]);
        expect(readEngineStrength(next, range)).toEqual({ limited: true, elo: 1503 });
    });

    test("full strength switches the limit off and keeps the rating for later", () => {
        const next = withEngineStrength(others, range, { limited: false, elo: 1800 });
        expect(next.slice(-2)).toEqual([
            { type: "string", name: "UCI_LimitStrength", value: "false" },
            { type: "string", name: "UCI_Elo", value: "1800" },
        ]);
    });

    test("an engine without a strength limit reads and writes only its rating", () => {
        const rated = engineStrengthRange(config([stockfishStrength[2]]))!;
        expect(readEngineStrength(others, rated)).toEqual({ limited: true, elo: 1320 });
        const next = withEngineStrength(others, rated, { limited: true, elo: 1700 });
        expect(next).toEqual([...others, { type: "string", name: "UCI_Elo", value: "1700" }]);
        expect(readEngineStrength(next, rated)).toEqual({ limited: true, elo: 1700 });
    });

    test("a rating outside the range is written inside it", () => {
        const next = withEngineStrength(others, range, { limited: true, elo: 9999 });
        expect(next.at(-1)).toEqual({ type: "string", name: "UCI_Elo", value: "3190" });
    });
});
