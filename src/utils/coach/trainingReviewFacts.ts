/**
 * The facts a training review shows beside the player's answers: the training logged in its
 * period, the own games reviewed in it and the game notes written for them. The review dialog
 * loads them for a new review and for a review the Coach created without them (area 3), and the
 * review list for such a review too, so all read the same facts.
 */
import type { TrainingArea, TrainingReviewPeriodKind } from "@/bindings";
import { notebookErrorCode, reviewCacheErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import type { ReviewTimeClass } from "@/utils/timeControl";
import {
    buildGameNotesFactsBlock,
    buildTrainingFactsBlock,
    type ReviewFactsGameNotesBlock,
    type ReviewFactsOwnGamesBlock,
    type ReviewFactsTrainingBlock,
    serializeTrainingReviewFacts,
    sumOwnGamesForReview,
} from "./trainingReview";
import { dateKeyOfCalendarDate } from "./week";

export type TrainingReviewFactsPeriod = {
    periodKind: TrainingReviewPeriodKind;
    startDate: string;
    endDate: string;
    /**
     * The plan's areas, for the weekly targets; none without a plan. `null` when the plan could
     * not be read: the training block is then unavailable rather than counted without areas.
     */
    areas: readonly TrainingArea[] | null;
    firstWeekday: number;
    /** The time classes the game notes' numbers count; empty is every game. */
    noteTimeClasses: readonly ReviewTimeClass[];
};

/** The three fact blocks, each ending as its block or as unavailable, never rejecting. */
export type TrainingReviewFactBlocks = {
    training: Promise<ReviewFactsTrainingBlock>;
    ownGames: Promise<ReviewFactsOwnGamesBlock>;
    gameNotes: Promise<ReviewFactsGameNotesBlock>;
    /** Whether the training log was complete when the minutes were read. */
    logComplete: Promise<boolean>;
};

/**
 * Starts loading the three fact blocks of a review period independently. The training minutes are
 * read once the update of the training log ended (`updateTrainingLog`, which answers whether the
 * log is complete): a review keeps its figures, so training no pass has logged yet would be missing
 * from it for good. Reviews loaded together share one.
 */
export function loadTrainingReviewFactBlocks(
    period: TrainingReviewFactsPeriod,
    logComplete: Promise<boolean>,
): TrainingReviewFactBlocks {
    const startDateKey = dateKeyOfCalendarDate(period.startDate);
    const endDateKey = dateKeyOfCalendarDate(period.endDate);
    // A log that could not be brought up to date still gives a block.
    const logRead = logComplete.catch(() => false);
    // Each call starts inside a promise, so even a call that throws at once ends as unavailable.
    const areas = period.areas;
    const training: Promise<ReviewFactsTrainingBlock> =
        areas === null
            ? Promise.resolve({ status: "unavailable" })
            : logRead
                  .then(() =>
                      tauri.notebookTrainingMinutesSummary({
                          startDate: period.startDate,
                          endDate: period.endDate,
                      }),
                  )
                  .then(
                      (summary): ReviewFactsTrainingBlock =>
                          buildTrainingFactsBlock({
                              summary,
                              areas: [...areas],
                              periodKind: period.periodKind,
                              startDate: period.startDate,
                              firstWeekday: period.firstWeekday,
                          }),
                  )
                  .catch((error: unknown): ReviewFactsTrainingBlock => {
                      warnSafely(
                          `coach: review training facts failed (${notebookErrorCode(error)})`,
                      );
                      return { status: "unavailable" };
                  });
    const ownGames = Promise.resolve()
        .then(() =>
            tauri.reviewCacheQueryReviewedWindow({
                rulesVersion: REVIEW_RULES_VERSION,
                mode: { kind: "dateRange", startDateKey, endDateKey },
                timeClasses: [],
                userSide: null,
            }),
        )
        .then((result): ReviewFactsOwnGamesBlock => {
            const summed = sumOwnGamesForReview(result.rows, result.cut, REVIEW_RULES_VERSION);
            return {
                status: "ok",
                gameCount: summed.gameCount,
                mistakesByKind: summed.mistakesByKind,
                cut: summed.cut,
            };
        })
        .catch((error: unknown): ReviewFactsOwnGamesBlock => {
            warnSafely(`coach: review own-games facts failed (${reviewCacheErrorCode(error)})`);
            return { status: "unavailable" };
        });
    const gameNotes = Promise.resolve()
        .then(() =>
            tauri.notebookGameNoteFactsSummary({
                startDateKey,
                endDateKey,
                timeClasses: [...period.noteTimeClasses],
            }),
        )
        .then((summary) => buildGameNotesFactsBlock(summary, period.noteTimeClasses))
        .catch((error: unknown): ReviewFactsGameNotesBlock => {
            warnSafely(`coach: review game-notes facts failed (${notebookErrorCode(error)})`);
            return { status: "unavailable" };
        });
    return { training, ownGames, gameNotes, logComplete: logRead };
}

export type TrainingReviewFacts = {
    training: ReviewFactsTrainingBlock;
    ownGames: ReviewFactsOwnGamesBlock;
    gameNotes: ReviewFactsGameNotesBlock;
};

export type FilledReviewFacts = {
    facts: TrainingReviewFacts;
    /** The stored facts document, or `null` when nothing was stored by this call. */
    storedJson: string | null;
};

/**
 * Stores the facts of a review the Coach created without them, once all three blocks ended
 * (area 3). The stored facts are written once and never again, so they are stored only when every
 * block is complete: a block that was unavailable, or training minutes read from a log that may
 * lack entries, is shown, not stored, and the next view tries again. Only a review that still has none takes them. Always ends with the facts to show.
 */
export async function fillReviewFacts(
    reviewId: string,
    blocks: TrainingReviewFactBlocks,
): Promise<FilledReviewFacts> {
    const [training, ownGames, gameNotes, logComplete] = await Promise.all([
        blocks.training,
        blocks.ownGames,
        blocks.gameNotes,
        blocks.logComplete,
    ]);
    const facts = { training, ownGames, gameNotes };
    if (
        !logComplete ||
        [training, ownGames, gameNotes].some((block) => block.status === "unavailable")
    ) {
        return { facts, storedJson: null };
    }
    const factsJson = serializeTrainingReviewFacts(facts);
    if (factsJson === null) {
        warnSafely("coach: a review's facts are too large to store");
        return { facts, storedJson: null };
    }
    try {
        const stored = await tauri.notebookFillTrainingReviewFacts(reviewId, factsJson);
        return { facts, storedJson: stored ? factsJson : null };
    } catch (error) {
        warnSafely(`coach: storing a review's facts failed (${notebookErrorCode(error)})`);
        return { facts, storedJson: null };
    }
}
