import type {
    ColorStatsData,
    DailyStatsData,
    LatestRatingData,
    OpeningStatsData,
    PlayerGameInfo,
    SiteStatsData,
    SiteTimeControls,
} from "@/bindings";
import type { Color } from "chessops";
import type { AccountSite } from "@/utils/session";
import { fidePerformanceRating } from "@/utils/fideRating";
import { getTimeControl, type PlayerTimeControl } from "@/utils/timeControl";
import type { RatingScale, RatingScalesOf } from "./ratingScales";

export type OpeningStats = {
    name: string;
    games: number;
    won: number;
    draw: number;
    lost: number;
};

export type MonthResults = {
    name: string;
    count: number;
    won: number;
    drawn: number;
    lost: number;
};

export type ColorOverview = {
    games: number;
    won: number;
    drawn: number;
    lost: number;
    ratedGames: number;
    averageOpponent: number | null;
    performance: number | null;
};

/** The player's own ratings on one scale; `null` without a rated game (on a complete date). */
export type ScaleRatings = {
    scale: RatingScale;
    peak: number | null;
    latest: number | null;
};

export type OverviewStatistics = {
    /**
     * `averageOpponent` and `performance` are `null` in all three while the ratings are of several
     * scales: a figure over scales that cannot be compared would mean nothing.
     */
    total: ColorOverview;
    white: ColorOverview;
    black: ColorOverview;
    /** One entry per scale the player has a rating on, in display order. */
    ratings: ScaleRatings[];
    /** Whether the player's or the opponents' ratings are of several scales. */
    severalScales: boolean;
    months: MonthResults[];
    whiteOpenings: OpeningStats[];
    blackOpenings: OpeningStats[];
};

/** The Website and Account filter values that select everything. */
export const ALL_WEBSITES = "All websites";
export const ALL_ACCOUNTS = "All accounts";
/**
 * The Website filter's value for an official rating system's history: it names no site, so no
 * game matches it.
 */
export const officialRatingWebsite = (systemId: string) => `rating-system:${systemId}`;

/** The account provider behind each single-website filter value. */
export const WEBSITE_SITE: Record<string, AccountSite> = {
    Lichess: "lichess",
    "Chess.com": "chesscom",
};

export type OverviewFilters = {
    website: string | null;
    account: string | null;
    /** The time controls to keep; empty keeps every game. */
    timeControls: readonly PlayerTimeControl[];
};

export function aggregateOpenings(data: OpeningStatsData[], color: Color): OpeningStats[] {
    const openings = new Map<string, OpeningStats>();
    for (const row of data) {
        if (row.is_player_white !== (color === "white")) continue;
        const previous = openings.get(row.opening) ?? {
            name: row.opening,
            games: 0,
            won: 0,
            draw: 0,
            lost: 0,
        };
        previous.won += row.won;
        previous.draw += row.drawn;
        previous.lost += row.lost;
        previous.games += row.won + row.drawn + row.lost;
        openings.set(row.opening, previous);
    }
    return Array.from(openings.values()).sort((a, b) => b.games - a.games);
}

export type OpeningSort = "games" | "best" | "worst";

/** Below this many games an opening's score is not ranked: one game would decide it. */
export const MIN_SCORED_GAMES = 5;

/**
 * Orders openings already sorted by games. In a score mode the openings with enough games come
 * first by score, ties by games and then name; the rest follow in their games order.
 */
