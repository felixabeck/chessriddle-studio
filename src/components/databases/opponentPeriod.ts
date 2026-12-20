import type { TFunction } from "i18next";
import type { PreparationPeriod } from "@/utils/opponentPreparation";
import { OPPONENT_PERIODS, type OpponentPeriod } from "@/state/opponentLinks";

/** What an unknown stored or selected value reads as. */
const FALLBACK_PERIOD: OpponentPeriod = 3;

export function opponentPeriodToValue(period: OpponentPeriod): string {
    return period === null ? "all" : String(period);
}

export function valueToOpponentPeriod(
    value: string,
    fallback: OpponentPeriod = FALLBACK_PERIOD,
): OpponentPeriod {
    if (value === "all") return null;
    const parsed = Number(value);
    return OPPONENT_PERIODS.includes(parsed as OpponentPeriod)
        ? (parsed as OpponentPeriod)
        : fallback;
}

export function opponentPeriodLabel(period: OpponentPeriod, t: TFunction): string {
    switch (period) {
        case null:
            return t("Databases.OpeningTree.AllGames", { defaultValue: "All games" });
        case 5:
            return t("Databases.OpeningTree.FiveYears", { defaultValue: "5 years" });
        case 3:
            return t("Databases.Opponent.ThreeYears", { defaultValue: "3 years" });
        case 1:
            return t("Databases.OpeningTree.OneYear", { defaultValue: "1 year" });
    }
}

export function opponentPeriodOptions(
    periods: readonly OpponentPeriod[],
    t: TFunction,
): { value: string; label: string }[] {
    return periods.map((period) => ({
        value: opponentPeriodToValue(period),
        label: opponentPeriodLabel(period, t),
    }));
}

export function preparationPeriodToValue(period: PreparationPeriod): string {
    return period === "auto" ? period : opponentPeriodToValue(period);
}

export function valueToPreparationPeriod(value: string): PreparationPeriod {
    return value === "auto" ? value : valueToOpponentPeriod(value);
}

export function preparationPeriodLabel(period: PreparationPeriod, t: TFunction): string {
    return period === "auto"
        ? t("Databases.Preparation.PeriodAuto")
        : opponentPeriodLabel(period, t);
}

/** "Automatic" together with the window it took. */
export function automaticPeriodLabel(taken: OpponentPeriod, t: TFunction): string {
    return taken === null
        ? t("Databases.Preparation.PeriodAutoAll")
        : t("Databases.Preparation.PeriodAutoYears", { count: taken });
}
