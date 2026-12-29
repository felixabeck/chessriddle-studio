import type { NotebookError } from "@/bindings";
import type { CoachNotebookKind, CoachSection, CoachTrainingView } from "@/routes/coach";
import { defusedPageContextByteLength, MAX_PAGE_CONTEXT_BYTES } from "@/state/pageContext";
import {
    formatDigestWindow,
    formatInsightsFiltersLine,
    insightsWindowLabel,
} from "@/utils/coach/gamesDigest";
import type { CoachInsightsResult, InsightsFilters } from "@/utils/coach/insights";
import type { CoachGamesView, CoachProfileView, NotebookStoreFatalState } from "./coachPageState";

/** Maximum number of visible notebook entries or game notes included in page context (C3b). */
export const MAX_NOTEBOOK_CONTEXT_ITEMS = 20;

const MORE_ENTRIES_LINE = "More entries are listed.";

export type NotebookContextItem = {
    id: string;
    kind: CoachNotebookKind;
    title: string;
};

export type MyGamesPageContextInput = {
    /** The open tab; `null` on a wide page, which shows every card without a tab bar. */
    view: CoachGamesView | null;
    filters: InsightsFilters;
    result: CoachInsightsResult | null;
    loading: boolean;
    error: string | null;
};

export type NotebookPageContextInput = {
    kind: CoachNotebookKind;
    showArchived: boolean;
    search: string;
    /** The kind of mistake Game notes are filtered by; `null` without that filter. */
    mistakeKind: string | null;
    items: readonly NotebookContextItem[];
    total?: number;
    loading: boolean;
    error: NotebookError | null;
    storeFatal: NotebookStoreFatalState | null;
};

export type TrainingPageContextInput = {
    view: CoachTrainingView;
    weekOffset: number;
    period: { startDate: string; endDate: string } | null;
    /** The Calendar view's period below the day: a week (default) or a month. */
    periodKind?: "week" | "month";
    /** The day the Calendar view shows on top. */
    day?: string | null;
    loading: boolean;
    error: NotebookError | null;
    storeFatal: NotebookStoreFatalState | null;
};

export type CoachPageContextInput = {
    section: CoachSection;
    games: MyGamesPageContextInput;
    profile: { view: CoachProfileView };
    notebook: NotebookPageContextInput;
    training: TrainingPageContextInput;
};

/** The open tab when it is not Insights, which the rest of the text describes. */
const GAMES_TAB_LINES: Record<Exclude<CoachGamesView, "insights">, string> = {
    games: "Tab: Reviewed games (the newest reviewed games). The Insights tab, not shown now, has:",
    setup: "Tab: Setup (the player's names and game sources, the databases the Coach looks games up in, the Coach's write access, the background review). The Insights tab, not shown now, has:",
};

const PROFILE_TAB_LABELS: Record<CoachProfileView, string> = {
    about: "About you (the six short profile fields)",
    notes: "Coach's notes",
    procedures: "Procedures",
    background: "Your chess background",
    changes: "Recent changes (the Coach's newest changes, each with Undo)",
};

function formatNotebookTabLabel(kind: CoachNotebookKind): string {
    switch (kind) {
        case "principle":
            return "Principles";
        case "lesson":
            return "Lessons";
        case "note":
            return "Notes";
        case "coachNote":
            return "Coach's notes";
        case "gameNote":
            return "Game notes";
    }
}

function formatTrainingViewLabel(view: CoachTrainingView): string {
    switch (view) {
        case "week":
            return "Calendar";
        case "plan":
            return "Plan";
        case "materials":
            return "Materials";
        case "reviews":
            return "Reviews";
    }
}

function formatStoreFatalLine(
    area: "Notebook" | "Training",
    fatal: NotebookStoreFatalState,
): string {
    switch (fatal) {
        case "damaged":
            return `${area} store is damaged and could not be read.`;
        case "tooNew":
            return `${area} store was created by a newer version and could not be read.`;
        case "unavailable":
            return `${area} store is unavailable and could not be read.`;
    }
}

function formatWeekOffsetNote(weekOffset: number): string {
    if (weekOffset === 0) return "current week";
    if (weekOffset === -1) return "1 week ago";
    if (weekOffset < -1) return `${Math.abs(weekOffset)} weeks ago`;
    if (weekOffset === 1) return "1 week ahead";
    return `${weekOffset} weeks ahead`;
}

/**
 * Pure page-context formatter for the Coach page's "My games" section (C3b).
 * Delegates the window metrics text to `formatDigestWindow` so there is one formatter.
 */