export function sortOpenings(openings: OpeningStats[], sort: OpeningSort): OpeningStats[] {
    if (sort === "games") return openings;
    const direction = sort === "best" ? -1 : 1;
    const score = (opening: OpeningStats) => scoreFraction(opening.won, opening.draw, opening.lost);
    const scored = openings
        .filter((opening) => opening.games >= MIN_SCORED_GAMES)
        .sort(
            (a, b) =>
                direction * (score(a) - score(b)) ||
                b.games - a.games ||
                (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
        );
    return [...scored, ...openings.filter((opening) => opening.games < MIN_SCORED_GAMES)];
}

/** The verbatim time-control values of these statistics that fall into a selected category. */
export function matchingTimeControls(
    sites: readonly SiteStatsData[],
    selected: readonly PlayerTimeControl[],
): string[] {
    const values = new Set<string>();
    for (const site of sites) {
        for (const rows of [site.daily, site.openings, site.colors, site.latest]) {
            for (const row of rows) {
                if (matchesTimeControl(site.site, selected, row.time_control)) {
                    values.add(row.time_control);
                }
            }
        }
    }
    return [...values].sort();
}

/**
 * The game list's form of the Website and Time control filters, so a list of games shows exactly
 * the games these statistics count; `undefined` when neither filters.
 */
export function siteTimeControls(
    info: Pick<PlayerGameInfo, "site_stats_data">,
    { website, timeControls }: Pick<OverviewFilters, "website" | "timeControls">,
): SiteTimeControls | undefined {
    const sites = info.site_stats_data ?? [];
    const shown = sites.filter((site) => website === ALL_WEBSITES || site.site === website);
    if (shown.length === sites.length && timeControls.length === 0) return undefined;
    const valuesWhere = (matches: (site: string) => boolean) =>
        matchingTimeControls(
            shown.filter(({ site }) => matches(site)),
            timeControls,
        );
    return {
        lichess: valuesWhere((site) => site === "Lichess"),
        chessCom: valuesWhere((site) => site === "Chess.com"),
        other: valuesWhere((site) => !(site in WEBSITE_SITE)),
    };
}

/** Whether some games the Website and Account filters leave do not state their time control. */
export function hasUnstatedTimeControl(
    info: Pick<PlayerGameInfo, "site_stats_data">,
    website: string | null,
    account: string | null,
): boolean {
    return filterPlayerStats(info, { website, account, timeControls: ["not_stated"] }).some(
        (site) => site.colors.length > 0 || site.daily.length > 0,
    );
}

export function scoreFraction(won: number, drawn: number, lost: number): number {
    const games = won + drawn + lost;
    if (games === 0) return 0;
    return (won + 0.5 * drawn) / games;
}

export function formatScorePercent(won: number, drawn: number, lost: number): string {
    const games = won + drawn + lost;
    if (games === 0) return "0%";
    const percent = scoreFraction(won, drawn, lost) * 100;
    return `${percent.toFixed(1).replace(/\.0$/, "")}%`;
}

export function formatResultCounts(won: number, drawn: number, lost: number): string {
    return `+${won} =${drawn} −${lost}`;
}

export function compareLatestRating(a: LatestRatingData, b: LatestRatingData): number {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.time === null && b.time !== null) return -1;
    if (a.time !== null && b.time === null) return 1;
    if (a.time !== null && b.time !== null && a.time !== b.time) {
        return a.time < b.time ? -1 : 1;
    }
    return a.game_id - b.game_id;
}

export function matchesTimeControl(
    website: string | null,
    selected: readonly PlayerTimeControl[],
    timeControl: string,
): boolean {
    return selected.length === 0 || selected.includes(getTimeControl(website, timeControl));
}

export function filterPlayerStats(
    info: Pick<PlayerGameInfo, "site_stats_data">,
    filters: OverviewFilters,
): SiteStatsData[] {
    return (info.site_stats_data ?? [])
        .filter((site) => filters.website === ALL_WEBSITES || site.site === filters.website)
        .filter((site) => filters.account === ALL_ACCOUNTS || site.player === filters.account)
        .map((site) => ({
            ...site,
            daily: site.daily.filter((row) =>
                matchesTimeControl(site.site, filters.timeControls, row.time_control),
            ),
            openings: site.openings.filter((row) =>
                matchesTimeControl(site.site, filters.timeControls, row.time_control),
            ),
            colors: site.colors.filter((row) =>
                matchesTimeControl(site.site, filters.timeControls, row.time_control),
            ),
            latest: site.latest.filter((row) =>
                matchesTimeControl(site.site, filters.timeControls, row.time_control),
            ),
        }));
}

