import dayjs from "dayjs";
import type {
    DatabaseHandle,
    FileWorkspaceHandle,
    PositionStats,
    PositionStatsFilter,
} from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import type { OpponentPeriod } from "@/state/opponentLinks";
import {
    type PreparationIdentity,
    preparationIdentityKey,
    type PreparationReference,
    type StoredOpponentPreparation,
} from "@/state/atoms/preparation";
import type { PreparationSettings } from "@/state/savedPreparations";
import {
    type IndexedRepertoireFile,
    type RepertoireChapterNode,
    readRepertoireIndex,
    refreshRepertoireIndex,
    indexedRepertoireColor,
    withoutPausedChapters,
} from "@/state/repertoireIndex";
import { movesToNode } from "@/utils/coach/repertoireLinks";
import { latestGameYear } from "@/utils/gameYears";
import { type LineTitle, lineTitleOf } from "@/utils/lineTitle";
import { dateOrderKey } from "@/utils/pgnDate";
import {
    buildPreparationGraph,
    type DefenceChoices,
    type GraphBridge,
    type GraphOccurrence,
    type GraphPosition,
    groupPositions,
    pathThrough,
    playedFirstMoves,
    playedRoutes,
    INITIAL_BOARD_STATE,
    outgoing,
    positionStatsGames,
    type PreparationGraph,
    preparationLikelihood,
    type PreparationSelection,
    type PreparationTicks,
    rowGames,
    selectPreparation,
} from "@/utils/preparationGraph";
import { fetchOpponentGames, type OpponentGame } from "@/utils/preparationGames";
import {
    endsGame,
    fetchBatchStatistics,
    mergePositionStats,
    type TreeStatistics,
} from "@/utils/repertoire";
import {
    chapterOrientation,
    type MoveKey,
    type PreparationColor,
    userColorForOpponent,
} from "@/utils/preparationNotation";

export type PreparationSource = "otb" | "online" | "both";

/** "auto" takes the newest games and reaches further back while they are too few. */
export type PreparationPeriod = OpponentPeriod | "auto";
/** The windows "auto" tries, newest first; the last one is taken whatever it holds. */
export const AUTO_PERIODS = [3, 5, null] as const satisfies readonly OpponentPeriod[];
/**
 * The window "auto" takes when it holds enough games. The Slavic texts of `PeriodAutoHint` use the
 * plural form for 2 to 4 years.
 */
export const AUTO_FIRST_PERIOD = AUTO_PERIODS[0];
/** With fewer games from the starting position "auto" takes the next window. */
export const AUTO_PERIOD_MIN_GAMES = 20;

/** Minimum-games choices of the Preparation tab, in display order. */
export const PREPARATION_MIN_GAMES_OPTIONS = [1, 2, 3, 5] as const;
export type PreparationMinGames = (typeof PREPARATION_MIN_GAMES_OPTIONS)[number];
/** A line counts from the opponent's first game unless the user raises the minimum. */
export const DEFAULT_PREPARATION_MIN_GAMES: PreparationMinGames = 1;

/** Parses a select value back to a minimum-games choice, falling back to the default. */
export function parsePreparationMinGames(value: string): PreparationMinGames {
    const parsed = Number(value);
    return (
        PREPARATION_MIN_GAMES_OPTIONS.find((option) => option === parsed) ??
        DEFAULT_PREPARATION_MIN_GAMES
    );
}

export type PreparationLine = {
    workspaceKey: string;
    file: FileMetadata;
    /** `IndexedRepertoireFile.label`. */
    label: string;
    chapter: number;
    chapterTitle: LineTitle;
    path: number[];
    boardState: string;
    /** SAN moves to the position, from the start of the line shown for it (empty there). */
    moves: readonly string[];
    /** Half-move count at that start, so `moves[0]` completes ply `startHalfMoves + 1`. */
    startHalfMoves: number;
    games: number;
    lastPlayed: string | null;
    /** How likely the opponent reaches the line's position (0 to 1). */
    chance: number;
    /** The opponent's first move the line is shown under, or `null` without one. */
    group: MoveKey | null;
    /**
     * His games reach the line only through a transposition: `moves` follow his games, and the
     * files reach the position in another order.
     */
    transposes: boolean;
};

