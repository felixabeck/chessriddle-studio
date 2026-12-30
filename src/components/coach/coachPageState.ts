import type { TFunction } from "i18next";
import { atom, type createStore } from "jotai";
import type {
    CoachChangeKind,
    CoachChangeRecord,
    NotebookError,
    PersonalPlanProposal,
    PlayerProfile,
    ProfileField,
    TrainingMaterialStatus,
    TrainingPlan,
} from "@/bindings";
import type { CoachNotebookKind, CoachSection, CoachTrainingView } from "@/routes/coach";
import { coachRouteSearch, type CoachSearch, DEFAULT_COACH_TRAINING_VIEW } from "@/routes/coach";
import {
    type CoachInsightsResult,
    DEFAULT_INSIGHTS_FILTERS,
    type InsightsFilters,
} from "@/utils/coach/insights";
import { monthsBetween, weeksBetween } from "@/utils/coach/calendar";
import {
    type CalendarDate as IsoCalendarDate,
    monthOfDate,
    shiftMonth,
    shiftWeek,
    weekOfDate,
} from "@/utils/coach/week";
import { coachNotebookRevisionAtom } from "@/state/coachNotebookRevision";
import { formatMistakeKind, type MistakeKind } from "@/utils/gameReview";
import type { ReviewTimeClass } from "@/utils/timeControl";
import type { NotebookContextItem } from "./coachPageContext";
import { type UnsavedText, withUnsavedText } from "./unsavedText";

export { coachNotebookRevisionAtom };

export type NotebookStoreFatalState = "unavailable" | "damaged" | "tooNew";

export function isNotebookStoreFatalError(code: NotebookError): code is NotebookStoreFatalState {
    return code === "unavailable" || code === "damaged" || code === "tooNew";
}

/** A change in a game's own store or of a Library folder's name: its undo needs the Library's sources, and it has no page. */
export function isInGameStore(
    kind: CoachChangeKind,
): kind is Extract<CoachChangeKind, "gameComment" | "game" | "repertoire" | "folder"> {
    return kind === "gameComment" || kind === "game" || kind === "repertoire" || kind === "folder";
}

/**
 * Session-only active section on the Coach page (N3).
 * Survives navigation within the run and is deliberately not persisted.
 */
export const coachSectionAtom = atom<CoachSection>("games");

/** The tabs "My games" has while the page is too narrow for its two columns. */
export type CoachGamesView = "insights" | "games" | "setup";

/**
 * Session-only active tab in "My games". `null` until the page knows whether the player still has
 * to set up their games, which decides the first tab.
 */
export const coachGamesViewAtom = atom<CoachGamesView | null>(null);

/** The tabs of the Profile section, in the order they show. */
export const COACH_PROFILE_VIEWS = [
    "about",
    "notes",
    "procedures",
    "background",
    "changes",
] as const;
export type CoachProfileView = (typeof COACH_PROFILE_VIEWS)[number];

/**
 * Session-only active tab in the Coach Profile section.
 */
export const coachProfileViewAtom = atom<CoachProfileView>("about");

/** What the player typed into a Profile field and the store does not have yet. */
export type ProfileFieldEdit = UnsavedText & {
    /** The player left the section before the text was saved and is back. */
    restored: boolean;
};
export type ProfileFieldEdits = Partial<Record<ProfileField, ProfileFieldEdit>>;

/**
 * Session-only unsaved text of the Coach Profile section, by field: it survives leaving the section
 * (f-20261229-17) and is deliberately not persisted.
 */
export const coachProfileEditsAtom = atom<ProfileFieldEdits>({});

/** Session-only profile as last read or saved, which the edits above are compared with. */
export const coachStoredProfileAtom = atom<PlayerProfile | null>(null);

/** Whether `view` shows: what the Coach writes on its own has a tab only while the Coach is on. */
export function isCoachProfileViewShown(view: CoachProfileView, coachEnabled: boolean): boolean {
    return coachEnabled || view === "about" || view === "background";
}

/** The Profile tab that shows a Coach change of the profile, a Coach's note or a procedure. */
export function coachProfileViewOfChange(change: {
    entryKind: "profile" | "coachNote" | "procedure";
    entryId: string;
}): CoachProfileView {
    switch (change.entryKind) {
        case "profile":
            return change.entryId === "background" ? "background" : "about";
        case "coachNote":
            return "notes";
        case "procedure":
            return "procedures";
    }
}

