import type { TFunction } from "i18next";
import type { PersonalPlanProposal, TrainingPlan } from "@/bindings";
import { charCount, hasControlChars, utf8ByteLength } from "@/utils/coach/notebook";
import { MINUTES_PER_HOUR } from "@/utils/format";
import { isValidCalendarDate } from "@/utils/coach/week";

export const TRAINING_MAX_PLAN_GOAL_BYTES = 2 * 1024;
export const TRAINING_MAX_PLAN_NOTE_BYTES = 4 * 1024;
export const TRAINING_MAX_AREAS = 12;
export const TRAINING_MAX_AREA_NAME_CHARS = 64;
export const TRAINING_MAX_WEEKLY_TARGET_MINUTES = 10_080;
export const TRAINING_MAX_REVIEW_QUESTIONS = 8;
export const TRAINING_MAX_REVIEW_QUESTION_CHARS = 200;
export const TRAINING_MAX_MATERIALS = 500;
export const TRAINING_MAX_MATERIAL_TITLE_CHARS = 200;
export const TRAINING_MAX_MATERIAL_KIND_CHARS = 64;
export const TRAINING_MAX_MATERIAL_GROUP_CHARS = 100;
export const TRAINING_MAX_MATERIAL_LOCATION_CHARS = 500;
export const TRAINING_MAX_MATERIAL_NOTE_BYTES = 2 * 1024;
export const TRAINING_MAX_SESSION_NOTES = 20_000;
export const TRAINING_MIN_SESSION_MINUTES = 1;
export const TRAINING_MAX_SESSION_MINUTES = 1_440;
export const TRAINING_MAX_SESSION_TEXT_BYTES = 2 * 1024;
export const TRAINING_LIST_PAGE_SIZE = 100;
export const TRAINING_SUGGESTION_MIN_HOURS = 1;
export const TRAINING_SUGGESTION_MAX_HOURS = 40;

export type SuggestedArea = {
    name: string;
    weeklyTargetMinutes: number;
};

export type StartingPlanSuggestion = {
    hoursPerWeek: number;
    ratingBand: TrainingRatingBand;
    areas: SuggestedArea[];
    note: string;
    weeklyQuestions: string[];
    monthlyQuestions: string[];
};

export type SuggestedPlanArea = {
    id: string | null;
    name: string;
    weeklyTargetMinutes: number | null;
};

/**
 * A personal Coach plan proposal mapped onto the plan editor (C6, Contract check item 2).
 * Carries goal, note, matched area identifiers, existing first weekday (or Monday),
 * and the names of existing areas left out by the proposal.
 */
export type CoachPlanProposalSuggestion = {
    kind: "coachProposal";
    goal: string;
    note: string;
    firstWeekday: number;
    areas: SuggestedPlanArea[];
    weeklyQuestions: string[];
    monthlyQuestions: string[];
    leftOutAreaNames: string[];
};

/**
 * Widened suggestion input accepted by `TrainingPlanDialog`: either step 2c's starting
 * suggestion or a personal Coach plan proposal (Contract check item 2).
 */
export type PlanEditorSuggestion = StartingPlanSuggestion | CoachPlanProposalSuggestion;

export function isCoachProposalSuggestion(
    suggestion: PlanEditorSuggestion | null | undefined,
): suggestion is CoachPlanProposalSuggestion {
    return Boolean(suggestion && "kind" in suggestion && suggestion.kind === "coachProposal");
}

/**
 * Maps a personal Coach `PersonalPlanProposal` onto a `CoachPlanProposalSuggestion` against the
 * loaded existing plan (C6):
 * - Keeps the existing plan's `firstWeekday`, or defaults to Monday (`1`) without a plan.
 * - Any proposed area whose name equals an existing area's (case-insensitive) keeps that area's
 *   identifier so its logged session notes stay attached.
 * - Collects the names of existing areas left out by the proposal so the editor can warn before
 *   the user saves.
 */
