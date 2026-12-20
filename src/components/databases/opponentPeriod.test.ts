import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { OPPONENT_PERIODS } from "@/state/opponentLinks";
import {
    automaticPeriodLabel,
    opponentPeriodLabel,
    opponentPeriodOptions,
    opponentPeriodToValue,
    preparationPeriodLabel,
    preparationPeriodToValue,
    valueToOpponentPeriod,
    valueToPreparationPeriod,
} from "./opponentPeriod";

const t = ((key: string) => key) as unknown as TFunction;

describe("opponentPeriod helpers", () => {
    test("maps periods to select values and back using OPPONENT_PERIODS", () => {
        for (const period of OPPONENT_PERIODS) {
            const value = opponentPeriodToValue(period);
            expect(valueToOpponentPeriod(value)).toBe(period);
        }
        expect(opponentPeriodToValue(null)).toBe("all");
        expect(valueToOpponentPeriod("all")).toBeNull();
        expect(valueToOpponentPeriod("invalid")).toBe(3);
        expect(valueToOpponentPeriod("2", 5)).toBe(5);
    });

    test("builds localized labels and options in the supplied order", () => {
        expect(opponentPeriodLabel(null, t)).toBe("Databases.OpeningTree.AllGames");
        expect(opponentPeriodLabel(5, t)).toBe("Databases.OpeningTree.FiveYears");
        expect(opponentPeriodLabel(3, t)).toBe("Databases.Opponent.ThreeYears");
        expect(opponentPeriodLabel(1, t)).toBe("Databases.OpeningTree.OneYear");

        expect(opponentPeriodOptions(OPPONENT_PERIODS, t)).toEqual([
            { value: "1", label: "Databases.OpeningTree.OneYear" },
            { value: "3", label: "Databases.Opponent.ThreeYears" },
            { value: "5", label: "Databases.OpeningTree.FiveYears" },
            { value: "all", label: "Databases.OpeningTree.AllGames" },
        ]);
    });

    test("the automatic period is a choice of the preparation only", () => {
        expect(preparationPeriodToValue("auto")).toBe("auto");
        expect(valueToPreparationPeriod("auto")).toBe("auto");
        expect(valueToPreparationPeriod("5")).toBe(5);
        expect(valueToOpponentPeriod("auto")).toBe(3);
        expect(preparationPeriodLabel("auto", t)).toBe("Databases.Preparation.PeriodAuto");
        expect(preparationPeriodLabel(5, t)).toBe("Databases.OpeningTree.FiveYears");
    });

    test("the automatic period names the window it took", () => {
        const withCount = ((key: string, values?: { count: number }) =>
            values ? `${key}:${values.count}` : key) as unknown as TFunction;
        expect(automaticPeriodLabel(3, withCount)).toBe("Databases.Preparation.PeriodAutoYears:3");
        expect(automaticPeriodLabel(5, withCount)).toBe("Databases.Preparation.PeriodAutoYears:5");
        expect(automaticPeriodLabel(null, withCount)).toBe("Databases.Preparation.PeriodAutoAll");
    });
});