export type PreparationGap = {
    /**
     * `uncovered`: no indexed chapter of the user's colour holds the opponent's move.
     * `noReply`: chapters hold it, and none holds a reply the user plays.
     */
    kind: "uncovered" | "noReply";
    workspaceKey: string;
    file: FileMetadata;
    /** `IndexedRepertoireFile.label`. */
    label: string;
    chapter: number;
    chapterTitle: LineTitle;
    /** Where the gap is opened: the position before the opponent's move, for `noReply` after it. */
    path: number[];
    boardState: string;
    /** SAN moves before the opponent's move, from the start of the line shown (empty there). */
    moves: readonly string[];
    /** Half-move count at that start, so `moves[0]` completes ply `startHalfMoves + 1`. */
    startHalfMoves: number;
    /** The opponent's SAN move that is not covered or has no reply. */
    move: string;
    games: number;
    lastPlayed: string | null;
    /** How likely the opponent plays the move there (0 to 1). */
    chance: number;
};

/** The opponent's first move with the lines shown under it. */
export type PreparationGroup = {
    /** `null`: lines without a move of the opponent. */
    key: MoveKey | null;
    /** The position after the first move, where a choice between defences belongs. */
    boardState: string | null;
    moves: readonly string[];
    startHalfMoves: number;
    games: number;
    lastPlayed: string | null;
    chance: number;
    /** Empty when all its lines are shown under another first move that leads there too. */
    lines: readonly PreparationLine[];
    /** How many positions the lines it leads to train. */
    positions: number;
};

export type PreparationView = {
    /** The repertoire the view was computed from, with how likely each position is. */
    graph: PreparationGraph;
    reach: ReadonlyMap<string, number>;
    /** Most likely first, like the groups, the lines of a group and the gaps. */
    lines: readonly PreparationLine[];
    groups: readonly PreparationGroup[];
    gaps: readonly PreparationGap[];
    /** Selected games that reached the standard starting position; 0 when none. */
    total: number;
    /** Positions reached by at least `minGames` selected games. */
    playedPositions: ReadonlySet<string>;
    /** The first moves that start unticked: he has long played another one. */
    oldGroups: ReadonlySet<MoveKey>;
    /**
     * His move order to each position his games reach only through a transposition, under the
     * first move it is shown for; the files reach these positions in another order.
     */
    transposed: ReadonlyMap<string, MoveOrder>;
};

/** SAN moves to a position and the half-move count they start at (`PreparationLine.moves`). */
export type MoveOrder = { moves: readonly string[]; startHalfMoves: number };

export type PreparationViews = {
    otb: PreparationView;
    online: PreparationView | null;
    both: PreparationView | null;
};

/** Latest `last_played` over all rows of a position's statistics, the `"*"` row included. */
function positionStatsLastPlayed(rows: readonly PositionStats[] | undefined): string | null {
    if (!rows || rows.length === 0) return null;
    let best: string | null = null;
    let bestKey = "";
    for (const row of rows) {
        if (rowGames(row) <= 0) continue;
        const key = dateOrderKey(row.last_played);
        if (key > bestKey) {
            best = row.last_played;
            bestKey = key;
        }
    }
    return best;
}

/**
 * Collects every unique `getBoardState` key across chapters of the user's colour, plus the
 * standard starting position for `total`.
 */
export function collectPreparationFens(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
): string[] {
    const userColor = userColorForOpponent(opponentColor);
    const fens = new Set<string>([INITIAL_BOARD_STATE]);
    for (const file of files) {
        const fileColor = indexedRepertoireColor(file);
        for (const chapter of file.chapters) {
            if (chapterOrientation(chapter.headers.orientation, fileColor) !== userColor) continue;
            for (const node of chapter.nodes) fens.add(node.boardState);
        }
    }
    return [...fens];
}

/**
 * Combines over-the-board and online batch statistics per position and move: counts are summed
 * and the later `last_played` wins.
 */
export function combinePreparationStats(
    otb: ReadonlyMap<string, readonly PositionStats[]>,
    online: ReadonlyMap<string, readonly PositionStats[]>,
): Map<string, PositionStats[]> {
    const combined = new Map<string, PositionStats[]>();
    const keys = new Set<string>([...otb.keys(), ...online.keys()]);
    for (const fen of keys) {
        combined.set(fen, mergePositionStats([otb.get(fen), online.get(fen)]));
    }
    return combined;
}