export function extractMonthlyResults(dailyStats: DailyStatsData[]): MonthResults[] {
    const months = new Map<string, MonthResults>();
    for (const day of dailyStats) {
        const name = day.date.slice(0, 7).replace(".", "-");
        const previous = months.get(name) ?? { name, count: 0, won: 0, drawn: 0, lost: 0 };
        previous.won += day.won;
        previous.drawn += day.drawn;
        previous.lost += day.lost;
        previous.count += day.won + day.drawn + day.lost;
        months.set(name, previous);
    }
    return Array.from(months.values());
}

const TOP_OPENINGS = 3;

/** Whether some of these games were played over the board. */
export function hasOverTheBoardGames(info: Pick<PlayerGameInfo, "site_stats_data">): boolean {
    return (info.site_stats_data ?? []).some((site) => site.colors.some((row) => !row.online));
}

/**
 * Every game counts in the results, months and openings; `scalesOf` tells which scales its ratings
 * belong to.
 */
export function deriveOverviewStatistics(
    sites: SiteStatsData[],
    scalesOf: RatingScalesOf,
): OverviewStatistics {
    const white = emptyColor();
    const black = emptyColor();
    const scales = new Map<
        string,
        { scale: RatingScale; peak: number | null; latest: LatestRatingData | null }
    >();
    const ratingsOn = (scale: RatingScale) => {
        const ratings = scales.get(scale.id) ?? { scale, peak: null, latest: null };
        scales.set(scale.id, ratings);
        return ratings;
    };
    const daily: DailyStatsData[] = [];
    const openings: OpeningStatsData[] = [];

    for (const site of sites) {
        daily.push(...site.daily);
        openings.push(...site.openings);
        for (const row of site.colors) {
            const rowScales = scalesOf(site.site, row);
            addColor(row.is_player_white ? white : black, row, rowScales.length > 0);
            // Opponents' ratings count as a scale too, even one the player has no rating on.
            if (row.rated_won + row.rated_drawn + row.rated_lost > 0) rowScales.forEach(ratingsOn);
        }
        for (const row of site.daily) {
            if (row.max_player_elo === null) continue;
            for (const scale of scalesOf(site.site, row)) {
                const ratings = ratingsOn(scale);
                ratings.peak = Math.max(ratings.peak ?? row.max_player_elo, row.max_player_elo);
            }
        }
        for (const row of site.latest) {
            for (const scale of scalesOf(site.site, row)) {
                const ratings = ratingsOn(scale);
                if (ratings.latest === null || compareLatestRating(row, ratings.latest) > 0) {
                    ratings.latest = row;
                }
            }
        }
    }

    const severalScales = scales.size > 1;
    return {
        total: summarizeColor(mergeColors(white, black), severalScales),
        white: summarizeColor(white, severalScales),
        black: summarizeColor(black, severalScales),
        ratings: Array.from(scales.values())
            .filter(({ peak, latest }) => peak !== null || latest !== null)
            .sort(
                (a, b) =>
                    a.scale.group.localeCompare(b.scale.group) ||
                    a.scale.position - b.scale.position,
            )
            .map(({ scale, peak, latest }) => ({
                scale,
                peak,
                latest: latest?.player_elo ?? null,
            })),
        severalScales,
        months: extractMonthlyResults(daily),
        whiteOpenings: aggregateOpenings(openings, "white").slice(0, TOP_OPENINGS),
        blackOpenings: aggregateOpenings(openings, "black").slice(0, TOP_OPENINGS),
    };
}

type ColorAccum = {
    won: number;
    drawn: number;
    lost: number;
    ratedWon: number;
    ratedDrawn: number;
    ratedLost: number;
    opponentEloSum: number;
};