export function mapProposalToEditorSuggestion(
    proposal: PersonalPlanProposal,
    existingPlan: TrainingPlan | null,
): CoachPlanProposalSuggestion {
    const existingByLower = new Map<string, { id: string; name: string }>();
    for (const area of existingPlan?.areas ?? []) {
        const key = area.name.trim().toLowerCase();
        if (!existingByLower.has(key)) {
            existingByLower.set(key, { id: area.id, name: area.name });
        }
    }

    const matchedIds = new Set<string>();
    const areas: SuggestedPlanArea[] = proposal.areas.map((proposed) => {
        const key = proposed.name.trim().toLowerCase();
        const existing = existingByLower.get(key);
        let id: string | null = null;
        if (existing && !matchedIds.has(existing.id)) {
            id = existing.id;
            matchedIds.add(existing.id);
        }
        return {
            id,
            name: proposed.name,
            weeklyTargetMinutes: proposed.weeklyTargetMinutes ?? null,
        };
    });

    const leftOutAreaNames = (existingPlan?.areas ?? [])
        .filter((area) => !matchedIds.has(area.id))
        .map((area) => area.name);

    return {
        kind: "coachProposal",
        goal: proposal.goal,
        note: proposal.note,
        firstWeekday: existingPlan ? existingPlan.firstWeekday : 1,
        areas,
        weeklyQuestions: [...proposal.weeklyQuestions],
        monthlyQuestions: [...proposal.monthlyQuestions],
        leftOutAreaNames,
    };
}

/**
 * The player's rough playing strength, chosen in the template step. Any rating system works:
 * online rapid or blitz, FIDE or a national rating (Felix, 2026-12-21).
 */
export const TRAINING_RATING_BANDS = ["under1000", "1000to1500", "1500to2000", "2000plus"] as const;
export type TrainingRatingBand = (typeof TRAINING_RATING_BANDS)[number];

/** The four areas of the starting plan, in the order the template lists them. */
export const TRAINING_STARTING_AREAS = ["calculation", "study", "play", "fix"] as const;
export type TrainingStartingArea = (typeof TRAINING_STARTING_AREAS)[number];

/**
 * Starting shares in percent of the weekly time, per area. Lower-rated players play more and study less; the study share grows with rating. Derived from
 * ChessMood's study plans (study/practice/fix by rating) with tactics taken out of study into
 * Calculation (Felix, 2026-12-21, `docs/context/PRODUCT-DECISIONS.md`). The Coach's system prompt
 * (`PERSONAL_COACH_SYSTEM_PROMPT` in `src-tauri/src/coach/prompt.rs`) states the same table;
 * `training.test.ts` keeps the two equal.
 */
export const TRAINING_STARTING_SHARES: Record<
    TrainingRatingBand,
    Readonly<Record<TrainingStartingArea, number>>
> = {
    under1000: { calculation: 25, study: 10, play: 55, fix: 10 },
    "1000to1500": { calculation: 30, study: 15, play: 45, fix: 10 },
    "1500to2000": { calculation: 25, study: 25, play: 35, fix: 15 },
    "2000plus": { calculation: 25, study: 35, play: 25, fix: 15 },
};

/** The minutes of one planning step; area targets are whole multiples of it. */
export const TRAINING_SUGGESTION_STEP_MINUTES = 15;

/**
 * Splits `totalUnits` by `percentages` (summing to 100) into whole units by the largest remainder:
 * each area gets its rounded-down share, and the units left over go to the areas with the largest
 * cut-off fractions, the earlier area first on a tie. The result always sums to `totalUnits`.
 */
export function splitByLargestRemainder(
    totalUnits: number,
    percentages: readonly number[],
): number[] {
    const exact = percentages.map((percent) => (percent * totalUnits) / 100);
    const units = exact.map((value) => Math.floor(value));
    let remainder = totalUnits - units.reduce((acc, value) => acc + value, 0);
    const order = exact
        .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
        .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (let i = 0; remainder > 0; i = (i + 1) % order.length) {
        units[order[i].index] += 1;
        remainder -= 1;
    }
    return units;
}

