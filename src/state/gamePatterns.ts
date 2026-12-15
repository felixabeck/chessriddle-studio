import type { TFunction } from "i18next";
import { z } from "zod";
import type {
    GamePattern,
    GamePatternCategory,
    GamePatternPreset,
    PawnConstraint,
    SideMaterial,
} from "@/bindings";

/**
 * Every pattern preset of the game list, in menu order. The object's keys are type-checked to be
 * exactly the generated `GamePatternPreset` union, so a preset added or removed on the native
 * side fails the build until this list follows.
 */
const PRESET_KEYS = {
    whiteIqp: true,
    blackIqp: true,
    iqpVsIqp: true,
    whiteIqpBreakVsE6: true,
    whiteIqpBreakVsC6: true,
    blackIqpBreakVsE3: true,
    blackIqpBreakVsC3: true,
    carlsbad: true,
    reversedCarlsbad: true,
    whiteMaroczyBind: true,
    blackMaroczyBind: true,
    whiteHangingPawns: true,
    blackHangingPawns: true,
    whiteIsolatedPawnCouple: true,
    blackIsolatedPawnCouple: true,
    pawnEnding: true,
    rookEnding: true,
    rookEndingBothWings: true,
    queenEnding: true,
    oppositeColouredBishops: true,
    sameColouredBishops: true,
    rookVsMinorPiece: true,
    knightVsBishop: true,
    checkmate: true,
    stalemate: true,
    promotion: true,
    underpromotion: true,
    smotheredMate: true,
    backRankMate: true,
    oppositeSideCastling: true,
    sameSideCastling: true,
    whiteNeverCastled: true,
    blackNeverCastled: true,
} as const satisfies Record<GamePatternPreset, true>;

export const GAME_PATTERN_PRESETS = Object.keys(PRESET_KEYS) as GamePatternPreset[];

export function isGamePatternPreset(value: unknown): value is GamePatternPreset {
    return typeof value === "string" && Object.hasOwn(PRESET_KEYS, value);
}

/** The categories in menu order. */
export const GAME_PATTERN_CATEGORIES: readonly GamePatternCategory[] = [
    "pawnStructure",
    "endgame",
    "gameEvent",
    "castling",
];

export function categoryLabel(t: TFunction, category: GamePatternCategory): string {
    switch (category) {
        case "pawnStructure":
            return t("Databases.Patterns.Category.PawnStructure");
        case "endgame":
            return t("Databases.Patterns.Category.Endgame");
        case "gameEvent":
            return t("Databases.Patterns.Category.GameEvent");
        case "castling":
            return t("Databases.Patterns.Category.Castling");
    }
}

