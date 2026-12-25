import type { PersonalGameNoteProposal, ProposedSide } from "@/bindings";
import { rootHalfMoves } from "@/utils/treeReducer";
import { truncateUtf8CodePoints } from "./reviewDocuments";
import {
    GAME_NOTE_MAX_CONCLUSION_BYTES,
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

/** A proposal laid onto its game: each takeaway with its move of the main line. */
export type ResolvedProposal = {
    conclusion: string;
    takeaways: ResolvedProposalTakeaway[];
};

/** Resolves a proposal's takeaways against the main line's move options (`movesBefore` order). */
export function resolveProposal(
    proposal: Pick<PersonalGameNoteProposal, "conclusion" | "takeaways">,
    rootFen: string,
    mainlineMoves: readonly {
        movesBefore: number;
        positionFen: string;
        moveSan: string;
        moveLabel: string;
    }[],
): ResolvedProposal {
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
    };
}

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

/** What `mergeNotes` reads of a takeaway: its main-line move (`null` for the whole game). */
type MergeableTakeaway = TakeawayTextAndKind & { movesBefore: number | null };

/** A note's conclusion and takeaways, as a merge reads and writes them. */
export type MergeableNote<TTakeaway> = {
    conclusion: string;
    takeaways: readonly TTakeaway[];
};

/**
 * Lays the note `later` under `first` (K4), the rule of the native import: the later conclusion
 * goes below the first one paragraph by paragraph, a paragraph it already holds adding nothing
 * (`mergeConclusion`); a later takeaway for a move `first` already has a takeaway for is merged
 * into it by `mergeTakeaway` (step 11b, T5; whole-game takeaways are never merged, and one a
 * whole-game takeaway of `first` already holds adds nothing), any other follows the first ones up
 * to the takeaways' bound. `cut` says that something of `later` was cut or did not fit.
 */
export function mergeNotes<TTakeaway extends MergeableTakeaway>(
    first: MergeableNote<TTakeaway>,
    later: MergeableNote<TTakeaway>,
): { conclusion: string; takeaways: TTakeaway[]; cut: boolean } {
    const { text: conclusion, cut: conclusionCut } = mergeConclusion(
        first.conclusion,
        later.conclusion,
    );
    let cut = conclusionCut;
    const takeaways = [...first.takeaways];
    for (const takeaway of later.takeaways) {
        // The takeaway this move already has is looked for before the bound applies, so a merge
        // into a full note is not lost.
        const { movesBefore } = takeaway;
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
            const merged = mergeTakeaway(existing, takeaway);
            if (merged.cut) cut = true;
            // The row keeps its identity; only its text and kind of mistake change.
            takeaways[index] = { ...existing, text: merged.text, categoryId: merged.categoryId };
            continue;
        }
        if (takeaways.length >= GAME_NOTE_MAX_TAKEAWAYS) {
            cut = true;
            continue;
        }
        takeaways.push(takeaway);
    }
    return { conclusion, takeaways, cut };
}