/** The name of the nearest named node at or above `index` in `nodes`, or `undefined`. */
export function nearestPositionName(
    nodes: readonly RepertoireChapterNode[],
    index: number,
): string | undefined {
    for (let at = index; at >= 0 && at < nodes.length; at = nodes[at].parent) {
        const node = nodes[at];
        // The root never carries a name (O1).
        if (node.parent < 0) return undefined;
        if (node.name !== undefined) return node.name;
    }
    return undefined;
}

/** Whether the chapter itself shows the whole way to the place by the first move `group`. */
function showsPath(graph: PreparationGraph, place: GraphOccurrence, group: MoveKey | null) {
    return place.group === group && graph.positions.get(place.root)!.predecessors.size === 0;
}

/** The place in the files a position is shown at: one that shows the way by `group`, if any. */
function placeIn(
    graph: PreparationGraph,
    { occurrences }: GraphPosition,
    group: MoveKey | null,
): GraphOccurrence {
    return occurrences.find((place) => showsPath(graph, place, group)) ?? occurrences[0];
}

/**
 * How a line or gap is shown: its chapter, and the moves of the chapter, or of another way by the
 * first move `group` when the chapter does not show one. The title (f-20261212-08, C6) is the
 * nearest named position at or above the place, else its game's title.
 */
function shownPlace(graph: PreparationGraph, place: GraphOccurrence, group: MoveKey | null) {
    const { workspaceKey, file, label, chapters } = graph.files[place.fileIndex];
    const chapter = chapters[place.chapterIndex];
    const node = chapter.nodes[place.nodeIndex];
    const name = nearestPositionName(chapter.nodes, place.nodeIndex);
    return {
        workspaceKey,
        file,
        label,
        chapter: chapter.chapter,
        chapterTitle: name !== undefined ? { name } : lineTitleOf(chapter.headers),
        path: node.path,
        boardState: node.boardState,
        ...(showsPath(graph, place, group)
            ? movesToNode(chapter.nodes, place.nodeIndex)
            : pathThrough(graph, node.boardState, group)),
    };
}

type Ranked = {
    chance: number;
    games: number;
    lastPlayed: string | null;
    group: MoveKey | null;
    place: GraphOccurrence;
};

/** Most likely first, then more games, then played later, then file, chapter and tree order. */
function compareRanked(a: Ranked, b: Ranked): number {
    if (a.chance !== b.chance) return b.chance - a.chance;
    if (a.games !== b.games) return b.games - a.games;
    const dateA = dateOrderKey(a.lastPlayed);
    const dateB = dateOrderKey(b.lastPlayed);
    if (dateA !== dateB) return dateA < dateB ? 1 : -1;
    return (
        a.place.fileIndex - b.place.fileIndex ||
        a.place.chapterIndex - b.place.chapterIndex ||
        a.place.nodeIndex - b.place.nodeIndex
    );
}

/** A first move last played this many years before another one at the same position is old. */
const OLD_FIRST_MOVE_YEARS = 5;

/** The opponent's first moves he has given up: he played another one there years later. */
function oldFirstMoves(
    graph: PreparationGraph,
    stats: ReadonlyMap<string, readonly PositionStats[]>,
): Set<MoveKey> {
    const old = new Set<MoveKey>();
    for (const [key, { parent, san, child }] of graph.groupMoves) {
        const rows = stats.get(parent) ?? [];
        const newest = latestGameYear(rows);
        const played = rows.filter((row) => row.move === san);
        const after = played.length > 0 || child === null ? played : (stats.get(child) ?? []);
        const own = latestGameYear(after);
        if (newest !== null && own !== null && newest - own >= OLD_FIRST_MOVE_YEARS) old.add(key);
    }
    return old;
}

/** What a view is computed with besides the opponent's statistics. */
export type PreparationModel = {
    choices?: DefenceChoices;
    /** The general frequencies; `null` while they are not known. */
    reference?: TreeStatistics | null;
    /** His games, to follow them through a move order the files do not hold. */
    games?: readonly OpponentGame[] | null;
};

/** His games per source, as the searches returned them. */
export type PreparationGames = {
    otb: readonly OpponentGame[];
    online: readonly OpponentGame[] | null;
};

const NO_PREPARATION_GAMES: PreparationGames = { otb: [], online: null };