export function presetLabel(t: TFunction, preset: GamePatternPreset): string {
    switch (preset) {
        case "whiteIqp":
            return t("Databases.Patterns.Preset.WhiteIqp");
        case "blackIqp":
            return t("Databases.Patterns.Preset.BlackIqp");
        case "iqpVsIqp":
            return t("Databases.Patterns.Preset.IqpVsIqp");
        case "whiteIqpBreakVsE6":
            return t("Databases.Patterns.Preset.WhiteIqpBreakVsE6");
        case "whiteIqpBreakVsC6":
            return t("Databases.Patterns.Preset.WhiteIqpBreakVsC6");
        case "blackIqpBreakVsE3":
            return t("Databases.Patterns.Preset.BlackIqpBreakVsE3");
        case "blackIqpBreakVsC3":
            return t("Databases.Patterns.Preset.BlackIqpBreakVsC3");
        case "carlsbad":
            return t("Databases.Patterns.Preset.Carlsbad");
        case "reversedCarlsbad":
            return t("Databases.Patterns.Preset.ReversedCarlsbad");
        case "whiteMaroczyBind":
            return t("Databases.Patterns.Preset.WhiteMaroczyBind");
        case "blackMaroczyBind":
            return t("Databases.Patterns.Preset.BlackMaroczyBind");
        case "whiteHangingPawns":
            return t("Databases.Patterns.Preset.WhiteHangingPawns");
        case "blackHangingPawns":
            return t("Databases.Patterns.Preset.BlackHangingPawns");
        case "whiteIsolatedPawnCouple":
            return t("Databases.Patterns.Preset.WhiteIsolatedPawnCouple");
        case "blackIsolatedPawnCouple":
            return t("Databases.Patterns.Preset.BlackIsolatedPawnCouple");
        case "pawnEnding":
            return t("Databases.Patterns.Preset.PawnEnding");
        case "rookEnding":
            return t("Databases.Patterns.Preset.RookEnding");
        case "rookEndingBothWings":
            return t("Databases.Patterns.Preset.RookEndingBothWings");
        case "queenEnding":
            return t("Databases.Patterns.Preset.QueenEnding");
        case "oppositeColouredBishops":
            return t("Databases.Patterns.Preset.OppositeColouredBishops");
        case "sameColouredBishops":
            return t("Databases.Patterns.Preset.SameColouredBishops");
        case "rookVsMinorPiece":
            return t("Databases.Patterns.Preset.RookVsMinorPiece");
        case "knightVsBishop":
            return t("Databases.Patterns.Preset.KnightVsBishop");
        case "checkmate":
            return t("Databases.Patterns.Preset.Checkmate");
        case "stalemate":
            return t("Databases.Patterns.Preset.Stalemate");
        case "promotion":
            return t("Databases.Patterns.Preset.Promotion");
        case "underpromotion":
            return t("Databases.Patterns.Preset.Underpromotion");
        case "smotheredMate":
            return t("Databases.Patterns.Preset.SmotheredMate");
        case "backRankMate":
            return t("Databases.Patterns.Preset.BackRankMate");
        case "oppositeSideCastling":
            return t("Databases.Patterns.Preset.OppositeSideCastling");
        case "sameSideCastling":
            return t("Databases.Patterns.Preset.SameSideCastling");
        case "whiteNeverCastled":
            return t("Databases.Patterns.Preset.WhiteNeverCastled");
        case "blackNeverCastled":
            return t("Databases.Patterns.Preset.BlackNeverCastled");
    }
}

/** The longest duration the editor offers, in moves; the native bound is 200 plies. */
export const MAX_PATTERN_MOVES = 100;
/** The most pieces of one kind a side may be asked to have (promotions included). */
export const MAX_PIECE_COUNT = 10;
export const MAX_PAWN_COUNT = 8;

/** The wire duration (plies) of `moves` full moves. */
export function movesToPlies(moves: number): number {
    return Math.round(Math.min(MAX_PATTERN_MOVES, Math.max(1, moves))) * 2;
}

/** The moves a duration in plies shows as: a preset's 10 plies show as 5 moves. */
export function pliesToMoves(plies: number): number {
    return Math.min(MAX_PATTERN_MOVES, Math.max(1, Math.ceil(plies / 2)));
}

/** A complete ECO code such as "B20". */
export const ECO_CODE = /^[A-E]\d\d$/;

/**
 * The ECO bounds a list query takes from two drafts: each only once it is a complete code,
 * swapped when the first comes after the second.
 */
export function ecoBounds(
    from: string,
    to: string,
): { ecoFrom: string | undefined; ecoTo: string | undefined } {
    const valid = (code: string) => {
        const upper = code.trim().toUpperCase();
        return ECO_CODE.test(upper) ? upper : undefined;
    };
    const ecoFrom = valid(from);
    const ecoTo = valid(to);
    if (ecoFrom && ecoTo && ecoFrom > ecoTo) return { ecoFrom: ecoTo, ecoTo: ecoFrom };
    return { ecoFrom, ecoTo };
}

/**
 * A custom pattern with every field present. The wire type leaves defaulted fields optional;
 * the editor and the checks below work on this complete form.
 */
export type CompleteGamePattern = {
    whitePawns: { required: string[]; forbidden: string[] };
    blackPawns: { required: string[]; forbidden: string[] };
    white: SideMaterial;
    black: SideMaterial;
    bishops: GamePattern["bishops"];
    pawnsOnBothWings: boolean;
    minPlies: number;
};

