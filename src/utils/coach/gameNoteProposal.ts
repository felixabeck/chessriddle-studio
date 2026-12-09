import type { PersonalGameNoteProposal, ProposedSide } from "@/bindings";
import { rootHalfMoves } from "@/utils/treeReducer";
import { truncateUtf8CodePoints } from "./reviewDocuments";
import {
    GAME_NOTE_MAX_CONCLUSION_BYTES,
    GAME_NOTE_MAX_PRINCIPLE_MARKS,
    GAME_NOTE_MAX_TAKEAWAY_TEXT_BYTES,
    GAME_NOTE_MAX_TAKEAWAYS,
} from "./notebook";

/**
 * The index of a proposed takeaway's move on the main line (the number of main-line moves before
 * it), counted from the game's root position so a game that starts with Black to move or at a
 * later move number maps correctly; `null` when the move number lies before the root.
 */
export function proposalMoveIndex(
    rootFen: string,
    moveNumber: number,
    side: ProposedSide,
): number | null {
    const halfMoves = (moveNumber - 1) * 2 + (side === "white" ? 1 : 2);
    const index = halfMoves - rootHalfMoves(rootFen) - 1;
    return index >= 0 ? index : null;
}

/** A proposed takeaway resolved against the game: its move when the main line has it. */
export type ResolvedProposalTakeaway = {
    /** Main-line move before which the takeaway applies, or `null` for the whole game. */
    move: {
        movesBefore: number;
        positionFen: string;
        moveSan: string;
        moveLabel: string;
    } | null;
    /** The kind of mistake as the Coach named it, matched later to the player's categories. */
    categoryName: string | null;
    text: string;
};

/** What the game note dialog lays over the note that exists for the game (K4). */
export type GameNoteProposalOverlay = {
    conclusion: string;
    takeaways: ResolvedProposalTakeaway[];
    principleMarks: { principleId: string; kept: boolean }[];
};

/** Resolves a proposal's takeaways against the main line's move options (`movesBefore` order). */
export function resolveProposal(
    proposal: PersonalGameNoteProposal,
    rootFen: string,
    mainlineMoves: readonly {
        movesBefore: number;
        positionFen: string;
        moveSan: string;
        moveLabel: string;
    }[],
): GameNoteProposalOverlay {
    return {
        conclusion: proposal.conclusion,
        takeaways: proposal.takeaways.map((takeaway) => {
            const index = proposalMoveIndex(rootFen, takeaway.moveNumber, takeaway.side);
            const option = index === null ? undefined : mainlineMoves[index];
            return {
                move: option
                    ? {
                          movesBefore: option.movesBefore,
                          positionFen: option.positionFen,
                          moveSan: option.moveSan,
                          moveLabel: option.moveLabel,
                      }
                    : null,
                categoryName: takeaway.category,
                text: takeaway.text,
            };
        }),
        principleMarks: proposal.principleMarks.map((mark) => ({
            principleId: mark.principleId,
            kept: mark.kept,
        })),
    };
}

export type ProposalRating = "kept" | "broken";

/** A takeaway's text and kind of mistake, as one merge of a later takeaway reads and writes them. */
type TakeawayTextAndKind = { text: string; categoryId: string | null };

/**
 * Merges a later takeaway for the same move into `first` (step 11b, T5), the rule of the native
 * `merge_takeaway`: the later text goes on a new line unless it equals or is contained in the
 * first's, the result is cut at the takeaway's bound with the trailing white space removed, and
 * the first's kind of mistake stays, or the later one's when the first has none. The first text is
 * never longer than the bound, so only the added text is ever cut. `cut` says that some of the
 * later text did not fit. `gameNoteMergeCases.json` pins both sides.
 */
function mergeTakeaway(
    first: TakeawayTextAndKind,
    later: TakeawayTextAndKind,
): TakeawayTextAndKind & { cut: boolean } {
    const categoryId = first.categoryId ?? later.categoryId;
    if (first.text.includes(later.text)) return { text: first.text, categoryId, cut: false };
    const joined = `${first.text}\n${later.text}`;
    const fitted = truncateUtf8CodePoints(joined, GAME_NOTE_MAX_TAKEAWAY_TEXT_BYTES);
    const text = fitted === joined ? joined : fitted.trimEnd();
    return { text, categoryId, cut: text !== joined };
}

/**
 * A note's conclusion after a later conclusion is laid under it, paragraph by paragraph (the
 * native `merge_conclusion`): each paragraph of `later` (split at empty lines) that the result
 * does not already contain goes below it after an empty line, in order, and the result is cut at
 * the conclusion's bound with the trailing white space removed. `cut` says that some of it did
 * not fit. `gameNoteConclusionMergeCases.json` pins both sides.
 */
