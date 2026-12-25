import type { TFunction } from "i18next";
import type { GameResult, Outcome } from "@/bindings";

/** A game that was played to its end; an interrupted one has no result. */
type PlayedResult = Exclude<GameResult, { type: "interrupted" }>;

const OUTCOMES: Record<PlayedResult["type"], Outcome> = {
    whiteWins: "1-0",
    blackWins: "0-1",
    draw: "1/2-1/2",
};

/** The PGN standard's Termination values. */
const TERMINATIONS: Record<PlayedResult["reason"], string> = {
    checkmate: "Normal",
    resignation: "Normal",
    stalemate: "Normal",
    insufficientMaterial: "Normal",
    threefoldRepetition: "Normal",
    fiftyMoveRule: "Normal",
    agreement: "Normal",
    timeout: "Time forfeit",
    timeoutInsufficientMaterial: "Time forfeit",
    abandonment: "Abandoned",
};

/** What the game's PGN says about its end. */
export function gameResultRecord(result: PlayedResult): { outcome: Outcome; termination: string } {
    return { outcome: OUTCOMES[result.type], termination: TERMINATIONS[result.reason] };
}

/** Why the game ended, in words. */
export function gameEndReasonText(t: TFunction, reason: PlayedResult["reason"]): string {
    // Literal keys, one per reason, so i18n extraction keeps every text. No game in Studio ends by
    // agreement or abandonment yet, so neither has a text of its own.
    const texts: Record<PlayedResult["reason"], string> = {
        checkmate: t("Endgames.Secured.Checkmate"),
        resignation: t("Board.Opponent.Ended.Resignation"),
        stalemate: t("Endgames.Secured.Stalemate"),
        insufficientMaterial: t("Endgames.Secured.InsufficientMaterial"),
        threefoldRepetition: t("Endgames.Secured.Repetition"),
        fiftyMoveRule: t("Endgames.Secured.FiftyMoves"),
        agreement: t("Board.Analysis.Tablebase.Draw"),
        timeout: t("GameInfo.TerminationHint.TimeForfeit"),
        timeoutInsufficientMaterial: t("Board.Opponent.Ended.TimeoutInsufficientMaterial"),
        abandonment: t("GameInfo.TerminationHint.Abandoned"),
    };
    return texts[reason];
}
