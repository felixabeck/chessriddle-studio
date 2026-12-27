import type {
    DatabaseHandle,
    MoveCounts,
    PositionCountsForFen,
    PositionStats,
    PositionStatsFilter,
    RecentGame,
} from "@/bindings";
import { tauri } from "@/platform/tauri";
import { createOpenVariationCheck, type OpenVariationCheck } from "@/state/openVariations";
import { positionFromFen } from "./chessops";
import { isPrefix } from "./misc";
import { dateOrderKey } from "./pgnDate";
import type { Position } from "./practicePosition";
import { validWeight } from "./practicePosition";
import { isInPracticeScope, isUserToMove } from "./practiceScope";
import {
    boardStateAfterMove,
    getNodeAtPath,
    getResolvedPathLength,
    isOwnMistake,
    isTrainedMove,
    repertoireNodes,
    type TreeNode,
    getBoardState,
} from "./treeReducer";

export type PositionMove = {
    san: string;
    games: number;
    totalGames: number;
    frequency: number;
    white: number;
    draw: number;
    black: number;
    inRepertoire: boolean;
    /** Absent while the coverage shown does not know the move yet (added during an update). */
    coverage: number | undefined;
    path: number[];
};

function positionMovesFromCounts(openings: MoveCounts[]) {
    const summary = openings.find((op) => op.move === "*");
    const moves = openings
        .filter((op) => op.move !== "*")
        .map((op) => ({
            move: op.move,
            white: op.white,
            draw: op.draw,
            black: op.black,
        }));
    const gamesEndingHere = summary ? summary.white + summary.draw + summary.black : 0;
    const gamesContinuing = moves.reduce((acc, m) => acc + m.white + m.draw + m.black, 0);
    return { moves, total: gamesEndingHere + gamesContinuing };
}

export const RECENT_GAMES_LIMIT = 10;

export function compareRecentGames(a: RecentGame, b: RecentGame): number {
    const dateA = dateOrderKey(a.date);
    const dateB = dateOrderKey(b.date);
    if (dateA !== dateB) return dateB > dateA ? 1 : -1;
    return b.game_id - a.game_id;
}

/**
 * Merges `PositionStats` rows across multiple sources by move SAN: counts (`white`, `draw`,
 * `black`, `unknown`), `year_counts` and `rating_bands` are summed, the later `last_played` wins,
 * and `recent` keeps the newest `RECENT_GAMES_LIMIT` entries.
 */
export function mergePositionStats(
    lists: Iterable<readonly PositionStats[] | undefined>,
): PositionStats[] {
    const moves = new Map<string, PositionStats>();
    for (const openings of lists) {
        if (!openings) continue;
        for (const row of openings) {
            const merged = moves.get(row.move);
            if (!merged) {
                moves.set(row.move, {
                    ...row,
                    year_counts: row.year_counts.map((y) => ({ ...y })),
                    rating_bands: row.rating_bands.map((band) => ({ ...band })),
                    recent: row.recent
                        .map((game) => ({ ...game }))
                        .sort(compareRecentGames)
                        .slice(0, RECENT_GAMES_LIMIT),
                });
                continue;
            }
            merged.white += row.white;
            merged.draw += row.draw;
            merged.black += row.black;
            merged.unknown += row.unknown;
            if (dateOrderKey(row.last_played) > dateOrderKey(merged.last_played)) {
                merged.last_played = row.last_played;
            }
            for (const { year, count } of row.year_counts) {
                const existing = merged.year_counts.find((entry) => entry.year === year);
                if (existing) existing.count += count;
                else merged.year_counts.push({ year, count });
            }
            merged.year_counts.sort((a, b) => a.year - b.year);
            for (const band of row.rating_bands) {
                const existing = merged.rating_bands.find(
                    (entry) => entry.min_elo === band.min_elo,
                );
                if (existing) {
                    existing.white += band.white;
                    existing.draw += band.draw;
                    existing.black += band.black;
                    existing.white_expected += band.white_expected;
                } else merged.rating_bands.push({ ...band });
            }
            merged.rating_bands.sort((a, b) => a.min_elo - b.min_elo);
            merged.recent.push(...row.recent.map((game) => ({ ...game })));
            merged.recent.sort(compareRecentGames);
            if (merged.recent.length > RECENT_GAMES_LIMIT) {
                merged.recent.length = RECENT_GAMES_LIMIT;
            }
        }
    }
    return [...moves.values()];
}

