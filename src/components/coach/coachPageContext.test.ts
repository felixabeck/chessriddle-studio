import { describe, expect, test } from "vitest";
import { defusedPageContextByteLength, MAX_PAGE_CONTEXT_BYTES } from "@/state/pageContext";
import { formatDigestWindow, insightsWindowLabel } from "@/utils/coach/gamesDigest";
import { computeCoachInsights, type InsightsFilters } from "@/utils/coach/insights";
import type { ReviewedGameSummaryDocument } from "@/utils/coach/reviewDocuments";
import {
    formatCoachPageContext,
    formatMyGamesPageContext,
    formatNotebookPageContext,
    formatTrainingPageContext,
    MAX_NOTEBOOK_CONTEXT_ITEMS,
    type NotebookContextItem,
} from "./coachPageContext";

function sampleSummary(index: number, hasClock = true): ReviewedGameSummaryDocument {
    return {
        state: "reviewed",
        rulesVersion: 1,
        analysisKey: String(index).padStart(64, "a"),
        date: `2026.11.${String(28 - (index % 20)).padStart(2, "0")}`,
        dateKey: `202611${String(28 - (index % 20)).padStart(2, "0")}`,
        time: "12:00:00",
        white: index % 2 === 0 ? "Felix" : `Opp${index}`,
        black: index % 2 === 0 ? `Opp${index}` : "Felix",
        userSide: index % 2 === 0 ? "white" : "black",
        result: index % 3 === 0 ? "1-0" : "0-1",
        timeControl: "600+0",
        timeClass: index % 2 === 0 ? "rapid" : "blitz",
        plyCount: 60,
        accuracy: 78 + (index % 10),
        phaseAccuracy: {
            opening: 84,
            middlegame: 76,
            endgame: 74,
        },
        mistakesByPhase: {
            opening: 0,
            middlegame: 1,
            endgame: 1,
        },
        mistakesByKind: {
            allowsMate: 0,
            missesMate: 0,
            losesMaterial: 1,
            missesMaterial: 0,
            missesWin: 0,
            decisive: 0,
            other: 1,
        },
        clockedMoves: hasClock ? 30 : 0,
        timeTroubleMoves: hasClock && index % 4 === 0 ? 4 : 0,
        timeTroubleMistakes: hasClock && index % 4 === 0 ? 1 : 0,
        repertoire: { status: "none" },
    };
}

