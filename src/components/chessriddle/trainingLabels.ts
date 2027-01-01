import type { TFunction } from "i18next";
import type {
    EvaluationVerdict,
    TrainingFeedback,
    TrainingMode,
    TrainingPuzzleType,
} from "@/bindings";
import { formatThemeLabel } from "@/utils/format";
import { emojiOf } from "@/components/common/iconCatalog";
import { numberedMove } from "@/utils/trainingVisualization";
import { evaluationWord, formatEvaluation } from "@/utils/trainingEvaluation";
import { CATEGORY_ORDER, DIFFICULTY_GLYPHS, motifMeta, type MotifCategory } from "./motifCatalog";

/** The website's glyph for each puzzle type: its mode, its panel, and a mixed puzzle's answer. */
export const TYPE_GLYPHS: Record<TrainingPuzzleType, string> = {
    tactic: emojiOf("tactics"),
    positional: emojiOf("positional"),
    preMoves: emojiOf("preMoves"),
    pieceless: emojiOf("pieceless"),
    openingBlunder: emojiOf("openingBlunder"),
    evaluation: emojiOf("evaluation"),
    conversion: emojiOf("conversion"),
    resistance: emojiOf("resistance"),
};

/** The ChessRiddle source's modes in the website's two sections, in the website's order. */
export function trainingModeSections(
    t: TFunction,
): { label: string; modes: { mode: TrainingMode; label: string; glyph: string }[] }[] {
    return [
        {
            label: t("Training.PuzzleModes"),
            modes: [
                { mode: "tactic", label: t("Training.Tactics"), glyph: TYPE_GLYPHS.tactic },
                { mode: "mixed", label: t("Training.Mixed"), glyph: emojiOf("mixed") },
                {
                    mode: "positional",
                    label: t("Training.Positional"),
                    glyph: TYPE_GLYPHS.positional,
                },
                {
                    mode: "evaluation",
                    label: t("Training.Evaluation.Mode"),
                    glyph: TYPE_GLYPHS.evaluation,
                },
                {
                    mode: "conversion",
                    label: t("Training.Conversion.Mode"),
                    glyph: TYPE_GLYPHS.conversion,
                },
                {
                    mode: "resistance",
                    label: t("Training.Resistance.Mode"),
                    glyph: TYPE_GLYPHS.resistance,
                },
            ],
        },
        {
            label: t("Training.VisualizationModes"),
            modes: [
                { mode: "preMoves", label: t("Training.PreMoves"), glyph: TYPE_GLYPHS.preMoves },
                { mode: "pieceless", label: t("Training.Pieceless"), glyph: TYPE_GLYPHS.pieceless },
                {
                    mode: "openingBlunder",
                    label: t("Training.OpeningBlunder"),
                    glyph: TYPE_GLYPHS.openingBlunder,
                },
            ],
        },
    ];
}

/** An evaluation in the website's words; the sign of `value` decides whose advantage it is. */
export function evaluationLabel(value: number, t: TFunction): string {
    const white = value > 0;
    switch (evaluationWord(value)) {
        case "equal":
            return t("Training.Evaluation.Equal");
        case "slightlyBetter":
            return white
                ? t("Training.Evaluation.WhiteSlightlyBetter")
                : t("Training.Evaluation.BlackSlightlyBetter");
        case "better":
            return white
                ? t("Training.Evaluation.WhiteBetter")
                : t("Training.Evaluation.BlackBetter");
        case "clearlyBetter":
            return white
                ? t("Training.Evaluation.WhiteClearlyBetter")
                : t("Training.Evaluation.BlackClearlyBetter");
        case "decisive":
            return white
                ? t("Training.Evaluation.WhiteDecisive")
                : t("Training.Evaluation.BlackDecisive");
    }
}

/** The engine's value of an evaluation puzzle; beyond the scale the real one leads. */
export function actualEvaluation(
    { actual, uncapped }: Pick<EvaluationVerdict, "actual" | "uncapped">,
    t: TFunction,
): { value: string; note: string | null } {
    return uncapped === null
        ? { value: formatEvaluation(actual), note: null }
        : {
              value: formatEvaluation(uncapped),
              note: t("Training.Evaluation.ScaleEnd", { graded: formatEvaluation(actual) }),
          };
}

