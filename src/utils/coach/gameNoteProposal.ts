import type { PersonalGameNoteProposal, ProposedSide } from "@/bindings";
import { rootHalfMoves } from "@/utils/treeReducer";
import { truncateUtf8CodePoints } from "./reviewDocuments";
import {
    GAME_NOTE_MAX_CONCLUSION_BYTES,
    GAME_NOTE_MAX_PRINCIPLE_MARKS,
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
 * an existing one and the result is cut to the conclusion's bound; proposed takeaways follow the
 * existing ones up to the takeaways' bound, each kind of mistake matched to the player's
 * categories by name without regard to case (otherwise none); proposed marks fill only principles
 * in focus that the note does not mark yet (a rating other than kept or broken is no mark), up to
 * the marks' bound. A mark for a principle that is
 * not in focus is dropped without counting as cut.
 */
export function mergeProposal<TTakeaway, TRating extends string = ProposalRating>({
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
    let cut = false;
    const joined =
        existingConclusion.trim() === ""
            ? proposal.conclusion
            : proposal.conclusion.trim() === ""
              ? existingConclusion
              : `${existingConclusion}\n\n${proposal.conclusion}`;
    const fitted = truncateUtf8CodePoints(joined, GAME_NOTE_MAX_CONCLUSION_BYTES);
    const conclusion = fitted === joined ? joined : fitted.trimEnd();
    if (conclusion !== joined) cut = true;

    const categoryByName = new Map(
        categories.map((category) => [category.name.toLowerCase(), category.id]),
    );
    const takeaways = [...existingTakeaways];
    for (const takeaway of proposal.takeaways) {
        if (takeaways.length >= GAME_NOTE_MAX_TAKEAWAYS) {
            cut = true;
            break;
        }
        const categoryId = takeaway.categoryName
            ? (categoryByName.get(takeaway.categoryName.toLowerCase()) ?? null)
            : null;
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