export type TreeStatisticsEntry = {
    moves: { move: string; white: number; draw: number; black: number }[];
    total: number;
};

export type TreeStatistics = Map<string, TreeStatisticsEntry>;

const REACH_WEIGHT_SIGNIFICANT_DIGITS = 4;

function moveGames(move: { white: number; draw: number; black: number }): number {
    return move.white + move.draw + move.black;
}

/**
 * The board states a tree's statistics need: the positions on the path to Start and every position
 * below Start (the whole tree without a Start).
 */
export function collectStatisticsFens(
    root: TreeNode,
    startPath: number[],
    signal?: AbortSignal,
): string[] {
    const fenSet = new Set<string>();
    let node = root;
    fenSet.add(getBoardState(node.fen));
    const resolved = getResolvedPathLength(root, startPath);
    for (let i = 0; i < resolved; i++) {
        if (signal?.aborted) throw new DOMException("Cancellation", "AbortError");
        node = node.children[startPath[i]];
        fenSet.add(getBoardState(node.fen));
    }

    const startNode = startPath.length > 0 ? getNodeAtPath(root, startPath) : root;
    const stack: TreeNode[] = [startNode];
    while (stack.length > 0) {
        if (signal?.aborted) throw new DOMException("Cancellation", "AbortError");
        const current = stack.pop()!;
        fenSet.add(getBoardState(current.fen));
        for (const child of current.children) stack.push(child);
    }
    return [...fenSet];
}

export async function fetchBatchStatistics(
    fenList: readonly string[],
    dbPath: DatabaseHandle,
    filter: PositionStatsFilter | null,
    signal?: AbortSignal,
    progressId?: string,
    /** Never build a search index: an unindexed database is refused with `not-indexed`. */
    readOnly = false,
): Promise<Map<string, PositionStats[]>> {
    const cache = new Map<string, PositionStats[]>();
    if (fenList.length > 0) {
        const results = await tauri.searchPositionsStats(
            dbPath,
            [...fenList],
            filter,
            readOnly,
            progressId ?? `coverage-calc:${crypto.randomUUID()}`,
            { signal },
        );
        for (const { fen, openings } of results) cache.set(fen, openings);
    }
    return cache;
}

/**
 * The compact entries (moves with results, total) of the given positions, from the native counts
 * that survive a restart (`searchPositionsCounts`): only positions the reference database or its
 * sidecar changed for, or never asked before, are scanned.
 */
export async function fetchBatchCounts(
    fenList: readonly string[],
    dbPath: DatabaseHandle,
    signal?: AbortSignal,
    progressId?: string,
): Promise<TreeStatistics> {
    if (fenList.length === 0) return new Map();
    return treeStatisticsFromCounts(
        await tauri.searchPositionsCounts(
            dbPath,
            [...fenList],
            progressId ?? `coverage-calc:${crypto.randomUUID()}`,
            { signal },
        ),
    );
}

/** The compact entries (moves with results, total) of a counts reply. */
export function treeStatisticsFromCounts(results: readonly PositionCountsForFen[]): TreeStatistics {
    const cache: TreeStatistics = new Map();
    for (const { fen, moves } of results) cache.set(fen, positionMovesFromCounts(moves));
    return cache;
}

/**
 * How often `san` is played at a position by its recorded games. Without recorded games each of the
 * repertoire's `replies` counts the same; a move they lack counts as one game, so the shares of one
 * position can add up to more than 1.
 */
export function recordedMoveShare(
    entry: TreeStatisticsEntry | undefined,
    san: string | null,
    replies: number,
): number {
    const recorded = entry?.moves ?? [];
    const recordedTotal = recorded.reduce((sum, move) => sum + moveGames(move), 0);
    if (recordedTotal <= 0) return replies > 0 ? 1 / replies : 0;
    const recordedMove = san ? recorded.find((move) => move.move === san) : undefined;
    if (!recordedMove) return 1 / recordedTotal;
    return moveGames(recordedMove) / recordedTotal;
}

function opponentMoveFrequency(parent: TreeNode, child: TreeNode, stats: TreeStatistics): number {
    return recordedMoveShare(
        stats.get(getBoardState(parent.fen)),
        child.san,
        parent.children.length,
    );
}

