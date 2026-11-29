import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import {
    buildInsightsWindowQuery,
    type CoachInsightsResult,
    computeCoachInsights,
    type InsightsFilters,
    type InsightsWindow,
    type InsightsWindowMetrics,
    MIN_INSIGHTS_GAMES,
} from "./insights";
import { type ReviewedGameSummaryDocument, truncateUtf8CodePoints } from "./reviewDocuments";
import { fetchValidReviewedWindow } from "./reviewedWindow";

/** Maximum UTF-8 byte length of the games digest sent to the native personal turn (10 KiB, C3). */
export const MAX_GAMES_DIGEST_BYTES = 10 * 1024;
/** Maximum newest reviewed games listed one per line in the digest (C3 part 8). */
export const MAX_DIGEST_RECENT_GAMES = 20;
/** Maximum top repertoire departures listed in a digest window's summary line. */
const MAX_DIGEST_REPERTOIRE_DEPARTURES = 3;

export type GamesDigestPayload =
    | { kind: "text"; text: string }
    | { kind: "none" }
    | { kind: "unavailable" };

export type GamesDigestLoadResult = GamesDigestPayload | { kind: "cancelled" };

/** Shared display labels for the Insights windows, used by the games digest and My games page context. */
const INSIGHTS_WINDOW_LABELS: Readonly<Record<InsightsWindow, string>> = {
    last30: "Last 30 games",
    last100: "Last 100 games",
    last12Months: "Last 12 months",
};

export function insightsWindowLabel(window: InsightsWindow): string {
    return INSIGHTS_WINDOW_LABELS[window];
}

const DIGEST_WINDOWS: readonly { window: InsightsWindow; label: string }[] = (
    ["last30", "last100", "last12Months"] as const
).map((window) => ({ window, label: INSIGHTS_WINDOW_LABELS[window] }));

const utf8Encoder = new TextEncoder();

function formatPct(value: number | null): string {
    return value === null ? "n/a" : `${value.toFixed(1)}%`;
}

function formatSharePct(value: number | null): string {
    return value === null ? "n/a" : `${Math.round(value * 100)}%`;
}

function formatRate(value: number): string {
    return value.toFixed(2);
}

function totalMistakes(summary: ReviewedGameSummaryDocument): number {
    const m = summary.mistakesByKind;
    return (
        m.allowsMate +
        m.missesMate +
        m.losesMaterial +
        m.missesMaterial +
        m.missesWin +
        m.decisive +
        m.other
    );
}

function formatMetricsLines(metrics: InsightsWindowMetrics): string[] {
    const lines: string[] = [];
    lines.push(
        `Overall accuracy: ${formatPct(metrics.accuracy)} (opening ${formatPct(metrics.phaseAccuracy.opening)}, middlegame ${formatPct(metrics.phaseAccuracy.middlegame)}, endgame ${formatPct(metrics.phaseAccuracy.endgame)}).`,
    );
    const mp = metrics.mistakesPerGameByPhase;
    lines.push(
        `Mistakes/game by phase: opening ${formatRate(mp.opening)}, middlegame ${formatRate(mp.middlegame)}, endgame ${formatRate(mp.endgame)}.`,
    );
    const mk = metrics.mistakesPerGameByKind;
    lines.push(
        `Mistakes/game by kind: allows mate ${formatRate(mk.allowsMate)}, misses mate ${formatRate(mk.missesMate)}, loses material ${formatRate(mk.losesMaterial)}, misses material ${formatRate(mk.missesMaterial)}, misses win ${formatRate(mk.missesWin)}, decisive ${formatRate(mk.decisive)}, other ${formatRate(mk.other)}.`,
    );
    if (metrics.clockedGameCount === 0) {
        lines.push("Time management: games have no clock times.");
    } else {
        lines.push(
            `Time management: ${metrics.clockedGameCount} clocked game(s) (${formatSharePct(metrics.clockedGamesShare)}), time trouble in ${formatSharePct(metrics.timeTroubleGamesShare)} of clocked games, ${formatSharePct(metrics.timeTroubleMistakesShare)} of mistakes in time trouble.`,
        );
    }
    if (metrics.repertoireLeftFirstCount > 0) {
        const top = metrics.topRepertoireDepartures
            .slice(0, MAX_DIGEST_REPERTOIRE_DEPARTURES)
            .map(
                (d) =>
                    `move ${d.moveNumber} ${d.played} vs ${d.expected.join("/")} (${d.fileName}, ${d.count}x)`,
            )
            .join("; ");
        lines.push(
            top
                ? `Repertoire: left first in ${metrics.repertoireLeftFirstCount} game(s) (${top}).`
                : `Repertoire: left first in ${metrics.repertoireLeftFirstCount} game(s).`,
        );
    }
    return lines;
}

/**
 * Formats one Insights window's numbers into plain text for the games digest (C3 part 8) and
 * the My games page-context provider (C3b, Carried item 7).
 */
export function formatDigestWindow(label: string, result: CoachInsightsResult): string {
    const cutNote = result.cut ? " (window cut at cache limit)" : "";
    if (!result.hasEnoughGames || !result.current) {
        return `${label}: ${result.currentGameCount} reviewed game(s) (fewer than ${MIN_INSIGHTS_GAMES} needed for window averages).`;
    }
    const header = `${label} (${result.currentGameCount} reviewed games${cutNote}):`;
    const lines = [header, ...formatMetricsLines(result.current)];
    if (result.showComparison && result.previous) {
        lines.push(
            `Previous window (${result.previousGameCount} games): accuracy ${formatPct(result.previous.accuracy)}.`,
        );
    }
    return lines.join("\n");
}