/**
 * Session-only active kind tab in the Coach Notebook section.
 */
export const coachNotebookKindAtom = atom<CoachNotebookKind>("principle");

/**
 * Session-only "Show archived" switch in the Coach Notebook section.
 */
export const coachNotebookShowArchivedAtom = atom<boolean>(false);

/**
 * A game note to open in the Game notes tab (its analysis key), set by a change line's "Open"
 * (Coach write access, area 1); the Notebook section opens it and clears the request.
 */
export const coachGameNoteOpenRequestAtom = atom<string | null>(null);

/**
 * Session-only active view tab in the Coach Training section (T5).
 */
export const coachTrainingViewAtom = atom<CoachTrainingView>(DEFAULT_COACH_TRAINING_VIEW);

export type MaterialStatusFilter = "all" | TrainingMaterialStatus;

/**
 * Session-only status filter of the Coach Training Materials view; `null` until the player picks
 * one, while the view shows the active materials when there are any.
 */
export const coachMaterialFilterAtom = atom<MaterialStatusFilter | null>(null);

/**
 * Session-only: the material groups the player folded or unfolded, by `MaterialGroup.key`; a group
 * without an entry is open as `MaterialGroup.openByDefault` says. Deliberately not persisted.
 */
export const coachMaterialGroupsOpenAtom = atom<Readonly<Record<string, boolean>>>({});

/**
 * Session-only Insights filter state for the Coach page (O9).
 * Survives navigation within the run and is deliberately not persisted.
 */
export const coachInsightsFiltersAtom = atom<InsightsFilters>(DEFAULT_INSIGHTS_FILTERS);

type CoachInsightsSnapshot = {
    result: CoachInsightsResult | null;
    loading: boolean;
    error: string | null;
};

const DEFAULT_COACH_INSIGHTS_SNAPSHOT: CoachInsightsSnapshot = {
    result: null,
    loading: true,
    error: null,
};

/** Session-only Insights load state for the Coach page and its page-context provider (C3b). */
export const coachInsightsSnapshotAtom = atom<CoachInsightsSnapshot>(
    DEFAULT_COACH_INSIGHTS_SNAPSHOT,
);

type CoachNotebookSnapshot = {
    search: string;
    /** The kind of mistake Game notes are filtered by, as the player named it. */
    mistakeKind: string | null;
    items: NotebookContextItem[];
    total: number;
    loading: boolean;
    error: NotebookError | null;
    storeFatal: NotebookStoreFatalState | null;
};

const DEFAULT_COACH_NOTEBOOK_SNAPSHOT: CoachNotebookSnapshot = {
    search: "",
    mistakeKind: null,
    items: [],
    total: 0,
    loading: true,
    error: null,
    storeFatal: null,
};

/** Session-only snapshot of Notebook list state for the Coach page-context provider (C3b). */
export const coachNotebookSnapshotAtom = atom<CoachNotebookSnapshot>(
    DEFAULT_COACH_NOTEBOOK_SNAPSHOT,
);

/** Session-only week offset for the Coach Training "This week" view (C3b). */
export const coachTrainingWeekOffsetAtom = atom<number>(0);

/** Whether the Calendar view shows a week or a month below the day (step 20); session-only. */
export type CoachTrainingPeriodKind = "week" | "month";
export const coachTrainingPeriodKindAtom = atom<CoachTrainingPeriodKind>("week");

/** Session-only month offset of the Calendar view's month (step 20). */
export const coachTrainingMonthOffsetAtom = atom<number>(0);

/** The day the Calendar view shows on top; `null` is today (step 20). Session-only. */
export const coachTrainingSelectedDayAtom = atom<string | null>(null);

/**
 * The `today` the week and month offsets above count from; `null` until the Training section
 * first shows. Session-only.
 */
export const coachTrainingOffsetsTodayAtom = atom<string | null>(null);

/**
 * A day the Training calendar shows once it is open and knows the plan's first weekday (step 20,
 * "Show in calendar" on a tasks proposal). The calendar takes it once; a newer request replaces it.
 */
export const coachTrainingCalendarDayRequestAtom = atom<string | null>(null);