function childReach(
    parent: TreeNode,
    child: TreeNode,
    reach: number,
    color: "white" | "black",
    stats: TreeStatistics,
): number {
    return isUserToMove(parent.halfMoves, color)
        ? reach
        : reach * opponentMoveFrequency(parent, child, stats);
}

export function roundReachWeight(value: number): number {
    const capped = Math.min(1, value);
    if (!Number.isFinite(capped) || capped <= 0) return capped;
    return Number.parseFloat(capped.toPrecision(REACH_WEIGHT_SIGNIFICANT_DIGITS));
}

/**
 * Reach of each in-scope board state from the reference statistics; an own move marked as a mistake
 * is not played and one whose training is paused is not asked, so nothing is reached through them. Null when Start does not resolve. Keys are `getBoardState`; values are capped at 1 and rounded to four significant digits.
 */
export function computeReachWeights(
    root: TreeNode,
    color: "white" | "black",
    startPath: number[],
    stats: TreeStatistics,
): Map<string, number> | null {
    if (getResolvedPathLength(root, startPath) !== startPath.length) return null;

    const sums = new Map<string, number>();
    const addIfInScope = (node: TreeNode, path: number[], reach: number) => {
        if (!isInPracticeScope(path, startPath)) return;
        const key = getBoardState(node.fen);
        sums.set(key, (sums.get(key) ?? 0) + reach);
    };

    let node = root;
    let reach = 1;
    addIfInScope(node, [], reach);
    for (let i = 0; i < startPath.length; i++) {
        const child = node.children[startPath[i]];
        if (!isTrainedMove(node, child, color)) return new Map();
        reach = childReach(node, child, reach, color, stats);
        node = child;
        addIfInScope(node, startPath.slice(0, i + 1), reach);
    }

    const walkSubtree = (current: TreeNode, path: number[], currentReach: number) => {
        for (let i = 0; i < current.children.length; i++) {
            const child = current.children[i];
            if (!isTrainedMove(current, child, color)) continue;
            const nextReach = childReach(current, child, currentReach, color, stats);
            const childPath = [...path, i];
            addIfInScope(child, childPath, nextReach);
            walkSubtree(child, childPath, nextReach);
        }
    };
    walkSubtree(node, startPath, reach);

    const weights = new Map<string, number>();
    for (const [key, sum] of sums) weights.set(key, roundReachWeight(sum));
    return weights;
}

function replacementReachWeight(
    position: Position,
    weights: Map<string, number>,
): number | undefined {
    if (position.outOfScope) return undefined;
    const computed = validWeight(weights.get(getBoardState(position.fen)));
    const stored = validWeight(position.weight);
    if (computed === undefined || stored === computed) return undefined;
    return computed;
}

/** True when applyReachWeights would write at least one card. */
export function reachWeightsChange(
    positions: readonly Position[],
    weights: Map<string, number>,
): boolean {
    return positions.some((position) => replacementReachWeight(position, weights) !== undefined);
}

/** Writes computed weights onto in-scope cards. Returns null when every stored weight is unchanged. */
export function applyReachWeights(
    positions: readonly Position[],
    weights: Map<string, number>,
): Position[] | null {
    let changed = false;
    const next = positions.map((position) => {
        const computed = replacementReachWeight(position, weights);
        if (computed === undefined) return position;
        changed = true;
        return { ...position, weight: computed };
    });
    return changed ? next : null;
}

/**
 * The moves the repertoire holds per board state under Start, as coverage reads them: move to the
 * position it leads to. Own moves marked as mistakes and the lines below them are not held; the same
 * position reached by a line without such a mark is.
 */
export function repertoireStateMoves(
    root: TreeNode,
    color: "white" | "black",
    startPath: readonly number[],
): Map<string, Map<string, string>> {
    const start = [...startPath];
    const stateMoves = new Map<string, Map<string, string>>();
    for (const { node, position } of repertoireNodes(root, color)) {
        if (!isPrefix(start, position)) continue;
        for (const child of node.children) {
            if (!child.san || isOwnMistake(node, child, color)) continue;
            const boardState = getBoardState(node.fen);
            let moves = stateMoves.get(boardState);
            if (!moves) stateMoves.set(boardState, (moves = new Map()));
            moves.set(child.san, getBoardState(child.fen));
        }
    }
    return stateMoves;
}

/** The position a move at `boardFen` leads to in the tree, or undefined when the tree lacks it. */
type HeldMoveTarget = (boardFen: string, san: string) => string | undefined;

