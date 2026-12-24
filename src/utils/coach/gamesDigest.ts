import type { ReviewPlatform, ReviewTimeClass } from "@/bindings";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import {
    buildInsightsWindowQuery,
    type CoachInsightsResult,
    computeCoachInsights,
    type InsightsFilters,
    type InsightsSideFilter,
    type InsightsWindow,
    type InsightsWindowMetrics,
    MIN_INSIGHTS_GAMES,
    splitInsightsWindow,
} from "./insights";
import {
    isFullReviewDateKey,
    type ReviewedGameSummaryDocument,
    truncateUtf8CodePoints,
} from "./reviewDocuments";
import {
    fetchValidReviewedWindow,
    type StoredReviewGameFacts,
    type ValidatedReviewedGameItem,
} from "./reviewedWindow";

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

/** Maximum UTF-8 byte length of the games packet of a pattern review (step 4, K5): 16 KiB. */
export const MAX_GAMES_PACKET_BYTES = 16 * 1024;
/** Most reviewed games the packet lists, one line each, newest first (K5). */
export const MAX_PACKET_GAMES = 100;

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
                    `move ${d.moveNumber} ${d.played} ${d.expected.length > 0 ? `vs ${d.expected.join("/")}` : "marked as a mistake"} (${d.fileName}, ${d.count}x)`,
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

const PLATFORM_LABELS: Readonly<Record<ReviewPlatform, string>> = {
    lichess: "Lichess",
    chesscom: "Chess.com",
    other: "over the board or another site",
};

/** The platform's label in the digest: `Lichess`, `Chess.com` or `over the board or another site`. */
export function platformLabel(platform: ReviewPlatform): string {
    return PLATFORM_LABELS[platform];
}

/**
 * The label of one rating group: `<platform> <time class>`, or `<platform>, time control not
 * given` for games without a time class. Lower-case for `other`; the rating block capitalises it at
 * the line start.
 */
export function ratingGroupLabel(
    platform: ReviewPlatform,
    timeClass: ReviewTimeClass | null,
): string {
    return timeClass === null
        ? `${platformLabel(platform)}, time control not given`
        : `${platformLabel(platform)} ${timeClass}`;
}

function withRating(text: string, rating: number | null | undefined): string {
    return rating === null || rating === undefined ? text : `${text} (${rating})`;
}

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

/** The filters of "My games" as one line, for the page context and the games packet. */
export function formatInsightsFiltersLine(filters: InsightsFilters): string {
    return `Window: ${insightsWindowLabel(filters.window)} | Time control: ${formatTimeClassesLabel(filters.timeClasses)} | Color: ${formatSideLabel(filters.side)}`;
}

/**
 * Formats one reviewed game summary into a single digest line (C3 part 8, Carried item 7):
 * date, colour, opponent, result, time class, accuracy, number of mistakes, repertoire departure.
 * With `facts` (step 3c) the player's rating follows their side, the opponent's rating follows
 * the opponent's name and the platform follows the time class; missing values add nothing, and
 * without `facts` the line is exactly the one-argument line.
 */
export function formatDigestGameLine(
    summary: ReviewedGameSummaryDocument,
    facts?: StoredReviewGameFacts,
): string {
    const date = summary.date?.trim() || "undated";
    const side = withRating(summary.userSide === "white" ? "White" : "Black", facts?.userRating);
    const opponent = withRating(
        (summary.userSide === "white" ? summary.black : summary.white).trim() || "Unknown",
        facts?.opponentRating,
    );
    const result = summary.result.trim() || "*";
    const classPart = facts?.platform
        ? `${summary.timeClass ?? "unknown"}, ${platformLabel(facts.platform)}`
        : (summary.timeClass ?? "unknown");
    const accuracy = summary.accuracy === null ? "n/a" : `${summary.accuracy.toFixed(1)}%`;
    const mistakes = totalMistakes(summary);

    let repertoirePart = "";
    if (summary.repertoire.status === "left") {
        const expected =
            summary.repertoire.expected.length > 0
                ? `expected ${summary.repertoire.expected.join("/")}`
                : "marked there as a mistake";
        repertoirePart = `, left repertoire "${summary.repertoire.fileName}" on move ${summary.repertoire.moveNumber} (played ${summary.repertoire.played}, ${expected})`;
    } else if (summary.repertoire.status === "followed") {
        repertoirePart = ", followed repertoire";
    }

    return `- ${date} | ${side} vs ${opponent} | ${result} | ${classPart} | acc ${accuracy} | ${mistakes} mistake(s)${repertoirePart}`;
}

