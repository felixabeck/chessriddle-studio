import type { CrossTableGame } from "@/bindings";
import { fidePerformanceRating } from "@/utils/fideRating";
import { dateOrderKey } from "@/utils/pgnDate";

/** Games against each other must cover this share of all pairings for a player-by-player grid. */
const GRID_MIN_PAIR_SHARE = 0.5;
/** A wider table, such as an online pool with hundreds of games per player, shows standings only. */
const MAX_RESULT_COLUMNS = 60;
/** More results in one cell than this are unreadable, so that layout is not used. */
const MAX_RESULTS_PER_CELL = 8;

/** The round a game without a usable round number is listed under. */
const UNKNOWN_ROUND = "?";

/** One game from one player's side. */
export type CrossTableResult = {
    game: CrossTableGame;
    opponentId: number;
    white: boolean;
    /** `null` for a game without a result. */
    score: 0 | 0.5 | 1 | null;
};

export type CrossTableRow = {
    playerId: number;
    name: string;
    /** 1-based place in the table, by which other rows refer to this player. */
    rank: number;
    /** The player's first known rating in the tournament. */
    elo: number | null;
    points: number;
    /** Games with a result. */
    scoredGames: number;
    performance: number | null;
    /** Sum of beaten opponents' points and half of drawn opponents' points. */
    sonnebornBerger: number;
    /** The player's results by column key. */
    cells: ReadonlyMap<string, readonly CrossTableResult[]>;
};

/**
 * - `grid`: one column per player, for a round robin.
 * - `rounds`: one column per round, for an open or a knockout.
 * - `match`: one column per game, for two players.
 * - `standings`: no result columns, because the games have no rounds or do not fit a table.
 */
export type CrossTableLayout = "grid" | "rounds" | "match" | "standings";

export type CrossTable = {
    layout: CrossTableLayout;
    columns: readonly { key: string; label: string }[];
    rows: readonly CrossTableRow[];
};

const NO_CELLS: CrossTableRow["cells"] = new Map();

type Standing = Omit<CrossTableRow, "rank" | "cells"> & { results: CrossTableResult[] };

function whiteScore(result: CrossTableGame["result"]): CrossTableResult["score"] {
    if (result === "1-0") return 1;
    if (result === "0-1") return 0;
    return result === "1/2-1/2" ? 0.5 : null;
}

/** The numbers of a PGN round: "3" is round 3, "3.1" its first board or game. */
function roundNumbers(round: string | null | undefined): number[] {
    const trimmed = round?.trim() ?? "";
    return /^\d+(\.\d+)*$/.test(trimmed) ? trimmed.split(".").map(Number) : [];
}

function compareNumbers(a: number[], b: number[]): number {
    for (let index = 0; index < Math.max(a.length, b.length); index++) {
        const difference = (a[index] ?? 0) - (b[index] ?? 0);
        if (difference !== 0) return difference;
    }
    return 0;
}

/** Playing order: date, then round, then the order in the database. */
function inPlayingOrder(games: readonly CrossTableGame[]): CrossTableGame[] {
    return games
        .map((game) => ({
            game,
            date: dateOrderKey(game.date),
            round: roundNumbers(game.round),
        }))
        .sort(
            (a, b) =>
                (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) ||
                compareNumbers(a.round, b.round) ||
                a.game.id - b.game.id,
        )
        .map(({ game }) => game);
}

function collectStandings(games: readonly CrossTableGame[]): Standing[] {
    const players = new Map<number, Standing>();
    const add = (game: CrossTableGame, white: boolean) => {
        const playerId = white ? game.white_id : game.black_id;
        let player = players.get(playerId);
        if (!player) {
            player = {
                playerId,
                name: white ? game.white : game.black,
                elo: null,
                points: 0,
                scoredGames: 0,
                performance: null,
                sonnebornBerger: 0,
                results: [],
            };
            players.set(playerId, player);
        }
        // A rating of 0 means unrated.
        player.elo ??= (white ? game.white_elo : game.black_elo) || null;
        const forWhite = whiteScore(game.result);
        const score =
            forWhite === null || white ? forWhite : ((1 - forWhite) as CrossTableResult["score"]);
        player.results.push({
            game,
            opponentId: white ? game.black_id : game.white_id,
            white,
            score,
        });
        if (score !== null) {
            player.points += score;
            player.scoredGames += 1;
        }
    };
    for (const game of games) {
        add(game, true);
        // Two unnamed players share one id; their game counts once, from White's side.
        if (game.white_id !== game.black_id) add(game, false);
    }

    for (const player of players.values()) {
        let opponentElos = 0;
        let won = 0;
        let drawn = 0;
        let lost = 0;
        for (const { game, opponentId, white, score } of player.results) {
            if (score === null || opponentId === player.playerId) continue;
            player.sonnebornBerger += score * players.get(opponentId)!.points;
            const opponentElo = white ? game.black_elo : game.white_elo;
            if (!opponentElo) continue;
            opponentElos += opponentElo;
            if (score === 1) won += 1;
            else if (score === 0) lost += 1;
            else drawn += 1;
        }
        const rated = won + drawn + lost;
        if (rated > 0) {
            player.performance = fidePerformanceRating(opponentElos / rated, won, drawn, lost);
        }
    }
    return [...players.values()];
}