/**
 * The position each move leads to where the tree holds it: the move's own node, or else, for a move
 * the tree holds no node of, the position it leads to when that position stands in the tree after
 * another move order (a transposition, f-20261212-13).
 */
function heldMoveTargets(stateMoves: Map<string, Map<string, string>>): HeldMoveTarget {
    const positions = new Set<string>(stateMoves.keys());
    for (const children of stateMoves.values()) {
        for (const child of children.values()) positions.add(child);
    }
    return (boardFen, san) => {
        const own = stateMoves.get(boardFen)?.get(san);
        if (own !== undefined) return own;
        const after = boardStateAfterMove(boardFen, san);
        return after !== null && positions.has(after) ? after : undefined;
    };
}

/** What the coverage knows about one position. */
export type PositionGap = {
    coverage: number;
    /**
     * Games of the most played opponent move without an answer, or of the position itself when the
     * user is to move there and holds no reply.
     */
    missing: number;
    /** That opponent move; absent at the user's own turn and without a gap. */
    missingMove?: string;
};

/** Whether the game is over at a position (mate, stalemate): a line that ends there needs no reply. */
export function endsGame(boardState: string): boolean {
    const [position] = positionFromFen(boardState);
    return position?.isEnd() === true;
}

/**
 * Compute coverage and missing games for a single `getBoardState` key.
 * Recurses into child keys (which must already be in dbCache and stateMoves).
 * Results are stored in a Map so each key is processed only once.
 */
function computeCoverageForFen(
    boardFen: string,
    dbCache: TreeStatistics,
    stateMoves: Map<string, Map<string, string>>,
    heldTarget: HeldMoveTarget,
    orientation: "white" | "black",
    minGames: number,
    memo: Map<string, PositionGap>,
): PositionGap {
    const cached = memo.get(boardFen);
    if (cached) return cached;
    // Board-state keys drop the clocks, so a repetition line maps a position back onto one still
    // on the call stack. Seed the memo with the neutral result before recursing so that re-entry
    // terminates; every exit below overwrites it with the real value.
    memo.set(boardFen, { coverage: 1, missing: 0 });

    const dbData = dbCache.get(boardFen);
    const moves = dbData?.moves ?? [];
    const total = dbData?.total ?? 0;

    if (total < minGames) {
        const res = { coverage: 1, missing: 0 };
        memo.set(boardFen, res);
        return res;
    }

    const sideToMove = boardFen.split(" ")[1]; // "w" or "b"
    const isUserTurn = sideToMove === orientation[0];

    if (isUserTurn) {
        const childFenMap = stateMoves.get(boardFen);
        if (!childFenMap || childFenMap.size === 0) {
            const res = endsGame(boardFen)
                ? { coverage: 1, missing: 0 }
                : { coverage: 0, missing: total };
            memo.set(boardFen, res);
            return res;
        }
        let maxCoverage = 0;
        for (const childFen of childFenMap.values()) {
            const child = computeCoverageForFen(
                childFen,
                dbCache,
                stateMoves,
                heldTarget,
                orientation,
                minGames,
                memo,
            );
            maxCoverage = Math.max(maxCoverage, child.coverage);
        }
        const res = { coverage: maxCoverage, missing: 0 };
        memo.set(boardFen, res);
        return res;
    } else {
        // Opponent's turn
        const significant = moves.filter((m) => m.white + m.draw + m.black >= minGames);
        const sigTotal = significant.reduce((sum, m) => sum + m.white + m.draw + m.black, 0);
        if (sigTotal === 0) {
            const res = { coverage: 1, missing: 0 };
            memo.set(boardFen, res);
            return res;
        }
        let weighted = 0;
        let maxMissing = 0;
        let missingMove: string | undefined;
        let fullyCovered = true;
        for (const m of significant) {
            const freq = (m.white + m.draw + m.black) / sigTotal;
            const childFen = heldTarget(boardFen, m.move);
            if (childFen) {
                const child = computeCoverageForFen(
                    childFen,
                    dbCache,
                    stateMoves,
                    heldTarget,
                    orientation,
                    minGames,
                    memo,
                );
                weighted += freq * child.coverage;
                if (child.coverage !== 1) fullyCovered = false;
            } else {
                fullyCovered = false;
                if (m.white + m.draw + m.black > maxMissing) {
                    maxMissing = m.white + m.draw + m.black;
                    missingMove = m.move;
                }
            }
        }
        const res = { coverage: fullyCovered ? 1 : weighted, missing: maxMissing, missingMove };
        memo.set(boardFen, res);
        return res;
    }
}