/** How many characters of a game's content identifier name it to the Coach (step 4b L4); mirrors `review_cache.rs`. */
export const GAME_ID_LENGTH = 12;
/** The list marker every game line starts with. */
export const GAME_LINE_MARKER = "- ";

/** The identifier by which the Coach names a game: the start of its content identifier (L4). */
export function shortGameId(contentId: string): string {
    return contentId.slice(0, GAME_ID_LENGTH);
}

/** A game line (`- …`) with the game's identifier after the marker: `- [abc123def456] …`. */
export function withGameId(contentId: string, line: string): string {
    return `${GAME_LINE_MARKER}[${shortGameId(contentId)}] ${line.slice(GAME_LINE_MARKER.length)}`;
}

/** One validated reviewed game as the digest reads it: the summary plus its row's facts. */
export type DigestGameItem = Pick<
    ValidatedReviewedGameItem,
    "sourceId" | "contentId" | "summary" | "facts"
>;

export interface DigestWindowInput {
    window: InsightsWindow;
    items: readonly DigestGameItem[];
    cut: boolean;
}

export interface LatestRating {
    platform: ReviewPlatform;
    timeClass: ReviewTimeClass | null;
    rating: number;
    /** Complete `YYYYMMDD` date key of the game the rating comes from. */
    dateKey: string;
}

const PLATFORM_ORDER: readonly ReviewPlatform[] = ["lichess", "chesscom", "other"];
const TIME_CLASS_ORDER: readonly (ReviewTimeClass | null)[] = [
    "bullet",
    "blitz",
    "rapid",
    "classical",
    null,
];

/** Descending text order with absent values last, as the native window query orders rows. */
function compareDescNullsLast(a: string | null, b: string | null): number {
    if (a === b) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return a > b ? -1 : 1;
}

/** The native window order: date key, then game time (newest first), then source and content id. */
function compareWindowOrder(a: DigestGameItem, b: DigestGameItem): number {
    return (
        compareDescNullsLast(a.summary.dateKey, b.summary.dateKey) ||
        compareDescNullsLast(a.summary.time, b.summary.time) ||
        (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0) ||
        (a.contentId < b.contentId ? -1 : a.contentId > b.contentId ? 1 : 0)
    );
}

/**
 * The newest rated reviewed game per platform and time class (the four classes and none), over
 * the union of `items` (a row repeated across windows changes nothing: only the newest item per
 * group is kept). Only items with a user rating, a platform and a complete date key
 * (month and day not `00`) count. At most 15 entries, ordered by platform (Lichess, Chess.com,
 * other) then time class (bullet, blitz, rapid, classical, none).
 */
export function latestRatings(items: readonly DigestGameItem[]): LatestRating[] {
    const newest = new Map<string, LatestRating & { item: DigestGameItem }>();
    for (const item of items) {
        const { platform, userRating } = item.facts;
        const dateKey = item.summary.dateKey;
        if (platform === null || userRating === null || !dateKey || !isFullReviewDateKey(dateKey)) {
            continue;
        }
        const timeClass = item.summary.timeClass;
        const key = `${platform}|${timeClass ?? ""}`;
        const current = newest.get(key);
        if (!current || compareWindowOrder(item, current.item) < 0) {
            newest.set(key, { platform, timeClass, rating: userRating, dateKey, item });
        }
    }
    const ratings: LatestRating[] = [];
    for (const platform of PLATFORM_ORDER) {
        for (const timeClass of TIME_CLASS_ORDER) {
            const entry = newest.get(`${platform}|${timeClass ?? ""}`);
            if (entry) {
                ratings.push({
                    platform: entry.platform,
                    timeClass: entry.timeClass,
                    rating: entry.rating,
                    dateKey: entry.dateKey,
                });
            }
        }
    }
    return ratings;
}