/**
 * Whether the template accepts `hours` per week: a whole number from
 * `TRAINING_SUGGESTION_MIN_HOURS` to `TRAINING_SUGGESTION_MAX_HOURS`.
 */
export function isValidSuggestionHours(hours: number): boolean {
    return (
        Number.isInteger(hours) &&
        hours >= TRAINING_SUGGESTION_MIN_HOURS &&
        hours <= TRAINING_SUGGESTION_MAX_HOURS
    );
}

/**
 * Computes Studio's starting training plan suggestion for the hours per week and the player's
 * rating band (T2). Returns `null` when `isValidSuggestionHours` refuses the hours.
 *
 * Four areas, Calculation, Study, Play and Fix, share the week by the band's percentages in steps
 * of `TRAINING_SUGGESTION_STEP_MINUTES` (`splitByLargestRemainder`), so the targets always sum to
 * the week's minutes.
 * The plan's note explains the four areas and how the shares are meant.
 */
export function buildStartingPlanSuggestion(
    hoursPerWeek: number,
    ratingBand: TrainingRatingBand,
    t: TFunction,
): StartingPlanSuggestion | null {
    if (!isValidSuggestionHours(hoursPerWeek)) {
        return null;
    }

    const shares = TRAINING_STARTING_SHARES[ratingBand];
    const units = splitByLargestRemainder(
        (hoursPerWeek * MINUTES_PER_HOUR) / TRAINING_SUGGESTION_STEP_MINUTES,
        TRAINING_STARTING_AREAS.map((area) => shares[area]),
    );

    return {
        hoursPerWeek,
        ratingBand,
        areas: TRAINING_STARTING_AREAS.map((area, index) => ({
            name: trainingStartingAreaName(area, t),
            weeklyTargetMinutes: units[index] * TRAINING_SUGGESTION_STEP_MINUTES,
        })),
        note: t("Coach.Training.Suggestion.Note"),
        weeklyQuestions: [
            t("Coach.Training.Suggestion.WeeklyQuestion.WentWell"),
            t("Coach.Training.Suggestion.WeeklyQuestion.WasHard"),
            t("Coach.Training.Suggestion.WeeklyQuestion.ChangesNextWeek"),
        ],
        monthlyQuestions: [
            t("Coach.Training.Suggestion.MonthlyQuestion.Improved"),
            t("Coach.Training.Suggestion.MonthlyQuestion.DidNot"),
            t("Coach.Training.Suggestion.MonthlyQuestion.NextFocus"),
        ],
    };
}

/** The name of a starting area, with literal keys so extraction keeps them. */
function trainingStartingAreaName(area: TrainingStartingArea, t: TFunction): string {
    switch (area) {
        case "calculation":
            return t("Coach.Training.Suggestion.Area.Calculation");
        case "study":
            return t("Coach.Training.Suggestion.Area.Study");
        case "play":
            return t("Coach.Training.Suggestion.Area.Play");
        case "fix":
            return t("Coach.Training.Suggestion.Area.Fix");
    }
}

/** The label of a rating band, with literal keys so extraction keeps them. */
export function trainingRatingBandLabel(band: TrainingRatingBand, t: TFunction): string {
    switch (band) {
        case "under1000":
            return t("Coach.Training.Setup.Rating.Under1000");
        case "1000to1500":
            return t("Coach.Training.Setup.Rating.From1000To1500");
        case "1500to2000":
            return t("Coach.Training.Setup.Rating.From1500To2000");
        case "2000plus":
            return t("Coach.Training.Setup.Rating.From2000");
    }
}

/**
 * Returns a canonical URL string when `raw` parses as an `http` or `https` address with a host
 * and without user information (`user@`, `:pass@`, `@`); otherwise returns `null` so the caller
 * renders the location as plain text (T3).
 */