export function motifLabel(name: string, t: TFunction): string {
    const labels: Record<string, string> = {
        fork: t("Training.Motif.fork"),
        pin: t("Training.Motif.pin"),
        skewer: t("Training.Motif.skewer"),
        sacrifice: t("Training.Motif.sacrifice"),
        discoveredAttack: t("Training.Motif.discoveredAttack"),
        deflection: t("Training.Motif.deflection"),
        interference: t("Training.Motif.interference"),
        attraction: t("Training.Motif.attraction"),
        hangingPiece: t("Training.Motif.hangingPiece"),
        quietMove: t("Training.Motif.quietMove"),
        doubleBishopMate: t("Training.Motif.doubleBishopMate"),
        doubleCheck: t("Training.Motif.doubleCheck"),
        xRayAttack: t("Training.Motif.xRayAttack"),
        zugzwang: t("Training.Motif.zugzwang"),
        trappedPiece: t("Training.Motif.trappedPiece"),
        clearance: t("Training.Motif.clearance"),
        defensiveMove: t("Training.Motif.defensiveMove"),
        intermezzo: t("Training.Motif.intermezzo"),
        capturingDefender: t("Training.Motif.capturingDefender"),
        attackingF2F7: t("Training.Motif.attackingF2F7"),
        mate: t("Training.Motif.mate"),
        mateIn1: t("Training.Motif.mateIn1"),
        mateIn2: t("Training.Motif.mateIn2"),
        mateIn3: t("Training.Motif.mateIn3"),
        mateIn4: t("Training.Motif.mateIn4"),
        mateIn5: t("Training.Motif.mateIn5"),
        smotheredMate: t("Training.Motif.smotheredMate"),
        backRankMate: t("Training.Motif.backRankMate"),
        bodenMate: t("Training.Motif.bodenMate"),
        hookMate: t("Training.Motif.hookMate"),
        anastasiaMate: t("Training.Motif.anastasiaMate"),
        arabianMate: t("Training.Motif.arabianMate"),
        dovetailMate: t("Training.Motif.dovetailMate"),
        killBoxMate: t("Training.Motif.killBoxMate"),
        vukovicMate: t("Training.Motif.vukovicMate"),
        bishopEndgame: t("Training.Motif.bishopEndgame"),
        knightEndgame: t("Training.Motif.knightEndgame"),
        pawnEndgame: t("Training.Motif.pawnEndgame"),
        rookEndgame: t("Training.Motif.rookEndgame"),
        queenEndgame: t("Training.Motif.queenEndgame"),
        queenRookEndgame: t("Training.Motif.queenRookEndgame"),
        opening: t("Training.Motif.opening"),
        middlegame: t("Training.Motif.middlegame"),
        endgame: t("Training.Motif.endgame"),
        kingsideAttack: t("Training.Motif.kingsideAttack"),
        queensideAttack: t("Training.Motif.queensideAttack"),
        exposedKing: t("Training.Motif.exposedKing"),
        advancedPawn: t("Training.Motif.advancedPawn"),
        promotion: t("Training.Motif.promotion"),
        underPromotion: t("Training.Motif.underPromotion"),
        castling: t("Training.Motif.castling"),
        enPassant: t("Training.Motif.enPassant"),
        short: t("Training.Motif.short"),
        long: t("Training.Motif.long"),
        veryLong: t("Training.Motif.veryLong"),
        oneMove: t("Training.Motif.oneMove"),
        master: t("Training.Motif.master"),
        masterVsMaster: t("Training.Motif.masterVsMaster"),
        superGM: t("Training.Motif.superGM"),
        crushing: t("Training.Motif.crushing"),
        advantage: t("Training.Motif.advantage"),
        equality: t("Training.Motif.equality"),
    };
    return Object.hasOwn(labels, name) ? labels[name] : formatThemeLabel(name);
}

