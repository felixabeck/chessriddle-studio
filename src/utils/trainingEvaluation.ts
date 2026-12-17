import { formatScore } from "./score";

/** The scale of an evaluation puzzle's answer: pawns from White's side, in tenths. */
export const EVALUATION = { min: -5, max: 5, step: 0.1, page: 1 } as const;

/** The closest answer on the scale. */
export function snapEvaluation(value: number): number {
    const tenths = Math.round(value * 10) / 10;
    // Adding 0 turns -0 into 0.
    return Math.min(EVALUATION.max, Math.max(EVALUATION.min, tenths)) + 0;
}

/** "+1.2", "-0.3" or "0.0": the sign goes with what is shown, so a rounded zero has none. */
export function formatEvaluation(pawns: number): string {
    return formatScore({ type: "cp", value: Math.round(pawns * 10) * 10 }, 1);
}

/** A typed answer, with a comma or a point; null while it is no number yet. */
export function parseEvaluation(text: string): number | null {
    const value = Number.parseFloat(text.replace(",", "."));
    return Number.isNaN(value) ? null : snapEvaluation(value);
}

/**
 * The website's words for an evaluation, each up to its bound in pawns, the bound excluded
 * (ChessRiddle p-20261028-02).
 */
export const EVALUATION_BANDS = [
    { below: 0.3, word: "equal" },
    { below: 1, word: "slightlyBetter" },
    { below: 2.5, word: "better" },
    { below: 4, word: "clearlyBetter" },
    { below: Number.POSITIVE_INFINITY, word: "decisive" },
] as const;

export type EvaluationWord = (typeof EVALUATION_BANDS)[number]["word"];

export function evaluationWord(value: number): EvaluationWord {
    return EVALUATION_BANDS.find(({ below }) => Math.abs(value) < below)!.word;
}