/**
 * Computes one preparation view (lines, groups, gaps, total, played positions) from the indexed
 * repertoire files and one batch statistics map. A position counts as played, and an uncovered
 * move or a line without a reply as a gap, only when at least `minGames` selected games reached it;
 * `total` always counts every selected game.
 */
export function computePreparationView(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
    stats: ReadonlyMap<string, readonly PositionStats[]>,
    minGames: PreparationMinGames,
    { choices, reference = null, games = null }: PreparationModel = {},
): PreparationView {
    const { playedPositions, positionGames } = playedOf(stats, minGames);
    const graph = buildPreparationGraph(
        files,
        opponentColor,
        choices,
        games ? { games, played: playedPositions } : null,
    );
    return preparationViewOf(graph, stats, minGames, reference, playedPositions, positionGames);
}

/** The positions at least `minGames` selected games reached, with their counts. */
function playedOf(stats: ReadonlyMap<string, readonly PositionStats[]>, minGames: number) {
    const playedPositions = new Set<string>();
    const positionGames = new Map<string, number>();
    for (const [fen, rows] of stats) {
        const games = positionStatsGames(rows);
        if (games >= minGames) {
            playedPositions.add(fen);
            positionGames.set(fen, games);
        }
    }
    return { playedPositions, positionGames };
}

/** The share of his move at a position that his transpositions take back into the files. */
function bridgedShare(bridges: readonly GraphBridge[], san: string): number {
    let share = 0;
    for (const bridge of bridges) if (bridge.sans[0] === san) share += bridge.fraction;
    return Math.min(1, share);
}