type CoachTrainingSnapshot = {
    period: { startDate: string; endDate: string } | null;
    /** The Calendar view's period kind; absent outside it (a week). */
    periodKind?: CoachTrainingPeriodKind;
    /** The day the Calendar view shows on top; absent outside it. */
    day?: string | null;
    loading: boolean;
    error: NotebookError | null;
    storeFatal: NotebookStoreFatalState | null;
};

const DEFAULT_COACH_TRAINING_SNAPSHOT: CoachTrainingSnapshot = {
    period: null,
    loading: true,
    error: null,
    storeFatal: null,
};

/** An open comment field of a training task. */
export type TaskCommentEdit = UnsavedText & {
    /** The stored comment the field opened with. */
    openedText: string;
};
export type TaskCommentEdits = Readonly<Partial<Record<string, TaskCommentEdit>>>;

/**
 * Most unsaved comments the window keeps. Only tasks deleted elsewhere (by the Coach, or as later
 * repeats) leave an edit no row shows again, so the oldest ones give way.
 */
export const MAX_TASK_COMMENT_EDITS = 100;

/**
 * Session-only open comment fields of the Training calendar, by task id, last changed last: unsaved text
 * survives leaving the day or the section (f-20261229-54) and is deliberately not persisted.
 */
export const coachTaskCommentEditsAtom = atom<TaskCommentEdits>({});

/** `edits` with the edit of `taskId` as `edit`, or without it for `null`. */
export function withTaskCommentEdit(
    edits: TaskCommentEdits,
    taskId: string,
    edit: TaskCommentEdit | null,
): TaskCommentEdits {
    const entries = Object.entries(withUnsavedText(edits, taskId, edit));
    return Object.fromEntries(entries.slice(-MAX_TASK_COMMENT_EDITS));
}

/** Session-only snapshot of Training view state for the Coach page-context provider (C3b). */
export const coachTrainingSnapshotAtom = atom<CoachTrainingSnapshot>(
    DEFAULT_COACH_TRAINING_SNAPSHOT,
);

/** Maximum lifetime of a plan proposal review request before it is dropped (C6). */
export const PLAN_PROPOSAL_REQUEST_MAX_AGE_MS = 30_000;

/**
 * Transient window-level request from the personal Coach's proposal card to the Training section
 * (C6). Never persisted; at most one request exists at a time.
 */
export type PlanProposalReviewRequest = {
    id: string;
    proposal: PersonalPlanProposal;
    loadedPlan: TrainingPlan | null;
    createdAt: number;
};

export const planProposalReviewRequestAtom = atom<PlanProposalReviewRequest | null>(null);

let activePlanProposalDropTimer: ReturnType<typeof setTimeout> | null = null;

function clearPlanProposalDropTimer(): void {
    if (activePlanProposalDropTimer !== null) {
        clearTimeout(activePlanProposalDropTimer);
        activePlanProposalDropTimer = null;
    }
}

type AtomsStore = Pick<ReturnType<typeof createStore>, "get" | "set">;

/**
 * Moves the Training calendar's offsets to a new `today` (f-20261215-01): a week or month the
 * player was looking at, or the period of a selected day, stays on screen when the date changes
 * under an open page. Offsets of 0 with no selected day follow today, as they do on a fresh page.
 */
export function reanchorTrainingCalendar(
    atoms: AtomsStore,
    today: IsoCalendarDate,
    firstWeekday: number,
): void {
    const anchor = atoms.get(coachTrainingOffsetsTodayAtom);
    if (anchor === today) return;
    atoms.set(coachTrainingOffsetsTodayAtom, today);
    if (anchor === null) return;

    const selected = atoms.get(coachTrainingSelectedDayAtom);
    const weekOffset = atoms.get(coachTrainingWeekOffsetAtom);
    const monthOffset = atoms.get(coachTrainingMonthOffsetAtom);
    if (selected !== null || weekOffset !== 0) {
        const shownWeekStart = shiftWeek(weekOfDate(anchor, firstWeekday), weekOffset).startDate;
        atoms.set(
            coachTrainingWeekOffsetAtom,
            weeksBetween(weekOfDate(today, firstWeekday).startDate, shownWeekStart),
        );
    }
    if (selected !== null || monthOffset !== 0) {
        const shownMonthStart = shiftMonth(monthOfDate(anchor), monthOffset).startDate;
        atoms.set(coachTrainingMonthOffsetAtom, monthsBetween(today, shownMonthStart));
    }
    // `null` is how the calendar names today.
    if (selected === today) atoms.set(coachTrainingSelectedDayAtom, null);
}