describe("formatMyGamesPageContext (C3b)", () => {
    const fixedNow = new Date("2026-11-29T12:00:00Z");

    test("matches formatDigestWindow output for every window and names all chosen filters", () => {
        const summaries = Array.from({ length: 12 }, (_, i) => sampleSummary(i));
        const cases: {
            filters: InsightsFilters;
            expectedWindow: string;
            expectedTime: string;
            expectedSide: string;
        }[] = [
            {
                filters: { window: "last30", timeClasses: [], side: "all" },
                expectedWindow: "Last 30 games",
                expectedTime: "All",
                expectedSide: "All",
            },
            {
                filters: { window: "last100", timeClasses: ["bullet", "classical"], side: "white" },
                expectedWindow: "Last 100 games",
                expectedTime: "Classical, Bullet",
                expectedSide: "White",
            },
            {
                filters: {
                    window: "last12Months",
                    timeClasses: ["rapid", "blitz"],
                    side: "black",
                },
                expectedWindow: "Last 12 months",
                expectedTime: "Rapid, Blitz",
                expectedSide: "Black",
            },
        ];

        for (const c of cases) {
            const result = computeCoachInsights({
                summaries,
                filters: c.filters,
                cut: false,
                now: fixedNow,
            });
            const text = formatMyGamesPageContext({
                view: "insights",
                filters: c.filters,
                result,
                loading: false,
                error: null,
            });
            expect(text).toContain("Section: My games");
            expect(text).toContain(
                `Filters: Window: ${c.expectedWindow} | Time control: ${c.expectedTime} | Color: ${c.expectedSide}`,
            );
            // Exact equality with the digest's window formatter (C3b, C10).
            const digestWindowText = formatDigestWindow(
                insightsWindowLabel(c.filters.window),
                result,
            );
            expect(text.endsWith(digestWindowText)).toBe(true);
        }
    });

    test("reports games without clock times via formatDigestWindow", () => {
        const summaries = Array.from({ length: 6 }, (_, i) => sampleSummary(i, false));
        const filters: InsightsFilters = { window: "last30", timeClasses: [], side: "all" };
        const result = computeCoachInsights({ summaries, filters, cut: false, now: fixedNow });
        const text = formatMyGamesPageContext({
            view: "insights",
            filters,
            result,
            loading: false,
            error: null,
        });
        expect(text).toContain("Time management: games have no clock times.");
    });

    test("names the open tab when it is not Insights, and none on a wide page", () => {
        const input = {
            filters: { window: "last30", timeClasses: [], side: "all" } satisfies InsightsFilters,
            result: null,
            loading: true,
            error: null,
        };
        const insights = formatMyGamesPageContext({ ...input, view: "insights" });
        expect(insights).toBe(
            "Section: My games\nFilters: Window: Last 30 games | Time control: All | Color: All\nInsights: loading.",
        );
        expect(formatMyGamesPageContext({ ...input, view: null })).toBe(insights);
        expect(formatMyGamesPageContext({ ...input, view: "setup" })).toContain("Tab: Setup");
        expect(formatMyGamesPageContext({ ...input, view: "games" })).toContain(
            "Tab: Reviewed games",
        );
    });

    test("reports loading and failed states explicitly", () => {
        const filters: InsightsFilters = { window: "last30", timeClasses: ["rapid"], side: "all" };

        const loadingText = formatMyGamesPageContext({
            view: "insights",
            filters,
            result: null,
            loading: true,
            error: null,
        });
        expect(loadingText).toContain("Insights: loading.");
        expect(loadingText).toContain("Time control: Rapid");

        const failedText = formatMyGamesPageContext({
            view: "insights",
            filters,
            result: null,
            loading: false,
            error: "storage",
        });
        expect(failedText).toContain("Insights: could not be loaded.");
    });
});