function preparationViewOf(
    graph: PreparationGraph,
    stats: ReadonlyMap<string, readonly PositionStats[]>,
    minGames: PreparationMinGames,
    reference: TreeStatistics | null,
    playedPositions: Set<string>,
    positionGames: ReadonlyMap<string, number>,
): PreparationView {
    const { reach, moveShare } = preparationLikelihood(graph, stats, reference);
    const oldGroups = oldFirstMoves(graph, stats);
    const routes = playedRoutes(graph, playedPositions);
    const waysTo = playedFirstMoves(routes);
    const groupChance = (group: MoveKey | null): number => {
        const move = group === null ? undefined : graph.groupMoves.get(group);
        return move ? reach.get(move.parent)! * moveShare(move.parent, move.san) : 1;
    };
    // Shown where his games lead to it, then under a first move he still plays, then the likelier.
    const shownGroup = (boardState: string): MoveKey | null => {
        const played = waysTo.get(boardState);
        const rank = (group: MoveKey | null) => [
            played?.has(group) ? 1 : 0,
            group === null || !oldGroups.has(group) ? 1 : 0,
            group === null ? 0 : 1,
            groupChance(group),
        ];
        return [...graph.firstMoves.get(boardState)!.keys()].reduce((best, next) => {
            const [a, b] = [rank(best), rank(next)];
            const differing = a.findIndex((value, index) => value !== b[index]);
            return differing >= 0 && b[differing] > a[differing] ? next : best;
        });
    };

    const rankedLines: Ranked[] = [];
    /** A `noReply` gap names no move here: it is the last one of the line shown for it. */
    const rankedGaps: (Ranked & ({ kind: "uncovered"; move: string } | { kind: "noReply" }))[] = [];
    const transposed = new Map<string, MoveOrder>();
    for (const boardState of graph.order) {
        const games = positionGames.get(boardState);
        if (games === undefined) continue;
        const position = graph.positions.get(boardState)!;
        const group = shownGroup(boardState);
        if (routes.get(boardState)?.get(group)?.bridged === true) {
            transposed.set(boardState, pathThrough(graph, boardState, group, routes));
        }
        const place = placeIn(graph, position, group);
        const chance = reach.get(boardState)!;
        if (!outgoing(position).some(({ child }) => playedPositions.has(child))) {
            const lastPlayed = positionStatsLastPlayed(stats.get(boardState));
            const line = { group, place, games, lastPlayed, chance };
            rankedLines.push(line);
            // A line that ends on his move is a gap too. Where nothing leads to the position, no
            // move of his waits for a reply.
            if (
                position.userToMove &&
                position.covered.size === 0 &&
                position.predecessors.size > 0 &&
                !endsGame(boardState)
            ) {
                rankedGaps.push({ kind: "noReply", ...line });
            }
        }
        if (position.userToMove) continue;
        for (const row of stats.get(boardState) ?? []) {
            if (row.move === "*" || position.covered.has(row.move)) continue;
            // What his transpositions take back into the files is no gap.
            const kept = 1 - bridgedShare(position.bridges, row.move);
            const moveGames = Math.round(rowGames(row) * kept);
            if (moveGames < minGames) continue;
            rankedGaps.push({
                kind: "uncovered",
                move: row.move,
                group,
                place,
                games: moveGames,
                lastPlayed: row.last_played,
                chance: chance * moveShare(boardState, row.move) * kept,
            });
        }
    }
    rankedLines.sort(compareRanked);
    rankedGaps.sort(compareRanked);

    const lines = rankedLines.map(
        ({ group, place, games, lastPlayed, chance }): PreparationLine => {
            const shown = shownPlace(graph, place, group);
            const order = transposed.get(shown.boardState);
            return {
                ...shown,
                ...order,
                games,
                lastPlayed,
                chance,
                group,
                transposes: order !== undefined,
            };
        },
    );

    const linesOf = new Map<MoveKey | null, PreparationLine[]>();
    for (const line of lines) {
        const known = linesOf.get(line.group);
        if (known) known.push(line);
        else linesOf.set(line.group, [line]);
    }
    /** His row for a first move, at the position before it. */
    const firstMoveRow = (parent: string, san: string) =>
        stats.get(parent)?.find((row) => row.move === san);
    // A first move he played stays visible when all its lines are shown under another one.
    for (const [key, { parent, san, child }] of graph.groupMoves) {
        if (linesOf.has(key)) continue;
        const row = firstMoveRow(parent, san);
        const played =
            child !== null
                ? playedPositions.has(child)
                : row !== undefined && rowGames(row) >= minGames;
        if (played) linesOf.set(key, []);
    }
    const groups = [...linesOf].map(([key, groupLines]): PreparationGroup => {
        const belongs = (at: string) => waysTo.get(at)?.has(key) === true;
        const ends = new Set(
            lines
                .filter((line) => line.group === key || belongs(line.boardState))
                .map((line) => line.boardState),
        );
        const shared = {
            key,
            lines: groupLines,
            positions: groupPositions({ graph, playedPositions }, ends, belongs).size,
            chance: groupChance(key),
        };
        if (key === null) {
            return {
                ...shared,
                boardState: null,
                moves: [],
                startHalfMoves: 0,
                games: groupLines.reduce((sum, line) => sum + line.games, 0),
                lastPlayed: groupLines.reduce<string | null>(
                    (latest, line) =>
                        dateOrderKey(line.lastPlayed) > dateOrderKey(latest)
                            ? line.lastPlayed
                            : latest,
                    null,
                ),
            };
        }
        const { parent, san, child } = graph.groupMoves.get(key)!;
        if (child === null) {
            // His first move is not in the files: only his transpositions start with it.
            const before = pathThrough(graph, parent, null);
            const row = firstMoveRow(parent, san);
            return {
                ...shared,
                boardState: null,
                moves: [...before.moves, san],
                startHalfMoves: before.startHalfMoves,
                games: row ? rowGames(row) : 0,
                lastPlayed: row?.last_played ?? null,
            };
        }
        return {
            ...shared,
            boardState: child,
            ...pathThrough(graph, child, key),
            games: positionGames.get(child) ?? 0,
            lastPlayed: positionStatsLastPlayed(stats.get(child)),
        };
    });
    groups.sort((a, b) => b.chance - a.chance);

    return {
        graph,
        reach,
        lines,
        groups,
        gaps: rankedGaps.map((gap): PreparationGap => {
            const { kind, games, lastPlayed, chance } = gap;
            const shown = shownPlace(graph, gap.place, gap.group);
            const figures = { games, lastPlayed, chance };
            if (kind === "uncovered") return { kind, ...shown, move: gap.move, ...figures };
            // His own move order, so the move named is one he played.
            const line = { ...shown, ...transposed.get(shown.boardState) };
            return {
                kind,
                ...line,
                moves: line.moves.slice(0, -1),
                move: line.moves[line.moves.length - 1],
                ...figures,
            };
        }),
        total: positionStatsGames(stats.get(INITIAL_BOARD_STATE)),
        playedPositions,
        oldGroups,
        transposed,
    };
}