/**
 * Walk the actual tree and build the path‑keyed maps needed by the UI. The lines of own moves marked
 * as mistakes have no entry: they have no coverage, and no gap is searched inside them.
 */
function buildPathMaps(
    root: TreeNode,
    userColor: "white" | "black",
    startPath: number[],
    fenCoverageCache: PositionCoverage,
    dbCache: TreeStatistics,
): {
    coverageMap: Map<string, number>;
    gamesMap: Map<string, number>;
    missingGamesMap: Map<string, number>;
    missingMovesMap: Map<string, string>;
    dbMovesMap: TreeStatistics;
} {
    const coverageMap = new Map<string, number>();
    const gamesMap = new Map<string, number>();
    const missingGamesMap = new Map<string, number>();
    const missingMovesMap = new Map<string, string>();
    const dbMovesMap: TreeStatistics = new Map();

    // From the root, as `repertoireStateMoves`: a Start inside such a line has no figures either.
    for (const { node, position: path } of repertoireNodes(root, userColor)) {
        if (!isPrefix(startPath, path)) continue;
        const boardFen = getBoardState(node.fen);
        const fenData = fenCoverageCache.get(boardFen);
        if (fenData) {
            const key = path.join(",");
            coverageMap.set(key, fenData.coverage);
            missingGamesMap.set(key, fenData.missing);
            if (fenData.missingMove !== undefined) missingMovesMap.set(key, fenData.missingMove);
        }
        const dbData = dbCache.get(boardFen);
        if (dbData) {
            const key = path.join(",");
            gamesMap.set(key, dbData.total);
            if (!dbMovesMap.has(boardFen)) {
                dbMovesMap.set(boardFen, dbData);
            }
        }
    }

    return { coverageMap, gamesMap, missingGamesMap, missingMovesMap, dbMovesMap };
}

export type TreeCoverage = {
    coverageMap: Map<string, number>;
    gamesMap: Map<string, number>;
    missingGamesMap: Map<string, number>;
    /** The opponent move behind a path's missing games (`PositionGap.missingMove`). */
    missingMovesMap: Map<string, string>;
    dbMovesMap: TreeStatistics;
};

/** Coverage and missing games per board state (`getBoardState`), independent of tree paths. */
export type PositionCoverage = ReadonlyMap<string, PositionGap>;

/**
 * The coverage of every position the statistics hold, given the tree's moves per position
 * (`stateMoves`). Keyed by board state, so it can be laid over a later version of the tree
 * (`coverageOverTree`): positions it holds keep their figures, new ones have none.
 */
export function coverageByPosition(
    userColor: "white" | "black",
    dbCache: TreeStatistics,
    minGames: number,
    stateMoves: Map<string, Map<string, string>>,
): PositionCoverage {
    const memo = new Map<string, PositionGap>();
    const heldTarget = heldMoveTargets(stateMoves);
    for (const fen of dbCache.keys()) {
        computeCoverageForFen(fen, dbCache, stateMoves, heldTarget, userColor, minGames, memo);
    }
    return memo;
}

/**
 * The path-keyed coverage, games and gap figures of `root` from per-position coverage and the
 * statistics it was computed from. A node whose position neither holds has no entry, nor has one on
 * a line of `userColor`'s own marked mistakes.
 */
export function coverageOverTree(
    root: TreeNode,
    userColor: "white" | "black",
    startPath: number[],
    byPosition: PositionCoverage,
    dbCache: TreeStatistics,
): TreeCoverage {
    const pathMaps = buildPathMaps(root, userColor, startPath, byPosition, dbCache);
    // Path-to-Start frequencies live in the cache for reach weights. Coverage maps stay Start-only.
    for (const [fen, data] of dbCache) {
        if (!pathMaps.dbMovesMap.has(fen)) pathMaps.dbMovesMap.set(fen, data);
    }
    return pathMaps;
}

/**
 * Coverage, games and gap figures of a tree from the reference statistics of its positions
 * (`collectStatisticsFens`). A position without an entry counts as having no games.
 */