/**
 * "Review this plan" for a proposed plan, wherever it was proposed (the personal Coach's answer, a
 * notes import): places the request over the loaded plan, switches the Coach page to Training →
 * Plan and navigates there, where the plan editor opens with the proposal.
 */
export function openPlanProposalReview(
    atoms: AtomsStore,
    navigate: (options: { to: "/coach"; search: CoachSearch }) => unknown,
    proposal: PersonalPlanProposal,
    loadedPlan: TrainingPlan | null,
): void {
    placePlanProposalReviewRequest(atoms, proposal, loadedPlan);
    atoms.set(coachSectionAtom, "training");
    atoms.set(coachTrainingViewAtom, "plan");
    void navigate({ to: "/coach", search: coachRouteSearch("training", undefined, "plan") });
}

/**
 * Opens a tab of the Training section (area 3: where a Coach change of the plan, a material or a
 * review is seen) and reloads its lists.
 */
export function openTrainingView(
    atoms: AtomsStore,
    navigate: (options: { to: "/coach"; search: CoachSearch }) => unknown,
    view: CoachTrainingView,
): void {
    atoms.set(coachSectionAtom, "training");
    atoms.set(coachTrainingViewAtom, view);
    atoms.set(coachNotebookRevisionAtom, (n) => n + 1);
    void navigate({ to: "/coach", search: coachRouteSearch("training", undefined, view) });
}

/**
 * "Show in calendar" for tasks added from a proposal, and Open on a Coach change of a task, a date
 * or a session (area 3): switches the Coach page to Training → Calendar and asks the calendar to
 * show `day`.
 */
export function openTrainingCalendarDay(
    atoms: AtomsStore,
    navigate: (options: { to: "/coach"; search: CoachSearch }) => unknown,
    day: string,
): void {
    atoms.set(coachTrainingCalendarDayRequestAtom, day);
    openTrainingView(atoms, navigate, "week");
}

/**
 * Open on a Coach change of the training side (area 3): the plan, materials and reviews open
 * their tab; a task, a date or a logged session opens the Calendar on its day (the Calendar tab
 * when the change names no day). `false` for a change of another kind.
 */
export function openTrainingChange(
    atoms: AtomsStore,
    navigate: (options: { to: "/coach"; search: CoachSearch }) => unknown,
    change: Pick<CoachChangeRecord, "entryKind" | "entryDate">,
): boolean {
    switch (change.entryKind) {
        case "material":
            openTrainingView(atoms, navigate, "materials");
            return true;
        case "plan":
            openTrainingView(atoms, navigate, "plan");
            return true;
        case "review":
            openTrainingView(atoms, navigate, "reviews");
            return true;
        case "task":
        case "event":
        case "sessionNote":
            if (change.entryDate) {
                openTrainingCalendarDay(atoms, navigate, change.entryDate);
            } else {
                openTrainingView(atoms, navigate, "week");
            }
            return true;
        default:
            return false;
    }
}

/**
 * Places a transient window-level request for the Training section to open `proposal` against
 * `loadedPlan` (C6). Replaces any earlier pending request and drops itself automatically if not
 * consumed within `PLAN_PROPOSAL_REQUEST_MAX_AGE_MS` (30 s).
 */
export function placePlanProposalReviewRequest(
    atoms: AtomsStore,
    proposal: PersonalPlanProposal,
    loadedPlan: TrainingPlan | null,
): PlanProposalReviewRequest {
    clearPlanProposalDropTimer();
    const request: PlanProposalReviewRequest = {
        id: crypto.randomUUID(),
        proposal,
        loadedPlan,
        createdAt: Date.now(),
    };
    atoms.set(planProposalReviewRequestAtom, request);
    activePlanProposalDropTimer = setTimeout(() => {
        activePlanProposalDropTimer = null;
        const current = atoms.get(planProposalReviewRequestAtom);
        if (current?.id === request.id) {
            atoms.set(planProposalReviewRequestAtom, null);
        }
    }, PLAN_PROPOSAL_REQUEST_MAX_AGE_MS);
    return request;
}