/** What the ticks train in a view (`selectPreparation`). */
export function preparationSelection(
    view: PreparationView,
    ticks: PreparationTicks,
): PreparationSelection {
    return selectPreparation(
        {
            graph: view.graph,
            playedPositions: view.playedPositions,
            linePositions: view.lines.map((line) => line.boardState),
            oldGroups: view.oldGroups,
        },
        ticks,
    );
}

/**
 * Derives the three source views (over the board, online, both) from the two fetched statistics
 * maps and his games of each source, without triggering any additional search.
 */
export function computePreparationViews(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
    otbStats: ReadonlyMap<string, readonly PositionStats[]>,
    onlineStats: ReadonlyMap<string, readonly PositionStats[]> | null,
    minGames: PreparationMinGames,
    { choices, reference = null }: Omit<PreparationModel, "games"> = {},
    games: PreparationGames = NO_PREPARATION_GAMES,
): PreparationViews {
    const view = (
        stats: ReadonlyMap<string, readonly PositionStats[]>,
        ofSource: readonly OpponentGame[],
    ) =>
        computePreparationView(files, opponentColor, stats, minGames, {
            choices,
            reference,
            games: ofSource,
        });
    if (!onlineStats) return { otb: view(otbStats, games.otb), online: null, both: null };
    const online = games.online ?? [];
    return {
        otb: view(otbStats, games.otb),
        online: view(onlineStats, online),
        both: view(combinePreparationStats(otbStats, onlineStats), [...games.otb, ...online]),
    };
}

/** `paused`: the colour's chapters exist, but their training is paused (`trainingPause.ts`). */
export type EmptyRepertoireReason = "no-workspace" | "no-files" | "no-color-chapters" | "paused";

/** One source of the opponent's games: a database and the opponent's player id in it. */
export type PreparationRunSource = { file: DatabaseHandle; playerId: number };

export type PreparationRunResult =
    | {
          kind: "empty-repertoire";
          reason: EmptyRepertoireReason;
          /** The indexed repertoire files, so chapters without a color can still be named. */
          files?: readonly IndexedRepertoireFile[];
      }
    | { kind: "repertoire-failed" }
    | { kind: "search-failed"; error: unknown }
    | {
          kind: "ready";
          /** The searched period. */
          period: OpponentPeriod;
          files: readonly IndexedRepertoireFile[];
          partial: boolean;
          /** `RepertoireSnapshot.signature` of the files read. */
          repertoireSignature: string | null;
          otbStats: Map<string, PositionStats[]>;
          onlineStats: Map<string, PositionStats[]> | null;
          /** His games of each source; `online` is `null` with the online statistics. */
          games: PreparationGames;
          onlineFailed: boolean;
          views: PreparationViews;
      };

/** Computes the start date string for a period preset, matching the Openings tab. */
export function preparationStartDate(period: OpponentPeriod): string | null {
    if (period === null) return null;
    return dayjs().subtract(period, "year").format("YYYY.MM.DD");
}

function buildFilter(
    playerId: number,
    opponentColor: PreparationColor,
    startDate: string | null,
): PositionStatsFilter {
    return {
        player1: opponentColor === "white" ? playerId : null,
        player2: opponentColor === "black" ? playerId : null,
        startDate,
        includeUnknownResults: true,
    };
}

/** "Nakamura" for "Nakamura, Hikaru"; empty without a name. */
export function opponentShortName(name: string | null | undefined): string {
    return name?.split(",")[0].trim() ?? "";
}

/** A finished search as the preparation that is kept, without general frequencies yet. */
export function storedPreparation({
    result,
    identity,
    databases,
    opponentName,
    settings,
    id = crypto.randomUUID(),
}: {
    result: Extract<PreparationRunResult, { kind: "ready" }>;
    identity: PreparationIdentity;
    /** `preparationDatabasesKey` as it was before the search. */
    databases: string | null;
    opponentName: string;
    /** The settings the search was asked with. */
    settings: PreparationSettings;
    /** The id of the preparation this one replaces after its inputs changed. */
    id?: string;
}): StoredOpponentPreparation {
    const { period: requestedPeriod, ...model } = settings;
    return {
        id,
        identityKey: preparationIdentityKey(identity),
        inputs: { repertoireSignature: result.repertoireSignature, databases },
        cardDatabaseKey: identity.cardDatabaseKey,
        playerId: identity.playerId,
        opponentName,
        opponentColor: identity.opponentColor,
        period: result.period,
        requestedPeriod,
        ...model,
        reference: { status: "none" },
        views: result.views,
        stats: { otb: result.otbStats, online: result.onlineStats },
        games: result.games,
        files: result.files,
        partial: result.partial,
        onlineFailed: result.onlineFailed,
    };
}