/** Every player's results by column key, or `null` when a cell would hold too many of them. */
function cellsByPlayer(
    standings: readonly Standing[],
    keyOf: (result: CrossTableResult) => string,
): Map<number, CrossTableRow["cells"]> | null {
    const byPlayer = new Map<number, CrossTableRow["cells"]>();
    for (const { playerId, results } of standings) {
        const cells = new Map<string, CrossTableResult[]>();
        for (const result of results) {
            const key = keyOf(result);
            const cell = cells.get(key);
            if (!cell) cells.set(key, [result]);
            else if (cell.length === MAX_RESULTS_PER_CELL) return null;
            else cell.push(result);
        }
        byPlayer.set(playerId, cells);
    }
    return byPlayer;
}

function roundKey({ game }: CrossTableResult): string {
    const [round] = roundNumbers(game.round);
    return round === undefined ? UNKNOWN_ROUND : String(round);
}

/** Whether enough of all pairings were played for a player-by-player grid. */
function isRoundRobin(standings: readonly Standing[]): boolean {
    const players = standings.length;
    if (players < 3) return false;
    const met = standings.reduce((sum, { playerId, results }) => {
        const opponents = new Set(results.map((result) => result.opponentId));
        opponents.delete(playerId);
        return sum + opponents.size;
    }, 0);
    return met / (players * (players - 1)) >= GRID_MIN_PAIR_SHARE;
}

type Candidate = {
    layout: CrossTableLayout;
    columnKeys: readonly string[];
    keyOf: (result: CrossTableResult) => string;
};

/** The layouts that suit these games, best first; the first one that fits is used. */
function candidateLayouts(
    games: readonly CrossTableGame[],
    standings: readonly Standing[],
): Candidate[] {
    const candidates: Candidate[] = [];
    if (standings.length === 2) {
        candidates.push({
            layout: "match",
            columnKeys: games.map((game) => String(game.id)),
            keyOf: ({ game }) => String(game.id),
        });
    }
    if (isRoundRobin(standings)) {
        candidates.push({
            layout: "grid",
            columnKeys: standings.map(({ playerId }) => String(playerId)),
            keyOf: ({ opponentId }) => String(opponentId),
        });
    }
    const rounds = new Set(standings.flatMap(({ results }) => results.map(roundKey)));
    const hasUnknown = rounds.delete(UNKNOWN_ROUND);
    if (rounds.size > 0) {
        const columnKeys = [...rounds].sort((a, b) => Number(a) - Number(b));
        if (hasUnknown) columnKeys.push(UNKNOWN_ROUND);
        candidates.push({ layout: "rounds", columnKeys, keyOf: roundKey });
    }
    return candidates;
}

/**
 * The cross table of one tournament's games. Players are ranked by points; ties go to the higher
 * Sonneborn-Berger score in a grid and to the higher performance otherwise, then by name.
 */
export function buildCrossTable(games: readonly CrossTableGame[]): CrossTable {
    const ordered = inPlayingOrder(games);
    const standings = collectStandings(ordered);

    let layout: CrossTableLayout = "standings";
    let columnKeys: readonly string[] = [];
    let cells: ReadonlyMap<number, CrossTableRow["cells"]> = new Map();
    for (const candidate of candidateLayouts(ordered, standings)) {
        if (candidate.columnKeys.length > MAX_RESULT_COLUMNS) continue;
        const fitting = cellsByPlayer(standings, candidate.keyOf);
        if (!fitting) continue;
        ({ layout, columnKeys } = candidate);
        cells = fitting;
        break;
    }

    // The shown layout decides the tie-break, so that the order follows a visible column.
    const tieBreak = (player: Standing) =>
        layout === "grid"
            ? player.sonnebornBerger
            : (player.performance ?? Number.NEGATIVE_INFINITY);
    standings.sort((a, b) => {
        if (a.points !== b.points) return b.points - a.points;
        const left = tieBreak(a);
        const right = tieBreak(b);
        if (left !== right) return left < right ? 1 : -1;
        return a.name.localeCompare(b.name, "en", { sensitivity: "base" });
    });
    // A grid's columns follow its rows.
    if (layout === "grid") columnKeys = standings.map(({ playerId }) => String(playerId));

    return {
        layout,
        columns: columnKeys.map((key, index) => ({
            key,
            label: layout === "rounds" ? key : String(index + 1),
        })),
        rows: standings.map(({ results: _results, ...standing }, index) => ({
            ...standing,
            rank: index + 1,
            cells: cells.get(standing.playerId) ?? NO_CELLS,
        })),
    };
}