function capitalizeFirst(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function formatDateKey(dateKey: string): string {
    return `${dateKey.slice(0, 4)}-${dateKey.slice(4, 6)}-${dateKey.slice(6, 8)}`;
}

/** The digest's rating block, which always comes first so the cut from the end never removes it. */
export function formatRatingBlock(ratings: readonly LatestRating[]): string {
    if (ratings.length === 0) {
        return "Ratings: none of the reviewed games carries a rating.";
    }
    const lines = ratings.map(
        (entry) =>
            `- ${capitalizeFirst(ratingGroupLabel(entry.platform, entry.timeClass))}: ${entry.rating} (${formatDateKey(entry.dateKey)})`,
    );
    return [
        "Ratings (newest rated reviewed game per platform and time control; scales differ between platforms):",
        ...lines,
    ].join("\n");
}

/**
 * Pure builder for the personal Coach's games digest (C3 part 8).
 * Produces `none` when no reviewed games exist, otherwise `text` bounded to 10 KiB UTF-8 that
 * starts with the rating block (step 3c) computed from every window's items and `recentGames`
 * (in `loadGamesDigest` a slice of `last30`, so it adds no game of its own).
 */
export function buildGamesDigestFromWindows(
    windows: readonly DigestWindowInput[],
    recentGames: readonly DigestGameItem[],
    now: Date = new Date(),
): GamesDigestPayload {
    const byWindow = new Map<InsightsWindow, DigestWindowInput>();
    for (const entry of windows) {
        byWindow.set(entry.window, entry);
    }

    const totalGames = windows.reduce((sum, w) => sum + w.items.length, 0) + recentGames.length;
    if (totalGames === 0) {
        return { kind: "none" };
    }

    const parts: string[] = [];
    for (const { window, label } of DIGEST_WINDOWS) {
        const input = byWindow.get(window);
        const filters: InsightsFilters = { window, timeClasses: [], side: "all" };
        const result = computeCoachInsights({
            summaries: (input?.items ?? []).map((item) => item.summary),
            filters,
            cut: input?.cut ?? false,
            now,
        });
        parts.push(formatDigestWindow(label, result));
    }

    const newest = recentGames.slice(0, MAX_DIGEST_RECENT_GAMES);
    if (newest.length > 0) {
        const gameLines = newest.map((item) =>
            withGameId(item.contentId, formatDigestGameLine(item.summary, item.facts)),
        );
        parts.push(`Newest ${newest.length} reviewed game(s):\n${gameLines.join("\n")}`);
    }

    const ratingBlock = `${formatRatingBlock(
        latestRatings([...windows.flatMap((w) => w.items), ...recentGames]),
    )}\n\n`;
    const rest = parts.join("\n\n");
    // The rest is cut to the bound minus the rating block (at most 15 short lines), so the block
    // always survives the cut.
    const restBound = MAX_GAMES_DIGEST_BYTES - utf8Encoder.encode(ratingBlock).length;
    if (utf8Encoder.encode(rest).length <= restBound) {
        return { kind: "text", text: `${ratingBlock}${rest}` };
    }

    const suffix = "\n(Games digest cut to fit size limit.)";
    const suffixBytes = utf8Encoder.encode(suffix).length;
    const cut = truncateUtf8CodePoints(rest, restBound - suffixBytes).trimEnd();
    return { kind: "text", text: `${ratingBlock}${cut}${suffix}` };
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
    let recentGames: DigestGameItem[] = [];
    for (const { window, res } of results) {
        if (res.status !== "ok" || res.cacheUnavailable) {
            return { kind: "unavailable" };
        }
        windows.push({ window, items: res.items, cut: res.cut });
        if (window === "last30") {
            recentGames = res.items.slice(0, MAX_DIGEST_RECENT_GAMES);
        }
    }

    return buildGamesDigestFromWindows(windows, recentGames, now);
}

function phasePct(value: number | null): string {
    return value === null ? "n/a" : `${Math.round(value)}%`;
}

function formatNonZeroCounts(counts: Readonly<Record<string, number>>): string {
    const parts = Object.entries(counts)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => `${name} ${count}`);
    return parts.length > 0 ? parts.join(", ") : "none";
}

