import type { Card } from "ts-fsrs";
import { z } from "zod";
import { getBoardState } from "./treeReducer";

/** A finite probability in (0, 1]. Anything else is unknown. */
export function validWeight(weight: unknown): number | undefined {
    return typeof weight === "number" && Number.isFinite(weight) && weight > 0 && weight <= 1
        ? weight
        : undefined;
}

export const positionSchema = z.object({
    fen: z.string(),
    answer: z.string(),
    card: z.object({}).passthrough(),
    outOfScope: z.literal(true).optional(),
    weight: z
        .number()
        .refine((value) => validWeight(value) !== undefined)
        .optional()
        .catch(undefined),
});

export type Position = {
    fen: string;
    answer: string;
    card: Card;
    /** A card whose position is still in the tree but outside the current (orientation, Start) practice scope; it keeps its schedule and is excluded from practice and stats until the scope includes it again (f-20261115-21). */
    outOfScope?: true;
    /** Probability this position occurs, from the reference database. Absent means unknown. */
    weight?: number;
};

function reviewTime(position: Position): number | null {
    const last = (position.card as { last_review?: unknown }).last_review;
    if (last === undefined || last === null) return null;
    const time = new Date(last as string | number | Date).getTime();
    return Number.isFinite(time) ? time : null;
}

/** Per board state, the card of `sources` that was reviewed most recently (unreviewed cards none). */
export function latestReviewedCards(
    sources: readonly (readonly Position[])[],
): Map<string, Position> {
    const latest = new Map<string, { time: number; position: Position }>();
    for (const deck of sources) {
        for (const position of deck) {
            const time = reviewTime(position);
            if (time === null) continue;
            const key = getBoardState(position.fen);
            const known = latest.get(key);
            if (!known || time > known.time) latest.set(key, { time, position });
        }
    }
    return new Map(Array.from(latest, ([key, { position }]) => [key, position]));
}

/**
 * One deck out of several (a repertoire file's per-game decks, in game order; f-20261212-09):
 * one card per board state, in first-seen order. The card reviewed most recently wins; a position
 * no source has reviewed keeps its first card. A card is out of scope only when every source that
 * holds the position has it out of scope.
 */
export function mergePracticeDecks(sources: readonly (readonly Position[])[]): Position[] {
    const latest = latestReviewedCards(sources);
    const merged = new Map<string, { position: Position; inScope: boolean }>();
    for (const deck of sources) {
        for (const position of deck) {
            const key = getBoardState(position.fen);
            const known = merged.get(key);
            const inScope = !position.outOfScope;
            if (known) {
                known.inScope ||= inScope;
            } else {
                merged.set(key, { position: latest.get(key) ?? position, inScope });
            }
        }
    }
    return Array.from(merged.values(), ({ position, inScope }) => {
        const { outOfScope: _outOfScope, ...rest } = position;
        return inScope ? rest : { ...rest, outOfScope: true as const };
    });
}
