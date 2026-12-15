import type { ExplorerColumnId } from "@/state/atoms";
import type { Opening } from "@/utils/db";

export type OpeningsSort = { source: ExplorerColumnId; direction: "asc" | "desc" };

/** One move of the multi-source table; a source is absent when it has no game with it. */
export type OpeningRow = {
    move: string;
} & Partial<Record<ExplorerColumnId, Opening>>;

export type OpeningSourceData = {
    column: ExplorerColumnId;
    openings: readonly Opening[];
};

export function openingGames(opening: Opening | undefined): number {
    return opening ? opening.white + opening.draw + opening.black : 0;
}

/**
 * White's score in percent, as in ChessBase: wins plus half the draws over the games with a
 * known result. `null` when there is no such game.
 */
export function openingScore(opening: Opening | undefined): number | null {
    const games = openingGames(opening);
    if (!opening || games === 0) return null;
    return ((opening.white + opening.draw / 2) / games) * 100;
}

export function openingTotals(openings: readonly Opening[]): Opening {
    return {
        move: "",
        white: openings.reduce((sum, opening) => sum + opening.white, 0),
        draw: openings.reduce((sum, opening) => sum + opening.draw, 0),
        black: openings.reduce((sum, opening) => sum + opening.black, 0),
    };
}

/**
 * Derives the active sort for the shown sources: a stored sort naming a source that is not shown
 * falls back to the first shown source while keeping the direction and leaving the stored choice
 * alone.
 */
export function effectiveOpeningsSort(
    sort: OpeningsSort,
    shown: readonly ExplorerColumnId[],
): OpeningsSort {
    return shown.includes(sort.source) ? sort : { ...sort, source: shown[0] ?? "primary" };
}

/**
 * The union of the given sources' moves, ordered by the chosen source's game count. Ties fall to
 * the remaining sources in their displayed order, most games first, and then keep the sources'
 * own order.
 */
export function combineOpenings(
    sources: readonly OpeningSourceData[],
    sort: OpeningsSort,
): OpeningRow[] {
    const rows = new Map<string, OpeningRow>();
    for (const { column, openings } of sources) {
        for (const opening of openings) {
            const row = rows.get(opening.move);
            if (row) row[column] = opening;
            else rows.set(opening.move, { move: opening.move, [column]: opening });
        }
    }
    const shown = sources.map((source) => source.column);
    const tieBreakers = shown.filter((column) => column !== sort.source);
    const sign = sort.direction === "asc" ? 1 : -1;
    return [...rows.values()].sort((left, right) => {
        const primaryDiff =
            sign * (openingGames(left[sort.source]) - openingGames(right[sort.source]));
        if (primaryDiff !== 0) return primaryDiff;
        for (const column of tieBreakers) {
            const diff = openingGames(right[column]) - openingGames(left[column]);
            if (diff !== 0) return diff;
        }
        return 0;
    });
}

/** Below this many rated games a ± figure is shown as unreliable. */
export const MIN_PAR_GAMES = 20;

/**
 * The lowest average rating of each band the native scan reports (`RATING_BAND_FLOORS` in
 * `src-tauri/src/db/search.rs`).
 */
const RATING_BAND_FLOORS = [0, 1600, 2000, 2400] as const;

export type ParBand = {
    /** The band's lowest average rating; 0 for the lowest band. */
    minElo: number;
    /** The band's highest average rating; `null` for the open top band. */
    maxElo: number | null;
    games: number;
    /** Score minus expected score in percentage points, for the side to move. */
    delta: number;
};

export type ParFigures = {
    /** Rated games with a known result. */
    games: number;
    /** The side to move's score and expected score in percent. */
    score: number;
    expected: number;
    /** `score - expected`, in percentage points. */
    delta: number;
    bands: ParBand[];
};

function bandMaxElo(minElo: number): number | null {
    const next = RATING_BAND_FLOORS.find((floor) => floor > minElo);
    return next === undefined ? null : next - 1;
}

/**
 * How a move scored against the score its players' ratings predicted, for the side to move
 * (`turn`), over the games in which both players are rated. `null` without such a game, so a
 * source without rating figures (Lichess) shows nothing.
 */
export function openingPar(
    opening: Opening | undefined,
    turn: "white" | "black",
): ParFigures | null {
    const bands = opening?.rating_bands;
    if (!bands || bands.length === 0) return null;
    const forMover = (white: number, draw: number, black: number, whiteExpected: number) => {
        const games = white + draw + black;
        const whitePoints = white + draw / 2;
        const points = turn === "white" ? whitePoints : games - whitePoints;
        const expected = turn === "white" ? whiteExpected : games - whiteExpected;
        return { games, points, expected };
    };
    let games = 0;
    let points = 0;
    let expected = 0;
    const parBands: ParBand[] = [];
    for (const band of bands) {
        const figures = forMover(band.white, band.draw, band.black, band.white_expected);
        if (figures.games === 0) continue;
        games += figures.games;
        points += figures.points;
        expected += figures.expected;
        parBands.push({
            minElo: band.min_elo,
            maxElo: bandMaxElo(band.min_elo),
            games: figures.games,
            delta: ((figures.points - figures.expected) / figures.games) * 100,
        });
    }
    if (games === 0) return null;
    const score = (points / games) * 100;
    const expectedScore = (expected / games) * 100;
    return {
        games,
        score,
        expected: expectedScore,
        delta: score - expectedScore,
        bands: parBands,
    };
}