export function formatMyGamesPageContext(input: MyGamesPageContextInput): string {
    const windowLabel = insightsWindowLabel(input.filters.window);

    const lines = ["Section: My games"];
    if (input.view !== null && input.view !== "insights") lines.push(GAMES_TAB_LINES[input.view]);
    lines.push(`Filters: ${formatInsightsFiltersLine(input.filters)}`);

    if (input.error !== null) {
        lines.push("Insights: could not be loaded.");
    } else if (input.loading || input.result === null) {
        lines.push("Insights: loading.");
    } else {
        lines.push(formatDigestWindow(windowLabel, input.result));
    }

    return lines.join("\n");
}

/**
 * Pure page-context formatter for the Coach page's "Notebook" section (C3b).
 */
export function formatNotebookPageContext(input: NotebookPageContextInput): string {
    const tabLabel = formatNotebookTabLabel(input.kind);
    const trimmedSearch = input.search.trim();
    const searchLabel = trimmedSearch === "" ? "(none)" : trimmedSearch;

    const filterLabel =
        input.mistakeKind === null ? "" : ` | Only notes with the mistake: ${input.mistakeKind}`;

    const lines = [
        "Section: Notebook",
        `Tab: ${tabLabel} | Show archived: ${input.showArchived ? "yes" : "no"} | Search: ${searchLabel}${filterLabel}`,
    ];

    if (input.storeFatal !== null) {
        lines.push(formatStoreFatalLine("Notebook", input.storeFatal));
    } else if (input.error !== null) {
        lines.push("Notebook list could not be loaded.");
    } else if (input.loading) {
        lines.push("Notebook list is loading.");
    } else if (input.items.length === 0) {
        lines.push("Entries shown: none.");
    } else {
        const limit = Math.min(input.items.length, MAX_NOTEBOOK_CONTEXT_ITEMS);
        const total = Math.max(input.total ?? input.items.length, input.items.length);
        const kept: string[] = [];

        for (let i = 0; i < limit; i++) {
            const item = input.items[i];
            const entryLine = `- [${item.id}] (${item.kind}) ${item.title}`;
            const nextCount = kept.length + 1;
            const hasMoreAfter = total > nextCount;
            const header = hasMoreAfter
                ? `Entries shown (first ${nextCount}):`
                : `Entries shown (${nextCount}):`;
            const candidate = hasMoreAfter
                ? [...lines, header, ...kept, entryLine, MORE_ENTRIES_LINE].join("\n")
                : [...lines, header, ...kept, entryLine].join("\n");
            if (defusedPageContextByteLength(candidate) > MAX_PAGE_CONTEXT_BYTES) {
                break;
            }
            kept.push(entryLine);
        }

        const hasMore = total > kept.length;
        if (kept.length > 0) {
            lines.push(
                hasMore
                    ? `Entries shown (first ${kept.length}):`
                    : `Entries shown (${kept.length}):`,
            );
            lines.push(...kept);
        }
        if (hasMore) {
            lines.push(MORE_ENTRIES_LINE);
        }
    }

    return lines.join("\n");
}

/**
 * Pure page-context formatter for the Coach page's "Training" section (C3b).
 */
export function formatTrainingPageContext(input: TrainingPageContextInput): string {
    const lines = ["Section: Training", `View: ${formatTrainingViewLabel(input.view)}`];

    if (input.view === "week" && input.day) {
        lines.push(`Day shown: ${input.day}`);
    }
    if (input.period !== null) {
        lines.push(
            input.periodKind === "month"
                ? `Month shown: ${input.period.startDate} to ${input.period.endDate}`
                : `Week shown: ${input.period.startDate} to ${input.period.endDate} (${formatWeekOffsetNote(input.weekOffset)})`,
        );
    }

    if (input.storeFatal !== null) {
        lines.push(formatStoreFatalLine("Training", input.storeFatal));
    } else if (input.error !== null) {
        lines.push("Training data could not be loaded.");
    } else if (input.loading) {
        lines.push("Training data is loading.");
    } else {
        lines.push("Status: ready.");
    }

    return lines.join("\n");
}

/**
 * Formats the active section of the Coach page into page-context text (C3b).
 */
export function formatCoachPageContext(input: CoachPageContextInput): string {
    switch (input.section) {
        case "games":
            return formatMyGamesPageContext(input.games);
        case "profile":
            // The profile and the Coach's notes are in the briefing; the background is read with
            // read_background (step 21).
            return `Coach page, section Profile (what the Coach knows about the player): the player's profile in their own words and the Coach's notes about the player, as in the briefing, and the player's chess background, which read_background reads.\nTab: ${PROFILE_TAB_LABELS[input.profile.view]}`;
        case "notebook":
            return formatNotebookPageContext(input.notebook);
        case "training":
            return formatTrainingPageContext(input.training);
    }
}
