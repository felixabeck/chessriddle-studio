import { REVIEW_TIME_CLASSES, type ReviewTimeClass } from "@/utils/timeControl";
import { z } from "zod";
import type {
    EarlierMonthlyRatings,
    GameNoteFactsSummary,
    TrainingArea,
    TrainingMinutesSummary,
    TrainingReviewAnswer,
    TrainingReviewOfferFacts,
    TrainingReviewPeriodKind,
    TrainingReviewRatingLine,
} from "@/bindings";
import {
    charCount,
    GAME_NOTE_MAX_CATEGORIES,
    GAME_NOTE_MAX_CATEGORY_NAME_CHARS,
    hasControlChars,
    utf8ByteLength,
} from "@/utils/coach/notebook";
import {
    emptyMistakesByKind,
    isFullReviewDateKey,
    type MistakeKindCounts,
    mistakesByKindSchema,
    parseStoredGameSummaryDocument,
} from "@/utils/coach/reviewDocuments";
import { TRAINING_MAX_AREAS, TRAINING_MAX_AREA_NAME_CHARS } from "@/utils/coach/training";
import {
    type CalendarDate,
    lastEndedMonth,
    lastEndedWeek,
    parseCalendarDate,
    weeksEndingInMonth,
} from "@/utils/coach/week";
import { MISTAKE_KINDS, REVIEW_RULES_VERSION } from "@/utils/gameReview";

export const TRAINING_MAX_REVIEWS = 1_000;
export const TRAINING_MAX_REVIEW_ANSWER_BYTES = 4 * 1024;
export const TRAINING_MAX_REVIEW_RATING_LINES = 6;
export const TRAINING_MAX_REVIEW_RATING_LABEL_CHARS = 64;
export const TRAINING_MAX_REVIEW_RATING_VALUE = 4_000;
export const TRAINING_MAX_REVIEW_FACTS_BYTES = 16 * 1024;
export const TRAINING_REVIEW_FACTS_VERSION = 1;
const MAX_FACT_CATEGORIES = GAME_NOTE_MAX_CATEGORIES + 1;

export type TrainingReviewOffer = {
    periodKind: TrainingReviewPeriodKind;
    startDate: CalendarDate;
    endDate: CalendarDate;
};

export type TrainingReviewOffers = {
    weekly: TrainingReviewOffer | null;
    monthly: TrainingReviewOffer | null;
};

/**
 * Computes which last-ended review periods should be offered on the Coach page (T6).
 *
 * Only the single last ended week and last ended calendar month are ever offered (never a
 * backlog). Each is offered iff:
 * - a plan exists OR that period has a session note, AND
 * - the period ends strictly after the newest review record's end date of that kind (written
 *   or skipped), or no record of that kind exists yet.
 */
export function computeReviewOffers(params: {
    today: CalendarDate;
    facts: TrainingReviewOfferFacts;
}): TrainingReviewOffers {
    const { today, facts } = params;
    const lastWeek = lastEndedWeek(today, facts.firstWeekday);
    const lastMonth = lastEndedMonth(today);

    const weekEligible =
        (facts.planExists || facts.hasWeekSessionNote) &&
        (facts.newestWeeklyEndDate === null || lastWeek.endDate > facts.newestWeeklyEndDate);

    const monthEligible =
        (facts.planExists || facts.hasMonthSessionNote) &&
        (facts.newestMonthlyEndDate === null || lastMonth.endDate > facts.newestMonthlyEndDate);

    return {
        weekly: weekEligible
            ? { periodKind: "week", startDate: lastWeek.startDate, endDate: lastWeek.endDate }
            : null,
        monthly: monthEligible
            ? { periodKind: "month", startDate: lastMonth.startDate, endDate: lastMonth.endDate }
            : null,
    };
}

/**
 * Computes the monthly target for an area as `weeklyTargetMinutes * weeksEndingInMonth` (T6).
 * Returns `null` when the area has no weekly target or `monthStartDate` is invalid.
 */
export function computeMonthlyAreaTarget(
    weeklyTargetMinutes: number | null,
    monthStartDate: CalendarDate,
    firstWeekday: number,
): number | null {
    if (weeklyTargetMinutes === null) return null;
    const parsed = parseCalendarDate(monthStartDate);
    if (!parsed) return null;
    return weeklyTargetMinutes * weeksEndingInMonth(parsed.year, parsed.month, firstWeekday);
}

export type OwnGamesReviewSummary = {
    gameCount: number;
    mistakesByKind: MistakeKindCounts;
    cut: boolean;
};