/** The stored preparation with other settings or frequencies, recomputed under the same id. */
export function withPreparationModel(
    preparation: StoredOpponentPreparation,
    change: Partial<
        Pick<
            StoredOpponentPreparation,
            "source" | "minGames" | "scope" | "minutes" | "choices" | "ticks" | "reference"
        >
    >,
): StoredOpponentPreparation {
    const next = { ...preparation, ...change };
    const counts = referenceCounts(next.reference);
    if (
        next.minGames === preparation.minGames &&
        next.choices === preparation.choices &&
        counts === referenceCounts(preparation.reference)
    ) {
        return next;
    }
    return {
        ...next,
        views: computePreparationViews(
            next.files,
            next.opponentColor,
            next.stats.otb,
            next.stats.online,
            next.minGames,
            { choices: next.choices, reference: counts },
            next.games,
        ),
    };
}

function referenceCounts(reference: PreparationReference): TreeStatistics | null {
    return reference.status === "ready" ? reference.counts : null;
}

/**
 * The opponent preparation as the Preparation tab computes it, headless: the repertoire index is
 * brought up to date, the positions of the player's chapters for the colour are searched in the
 * opponent's database (and the linked online database, when given), and the views are computed.
 * Returns `null` once `signal` is aborted. A failed search of the first source aborts the
 * second; a failed online search keeps the first source's lines and says so. `readOnly` never
 * builds a search index (the Coach's preparation, step 18 G): an unindexed database then fails
 * the search with the `not-indexed` category.
 */
export async function runOpponentPreparation({
    workspace,
    otb,
    online,
    opponentColor,
    period,
    minGames,
    choices,
    signal,
    readOnly = false,
    onSearching,
}: {
    workspace: FileWorkspaceHandle;
    otb: PreparationRunSource;
    online: PreparationRunSource | null;
    opponentColor: PreparationColor;
    period: PreparationPeriod;
    minGames: PreparationMinGames;
    choices?: DefenceChoices;
    signal: AbortSignal;
    readOnly?: boolean;
    /** Called once the searches start, with the first source's progress id. */
    onSearching?: (progressId: string) => void;
}): Promise<PreparationRunResult | null> {
    await refreshRepertoireIndex(workspace);
    if (signal.aborted) return null;

    const snapshot = readRepertoireIndex(workspace);
    if (!snapshot) return { kind: "repertoire-failed" };

    const userColor = userColorForOpponent(opponentColor);
    const hasChapterFor = (files: readonly IndexedRepertoireFile[]) =>
        files.some((indexedFile) =>
            indexedFile.chapters.some(
                (chapter) =>
                    chapterOrientation(
                        chapter.headers.orientation,
                        indexedRepertoireColor(indexedFile),
                    ) === userColor,
            ),
        );
    // A read failure is judged on every chapter, paused or not; paused chapters then stay out.
    const hasMatchingChapter = hasChapterFor(snapshot.files);
    if (snapshot.partialReason === "listing-failed" || (snapshot.partial && !hasMatchingChapter)) {
        return { kind: "repertoire-failed" };
    }
    if (snapshot.files.length === 0) return { kind: "empty-repertoire", reason: "no-files" };
    if (!hasMatchingChapter) {
        return { kind: "empty-repertoire", reason: "no-color-chapters", files: snapshot.files };
    }
    const files = snapshot.files.flatMap((file) => withoutPausedChapters(file) ?? []);
    if (!hasChapterFor(files)) return { kind: "empty-repertoire", reason: "paused" };

    const fens = collectPreparationFens(files, opponentColor);
    const windows: readonly OpponentPeriod[] = period === "auto" ? AUTO_PERIODS : [period];
    for (const window of windows) {
        const found = await searchPeriod({
            fens,
            otb,
            online,
            opponentColor,
            startDate: preparationStartDate(window),
            signal,
            readOnly,
            onSearching,
        });
        if (found === null || "error" in found) {
            return found && { kind: "search-failed", error: found.error };
        }
        const { otbStats, onlineStats, games, onlineFailed } = found;
        const total =
            positionStatsGames(otbStats.get(INITIAL_BOARD_STATE)) +
            positionStatsGames(onlineStats?.get(INITIAL_BOARD_STATE));
        if (total < AUTO_PERIOD_MIN_GAMES && window !== windows.at(-1)) continue;
        return {
            kind: "ready",
            period: window,
            files,
            partial: snapshot.partial,
            repertoireSignature: snapshot.signature,
            otbStats,
            onlineStats,
            games,
            onlineFailed,
            views: computePreparationViews(
                files,
                opponentColor,
                otbStats,
                onlineStats,
                minGames,
                { choices },
                games,
            ),
        };
    }
    throw new Error("unreachable: the last period is always taken");
}

