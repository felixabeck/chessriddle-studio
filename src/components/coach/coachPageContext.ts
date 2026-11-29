import type { NotebookError } from "@/bindings";
import type { CoachNotebookKind, CoachSection, CoachTrainingView } from "@/routes/coach";
import { defusedPageContextByteLength, MAX_PAGE_CONTEXT_BYTES } from "@/state/pageContext";
import { formatDigestWindow, insightsWindowLabel } from "@/utils/coach/gamesDigest";
import type {
    CoachInsightsResult,
    InsightsFilters,
    InsightsSideFilter,
} from "@/utils/coach/insights";
import type { ReviewTimeClass } from "@/utils/timeControl";
import type { NotebookStoreFatalState } from "./coachPageState";

/** Maximum number of visible notebook entries or game notes included in page context (C3b). */
export const MAX_NOTEBOOK_CONTEXT_ITEMS = 20;

const MORE_ENTRIES_LINE = "More entries are listed.";

export type NotebookContextItem = {
    id: string;
    kind: CoachNotebookKind;
    title: string;
};

export type MyGamesPageContextInput = {
    filters: InsightsFilters;
    result: CoachInsightsResult | null;
    loading: boolean;
    error: string | null;
};

export type NotebookPageContextInput = {
    kind: CoachNotebookKind;
    showArchived: boolean;
    search: string;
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
    loading: boolean;
    error: NotebookError | null;
    storeFatal: NotebookStoreFatalState | null;
};

export type CoachPageContextInput = {
    section: CoachSection;
    games: MyGamesPageContextInput;
    notebook: NotebookPageContextInput;
    training: TrainingPageContextInput;
};

const TIME_CLASS_DISPLAY_ORDER: readonly { value: ReviewTimeClass; label: string }[] = [
    { value: "classical", label: "Classical" },
    { value: "rapid", label: "Rapid" },
    { value: "blitz", label: "Blitz" },
    { value: "bullet", label: "Bullet" },
];

function formatTimeClassesLabel(timeClasses: readonly ReviewTimeClass[]): string {
    if (timeClasses.length === 0) return "All";
    const labels = TIME_CLASS_DISPLAY_ORDER.filter((entry) =>
        timeClasses.includes(entry.value),
    ).map((entry) => entry.label);
    return labels.length > 0 ? labels.join(", ") : "All";
}

function formatSideLabel(side: InsightsSideFilter): string {
    switch (side) {
        case "all":
            return "All";
        case "white":
            return "White";
        case "black":
            return "Black";
    }
}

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
            return "This week";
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
    const timeClassesLabel = formatTimeClassesLabel(input.filters.timeClasses);
    const sideLabel = formatSideLabel(input.filters.side);

    const lines = [
        "Section: My games",
        `Filters: Window: ${windowLabel} | Time control: ${timeClassesLabel} | Color: ${sideLabel}`,
    ];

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

    const lines = [
        "Section: Notebook",
        `Tab: ${tabLabel} | Show archived: ${input.showArchived ? "yes" : "no"} | Search: ${searchLabel}`,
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

    if (input.period !== null) {
        lines.push(
            `Period: ${input.period.startDate} to ${input.period.endDate} (${formatWeekOffsetNote(input.weekOffset)})`,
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
        case "notebook":
            return formatNotebookPageContext(input.notebook);
        case "training":
            return formatTrainingPageContext(input.training);
    }
}