export function mergeConclusion(first: string, later: string): { text: string; cut: boolean } {
    let merged = first;
    for (const raw of later.split("\n\n")) {
        const paragraph = raw.trim();
        if (paragraph === "" || merged.includes(paragraph)) continue;
        merged = merged.trim() === "" ? `${merged}${paragraph}` : `${merged}\n\n${paragraph}`;
    }
    if (merged === first) return { text: first, cut: false };
    const fitted = truncateUtf8CodePoints(merged, GAME_NOTE_MAX_CONCLUSION_BYTES);
    const text = fitted === merged ? merged : fitted.trimEnd();
    return { text, cut: text !== merged };
}

/** What `mergeProposal` reads of a takeaway: its main-line move (`null` for the whole game). */
type MergeableTakeaway = TakeawayTextAndKind & { movesBefore: number | null };

/** The note the dialog starts from once the proposal is laid over the existing note. */
export type MergedGameNoteDraft<TTakeaway, TRating extends string> = {
    conclusion: string;
    takeaways: TTakeaway[];
    ratings: Record<string, TRating | ProposalRating>;
    /** Something of the proposal was cut or did not fit; the dialog says so before saving. */
    cut: boolean;
};

/**
 * Lays a proposal over the note that exists for the game (K4): the proposed conclusion goes below
 * the existing one paragraph by paragraph, a paragraph the note already holds adding nothing
 * (`mergeConclusion`); a proposed takeaway for a move
 * the note already has a takeaway for is merged into it by `mergeTakeaway` (step 11b, T5;
 * whole-game takeaways are never merged, and one a whole-game takeaway of the note already holds
 * adds nothing), any other follows the existing ones up to the takeaways' bound, each kind of mistake matched to the player's
 * categories by name without regard to case (otherwise none); proposed marks fill only principles
 * in focus that the note does not mark yet (a rating other than kept or broken is no mark), up to
 * the marks' bound. A mark for a principle that is
 * not in focus is dropped without counting as cut.
 */
export function mergeProposal<
    TTakeaway extends MergeableTakeaway,
    TRating extends string = ProposalRating,
>({
    existingConclusion,
    existingTakeaways,
    existingRatings,
    proposal,
    categories,
    focusedPrincipleIds,
    makeTakeaway,
}: {
    existingConclusion: string;
    existingTakeaways: readonly TTakeaway[];
    existingRatings: Readonly<Record<string, TRating>>;
    proposal: GameNoteProposalOverlay;
    categories: readonly { id: string; name: string }[];
    focusedPrincipleIds: ReadonlySet<string>;
    makeTakeaway: (takeaway: ResolvedProposalTakeaway, categoryId: string | null) => TTakeaway;
}): MergedGameNoteDraft<TTakeaway, TRating> {
    const merged = mergeConclusion(existingConclusion, proposal.conclusion);
    let cut = merged.cut;
    const conclusion = merged.text;

    const categoryByName = new Map(
        categories.map((category) => [category.name.toLowerCase(), category.id]),
    );
    const takeaways = [...existingTakeaways];
    for (const takeaway of proposal.takeaways) {
        const categoryId = takeaway.categoryName
            ? (categoryByName.get(takeaway.categoryName.toLowerCase()) ?? null)
            : null;
        // The takeaway this move already has is looked for before the bound applies, so a merge
        // into a full note is not lost.
        const movesBefore = takeaway.move?.movesBefore ?? null;
        // A whole-game takeaway is never merged into another, but one that a whole-game
        // takeaway of the note already holds adds nothing (the native import's rule).
        const index =
            movesBefore === null
                ? takeaways.findIndex(
                      (existing) =>
                          existing.movesBefore === null && existing.text.includes(takeaway.text),
                  )
                : takeaways.findIndex((existing) => existing.movesBefore === movesBefore);
        if (index >= 0) {
            const existing = takeaways[index];
            const merged = mergeTakeaway(existing, { text: takeaway.text, categoryId });
            if (merged.cut) cut = true;
            // The row keeps its identity; only its text and kind of mistake change.
            takeaways[index] = { ...existing, text: merged.text, categoryId: merged.categoryId };
            continue;
        }
        if (takeaways.length >= GAME_NOTE_MAX_TAKEAWAYS) {
            cut = true;
            continue;
        }
        takeaways.push(makeTakeaway(takeaway, categoryId));
    }

    const isMark = (rating: string | undefined) => rating === "kept" || rating === "broken";
    const ratings: Record<string, TRating | ProposalRating> = { ...existingRatings };
    for (const mark of proposal.principleMarks) {
        if (!focusedPrincipleIds.has(mark.principleId) || isMark(ratings[mark.principleId])) {
            continue;
        }
        if (Object.values(ratings).filter(isMark).length >= GAME_NOTE_MAX_PRINCIPLE_MARKS) {
            cut = true;
            break;
        }
        ratings[mark.principleId] = mark.kept ? "kept" : "broken";
    }
    return { conclusion, takeaways, ratings, cut };
}
