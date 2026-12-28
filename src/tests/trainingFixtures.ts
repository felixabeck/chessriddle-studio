import type {
    AccountStatus,
    EvaluationVerdict,
    TrainingExplanation,
    TrainingNextRequest,
    TrainingOpening,
    TrainingPuzzle,
    TrainingVerdict,
} from "@/bindings";
import { trainingGameSteps } from "@/utils/trainingVisualization";

/** The native side's answer for a connected account; a rating not named is not known. */
export function connectedAccount(
    handle: string,
    ratings: Partial<
        Record<
            "tactic_rating" | "positional_rating" | "visualization_rating" | "evaluation_rating",
            number
        >
    > = {},
    userId: string | null = `user-${handle}`,
): Extract<AccountStatus, { status: "connected" }> {
    return {
        status: "connected",
        account: {
            handle,
            user_id: userId,
            username: "Player",
            plan: "gold",
            tactic_rating: null,
            positional_rating: null,
            visualization_rating: null,
            evaluation_rating: null,
            best_find_square_score: null,
            best_name_square_score: null,
            ...ratings,
        },
        durability_uncertain: false,
    };
}

/** A solved puzzle that was rated and shows no line. */
export const ratedVerdict: TrainingVerdict = {
    isCorrect: true,
    tooShort: false,
    ratingChange: 8,
    playerRating: 1508,
    puzzleRating: 1500,
    rated: true,
    ratingPending: false,
    feedback: { code: "correct" },
    correctVariation: [],
    incorrectMove: null,
    correctMove: null,
    incorrectMovePath: null,
};

/** A next request without the settings of the visualization modes. */
export function nextRequest(
    source: TrainingNextRequest["source"],
    mode: TrainingNextRequest["mode"],
    excludeIds: number[],
    difficulty: number | null,
    motif: string | null,
    positionalPercentage: number | null,
): TrainingNextRequest {
    return {
        source,
        mode,
        excludeIds,
        difficulty,
        motif,
        positionalPercentage,
        pieces: null,
        openingMoves: null,
        opening: null,
        maxSolution: null,
    };
}

const opening = ["e4", "e5", "Nf3", "f6", "Bc4", "Nc6", "O-O", "d6", "d4", "Bg4"];
const steps = trainingGameSteps(opening);

/** 1.e4 e5 2.Nf3 f6: the blunder is the fourth half-move, refuted by 3.Nxe5. */
export const openingBlunderPuzzle: TrainingPuzzle = {
    id: 31,
    source: "tactics",
    preEntranceFen: steps[3].fen,
    entranceMove: "f7f6",
    decisionFen: steps[4].fen,
    sideToMove: "white",
    puzzleRating: 1400,
    solutionPlyCount: 3,
    kind: "openingBlunder",
    game: { moves: opening, ply: 4 },
    ratedPin: null,
};

/** 1.e4 e5 2.Nf3 Nc6 3.Bb5, with Black to answer the bishop's move. */
export const preMovesPuzzle: TrainingPuzzle = {
    id: 32,
    source: "tactics",
    preEntranceFen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
    entranceMove: "f1b5",
    decisionFen: "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
    sideToMove: "black",
    puzzleRating: 1450,
    solutionPlyCount: 1,
    kind: "preMoves",
    game: { moves: ["e4", "e5", "Nf3", "Nc6", "Bb5"], ply: 5 },
    ratedPin: null,
};

/** Black to move after Kd2-e1: Ke8, Nc6 and the pawn b2 against Ke1 and Ra7. */
export const piecelessPuzzle: TrainingPuzzle = {
    id: 33,
    source: "tactics",
    preEntranceFen: "4k3/R7/2n5/8/8/8/1p1K4/8 w - - 0 40",
    entranceMove: "d2e1",
    decisionFen: "4k3/R7/2n5/8/8/8/1p6/4K3 b - - 1 40",
    sideToMove: "black",
    puzzleRating: 1480,
    solutionPlyCount: 1,
    kind: "pieceless",
    game: null,
    ratedPin: null,
};

/** Black to move in an open game; nothing led into it. */
export const evaluationPuzzle: TrainingPuzzle = {
    id: 34,
    source: "tactics",
    preEntranceFen: "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
    entranceMove: null,
    decisionFen: "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
    sideToMove: "black",
    puzzleRating: 1520,
    solutionPlyCount: 0,
    kind: "evaluation",
    game: null,
    ratedPin: null,
};

/** An estimate of -0.4 where the engine says +1.8. */
export const missedEstimate: EvaluationVerdict = {
    guess: -0.4,
    actual: 1.8,
    uncapped: null,
    lower: 1.1,
    upper: 2.5,
    depth: 26,
};

/** White to answer 2...f6 with the one move 3.Nxe5. */
export const conversionPuzzle: TrainingPuzzle = {
    id: 35,
    source: "tactics",
    preEntranceFen: steps[3].fen,
    entranceMove: "f7f6",
    decisionFen: steps[4].fen,
    sideToMove: "white",
    puzzleRating: 1640,
    solutionPlyCount: 1,
    kind: "conversion",
    game: null,
    ratedPin: null,
};

export const conversionExplanation: TrainingExplanation = {
    text: "Nxe5 wins a pawn, because f6 has weakened the king. After fxe5 Qh5+ g6 Qxe5+ White attacks the king and the rook on h8 at once.",
    language: "en",
    referenceMove: "f3e5",
};

/** A small catalogue of openings, spelled as the website sends it. */
export const trainingOpenings: TrainingOpening[] = [
    {
        key: "grunfeld-defense",
        name: "Grünfeld Defense",
        count: 40,
        popular: false,
        variations: [],
    },
    {
        key: "queens-gambit",
        name: "Queen's Gambit",
        count: 300,
        popular: true,
        variations: [
            {
                key: "declined--exchange-variation",
                name: "Declined, Exchange Variation",
                count: 60,
                aliases: [
                    "Declined, Exchange Variation",
                    "Queen's Gambit Declined",
                    "Queen's Gambit Declined: Exchange Variation",
                ],
            },
            // After its own variation, so what several share cannot be the first one by chance.
            {
                key: "declined",
                name: "Declined",
                count: 200,
                aliases: ["Declined", "Queen's Gambit Declined", "Queen's Gambit: Declined"],
            },
        ],
    },
    {
        key: "sicilian-defense",
        name: "Sicilian Defense",
        count: 1200,
        popular: true,
        variations: [
            { key: "najdorf-variation", name: "Najdorf Variation", count: 260, aliases: [] },
            {
                key: "najdorf-variation--english-attack",
                name: "Najdorf Variation, English Attack",
                count: 45,
                aliases: [],
            },
            { key: "okelly-variation", name: "O'Kelly Variation", count: 12, aliases: [] },
        ],
    },
];