/**
 * The packet's line for one game: the digest's line (date, colour, opponent, result, time class,
 * accuracy, mistakes, where the repertoire was left) followed by the second level of detail
 * (K5): accuracy by phase, the player's mistakes by kind and by phase, and the moves and the
 * mistakes in time trouble.
 */
export function formatPacketGameLine(
    summary: ReviewedGameSummaryDocument,
    facts?: StoredReviewGameFacts,
): string {
    const phases = summary.phaseAccuracy;
    const timeTrouble =
        summary.clockedMoves === 0
            ? "no clock"
            : `${summary.timeTroubleMoves} moves, ${summary.timeTroubleMistakes} mistakes in time trouble`;
    return [
        formatDigestGameLine(summary, facts),
        `phases opening ${phasePct(phases.opening)}, middlegame ${phasePct(phases.middlegame)}, endgame ${phasePct(phases.endgame)}`,
        `mistakes by kind: ${formatNonZeroCounts(summary.mistakesByKind)}`,
        `by phase: ${formatNonZeroCounts(summary.mistakesByPhase)}`,
        timeTrouble,
    ].join(" | ");
}

/**
 * Pure builder for the games packet of a pattern review (K5): the filters, the section's numbers
 * for that window, then one line per game of the window (not of the previous window the query
 * also returns), newest first, for at most `MAX_PACKET_GAMES` games and
 * `maxBytes`, with a line when games were left out. The digest's second level of detail.
 */
export function buildGamesPacket(
    filters: InsightsFilters,
    items: readonly DigestGameItem[],
    cut: boolean,
    now: Date = new Date(),
    maxBytes: number = MAX_GAMES_PACKET_BYTES,
): string {
    const result = computeCoachInsights({
        summaries: items.map((item) => item.summary),
        filters,
        cut,
        now,
    });
    const head = [
        `Filters: ${formatInsightsFiltersLine(filters)}`,
        formatDigestWindow(insightsWindowLabel(filters.window), result),
    ].join("\n");
    // The window's own games, as the section counts them; the query also returns the previous
    // window's games for the comparison.
    const { current } = splitInsightsWindow(items, (item) => item.summary, filters, now);
    const listed = current.slice(0, MAX_PACKET_GAMES);
    const lines = listed.map((item) =>
        withGameId(item.contentId, formatPacketGameLine(item.summary, item.facts)),
    );
    const total = current.length;
    const write = (count: number) => {
        const parts = [
            head,
            `Reviewed games, newest first (${count} of ${total}):`,
            ...lines.slice(0, count),
        ];
        if (count < total)
            parts.push(`${total - count} more games were left out to keep this short.`);
        return parts.join("\n");
    };
    for (let count = lines.length; count >= 0; count--) {
        const text = write(count);
        if (utf8Encoder.encode(text).length <= maxBytes) return text;
    }
    return truncateUtf8CodePoints(write(0), maxBytes);
}

/**
 * Loads the window and filters of "My games" through `fetchValidReviewedWindow` and builds the
 * games packet; `null` when the read failed, was cancelled or the cache is unavailable, and the
 * pattern review then does not start.
 */
export async function loadGamesPacket(
    filters: InsightsFilters,
    now: Date = new Date(),
): Promise<string | null> {
    const query = buildInsightsWindowQuery(filters, now, REVIEW_RULES_VERSION);
    const res = await fetchValidReviewedWindow(query);
    if (res.status !== "ok" || res.cacheUnavailable) return null;
    return buildGamesPacket(filters, res.items, res.cut, now);
}
