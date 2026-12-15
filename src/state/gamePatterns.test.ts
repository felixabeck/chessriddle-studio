import { describe, expect, test } from "vitest";
import {
    completeGamePattern,
    ecoBounds,
    ecoRangeInOrder,
    emptyGamePattern,
    GAME_PATTERN_PRESETS,
    gamePatternPresetsSchema,
    gamePatternSchema,
    hasPatternCondition,
    isGamePatternPreset,
    movesToPlies,
    pliesToMoves,
} from "./gamePatterns";

describe("game pattern helpers", () => {
    test("the preset list is complete and unique", () => {
        expect(GAME_PATTERN_PRESETS).toHaveLength(33);
        expect(new Set(GAME_PATTERN_PRESETS).size).toBe(33);
        expect(isGamePatternPreset("whiteIqp")).toBe(true);
        expect(isGamePatternPreset("noSuchPreset")).toBe(false);
        expect(isGamePatternPreset("toString")).toBe(false);
    });

    test("moves and plies convert both ways", () => {
        expect(movesToPlies(5)).toBe(10);
        expect(movesToPlies(0)).toBe(2);
        expect(movesToPlies(500)).toBe(200);
        // A preset's ten plies show as five moves; an odd count rounds up.
        expect(pliesToMoves(10)).toBe(5);
        expect(pliesToMoves(6)).toBe(3);
        expect(pliesToMoves(7)).toBe(4);
    });

    test("ECO drafts become bounds only as complete codes, in order", () => {
        expect(ecoBounds("b20", "c99")).toEqual({ ecoFrom: "B20", ecoTo: "C99" });
        expect(ecoBounds("C99", "B20")).toEqual({ ecoFrom: "B20", ecoTo: "C99" });
        expect(ecoBounds("B2", "")).toEqual({ ecoFrom: undefined, ecoTo: undefined });
        expect(ecoBounds("F00", "A00")).toEqual({ ecoFrom: undefined, ecoTo: "A00" });
    });

    test("an empty pattern has no condition; each kind of condition counts", () => {
        const empty = emptyGamePattern();
        expect(hasPatternCondition(empty)).toBe(false);
        expect(
            hasPatternCondition({ ...empty, whitePawns: { required: ["d4"], forbidden: [] } }),
        ).toBe(true);
        expect(hasPatternCondition({ ...empty, black: { rooks: { min: 1, max: 1 } } })).toBe(true);
        expect(hasPatternCondition({ ...empty, bishops: "oppositeColoured" })).toBe(true);
        expect(hasPatternCondition({ ...empty, pawnsOnBothWings: true })).toBe(true);
    });

    test("a wire pattern with defaulted fields completes", () => {
        expect(completeGamePattern({ minPlies: 4, whitePawns: { required: ["d4"] } })).toEqual({
            whitePawns: { required: ["d4"], forbidden: [] },
            blackPawns: { required: [], forbidden: [] },
            white: {},
            black: {},
            bishops: null,
            pawnsOnBothWings: false,
            minPlies: 4,
        });
    });

    test("the schemas accept valid values unchanged and refuse invalid ones", () => {
        const pattern = {
            ...emptyGamePattern(),
            whitePawns: { required: ["d4"], forbidden: ["c2", "e2"] },
        };
        expect(gamePatternSchema.parse(pattern)).toEqual(pattern);
        expect(gamePatternSchema.safeParse({ ...pattern, minPlies: 0 }).success).toBe(false);
        expect(
            gamePatternSchema.safeParse({
                ...pattern,
                whitePawns: { required: ["z9"], forbidden: [] },
            }).success,
        ).toBe(false);
        expect(gamePatternPresetsSchema.parse(["whiteIqp", "checkmate"])).toEqual([
            "whiteIqp",
            "checkmate",
        ]);
        expect(gamePatternPresetsSchema.safeParse(["noSuchPreset"]).success).toBe(false);
    });

    test("an ECO range is out of order only when both bounds are codes and the end comes first", () => {
        expect(ecoRangeInOrder("B20", "C99")).toBe(true);
        expect(ecoRangeInOrder("C99", "B20")).toBe(false);
        expect(ecoRangeInOrder("invalid", "C50")).toBe(true);
        expect(ecoRangeInOrder("C50", "999")).toBe(true);
        expect(ecoRangeInOrder("B20", undefined)).toBe(true);
    });

    test("the pattern schema refuses what the native search refuses", () => {
        const pattern = emptyGamePattern();
        const refused = [
            { ...pattern, white: { pawns: { min: 9, max: 9 } } },
            { ...pattern, white: { rooks: { min: 11, max: 11 } } },
            { ...pattern, black: { queens: { min: 2, max: 1 } } },
            { ...pattern, whitePawns: { required: ["e1"], forbidden: [] } },
            { ...pattern, blackPawns: { required: ["d5"], forbidden: ["d5"] } },
            {
                ...pattern,
                whitePawns: { required: ["d4"], forbidden: [] },
                blackPawns: { required: ["d4"], forbidden: [] },
            },
        ];
        for (const value of refused) expect(gamePatternSchema.safeParse(value).success).toBe(false);
        // Limits themselves and "no pawn" on a back rank are fine.
        expect(
            gamePatternSchema.safeParse({
                ...pattern,
                white: { pawns: { min: 8, max: 8 }, queens: { min: 10, max: 10 } },
                whitePawns: { required: [], forbidden: ["e1"] },
            }).success,
        ).toBe(true);
    });
});