function completePawns(constraint: PawnConstraint | undefined) {
    return { required: constraint?.required ?? [], forbidden: constraint?.forbidden ?? [] };
}

export function completeGamePattern(pattern: GamePattern): CompleteGamePattern {
    return {
        whitePawns: completePawns(pattern.whitePawns),
        blackPawns: completePawns(pattern.blackPawns),
        white: pattern.white ?? {},
        black: pattern.black ?? {},
        bishops: pattern.bishops ?? null,
        pawnsOnBothWings: pattern.pawnsOnBothWings ?? false,
        minPlies: pattern.minPlies,
    };
}

/** A custom pattern with no condition, held for one move. */
export function emptyGamePattern(): CompleteGamePattern {
    return completeGamePattern({ minPlies: movesToPlies(1) });
}

/** Whether a custom pattern asks for anything at all (an empty one would match every game). */
export function hasPatternCondition(pattern: CompleteGamePattern): boolean {
    const pawns = (constraint: CompleteGamePattern["whitePawns"]) =>
        constraint.required.length > 0 || constraint.forbidden.length > 0;
    const material = (side: SideMaterial) => Object.values(side).some((range) => range != null);
    return (
        pawns(pattern.whitePawns) ||
        pawns(pattern.blackPawns) ||
        material(pattern.white) ||
        material(pattern.black) ||
        pattern.bishops != null ||
        pattern.pawnsOnBothWings
    );
}

// Persisted and IPC-bound shapes. Bounded and non-transforming: a stored value parses to itself.
const squareSchema = z.string().regex(/^[a-h][1-8]$/);
const squaresSchema = z.array(squareSchema).max(64);
const pawnConstraintSchema = z
    .object({ required: squaresSchema, forbidden: squaresSchema })
    .strict();
// The limits and refinements below are the ones the native search checks before it runs.
const countRangeSchema = (limit: number) =>
    z
        .object({
            min: z.number().int().min(0).max(limit),
            max: z.number().int().min(0).max(limit),
        })
        .strict()
        .refine((range) => range.min <= range.max);
const sideMaterialSchema = z
    .object({
        queens: countRangeSchema(MAX_PIECE_COUNT).nullish(),
        rooks: countRangeSchema(MAX_PIECE_COUNT).nullish(),
        bishops: countRangeSchema(MAX_PIECE_COUNT).nullish(),
        knights: countRangeSchema(MAX_PIECE_COUNT).nullish(),
        pawns: countRangeSchema(MAX_PAWN_COUNT).nullish(),
    })
    .strict();
const onBackRank = (square: string) => square.endsWith("1") || square.endsWith("8");

export const gamePatternSchema = z
    .object({
        whitePawns: pawnConstraintSchema,
        blackPawns: pawnConstraintSchema,
        white: sideMaterialSchema,
        black: sideMaterialSchema,
        bishops: z.enum(["oppositeColoured", "sameColoured"]).nullish(),
        pawnsOnBothWings: z.boolean(),
        minPlies: z
            .number()
            .int()
            .min(1)
            .max(MAX_PATTERN_MOVES * 2),
    })
    .strict()
    .refine((pattern) =>
        [pattern.whitePawns, pattern.blackPawns].every(
            (pawns) =>
                !pawns.required.some(onBackRank) &&
                !pawns.required.some((square) => pawns.forbidden.includes(square)),
        ),
    )
    .refine(
        (pattern) =>
            !pattern.whitePawns.required.some((square) =>
                pattern.blackPawns.required.includes(square),
            ),
    );

export const gamePatternPresetsSchema = z
    .array(z.enum(GAME_PATTERN_PRESETS as [GamePatternPreset, ...GamePatternPreset[]]))
    .max(GAME_PATTERN_PRESETS.length);

export const ecoCodeSchema = z.string().regex(ECO_CODE);

/** Whether two ECO bounds can be searched: the native search refuses a range that ends first. */
export function ecoRangeInOrder(from: unknown, to: unknown): boolean {
    return !(
        typeof from === "string" &&
        typeof to === "string" &&
        ECO_CODE.test(from) &&
        ECO_CODE.test(to) &&
        from > to
    );
}