/**
 * Sums reviewed game summaries returned by the review cache window query for a review period
 * (T6 block 2, Contract check difference 4).
 *
 * - No lower limit of games (0, 1, or many).
 * - Skips rows whose JSON is invalid, not `state === "reviewed"`, wrong `rulesVersion`, or
 *   whose `dateKey` is missing or partial (`yyyymm00` / `yyyy0000`).
 * - Carries the `cut` flag from the window query.
 */
export function sumOwnGamesForReview(
    rows: ReadonlyArray<{ document: string }>,
    cut: boolean,
    rulesVersion: number = REVIEW_RULES_VERSION,
): OwnGamesReviewSummary {
    const mistakesByKind = emptyMistakesByKind();
    let gameCount = 0;

    for (const row of rows) {
        const parsed = parseStoredGameSummaryDocument(row.document);
        if (
            !parsed ||
            parsed.state !== "reviewed" ||
            parsed.rulesVersion !== rulesVersion ||
            !isFullReviewDateKey(parsed.dateKey)
        ) {
            continue;
        }
        gameCount += 1;
        for (const kind of MISTAKE_KINDS) {
            mistakesByKind[kind] += parsed.mistakesByKind[kind];
        }
        mistakesByKind.other += parsed.mistakesByKind.other;
    }

    return { gameCount, mistakesByKind, cut };
}

export type ReviewFactsTrainingArea = {
    name: string;
    minutes: number;
    targetMinutes: number | null;
};

export type ReviewFactsTrainingBlock =
    | {
          status: "ok";
          areas: ReviewFactsTrainingArea[];
          withoutAreaMinutes: number;
          totalMinutes: number;
          sessionCount: number;
      }
    | { status: "unavailable" };

export type ReviewFactsOwnGamesBlock =
    | {
          status: "ok";
          gameCount: number;
          mistakesByKind: MistakeKindCounts;
          cut: boolean;
      }
    | { status: "unavailable" };

export type ReviewFactsGameNotesCategory = {
    categoryName: string | null;
    count: number;
};

export type ReviewFactsGameNotesBlock =
    | {
          status: "ok";
          noteCount: number;
          takeawaysByCategory: ReviewFactsGameNotesCategory[];
          principlesKept: number;
          principlesBroken: number;
          /** The numbers count only games of these time classes; absent counts every game. */
          timeClasses?: ReviewTimeClass[];
      }
    | { status: "unavailable" };

export type TrainingReviewFactsDocument = {
    version: 1;
    training: ReviewFactsTrainingBlock;
    ownGames: ReviewFactsOwnGamesBlock;
    gameNotes: ReviewFactsGameNotesBlock;
};

const nonNegInt = z.number().int().nonnegative();

const trainingAreaFactSchema = z
    .object({
        name: z
            .string()
            .min(1)
            .refine((value) => charCount(value) <= TRAINING_MAX_AREA_NAME_CHARS),
        minutes: nonNegInt,
        targetMinutes: nonNegInt.nullable(),
    })
    .strict();

const trainingBlockSchema: z.ZodType<ReviewFactsTrainingBlock, z.ZodTypeDef, unknown> =
    z.discriminatedUnion("status", [
        z
            .object({
                status: z.literal("ok"),
                areas: z.array(trainingAreaFactSchema).max(TRAINING_MAX_AREAS),
                withoutAreaMinutes: nonNegInt,
                totalMinutes: nonNegInt,
                sessionCount: nonNegInt,
            })
            .strict(),
        z.object({ status: z.literal("unavailable") }).strict(),
    ]);

const ownGamesBlockSchema: z.ZodType<ReviewFactsOwnGamesBlock, z.ZodTypeDef, unknown> =
    z.discriminatedUnion("status", [
        z
            .object({
                status: z.literal("ok"),
                gameCount: nonNegInt,
                mistakesByKind: mistakesByKindSchema,
                cut: z.boolean(),
            })
            .strict(),
        z.object({ status: z.literal("unavailable") }).strict(),
    ]);

const gameNotesCategoryFactSchema = z
    .object({
        categoryName: z
            .string()
            .min(1)
            .refine((value) => charCount(value) <= GAME_NOTE_MAX_CATEGORY_NAME_CHARS)
            .nullable(),
        count: nonNegInt,
    })
    .strict();

const gameNotesBlockSchema: z.ZodType<ReviewFactsGameNotesBlock, z.ZodTypeDef, unknown> =
    z.discriminatedUnion("status", [
        z
            .object({
                status: z.literal("ok"),
                noteCount: nonNegInt,
                takeawaysByCategory: z.array(gameNotesCategoryFactSchema).max(MAX_FACT_CATEGORIES),
                principlesKept: nonNegInt,
                principlesBroken: nonNegInt,
                timeClasses: z
                    .array(z.enum(REVIEW_TIME_CLASSES))
                    .min(1)
                    .max(REVIEW_TIME_CLASSES.length)
                    .optional(),
            })
            .strict(),
        z.object({ status: z.literal("unavailable") }).strict(),
    ]);