/** What the motif means, in the website's words; null for a motif Studio does not know yet. */
export function motifDescription(name: string, t: TFunction): string | null {
    const descriptions: Record<string, string> = {
        fork: t("Training.MotifDescription.fork"),
        pin: t("Training.MotifDescription.pin"),
        skewer: t("Training.MotifDescription.skewer"),
        sacrifice: t("Training.MotifDescription.sacrifice"),
        discoveredAttack: t("Training.MotifDescription.discoveredAttack"),
        deflection: t("Training.MotifDescription.deflection"),
        interference: t("Training.MotifDescription.interference"),
        attraction: t("Training.MotifDescription.attraction"),
        hangingPiece: t("Training.MotifDescription.hangingPiece"),
        quietMove: t("Training.MotifDescription.quietMove"),
        doubleBishopMate: t("Training.MotifDescription.doubleBishopMate"),
        doubleCheck: t("Training.MotifDescription.doubleCheck"),
        xRayAttack: t("Training.MotifDescription.xRayAttack"),
        zugzwang: t("Training.MotifDescription.zugzwang"),
        trappedPiece: t("Training.MotifDescription.trappedPiece"),
        clearance: t("Training.MotifDescription.clearance"),
        defensiveMove: t("Training.MotifDescription.defensiveMove"),
        intermezzo: t("Training.MotifDescription.intermezzo"),
        capturingDefender: t("Training.MotifDescription.capturingDefender"),
        attackingF2F7: t("Training.MotifDescription.attackingF2F7"),
        mate: t("Training.MotifDescription.mate"),
        mateIn1: t("Training.MotifDescription.mateIn1"),
        mateIn2: t("Training.MotifDescription.mateIn2"),
        mateIn3: t("Training.MotifDescription.mateIn3"),
        mateIn4: t("Training.MotifDescription.mateIn4"),
        mateIn5: t("Training.MotifDescription.mateIn5"),
        smotheredMate: t("Training.MotifDescription.smotheredMate"),
        backRankMate: t("Training.MotifDescription.backRankMate"),
        bodenMate: t("Training.MotifDescription.bodenMate"),
        hookMate: t("Training.MotifDescription.hookMate"),
        anastasiaMate: t("Training.MotifDescription.anastasiaMate"),
        arabianMate: t("Training.MotifDescription.arabianMate"),
        dovetailMate: t("Training.MotifDescription.dovetailMate"),
        killBoxMate: t("Training.MotifDescription.killBoxMate"),
        vukovicMate: t("Training.MotifDescription.vukovicMate"),
        bishopEndgame: t("Training.MotifDescription.bishopEndgame"),
        knightEndgame: t("Training.MotifDescription.knightEndgame"),
        pawnEndgame: t("Training.MotifDescription.pawnEndgame"),
        rookEndgame: t("Training.MotifDescription.rookEndgame"),
        queenEndgame: t("Training.MotifDescription.queenEndgame"),
        queenRookEndgame: t("Training.MotifDescription.queenRookEndgame"),
        opening: t("Training.MotifDescription.opening"),
        middlegame: t("Training.MotifDescription.middlegame"),
        endgame: t("Training.MotifDescription.endgame"),
        kingsideAttack: t("Training.MotifDescription.kingsideAttack"),
        queensideAttack: t("Training.MotifDescription.queensideAttack"),
        exposedKing: t("Training.MotifDescription.exposedKing"),
        advancedPawn: t("Training.MotifDescription.advancedPawn"),
        promotion: t("Training.MotifDescription.promotion"),
        underPromotion: t("Training.MotifDescription.underPromotion"),
        castling: t("Training.MotifDescription.castling"),
        enPassant: t("Training.MotifDescription.enPassant"),
        short: t("Training.MotifDescription.short"),
        long: t("Training.MotifDescription.long"),
        veryLong: t("Training.MotifDescription.veryLong"),
        oneMove: t("Training.MotifDescription.oneMove"),
        master: t("Training.MotifDescription.master"),
        masterVsMaster: t("Training.MotifDescription.masterVsMaster"),
        superGM: t("Training.MotifDescription.superGM"),
        crushing: t("Training.MotifDescription.crushing"),
        advantage: t("Training.MotifDescription.advantage"),
        equality: t("Training.MotifDescription.equality"),
    };
    return Object.hasOwn(descriptions, name) ? descriptions[name] : null;
}

export function difficultyOptions(t: TFunction) {
    return [
        { value: "-500", label: t("Training.Difficulty.Easiest") },
        { value: "-250", label: t("Training.Difficulty.Easier") },
        { value: "0", label: t("Training.Difficulty.Normal") },
        { value: "250", label: t("Training.Difficulty.Harder") },
        { value: "500", label: t("Training.Difficulty.Hardest") },
    ].map((option, index) => ({ ...option, glyph: DIFFICULTY_GLYPHS[index] }));
}

export function motifCategoryLabels(t: TFunction) {
    return {
        all: t("Training.Settings.Categories.All"),
        tactics: t("Training.Settings.Categories.Tactics"),
        mates: t("Training.Settings.Categories.Mates"),
        endgames: t("Training.Settings.Categories.Endgames"),
        phases: t("Training.Settings.Categories.Phases"),
        position: t("Training.Settings.Categories.Position"),
        other: t("Training.Settings.Categories.Other"),
    };
}

/**
 * The website's sentence for why a submission was judged as it was, with each move in the reader's
 * notation. `null` for a plain correct or incorrect verdict: the verdict heading already says it.
 */