type PeriodSearch =
    | {
          otbStats: Map<string, PositionStats[]>;
          onlineStats: Map<string, PositionStats[]> | null;
          games: PreparationGames;
          onlineFailed: boolean;
      }
    | { error: unknown };

/**
 * One source's statistics and games, searched side by side under `controller`: when one fails, the
 * other is aborted and the failure is thrown.
 */
async function searchSource(
    source: PreparationRunSource & { fens: readonly string[] },
    filter: PositionStatsFilter,
    controller: AbortController,
    progressId: string,
    readOnly: boolean,
): Promise<{ stats: Map<string, PositionStats[]>; games: OpponentGame[] }> {
    const abortOnFailure = <T>(promise: Promise<T>) =>
        promise.catch((error: unknown) => {
            controller.abort();
            throw error;
        });
    const [stats, games] = await Promise.all([
        abortOnFailure(
            fetchBatchStatistics(
                source.fens,
                source.file,
                filter,
                controller.signal,
                progressId,
                readOnly,
            ),
        ),
        abortOnFailure(fetchOpponentGames(source.file, filter, controller.signal, readOnly)),
    ]);
    return { stats, games };
}

/** Searches both sources from `startDate` on; `null` once `signal` is aborted. */
async function searchPeriod({
    fens,
    otb,
    online,
    opponentColor,
    startDate,
    signal,
    readOnly,
    onSearching,
}: {
    fens: readonly string[];
    otb: PreparationRunSource;
    online: PreparationRunSource | null;
    opponentColor: PreparationColor;
    startDate: string | null;
    signal: AbortSignal;
    readOnly: boolean;
    onSearching?: (progressId: string) => void;
}): Promise<PeriodSearch | null> {
    if (signal.aborted) return null;
    const otbController = new AbortController();
    const otbProgressId = `opponent-prep:${crypto.randomUUID()}`;
    const onlineController = online ? new AbortController() : null;
    const onAbort = () => {
        otbController.abort();
        onlineController?.abort();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
        onSearching?.(otbProgressId);
        const otbPromise = searchSource(
            { ...otb, fens },
            buildFilter(otb.playerId, opponentColor, startDate),
            otbController,
            otbProgressId,
            readOnly,
        );
        const onlinePromise =
            online && onlineController
                ? searchSource(
                      { ...online, fens },
                      buildFilter(online.playerId, opponentColor, startDate),
                      onlineController,
                      `opponent-prep-online:${crypto.randomUUID()}`,
                      readOnly,
                  ).then(
                      (found) => ({ ok: true as const, found }),
                      (error: unknown) => ({ ok: false as const, error }),
                  )
                : null;

        let otbFound: { stats: Map<string, PositionStats[]>; games: OpponentGame[] };
        try {
            otbFound = await otbPromise;
        } catch (error) {
            // A failure of the first source aborts the same run's online search.
            onlineController?.abort();
            return signal.aborted ? null : { error };
        }
        if (signal.aborted) return null;

        let onlineFound: { stats: Map<string, PositionStats[]>; games: OpponentGame[] } | null =
            null;
        let onlineFailed = false;
        if (onlinePromise) {
            const onlineResult = await onlinePromise;
            if (signal.aborted) return null;
            if (onlineResult.ok) onlineFound = onlineResult.found;
            else onlineFailed = true;
        }
        return {
            otbStats: otbFound.stats,
            onlineStats: onlineFound?.stats ?? null,
            games: { otb: otbFound.games, online: onlineFound?.games ?? null },
            onlineFailed,
        };
    } finally {
        signal.removeEventListener("abort", onAbort);
    }
}