function emptyColor(): ColorAccum {
    return {
        won: 0,
        drawn: 0,
        lost: 0,
        ratedWon: 0,
        ratedDrawn: 0,
        ratedLost: 0,
        opponentEloSum: 0,
    };
}

function addColor(target: ColorAccum, row: ColorStatsData, includeRatings: boolean): void {
    target.won += row.won;
    target.drawn += row.drawn;
    target.lost += row.lost;
    if (!includeRatings) return;
    target.ratedWon += row.rated_won;
    target.ratedDrawn += row.rated_drawn;
    target.ratedLost += row.rated_lost;
    target.opponentEloSum += row.opponent_elo_sum;
}

function mergeColors(a: ColorAccum, b: ColorAccum): ColorAccum {
    return {
        won: a.won + b.won,
        drawn: a.drawn + b.drawn,
        lost: a.lost + b.lost,
        ratedWon: a.ratedWon + b.ratedWon,
        ratedDrawn: a.ratedDrawn + b.ratedDrawn,
        ratedLost: a.ratedLost + b.ratedLost,
        opponentEloSum: a.opponentEloSum + b.opponentEloSum,
    };
}

function summarizeColor(accum: ColorAccum, severalScales: boolean): ColorOverview {
    const ratedGames = accum.ratedWon + accum.ratedDrawn + accum.ratedLost;
    const averageOpponent =
        severalScales || ratedGames === 0 ? null : accum.opponentEloSum / ratedGames;
    return {
        games: accum.won + accum.drawn + accum.lost,
        won: accum.won,
        drawn: accum.drawn,
        lost: accum.lost,
        ratedGames,
        averageOpponent,
        performance:
            averageOpponent === null
                ? null
                : fidePerformanceRating(
                      averageOpponent,
                      accum.ratedWon,
                      accum.ratedDrawn,
                      accum.ratedLost,
                  ),
    };
}

/** Every game with a result in these statistics, as the Overview headline counts them. */
export function playerGameCount(info: PlayerGameInfo): number {
    let games = 0;
    for (const site of info.site_stats_data ?? []) {
        for (const row of site.colors) games += row.won + row.drawn + row.lost;
    }
    return games;
}

/** The account sites these statistics have games from; other sites have no Website filter. */
export function statisticsSites(info: PlayerGameInfo): AccountSite[] {
    const present = new Set((info.site_stats_data ?? []).map((site) => site.site));
    return Object.entries(WEBSITE_SITE)
        .filter(([website]) => present.has(website))
        .map(([, site]) => site);
}

/**
 * The website and time-control category with the most rated games: a rating curve shows one
 * site's one category at a time, and starts on this one. `null` without rated games.
 */
export function busiestRatingLine(
    info: PlayerGameInfo,
): { website: string; timeControl: PlayerTimeControl } | null {
    const counts = new Map<
        string,
        { website: string; timeControl: PlayerTimeControl; games: number }
    >();
    for (const site of info.site_stats_data ?? []) {
        if (!(site.site in WEBSITE_SITE)) continue;
        for (const row of site.daily) {
            if (row.max_player_elo === null) continue;
            const timeControl = getTimeControl(site.site, row.time_control);
            const key = `${site.site}\n${timeControl}`;
            const line = counts.get(key) ?? { website: site.site, timeControl, games: 0 };
            line.games += row.won + row.drawn + row.lost;
            counts.set(key, line);
        }
    }
    let busiest: { website: string; timeControl: PlayerTimeControl; games: number } | null = null;
    for (const line of counts.values()) {
        if (busiest === null || line.games > busiest.games) busiest = line;
    }
    return busiest && { website: busiest.website, timeControl: busiest.timeControl };
}

/** The single-website filter value of each account site, the inverse of `WEBSITE_SITE`. */
const SITE_WEBSITE: Record<AccountSite, string> = {
    lichess: "Lichess",
    chesscom: "Chess.com",
};

/** The single-website filter value of an account site. */
export function websiteOf(site: AccountSite): string {
    return SITE_WEBSITE[site];
}