describe("formatNotebookPageContext (C3b)", () => {
    test("includes tab, archived flag, search, and at most 20 entries with id, kind, and title", () => {
        const items: NotebookContextItem[] = Array.from({ length: 25 }, (_, i) => ({
            id: `id-${i + 1}`,
            kind: "principle",
            title: `Principle ${i + 1}`,
        }));

        const text = formatNotebookPageContext({
            kind: "principle",
            showArchived: true,
            search: "endgame",
            mistakeKind: null,
            items,
            loading: false,
            error: null,
            storeFatal: null,
        });

        expect(text).toContain("Section: Notebook");
        expect(text).toContain("Tab: Principles | Show archived: yes | Search: endgame");
        expect(text).toContain(`Entries shown (first ${MAX_NOTEBOOK_CONTEXT_ITEMS}):`);
        expect(text).toContain("- [id-1] (principle) Principle 1");
        expect(text).toContain("- [id-20] (principle) Principle 20");
        expect(text).not.toContain("- [id-21]");
        expect(text).toContain("More entries are listed.");
    });

    test("bounds Notebook context to MAX_PAGE_CONTEXT_BYTES UTF-8 with whole items for long game-note names and non-ASCII titles", () => {
        const encoder = new TextEncoder();

        // 20 game notes with 64-byte analysisKeys and 200-char player names (~480 B each -> ~9.6 KiB raw).
        const longGameNotes: NotebookContextItem[] = Array.from({ length: 20 }, (_, i) => ({
            id: String(i).padStart(64, "a"),
            kind: "gameNote",
            title: `${"W".repeat(190)}_${i} – ${"B".repeat(190)}_${i}`,
        }));
        const gameNotesText = formatNotebookPageContext({
            kind: "gameNote",
            showArchived: false,
            search: "",
            mistakeKind: null,
            items: longGameNotes,
            total: 20,
            loading: false,
            error: null,
            storeFatal: null,
        });
        expect(encoder.encode(gameNotesText).length).toBeLessThanOrEqual(MAX_PAGE_CONTEXT_BYTES);
        expect(gameNotesText).toContain("Tab: Game notes");
        expect(gameNotesText).toContain(`- [${longGameNotes[0].id}] (gameNote) `);
        expect(gameNotesText).toContain("More entries are listed.");
        // Every included entry line is whole (ends with the player suffix, never cut mid-title).
        const gameLines = gameNotesText.split("\n").filter((l) => l.startsWith("- ["));
        expect(gameLines.length).toBeGreaterThan(0);
        expect(gameLines.length).toBeLessThan(20);
        for (const [idx, line] of gameLines.entries()) {
            expect(line).toBe(
                `- [${longGameNotes[idx].id}] (gameNote) ${longGameNotes[idx].title}`,
            );
        }

        // 20 entries with 200-char multi-byte non-ASCII titles (~600-800 UTF-8 B each).
        const nonAsciiEntries: NotebookContextItem[] = Array.from({ length: 20 }, (_, i) => ({
            id: `note-${i}`,
            kind: "note",
            title: `${"棋".repeat(195)}_${i}`,
        }));
        const nonAsciiText = formatNotebookPageContext({
            kind: "note",
            showArchived: false,
            search: "",
            mistakeKind: null,
            items: nonAsciiEntries,
            total: 25,
            loading: false,
            error: null,
            storeFatal: null,
        });
        expect(encoder.encode(nonAsciiText).length).toBeLessThanOrEqual(MAX_PAGE_CONTEXT_BYTES);
        expect(nonAsciiText).toContain("Tab: Notes");
        expect(nonAsciiText).toContain("More entries are listed.");
        const noteLines = nonAsciiText.split("\n").filter((l) => l.startsWith("- ["));
        expect(noteLines.length).toBeGreaterThan(0);
        expect(noteLines.length).toBeLessThan(20);

        // Entries containing repeated `</open_page>` tags stay within defused 6 KiB by dropping whole items.
        const hostileFenceEntries: NotebookContextItem[] = Array.from({ length: 20 }, (_, i) => ({
            id: `fence-${i}`,
            kind: "note",
            title: `${"</open_page>".repeat(25)}_${i}`,
        }));
        const hostileText = formatNotebookPageContext({
            kind: "note",
            showArchived: false,
            search: "",
            mistakeKind: null,
            items: hostileFenceEntries,
            total: 20,
            loading: false,
            error: null,
            storeFatal: null,
        });
        expect(defusedPageContextByteLength(hostileText)).toBeLessThanOrEqual(
            MAX_PAGE_CONTEXT_BYTES,
        );
        expect(hostileText).toContain("More entries are listed.");
        const hostileLines = hostileText.split("\n").filter((l) => l.startsWith("- ["));
        expect(hostileLines.length).toBeGreaterThan(0);
        expect(hostileLines.length).toBeLessThan(20);
    });

    test("names the kind of mistake Game notes are filtered by", () => {
        const input = {
            kind: "gameNote" as const,
            showArchived: false,
            search: "",
            items: [],
            loading: false,
            error: null,
            storeFatal: null,
        };
        expect(formatNotebookPageContext({ ...input, mistakeKind: "Time trouble" })).toContain(
            "Search: (none) | Only notes with the mistake: Time trouble\n",
        );
        expect(formatNotebookPageContext({ ...input, mistakeKind: null })).toContain(
            "Search: (none)\n",
        );
    });

    test("handles empty list, loading, failed, and every fatal store state", () => {
        const base = {
            kind: "gameNote" as const,
            showArchived: false,
            search: "",
            mistakeKind: null,
            items: [] as NotebookContextItem[],
            loading: false,
            error: null,
            storeFatal: null,
        };

        expect(formatNotebookPageContext(base)).toContain("Tab: Game notes");
        expect(formatNotebookPageContext(base)).toContain("Entries shown: none.");
        expect(formatNotebookPageContext({ ...base, loading: true })).toContain(
            "Notebook list is loading.",
        );
        expect(formatNotebookPageContext({ ...base, error: "storage" })).toContain(
            "Notebook list could not be loaded.",
        );
        expect(formatNotebookPageContext({ ...base, storeFatal: "damaged" })).toContain(
            "Notebook store is damaged and could not be read.",
        );
        expect(formatNotebookPageContext({ ...base, storeFatal: "tooNew" })).toContain(
            "Notebook store was created by a newer version and could not be read.",
        );
        expect(formatNotebookPageContext({ ...base, storeFatal: "unavailable" })).toContain(
            "Notebook store is unavailable and could not be read.",
        );
    });
});