export function coverageFromStatistics(
    root: TreeNode,
    userColor: "white" | "black",
    dbCache: TreeStatistics,
    minGames: number,
    startPath: number[],
    stateMoves: Map<string, Map<string, string>>,
): TreeCoverage {
    return coverageOverTree(
        root,
        userColor,
        startPath,
        coverageByPosition(userColor, dbCache, minGames, stateMoves),
        dbCache,
    );
}

/**
 * Whether an answer is missing at this very node: an opponent move nobody answered, or the end of a
 * line at the user's turn, where replies marked as mistakes are no answer. A node without missing games is no gap, though its coverage is below 1:
 * its replies are held, and what is open lies further on, also after another move order.
 */
function isGapNode(node: TreeNode, userColor: "white" | "black", missing: number): boolean {
    return (
        missing > 0 &&
        (!isUserToMove(node.halfMoves, userColor) ||
            node.children.every((child) => isOwnMistake(node, child, userColor)))
    );
}

/**
 * The first gap below `startPath`, in tree order. A line of own marked mistakes is never entered: it
 * has no entry in the maps (`coverageOverTree`), so it counts as played in too few games.
 */
export function findNextGap(
    root: TreeNode,
    startPath: number[],
    userColor: "white" | "black",
    coverageMap: Map<string, number>,
    gamesMap: Map<string, number>,
    missingGamesMap: Map<string, number>,
    minGames: number,
): number[] | null {
    const startNode = getNodeAtPath(root, startPath);

    function findNextInSubtree(node: TreeNode, path: number[]): number[] | null {
        const pathKey = path.join(",");
        const coverage = coverageMap.get(pathKey) ?? 0;
        const games = gamesMap.get(pathKey) ?? 0;

        if (coverage >= 1 || games < minGames) {
            return null;
        }

        for (let i = 0; i < node.children.length; i++) {
            const result = findNextInSubtree(node.children[i], [...path, i]);
            if (result) return result;
        }

        return path.length > startPath.length &&
            isGapNode(node, userColor, missingGamesMap.get(pathKey) ?? 0)
            ? path
            : null;
    }

    return findNextInSubtree(startNode, startPath);
}

/** The gap below `startPath` with the most games; own marked mistakes as in `findNextGap`. */
export function findBiggestGap(
    root: TreeNode,
    userColor: "white" | "black",
    coverageMap: Map<string, number>,
    gamesMap: Map<string, number>,
    missingGamesMap: Map<string, number>,
    minGames: number,
    startPath: number[] = [],
): number[] | null {
    const startNode = getNodeAtPath(root, startPath);

    let maxMissing = -1;
    let bestPath: number[] | null = null;

    function traverse(node: TreeNode, path: number[]): void {
        const pathKey = path.join(",");
        const coverage = coverageMap.get(pathKey) ?? 0;
        const games = gamesMap.get(pathKey) ?? 0;
        const missing = missingGamesMap.get(pathKey) ?? 0;

        if (coverage >= 1 || games < minGames) {
            return;
        }

        for (let i = 0; i < node.children.length; i++) {
            traverse(node.children[i], [...path, i]);
        }

        if (path.length > startPath.length && isGapNode(node, userColor, missing)) {
            if (missing > maxMissing) {
                maxMissing = missing;
                bestPath = [...path];
            } else if (missing === maxMissing && bestPath !== null) {
                if (path.length < bestPath.length) {
                    bestPath = [...path];
                }
            }
        }
    }

    traverse(startNode, startPath);
    return bestPath;
}

/**
 * Moves, leaves, depth and open variations of a tree, in one walk over every node. Open variations
 * follow `isOpen`, by default the open-variation rule within this tree alone.
 */
export function getTreeStats(
    root: TreeNode,
    isOpen: OpenVariationCheck = createOpenVariationCheck(root),
) {
    let total = 0;
    let leafs = 0;
    let depth = 0;
    let openVariations = 0;
    const stack: { node: TreeNode; path: number[] }[] = [{ node: root, path: [] }];

    while (stack.length > 0) {
        const { node, path } = stack.pop()!;
        depth = Math.max(depth, path.length);
        if (node.children.length === 0) {
            leafs += 1;
            continue;
        }
        total += node.children.length;
        for (let index = 0; index < node.children.length; index += 1) {
            const childPath = [...path, index];
            if (isOpen(node, index, childPath)) openVariations += 1;
            stack.push({ node: node.children[index], path: childPath });
        }
    }
    return { total, leafs, depth, openVariations };
}