/**
 * Formats one reviewed game summary into a single digest line (C3 part 8, Carried item 7):
 * date, colour, opponent, result, time class, accuracy, number of mistakes, repertoire departure.
 */
export function formatDigestGameLine(summary: ReviewedGameSummaryDocument): string {
    const date = summary.date?.trim() || "undated";
    const side = summary.userSide === "white" ? "White" : "Black";
    const opponent =
        (summary.userSide === "white" ? summary.black : summary.white).trim() || "Unknown";
    const result = summary.result.trim() || "*";
    const timeClass = summary.timeClass ?? "unknown";
    const accuracy = summary.accuracy === null ? "n/a" : `${summary.accuracy.toFixed(1)}%`;
    const mistakes = totalMistakes(summary);

    let repertoirePart = "";
    if (summary.repertoire.status === "left") {
        const expected = summary.repertoire.expected.join("/");
        repertoirePart = `, left repertoire "${summary.repertoire.fileName}" on move ${summary.repertoire.moveNumber} (played ${summary.repertoire.played}, expected ${expected})`;
    } else if (summary.repertoire.status === "followed") {
        repertoirePart = ", followed repertoire";
    }

    return `- ${date} | ${side} vs ${opponent} | ${result} | ${timeClass} | acc ${accuracy} | ${mistakes} mistake(s)${repertoirePart}`;
}

export interface DigestWindowInput {
    window: InsightsWindow;
    summaries: readonly ReviewedGameSummaryDocument[];
    cut: boolean;
}

/**
 * Pure builder for the personal Coach's games digest (C3 part 8).
 * Produces `none` when no reviewed games exist, otherwise `text` bounded to 10 KiB UTF-8.
 */
export function buildGamesDigestFromWindows(
    windows: readonly DigestWindowInput[],
    recentGames: readonly ReviewedGameSummaryDocument[],
    now: Date = new Date(),
): GamesDigestPayload {
    const byWindow = new Map<InsightsWindow, DigestWindowInput>();
    for (const entry of windows) {
        byWindow.set(entry.window, entry);
    }

    const totalGames = windows.reduce((sum, w) => sum + w.summaries.length, 0) + recentGames.length;
    if (totalGames === 0) {
        return { kind: "none" };
    }

    const parts: string[] = [];
    for (const { window, label } of DIGEST_WINDOWS) {
        const input = byWindow.get(window);
        const filters: InsightsFilters = { window, timeClasses: [], side: "all" };
        const result = computeCoachInsights({
            summaries: input?.summaries ?? [],
            filters,
            cut: input?.cut ?? false,
            now,
        });
        parts.push(formatDigestWindow(label, result));
    }

    const newest = recentGames.slice(0, MAX_DIGEST_RECENT_GAMES);
    if (newest.length > 0) {
        const gameLines = newest.map(formatDigestGameLine);
        parts.push(`Newest ${newest.length} reviewed game(s):\n${gameLines.join("\n")}`);
    }

    const full = parts.join("\n\n");
    if (utf8Encoder.encode(full).length <= MAX_GAMES_DIGEST_BYTES) {
        return { kind: "text", text: full };
    }

    const suffix = "\n(Games digest cut to fit size limit.)";
    const suffixBytes = utf8Encoder.encode(suffix).length;
    const cut = truncateUtf8CodePoints(full, MAX_GAMES_DIGEST_BYTES - suffixBytes).trimEnd();
    return { kind: "text", text: `${cut}${suffix}` };
}

/**
 * Loads the three Insights windows (`last30`, `last100`, `last12Months`) with all time classes
 * and both sides through `fetchValidReviewedWindow`, and builds the bounded games digest.
 * A cancelled window read returns `{ kind: "cancelled" }`; any failed or unavailable query
 * answers `{ kind: "unavailable" }`.
 */
export async function loadGamesDigest(now: Date = new Date()): Promise<GamesDigestLoadResult> {
    const results = await Promise.all(
        DIGEST_WINDOWS.map(async ({ window }) => {
            const filters: InsightsFilters = { window, timeClasses: [], side: "all" };
            const query = buildInsightsWindowQuery(filters, now, REVIEW_RULES_VERSION);
            const res = await fetchValidReviewedWindow(query);
            return { window, res };
        }),
    );

    if (results.some(({ res }) => res.status === "cancelled")) {
        return { kind: "cancelled" };
    }

    const windows: DigestWindowInput[] = [];
    let recentGames: ReviewedGameSummaryDocument[] = [];
    for (const { window, res } of results) {
        if (res.status !== "ok" || res.cacheUnavailable) {
            return { kind: "unavailable" };
        }
        const summaries = res.items.map((item) => item.summary);
        windows.push({ window, summaries, cut: res.cut });
        if (window === "last30") {
            recentGames = summaries.slice(0, MAX_DIGEST_RECENT_GAMES);
        }
    }

    return buildGamesDigestFromWindows(windows, recentGames, now);
}
