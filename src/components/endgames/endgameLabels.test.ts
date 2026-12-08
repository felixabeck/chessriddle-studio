import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import en from "@/translation/en-US.json";
import { failureMessage, levelNames, securedMessage, thrownMessage } from "./endgameLabels";

const catalogue = en.translation as Record<string, string>;
const t = ((key: string) => catalogue[key] ?? `missing:${key}`) as unknown as TFunction;

describe("endgame texts", () => {
    test("a failure's text comes from its category, never from the native message", () => {
        expect(failureMessage("not-found", t)).toBe(catalogue["Endgames.Error.Tables"]);
        expect(failureMessage("validation", t)).toBe(catalogue["Endgames.Error.Invalid"]);
        for (const category of ["unexpected", "network", "permission", "cancelled"] as const)
            expect(failureMessage(category, t)).toBe(catalogue["Endgames.Error.Unexpected"]);
    });

    test("level names follow the number of levels a pool has", () => {
        expect(levelNames(3, t)).toEqual(["Easy", "Medium", "Hard"]);
        expect(levelNames(2, t)).toEqual(["Easy", "Hard"]);
        expect(levelNames(1, t)).toEqual(["Easy"]);
    });

    test("every reason has its own text in the English catalogue", () => {
        for (const reason of [
            "winLost",
            "drawLost",
            "repetition",
            "allowsRepetition",
            "fiftyMoves",
        ] as const)
            expect(thrownMessage(reason, t)).not.toMatch(/^missing:/);
        for (const reason of [
            "checkmate",
            "materialChanged",
            "stalemate",
            "insufficientMaterial",
            "repetition",
            "fiftyMoves",
            "noTestLeft",
            "moveLimit",
        ] as const) {
            expect(securedMessage(reason, true, t)).not.toMatch(/^missing:/);
            expect(securedMessage(reason, false, t)).not.toMatch(/^missing:/);
        }
        expect(securedMessage("materialChanged", true, t)).not.toBe(
            securedMessage("materialChanged", false, t),
        );
        expect(securedMessage("moveLimit", false, t)).toBe(
            "You held the draw long enough. The draw is safe.",
        );
    });
});