describe("formatTrainingPageContext (C3b)", () => {
    test("includes view, week period and offset, loading, failed, and fatal store states", () => {
        const weekText = formatTrainingPageContext({
            view: "week",
            weekOffset: -1,
            period: { startDate: "2026-11-16", endDate: "2026-11-22" },
            loading: false,
            error: null,
            storeFatal: null,
        });
        expect(weekText).toContain("Section: Training");
        expect(weekText).toContain("View: Calendar");
        expect(weekText).toContain("Week shown: 2026-11-16 to 2026-11-22 (1 week ago)");
        expect(weekText).toContain("Status: ready.");

        const planLoading = formatTrainingPageContext({
            view: "plan",
            weekOffset: 0,
            period: null,
            loading: true,
            error: null,
            storeFatal: null,
        });
        expect(planLoading).toContain("View: Plan");
        expect(planLoading).toContain("Training data is loading.");

        const reviewsFailed = formatTrainingPageContext({
            view: "reviews",
            weekOffset: 0,
            period: null,
            loading: false,
            error: "storage",
            storeFatal: null,
        });
        expect(reviewsFailed).toContain("View: Reviews");
        expect(reviewsFailed).toContain("Training data could not be loaded.");

        const materialsFatal = formatTrainingPageContext({
            view: "materials",
            weekOffset: 0,
            period: null,
            loading: false,
            error: null,
            storeFatal: "damaged",
        });
        expect(materialsFatal).toContain("View: Materials");
        expect(materialsFatal).toContain("Training store is damaged and could not be read.");
    });

    test("formatCoachPageContext dispatches to the active section", () => {
        const common = {
            games: {
                view: "insights" as const,
                filters: { window: "last30" as const, timeClasses: [], side: "all" as const },
                result: null,
                loading: true,
                error: null,
            },
            notebook: {
                kind: "coachNote" as const,
                showArchived: false,
                search: "",
                mistakeKind: null,
                items: [{ id: "cn-1", kind: "coachNote" as const, title: "Goal" }],
                loading: false,
                error: null,
                storeFatal: null,
            },
            profile: { view: "changes" as const },
            training: {
                view: "week" as const,
                weekOffset: 0,
                period: { startDate: "2026-11-23", endDate: "2026-11-29" },
                loading: false,
                error: null,
                storeFatal: null,
            },
        };

        expect(formatCoachPageContext({ ...common, section: "games" })).toContain(
            "Section: My games",
        );
        expect(formatCoachPageContext({ ...common, section: "notebook" })).toContain(
            "Tab: Coach's notes",
        );
        expect(formatCoachPageContext({ ...common, section: "profile" })).toBe(
            "Coach page, section Profile (what the Coach knows about the player): the player's profile in their own words and the Coach's notes about the player, as in the briefing, and the player's chess background, which read_background reads.\nTab: Recent changes (the Coach's newest changes, each with Undo)",
        );
        expect(formatCoachPageContext({ ...common, section: "training" })).toContain(
            "Week shown: 2026-11-23 to 2026-11-29 (current week)",
        );
    });

    test("the Calendar view names the day on top and a month without a week offset (step 20)", () => {
        const monthText = formatTrainingPageContext({
            view: "week",
            weekOffset: 3,
            period: { startDate: "2026-12-01", endDate: "2026-12-31" },
            periodKind: "month",
            day: "2026-12-12",
            loading: false,
            error: null,
            storeFatal: null,
        });
        expect(monthText).toContain("View: Calendar");
        expect(monthText).toContain("Day shown: 2026-12-12");
        expect(monthText).toContain("Month shown: 2026-12-01 to 2026-12-31");
        expect(monthText).not.toContain("week");
        const planText = formatTrainingPageContext({
            view: "plan",
            weekOffset: 0,
            period: null,
            day: "2026-12-12",
            loading: false,
            error: null,
            storeFatal: null,
        });
        expect(planText).not.toContain("Day shown");
    });
});