/**
 * Consumes the pending plan proposal review request at most once (C6).
 * Returns `null` if no request is pending or if its 30-second lifetime has elapsed.
 */
export function consumePlanProposalReviewRequest(
    atoms: AtomsStore,
): PlanProposalReviewRequest | null {
    const current = atoms.get(planProposalReviewRequestAtom);
    if (!current) return null;
    clearPlanProposalDropTimer();
    atoms.set(planProposalReviewRequestAtom, null);
    if (Date.now() - current.createdAt >= PLAN_PROPOSAL_REQUEST_MAX_AGE_MS) {
        return null;
    }
    return current;
}

/** Test seam: clears any scheduled plan proposal expiry timer between unit tests. */
export function resetPlanProposalRequestTimerForTests(): void {
    clearPlanProposalDropTimer();
}

/**
 * Readable translated name for a mistake kind, delegating the six `MISTAKE_KINDS`
 * to the shared Game Review helper and handling `"other"` for Insights.
 */
export function formatCoachMistakeKind(t: TFunction, kind: MistakeKind | "other"): string {
    if (kind === "other") {
        return t("Coach.Insights.MistakeKind.Other");
    }
    return formatMistakeKind(t, kind);
}

interface CalendarDate {
    date: Date;
    /** How much of the date is known: a review date key marks an unknown month or day as `00`. */
    known: "year" | "month" | "day";
}

function parseCalendarDate(value: string): CalendarDate | null {
    const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(value);
    if (!match) return null;
    const month = Number(match[2]);
    const day = Number(match[3]);
    return {
        date: new Date(Date.UTC(Number(match[1]), Math.max(month, 1) - 1, Math.max(day, 1))),
        known: month === 0 ? "year" : day === 0 ? "month" : "day",
    };
}

const PRECISION = ["year", "month", "day"] as const;

/** Read and printed in UTC, so no time zone can move a date by a day. */
function calendarFormat(known: CalendarDate["known"], locale: string | undefined) {
    const options: Intl.DateTimeFormatOptions =
        known === "year"
            ? { year: "numeric" }
            : known === "month"
              ? { year: "numeric", month: "short" }
              : { dateStyle: "medium" };
    return new Intl.DateTimeFormat(locale || undefined, { ...options, timeZone: "UTC" });
}

/**
 * A calendar date given as `YYYY-MM-DD` or `YYYYMMDD`, formatted in the interface language as a
 * medium date. A review date key marks an unknown month or day as `00` (`computeReviewDateKey`):
 * an unknown day prints the month and year, an unknown month the year alone. Anything else, or a
 * language `Intl` rejects, comes back unchanged.
 */
export function formatCalendarDate(date: string, locale: string | undefined): string {
    const parsed = parseCalendarDate(date);
    if (!parsed) return date;
    try {
        return calendarFormat(parsed.known, locale).format(parsed.date);
    } catch {
        return date;
    }
}

/**
 * Two calendar dates as one range in the interface language ("Nov 16 – 18, 2026"), or one date
 * when both print the same. Both ends are printed to the precision the less precise one has.
 */
export function formatCalendarDateRange(
    start: string,
    end: string,
    locale: string | undefined,
): string {
    const from = parseCalendarDate(start);
    const to = parseCalendarDate(end);
    if (!from || !to)
        return `${formatCalendarDate(start, locale)} – ${formatCalendarDate(end, locale)}`;
    const known = PRECISION[Math.min(PRECISION.indexOf(from.known), PRECISION.indexOf(to.known))];
    try {
        return calendarFormat(known, locale).formatRange(from.date, to.date);
    } catch {
        return `${formatCalendarDate(start, locale)} – ${formatCalendarDate(end, locale)}`;
    }
}

/** Readable translated name for a review time class. */
export function formatReviewTimeClass(t: TFunction, timeClass: ReviewTimeClass): string {
    switch (timeClass) {
        case "bullet":
            return t("Coach.Filters.TimeClass.Bullet");
        case "blitz":
            return t("Coach.Filters.TimeClass.Blitz");
        case "rapid":
            return t("Coach.Filters.TimeClass.Rapid");
        case "classical":
            return t("Coach.Filters.TimeClass.Classical");
    }
}