export function parseExternalMaterialLocation(raw: string | null | undefined): string | null {
    const trimmed = raw?.trim();
    if (!trimmed || hasControlChars(trimmed)) {
        return null;
    }
    const lower = trimmed.toLowerCase();
    if (!lower.startsWith("http://") && !lower.startsWith("https://")) {
        return null;
    }
    const afterScheme = trimmed.slice(trimmed.indexOf("://") + 3);
    const authorityEnd = afterScheme.search(/[/?#]/);
    const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
    if (authority.includes("@") || authority.length === 0) {
        return null;
    }

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
    }
    if (!parsed.hostname || parsed.username !== "" || parsed.password !== "") {
        return null;
    }
    return parsed.href;
}

export type PlanAreaDraftRow = {
    key: string;
    id: string | null;
    name: string;
    weeklyTargetText: string;
};

export type PlanQuestionDraftRow = {
    key: string;
    text: string;
};

export type TrainingPlanDraft = {
    goal: string;
    note: string;
    firstWeekday: number;
    areas: PlanAreaDraftRow[];
    weeklyQuestions: PlanQuestionDraftRow[];
    monthlyQuestions: PlanQuestionDraftRow[];
};

export type PlanAreaFieldError = {
    name?: "nameRequired" | "nameTooLong" | "nameControlChars" | "nameDuplicate";
    weeklyTarget?: "targetInvalid" | "targetOutOfRange";
};

export type PlanQuestionFieldError =
    | "questionRequired"
    | "questionTooLong"
    | "questionControlChars";

export type TrainingPlanDraftErrors = {
    goal?: "goalTooLarge" | "goalInvalid";
    note?: "noteTooLarge" | "noteInvalid";
    firstWeekday?: "weekdayInvalid";
    areasCount?: "tooManyAreas";
    areaByKey: Record<string, PlanAreaFieldError>;
    weeklyQuestionsCount?: "tooManyQuestions";
    weeklyQuestionByKey: Record<string, PlanQuestionFieldError>;
    monthlyQuestionsCount?: "tooManyQuestions";
    monthlyQuestionByKey: Record<string, PlanQuestionFieldError>;
};

export type PreparedTrainingPlanDraft = {
    errors: TrainingPlanDraftErrors;
    hasErrors: boolean;
    parsedTargetsByKey: Record<string, number | null>;
};

function validateQuestionList(rows: PlanQuestionDraftRow[]): {
    countError?: "tooManyQuestions";
    byKey: Record<string, PlanQuestionFieldError>;
} {
    const byKey: Record<string, PlanQuestionFieldError> = {};
    const countError = rows.length > TRAINING_MAX_REVIEW_QUESTIONS ? "tooManyQuestions" : undefined;
    for (const row of rows) {
        const trimmed = row.text.trim();
        if (trimmed.length === 0) {
            byKey[row.key] = "questionRequired";
        } else if (charCount(trimmed) > TRAINING_MAX_REVIEW_QUESTION_CHARS) {
            byKey[row.key] = "questionTooLong";
        } else if (hasControlChars(trimmed)) {
            byKey[row.key] = "questionControlChars";
        }
    }
    return { countError, byKey };
}

export function validateTrainingPlanDraft(draft: TrainingPlanDraft): PreparedTrainingPlanDraft {
    const errors: TrainingPlanDraftErrors = {
        areaByKey: {},
        weeklyQuestionByKey: {},
        monthlyQuestionByKey: {},
    };
    const parsedTargetsByKey: Record<string, number | null> = {};

    if (utf8ByteLength(draft.goal) > TRAINING_MAX_PLAN_GOAL_BYTES) {
        errors.goal = "goalTooLarge";
    } else if (draft.goal.includes("\0")) {
        errors.goal = "goalInvalid";
    }

    if (utf8ByteLength(draft.note) > TRAINING_MAX_PLAN_NOTE_BYTES) {
        errors.note = "noteTooLarge";
    } else if (draft.note.includes("\0")) {
        errors.note = "noteInvalid";
    }

    if (!Number.isInteger(draft.firstWeekday) || draft.firstWeekday < 1 || draft.firstWeekday > 7) {
        errors.firstWeekday = "weekdayInvalid";
    }

    if (draft.areas.length > TRAINING_MAX_AREAS) {
        errors.areasCount = "tooManyAreas";
    }

    const nameCounts = new Map<string, number>();
    for (const row of draft.areas) {
        const trimmed = row.name.trim();
        if (trimmed.length > 0) {
            const lower = trimmed.toLowerCase();
            nameCounts.set(lower, (nameCounts.get(lower) ?? 0) + 1);
        }
    }

    for (const row of draft.areas) {
        const rowErr: PlanAreaFieldError = {};
        const trimmedName = row.name.trim();
        if (trimmedName.length === 0) {
            rowErr.name = "nameRequired";
        } else if (charCount(trimmedName) > TRAINING_MAX_AREA_NAME_CHARS) {
            rowErr.name = "nameTooLong";
        } else if (hasControlChars(trimmedName)) {
            rowErr.name = "nameControlChars";
        } else if ((nameCounts.get(trimmedName.toLowerCase()) ?? 0) > 1) {
            rowErr.name = "nameDuplicate";
        }

        const trimmedTarget = row.weeklyTargetText.trim();
        if (trimmedTarget.length === 0) {
            parsedTargetsByKey[row.key] = null;
        } else if (!/^\d+$/.test(trimmedTarget)) {
            rowErr.weeklyTarget = "targetInvalid";
            parsedTargetsByKey[row.key] = null;
        } else {
            const parsed = Number(trimmedTarget);
            if (!Number.isSafeInteger(parsed) || parsed > TRAINING_MAX_WEEKLY_TARGET_MINUTES) {
                rowErr.weeklyTarget = "targetOutOfRange";
                parsedTargetsByKey[row.key] = null;
            } else {
                parsedTargetsByKey[row.key] = parsed;
            }
        }

        if (rowErr.name || rowErr.weeklyTarget) {
            errors.areaByKey[row.key] = rowErr;
        }
    }

    const weeklyValidated = validateQuestionList(draft.weeklyQuestions);
    errors.weeklyQuestionsCount = weeklyValidated.countError;
    errors.weeklyQuestionByKey = weeklyValidated.byKey;

    const monthlyValidated = validateQuestionList(draft.monthlyQuestions);
    errors.monthlyQuestionsCount = monthlyValidated.countError;
    errors.monthlyQuestionByKey = monthlyValidated.byKey;

    const hasErrors = Boolean(
        errors.goal ||
        errors.note ||
        errors.firstWeekday ||
        errors.areasCount ||
        errors.weeklyQuestionsCount ||
        errors.monthlyQuestionsCount ||
        Object.keys(errors.areaByKey).length > 0 ||
        Object.keys(errors.weeklyQuestionByKey).length > 0 ||
        Object.keys(errors.monthlyQuestionByKey).length > 0,
    );

    return { errors, hasErrors, parsedTargetsByKey };
}

export type TrainingMaterialDraft = {
    title: string;
    kind: string;
    location: string;
    note: string;
    source: string;
    series: string;
};

export type TrainingMaterialFieldError =
    | "titleRequired"
    | "titleTooLong"
    | "titleControlChars"
    | "kindTooLong"
    | "kindControlChars"
    | "locationTooLong"
    | "locationControlChars"
    | "groupTooLong"
    | "groupControlChars"
    | "noteTooLarge"
    | "noteInvalid";

export type TrainingMaterialDraftErrors = {
    title?: "titleRequired" | "titleTooLong" | "titleControlChars";
    kind?: "kindTooLong" | "kindControlChars";
    location?: "locationTooLong" | "locationControlChars";
    note?: "noteTooLarge" | "noteInvalid";
    source?: "groupTooLong" | "groupControlChars";
    series?: "groupTooLong" | "groupControlChars";
};

export function validateTrainingMaterialDraft(
    draft: TrainingMaterialDraft,
): TrainingMaterialDraftErrors {
    const errors: TrainingMaterialDraftErrors = {};

    const trimmedTitle = draft.title.trim();
    if (trimmedTitle.length === 0) {
        errors.title = "titleRequired";
    } else if (charCount(trimmedTitle) > TRAINING_MAX_MATERIAL_TITLE_CHARS) {
        errors.title = "titleTooLong";
    } else if (hasControlChars(trimmedTitle)) {
        errors.title = "titleControlChars";
    }

    const trimmedKind = draft.kind.trim();
    if (trimmedKind.length > 0) {
        if (charCount(trimmedKind) > TRAINING_MAX_MATERIAL_KIND_CHARS) {
            errors.kind = "kindTooLong";
        } else if (hasControlChars(trimmedKind)) {
            errors.kind = "kindControlChars";
        }
    }

    const trimmedLocation = draft.location.trim();
    if (trimmedLocation.length > 0) {
        if (charCount(trimmedLocation) > TRAINING_MAX_MATERIAL_LOCATION_CHARS) {
            errors.location = "locationTooLong";
        } else if (hasControlChars(trimmedLocation)) {
            errors.location = "locationControlChars";
        }
    }

    for (const field of ["source", "series"] as const) {
        const name = draft[field].trim();
        if (charCount(name) > TRAINING_MAX_MATERIAL_GROUP_CHARS) {
            errors[field] = "groupTooLong";
        } else if (hasControlChars(name)) {
            errors[field] = "groupControlChars";
        }
    }

    if (utf8ByteLength(draft.note) > TRAINING_MAX_MATERIAL_NOTE_BYTES) {
        errors.note = "noteTooLarge";
    } else if (draft.note.includes("\0")) {
        errors.note = "noteInvalid";
    }

    return errors;
}

export function hasTrainingMaterialDraftErrors(errors: TrainingMaterialDraftErrors): boolean {
    return Object.values(errors).some(Boolean);
}

export type TrainingSessionNoteDraft = {
    date: string;
    minutesText: string;
    text: string;
};

export type TrainingSessionNoteFieldError =
    | "dateInvalid"
    | "minutesRequired"
    | "minutesInvalid"
    | "minutesOutOfRange"
    | "textTooLarge"
    | "textInvalid";

export type TrainingSessionNoteDraftErrors = {
    date?: "dateInvalid";
    minutes?: "minutesRequired" | "minutesInvalid" | "minutesOutOfRange";
    text?: "textTooLarge" | "textInvalid";
};

export type PreparedTrainingSessionNoteDraft = {
    errors: TrainingSessionNoteDraftErrors;
    hasErrors: boolean;
    parsedMinutes: number | null;
};

export function validateTrainingSessionNoteDraft(
    draft: TrainingSessionNoteDraft,
): PreparedTrainingSessionNoteDraft {
    const errors: TrainingSessionNoteDraftErrors = {};
    let parsedMinutes: number | null = null;

    if (!isValidCalendarDate(draft.date.trim())) {
        errors.date = "dateInvalid";
    }

    const trimmedMinutes = draft.minutesText.trim();
    if (trimmedMinutes.length === 0) {
        errors.minutes = "minutesRequired";
    } else if (!/^\d+$/.test(trimmedMinutes)) {
        errors.minutes = "minutesInvalid";
    } else {
        const parsed = Number(trimmedMinutes);
        if (
            !Number.isSafeInteger(parsed) ||
            parsed < TRAINING_MIN_SESSION_MINUTES ||
            parsed > TRAINING_MAX_SESSION_MINUTES
        ) {
            errors.minutes = "minutesOutOfRange";
        } else {
            parsedMinutes = parsed;
        }
    }

    if (utf8ByteLength(draft.text) > TRAINING_MAX_SESSION_TEXT_BYTES) {
        errors.text = "textTooLarge";
    } else if (draft.text.includes("\0")) {
        errors.text = "textInvalid";
    }

    const hasErrors = Boolean(errors.date || errors.minutes || errors.text);
    return { errors, hasErrors, parsedMinutes };
}