const trainingReviewFactsSchema: z.ZodType<TrainingReviewFactsDocument, z.ZodTypeDef, unknown> = z
    .object({
        version: z.literal(TRAINING_REVIEW_FACTS_VERSION),
        training: trainingBlockSchema,
        ownGames: ownGamesBlockSchema,
        gameNotes: gameNotesBlockSchema,
    })
    .strict();

export function buildTrainingFactsBlock(params: {
    summary: TrainingMinutesSummary;
    areas: TrainingArea[];
    periodKind: TrainingReviewPeriodKind;
    startDate: CalendarDate;
    firstWeekday: number;
}): ReviewFactsTrainingBlock {
    const { summary, areas, periodKind, startDate, firstWeekday } = params;
    const minutesByArea = new Map<string, number>();
    for (const item of summary.byArea) {
        minutesByArea.set(item.areaId, item.minutes);
    }

    return {
        status: "ok",
        areas: areas.slice(0, TRAINING_MAX_AREAS).map((area) => ({
            name: area.name,
            minutes: minutesByArea.get(area.id) ?? 0,
            targetMinutes:
                periodKind === "month"
                    ? computeMonthlyAreaTarget(area.weeklyTargetMinutes, startDate, firstWeekday)
                    : area.weeklyTargetMinutes,
        })),
        withoutAreaMinutes: summary.withoutAreaMinutes,
        totalMinutes: summary.totalMinutes,
        sessionCount: summary.sessionCount,
    };
}

export function buildGameNotesFactsBlock(
    summary: GameNoteFactsSummary,
    timeClasses: readonly ReviewTimeClass[] = [],
): ReviewFactsGameNotesBlock {
    return {
        status: "ok",
        noteCount: summary.noteCount,
        takeawaysByCategory: summary.takeawaysByCategory
            .slice(0, MAX_FACT_CATEGORIES)
            .map((item) => ({
                categoryName: item.categoryName,
                count: item.count,
            })),
        principlesKept: summary.principlesKept,
        principlesBroken: summary.principlesBroken,
        ...(timeClasses.length > 0 ? { timeClasses: [...timeClasses] } : {}),
    };
}

/**
 * Builds and serializes a versioned facts document to JSON if it stays within the 16 KiB
 * store bound; returns `null` otherwise.
 */
export function serializeTrainingReviewFacts(blocks: {
    training: ReviewFactsTrainingBlock;
    ownGames: ReviewFactsOwnGamesBlock;
    gameNotes: ReviewFactsGameNotesBlock;
}): string | null {
    const doc: TrainingReviewFactsDocument = {
        version: TRAINING_REVIEW_FACTS_VERSION,
        training: blocks.training,
        ownGames: blocks.ownGames,
        gameNotes: blocks.gameNotes,
    };
    const json = JSON.stringify(doc);
    if (utf8ByteLength(json) > TRAINING_MAX_REVIEW_FACTS_BYTES) {
        return null;
    }
    return json;
}

/**
 * Parses and validates a stored review facts JSON document. Returns `null` when absent,
 * malformed, invalid, or of a newer/unknown version (T6).
 */
export function parseTrainingReviewFacts(
    raw: string | null | undefined,
): TrainingReviewFactsDocument | null {
    if (!raw || utf8ByteLength(raw) > TRAINING_MAX_REVIEW_FACTS_BYTES) {
        return null;
    }
    try {
        const parsedJson: unknown = JSON.parse(raw);
        const result = trainingReviewFactsSchema.safeParse(parsedJson);
        return result.success ? result.data : null;
    } catch {
        return null;
    }
}

export type ReviewAnswerDraftRow = {
    key: string;
    question: string;
    answer: string;
    /** The text the Coach saved (area 3): the answer stays the Coach's while it is unchanged. */
    coachAnswer?: string;
};

export type ReviewRatingDraftRow = {
    key: string;
    label: string;
    valueText: string;
    /**
     * The line the Coach saved (area 3): it stays the Coach's while its label and value are
     * unchanged.
     */
    coach?: { label: string; valueText: string };
};

export type ReviewAnswerFieldError = "answerTooLarge" | "answerInvalid";

export type ReviewRatingFieldError = {
    label?: "labelRequired" | "labelTooLong" | "labelControlChars";
    value?: "valueInvalid" | "valueOutOfRange";
};