export function trainingFeedbackMessage(
    feedback: TrainingFeedback,
    t: TFunction,
    formatSan: (san: string) => string,
    locale: string,
): string | null {
    switch (feedback.code) {
        case "correct":
        case "incorrect":
            return null;
        case "noMistakes":
            return t("Training.Feedback.NoMistakes");
        case "playerMoveNotBest":
            return t("Training.Feedback.PlayerMoveNotBest", { move: formatSan(feedback.san) });
        case "illegalMove":
            return t("Training.Feedback.IllegalMove", { move: formatSan(feedback.san) });
        case "playerMated":
            return t("Training.Feedback.PlayerMated");
        case "draw": {
            if (!feedback.detail) return t("Training.Feedback.Draw");
            const move = formatSan(feedback.detail.san);
            switch (feedback.detail.kind) {
                case "stalemate":
                    return t("Training.Feedback.DrawStalemate", { move });
                case "insufficientMaterial":
                    return t("Training.Feedback.DrawInsufficientMaterial", { move });
                case "threefoldRepetition":
                    return t("Training.Feedback.DrawThreefoldRepetition", { move });
                case "fiftyMoves":
                    return t("Training.Feedback.DrawFiftyMoves", { move });
            }
        }
        case "opponentDefenseWeak":
            return t("Training.Feedback.OpponentDefenseWeak", {
                moves: listFormat(locale).format(feedback.sans.map(formatSan)),
            });
        case "opponentResponseMissing":
            return t("Training.Feedback.OpponentResponseMissing");
        case "lineTooShort":
            return t("Training.Feedback.LineTooShort");
        case "misclassified":
            return t("Training.Feedback.Misclassified");
        case "wrongPosition":
            return feedback.actual === feedback.selected
                ? // The other side's half of the same move was named.
                  t("Training.Feedback.WrongPositionSameMove", {
                      actual: feedback.actual,
                      move: refutation(feedback, formatSan),
                  })
                : t("Training.Feedback.WrongPosition", {
                      actual: feedback.actual,
                      selected: feedback.selected,
                      move: refutation(feedback, formatSan),
                  });
    }
}

function refutation(
    { moveNumber, black, san }: Extract<TrainingFeedback, { code: "wrongPosition" }>,
    formatSan: (san: string) => string,
) {
    const ply = moveNumber * 2 - (black ? 0 : 1);
    return numberedMove(ply, formatSan(san));
}

function listFormat(locale: string) {
    try {
        return new Intl.ListFormat(locale, { style: "long", type: "conjunction" });
    } catch {
        return new Intl.ListFormat("en", { style: "long", type: "conjunction" });
    }
}

/**
 * Motif label that prefixes endgame and mate themes with their category. Used on completed-puzzle
 * badges and on Mantine `Select` options, where one label serves the open list, closed input, and
 * search filter so endgame/mate context is preserved under the heading and once selected.
 */
export function motifContextLabel(name: string, t: TFunction): string {
    const label = motifLabel(name, t);
    const { category } = motifMeta(name);
    if (category === "endgames" || (category === "mates" && name !== "mate")) {
        return `${motifCategoryLabels(t)[category]}: ${label}`;
    }
    return label;
}

function themeCollator(locale?: string): Intl.Collator {
    try {
        return new Intl.Collator(locale || "en-US", { sensitivity: "base" });
    } catch {
        return new Intl.Collator("en-US", { sensitivity: "base" });
    }
}

/**
 * Group puzzle themes by motif category in `CATEGORY_ORDER`, sorting items inside each group by
 * their shown label so Mantine `Select` groups, closed values, and search stay localized.
 */
export function groupedMotifOptions(
    themes: readonly string[],
    t: TFunction,
    locale?: string,
): { group: string; items: { value: string; label: string }[] }[] {
    const categoryLabels = motifCategoryLabels(t);
    const buckets = new Map<MotifCategory, { value: string; label: string }[]>();
    const seen = new Set<string>();
    for (const theme of themes) {
        if (seen.has(theme)) continue;
        seen.add(theme);
        const { category } = motifMeta(theme);
        let items = buckets.get(category);
        if (!items) {
            items = [];
            buckets.set(category, items);
        }
        items.push({ value: theme, label: motifContextLabel(theme, t) });
    }
    const collator = themeCollator(locale);
    const groups: { group: string; items: { value: string; label: string }[] }[] = [];
    for (const category of CATEGORY_ORDER) {
        const items = buckets.get(category);
        if (!items) continue;
        items.sort((a, b) => collator.compare(a.label, b.label));
        groups.push({ group: categoryLabels[category], items });
    }
    return groups;
}
