import type { TFunction } from "i18next";
import type {
    EndgameFamily,
    EndgameSecuredReason,
    EndgameTechnique,
    EndgameThrownReason,
} from "@/bindings";
import type { AppErrorCategory } from "@/platform/errors";
import type { ReplyPace } from "@/state/endgameTraining";

export function familyLabel(family: EndgameFamily, t: TFunction): string {
    const labels: Record<EndgameFamily, string> = {
        kingPawnKing: t("Endgames.Family.KingPawnKing"),
        queenPawn: t("Endgames.Family.QueenPawn"),
        rookPawn: t("Endgames.Family.RookPawn"),
        bishopKnightMate: t("Endgames.Family.BishopKnightMate"),
        queenRook: t("Endgames.Family.QueenRook"),
        rookPawnRook: t("Endgames.Family.RookPawnRook"),
    };
    return labels[family];
}

export function replyPaceLabel(pace: ReplyPace, t: TFunction): string {
    const labels: Record<ReplyPace, string> = {
        instant: t("Endgames.Reply.Instant"),
        normal: t("Endgames.Reply.Normal"),
        slow: t("Endgames.Reply.Slow"),
    };
    return labels[pace];
}

export function techniqueLabel(technique: EndgameTechnique, t: TFunction): string {
    const labels: Record<EndgameTechnique, string> = {
        pawnWin: t("Endgames.Technique.PawnWin"),
        pawnHold: t("Endgames.Technique.PawnHold"),
        queenPawnWin: t("Endgames.Technique.QueenPawnWin"),
        queenPawnHold: t("Endgames.Technique.QueenPawnHold"),
        rookPawnWin: t("Endgames.Technique.RookPawnWin"),
        rookPawnHold: t("Endgames.Technique.RookPawnHold"),
        bishopKnightMate: t("Endgames.Technique.BishopKnightMate"),
        queenRookWin: t("Endgames.Technique.QueenRookWin"),
        lucena: t("Endgames.Technique.Lucena"),
        philidor: t("Endgames.Technique.Philidor"),
        vancura: t("Endgames.Technique.Vancura"),
        shortSide: t("Endgames.Technique.ShortSide"),
    };
    return labels[technique];
}

/** Level names for a pool with `count` levels, easiest first. */
export function levelNames(count: number, t: TFunction): string[] {
    if (count >= 3)
        return [t("Endgames.Level.Easy"), t("Endgames.Level.Medium"), t("Endgames.Level.Hard")];
    if (count === 2) return [t("Endgames.Level.Easy"), t("Endgames.Level.Hard")];
    return [t("Endgames.Level.Easy")];
}

export function thrownMessage(reason: EndgameThrownReason, t: TFunction): string {
    const messages: Record<EndgameThrownReason, string> = {
        winLost: t("Endgames.Thrown.WinLost"),
        drawLost: t("Endgames.Thrown.DrawLost"),
        repetition: t("Endgames.Thrown.Repetition"),
        allowsRepetition: t("Endgames.Thrown.AllowsRepetition"),
        fiftyMoves: t("Endgames.Thrown.FiftyMoves"),
    };
    return messages[reason];
}

export function securedMessage(
    reason: EndgameSecuredReason,
    attacker: boolean,
    t: TFunction,
): string {
    const messages: Record<EndgameSecuredReason, string> = {
        checkmate: t("Endgames.Secured.Checkmate"),
        materialChanged: attacker
            ? t("Endgames.Secured.MaterialWon")
            : t("Endgames.Secured.MaterialHeld"),
        stalemate: t("Endgames.Secured.Stalemate"),
        insufficientMaterial: t("Endgames.Secured.InsufficientMaterial"),
        repetition: t("Endgames.Secured.Repetition"),
        fiftyMoves: t("Endgames.Secured.FiftyMoves"),
        noTestLeft: t("Endgames.Secured.NoTestLeft"),
    };
    return messages[reason];
}

/** A failure's text comes from its category, never from the native message. */
export function failureMessage(category: AppErrorCategory, t: TFunction): string {
    if (category === "not-found") return t("Endgames.Error.Tables");
    if (category === "validation") return t("Endgames.Error.Invalid");
    return t("Endgames.Error.Unexpected");
}