export type TrainingReviewDraftErrors = {
    answerByKey: Record<string, ReviewAnswerFieldError>;
    ratingsCount?: "tooManyRatings";
    ratingByKey: Record<string, ReviewRatingFieldError>;
};

export type PreparedTrainingReviewDraft = {
    errors: TrainingReviewDraftErrors;
    hasErrors: boolean;
    answers: TrainingReviewAnswer[];
    ratings: TrainingReviewRatingLine[];
};

/**
 * Validates review answers and (for monthly reviews) rating lines before sending to the store
 * (T1, T6, Contract check difference 2).
 *
 * A rating line without a value (`valueText.trim() === ""`) is omitted when saving (T6).
 */
export function validateTrainingReviewDraft(params: {
    answers: ReviewAnswerDraftRow[];
    ratings: ReviewRatingDraftRow[];
    isMonthly: boolean;
}): PreparedTrainingReviewDraft {
    const errors: TrainingReviewDraftErrors = {
        answerByKey: {},
        ratingByKey: {},
    };
    const preparedAnswers: TrainingReviewAnswer[] = [];
    const preparedRatings: TrainingReviewRatingLine[] = [];

    for (const row of params.answers) {
        if (utf8ByteLength(row.answer) > TRAINING_MAX_REVIEW_ANSWER_BYTES) {
            errors.answerByKey[row.key] = "answerTooLarge";
        } else if (row.answer.includes("\0")) {
            errors.answerByKey[row.key] = "answerInvalid";
        } else {
            preparedAnswers.push({
                question: row.question.trim(),
                answer: row.answer,
                writer:
                    row.coachAnswer !== undefined && row.answer === row.coachAnswer
                        ? "coach"
                        : "user",
            });
        }
    }

    if (params.isMonthly) {
        for (const row of params.ratings) {
            const trimmedValue = row.valueText.trim();
            if (trimmedValue.length === 0) {
                // T6: a line without a number is left out when saving.
                continue;
            }
            const rowErr: ReviewRatingFieldError = {};
            const trimmedLabel = row.label.trim();
            if (trimmedLabel.length === 0) {
                rowErr.label = "labelRequired";
            } else if (charCount(trimmedLabel) > TRAINING_MAX_REVIEW_RATING_LABEL_CHARS) {
                rowErr.label = "labelTooLong";
            } else if (hasControlChars(trimmedLabel)) {
                rowErr.label = "labelControlChars";
            }

            let parsedValue: number | null = null;
            if (!/^\d+$/.test(trimmedValue)) {
                rowErr.value = "valueInvalid";
            } else {
                const n = Number(trimmedValue);
                if (!Number.isSafeInteger(n) || n > TRAINING_MAX_REVIEW_RATING_VALUE) {
                    rowErr.value = "valueOutOfRange";
                } else {
                    parsedValue = n;
                }
            }

            if (rowErr.label || rowErr.value) {
                errors.ratingByKey[row.key] = rowErr;
            } else if (parsedValue !== null) {
                preparedRatings.push({
                    label: trimmedLabel,
                    value: parsedValue,
                    writer:
                        row.coach !== undefined &&
                        trimmedLabel === row.coach.label &&
                        trimmedValue === row.coach.valueText
                            ? "coach"
                            : "user",
                });
            }
        }

        if (preparedRatings.length > TRAINING_MAX_REVIEW_RATING_LINES) {
            errors.ratingsCount = "tooManyRatings";
        }
    }

    const hasErrors = Boolean(
        errors.ratingsCount ||
        Object.keys(errors.answerByKey).length > 0 ||
        Object.keys(errors.ratingByKey).length > 0,
    );

    return {
        errors,
        hasErrors,
        answers: preparedAnswers,
        ratings: preparedRatings,
    };
}

/**
 * Extracts per-label rating history (oldest to newest, up to 6 earlier months) from
 * `notebookEarlierMonthlyRatings` (which arrives newest first).
 */
export function buildRatingHistoryByLabel(
    earlier: ReadonlyArray<EarlierMonthlyRatings>,
): Map<string, number[]> {
    const history = new Map<string, number[]>();
    // Iterate oldest -> newest so trend plots read left-to-right.
    for (let i = earlier.length - 1; i >= 0; i -= 1) {
        const month = earlier[i];
        const seenInMonth = new Set<string>();
        for (const line of month.ratings) {
            const label = line.label.trim();
            if (!label || seenInMonth.has(label)) continue;
            seenInMonth.add(label);
            const list = history.get(label) ?? [];
            list.push(line.value);
            history.set(label, list);
        }
    }
    return history;
}
