/**
 * The user's repertoire as one graph of positions for an opponent preparation, how likely the
 * opponent is to reach each of them, and which positions a selection of lines trains.
 */
import { INITIAL_FEN } from "chessops/fen";
import type { PositionStats } from "@/bindings";
import { type IndexedRepertoireFile, indexedRepertoireColor } from "@/state/repertoireIndex";
import { digest64 } from "@/utils/digest64";
import { latestGameYear } from "@/utils/gameYears";
import {
    chapterOrientation,
    type MoveKey,
    moveKey,
    type PreparationColor,
    userColorForOpponent,
} from "@/utils/preparationNotation";
import { isInPracticeScope, isUserToMove } from "@/utils/practiceScope";
import { recordedMoveShare, type TreeStatistics } from "@/utils/repertoire";
import { getBoardState } from "@/utils/treeReducer";

/** `getBoardState` key of the standard chess starting position. */
export const INITIAL_BOARD_STATE = getBoardState(INITIAL_FEN);

/** The user's chosen move per position, where the repertoire holds several. */
export type DefenceChoices = Readonly<Record<string, string>>;

/** A move the user can choose at a position, with the files that hold it. */
export type DefenceOption = { san: string; files: readonly string[] };

/** Where a position stands in the files: the first place per chapter start and first move. */
export type GraphOccurrence = {
    fileIndex: number;
    chapterIndex: number;
    nodeIndex: number;
    /** The position the chapter starts from. */
    root: string;
    /** The opponent's first move in the chapter itself, `null` when he has not moved yet. */
    group: MoveKey | null;
};

/** The last move of a path to a position, with the path before it; `null` at a root. */
type PathStep = { from: string; san: string; group: MoveKey | null } | null;

/** A place where practice asks the position: the file's answers, in file order. */
export type GraphSource = {
    fileIndex: number;
    chapter: number;
    /** Rank of the place over all files, in reading order. */
    order: number;
    answers: readonly string[];
};

export type GraphPosition = {
    boardState: string;
    userToMove: boolean;
    /** Half-moves played at its earliest place in the files. */
    halfMoves: number;
    /** SAN → position. Moves that would repeat a position of the same line are left out. */
    moves: Map<string, string>;
    /** Every move the files hold here, the repeating ones included. */
    covered: Set<string>;
    predecessors: Set<string>;
    occurrences: GraphOccurrence[];
    /** Empty where practice does not ask the position. */
    sources: GraphSource[];
};

export type PreparationGraph = {
    files: readonly IndexedRepertoireFile[];
    positions: ReadonlyMap<string, GraphPosition>;
    /** Every position, each after all positions that lead to it. */
    order: readonly string[];
    /**
     * Per position the opponent's first moves that lead there (`null`: he has not moved yet), each
     * with the last step of one path. They follow the linked graph, so a chapter that starts later
     * in a line of another one belongs to that line's first move.
     */
    firstMoves: ReadonlyMap<string, ReadonlyMap<MoveKey | null, PathStep>>;
    /** The opponent's first moves: key → the position and move. */
    groupMoves: ReadonlyMap<MoveKey, { parent: string; san: string; child: string }>;
    /**
     * Where the user has several moves at the start or after the opponent's first move, with all of
     * them whatever is chosen there; only positions the other choices leave in the graph.
     */
    options: ReadonlyMap<string, readonly DefenceOption[]>;
    /** The user's moves the choices take out. */
    removedMoves: ReadonlySet<MoveKey>;
};

function userChapters(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
): { fileIndex: number; chapterIndex: number }[] {
    const userColor = userColorForOpponent(opponentColor);
    return files.flatMap((file, fileIndex) => {
        const fileColor = indexedRepertoireColor(file);
        return file.chapters.flatMap((chapter, chapterIndex) =>
            chapterOrientation(chapter.headers.orientation, fileColor) === userColor
                ? [{ fileIndex, chapterIndex }]
                : [],
        );
    });
}

/** The user's moves at every choice point, from all files whatever is chosen. */
function defenceOptions(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
): Map<string, DefenceOption[]> {
    const userColor = userColorForOpponent(opponentColor);
    const found = new Map<string, Map<string, Set<string>>>();
    for (const { fileIndex, chapterIndex } of userChapters(files, opponentColor)) {
        const file = files[fileIndex];
        const { nodes } = file.chapters[chapterIndex];
        const belowMistake = new Array<boolean>(nodes.length).fill(false);
        for (const [index, node] of nodes.entries()) {
            if (node.parent < 0 || node.san === null) continue;
            const parent = nodes[node.parent];
            const userMoved = isUserToMove(parent.halfMoves, userColor);
            belowMistake[index] = belowMistake[node.parent] || (userMoved && node.mistake === true);
            if (!userMoved || belowMistake[index]) continue;
            // A choice point is the root, or directly follows the opponent's first move: at most
            // the user's own first move stands before that one.
            const depth = parent.path.length;
            const opponentMovesBefore = isUserToMove(nodes[0].halfMoves, userColor)
                ? depth / 2
                : (depth + 1) / 2;
            if (opponentMovesBefore > 1) continue;
            let moves = found.get(parent.boardState);
            if (!moves) found.set(parent.boardState, (moves = new Map()));
            let names = moves.get(node.san);
            if (!names) moves.set(node.san, (names = new Set()));
            names.add(file.file.name);
        }
    }
    const options = new Map<string, DefenceOption[]>();
    for (const [boardState, moves] of found) {
        if (moves.size < 2) continue;
        options.set(
            boardState,
            [...moves].map(([san, names]) => ({ san, files: [...names] })),
        );
    }
    return options;
}

/** The positions with the opponent to move in every chapter of the user's colour. */
export function opponentToMovePositions(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
): string[] {
    const userColor = userColorForOpponent(opponentColor);
    const found = new Set<string>();
    for (const { fileIndex, chapterIndex } of userChapters(files, opponentColor)) {
        for (const node of files[fileIndex].chapters[chapterIndex].nodes) {
            if (node.hasContinuation && !isUserToMove(node.halfMoves, userColor)) {
                found.add(node.boardState);
            }
        }
    }
    return [...found];
}

/**
 * Connects the positions: takes out each move that leads back to a position still open on the walk
 * from the roots (a repetition), enters the predecessors, and returns the positions ordered so that
 * each comes after all that lead to it. Nothing leads to the starting position, and the walk takes
 * the roots from the earliest on, so a return to an earlier one counts as the repetition.
 */
function linkPositions(positions: Map<string, GraphPosition>, roots: ReadonlySet<string>) {
    const state = new Map<string, "open" | "done">();
    const finished: string[] = [];
    const startOf = (root: string) =>
        root === INITIAL_BOARD_STATE ? -1 : positions.get(root)!.halfMoves;
    const starts = new Set(roots);
    if (positions.has(INITIAL_BOARD_STATE)) starts.add(INITIAL_BOARD_STATE);
    for (const root of [...starts].sort((a, b) => startOf(a) - startOf(b))) {
        if (state.has(root)) continue;
        state.set(root, "open");
        const stack = [{ key: root, moves: [...positions.get(root)!.moves], next: 0 }];
        while (stack.length > 0) {
            const top = stack[stack.length - 1];
            if (top.next === top.moves.length) {
                state.set(top.key, "done");
                finished.push(top.key);
                stack.pop();
                continue;
            }
            const [san, child] = top.moves[top.next++];
            const seen = state.get(child);
            if (seen === "open" || child === INITIAL_BOARD_STATE) {
                positions.get(top.key)!.moves.delete(san);
                continue;
            }
            positions.get(child)!.predecessors.add(top.key);
            if (seen === "done") continue;
            state.set(child, "open");
            stack.push({ key: child, moves: [...positions.get(child)!.moves], next: 0 });
        }
    }
    return finished.reverse();
}

/** The opponent's first moves and which of them lead to each position (`PreparationGraph`). */
function linkFirstMoves(positions: ReadonlyMap<string, GraphPosition>, order: readonly string[]) {
    const firstMoves = new Map<string, Map<MoveKey | null, PathStep>>();
    const groupMoves = new Map<MoveKey, { parent: string; san: string; child: string }>();
    for (const key of order) {
        const { predecessors, moves, userToMove } = positions.get(key)!;
        if (predecessors.size === 0) firstMoves.set(key, new Map([[null, null]]));
        for (const [san, child] of moves) {
            let found = firstMoves.get(child);
            if (!found) firstMoves.set(child, (found = new Map()));
            for (const before of firstMoves.get(key)!.keys()) {
                let group = before;
                if (!userToMove && before === null) {
                    group = moveKey(key, san);
                    groupMoves.set(group, { parent: key, san, child });
                }
                if (!found.has(group)) found.set(group, { from: key, san, group: before });
            }
        }
    }
    return { firstMoves, groupMoves };
}

/** One path to the position by the opponent's first move `group`, from the root it starts at. */
export function pathThrough(
    graph: PreparationGraph,
    boardState: string,
    group: MoveKey | null,
): { moves: string[]; startHalfMoves: number } {
    const moves: string[] = [];
    let at = boardState;
    let step = graph.firstMoves.get(at)!.get(group)!;
    while (step !== null) {
        moves.push(step.san);
        at = step.from;
        step = graph.firstMoves.get(at)!.get(step.group)!;
    }
    return {
        moves: moves.reverse(),
        // A line that comes back to the starting position counts its moves from there again.
        startHalfMoves: at === INITIAL_BOARD_STATE ? 0 : graph.positions.get(at)!.halfMoves,
    };
}

/**
 * Builds the graph of every chapter of the user's colour. The user's moves marked as a mistake,
 * the moves the choices take out and all that follows them are no part of it. A choice whose move
 * the files no longer offer has no effect.
 */
export function buildPreparationGraph(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
    choices: DefenceChoices = {},
): PreparationGraph {
    const userColor = userColorForOpponent(opponentColor);
    const options = defenceOptions(files, opponentColor);
    const removedMoves = new Set<MoveKey>();
    for (const [boardState, moves] of options) {
        const chosen = Object.hasOwn(choices, boardState) ? choices[boardState] : undefined;
        if (!moves.some((option) => option.san === chosen)) continue;
        for (const { san } of moves) {
            if (san !== chosen) removedMoves.add(moveKey(boardState, san));
        }
    }

    const positions = new Map<string, GraphPosition>();
    const roots = new Set<string>();
    let rank = 0;

    for (const { fileIndex, chapterIndex } of userChapters(files, opponentColor)) {
        const chapter = files[fileIndex].chapters[chapterIndex];
        const { nodes } = chapter;
        const start = chapter.headers.start ?? [];
        const removed = new Array<boolean>(nodes.length).fill(false);
        const groups = new Array<MoveKey | null>(nodes.length).fill(null);
        const answers = new Map<number, string[]>();

        for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex++) {
            const node = nodes[nodeIndex];
            const userToMove = isUserToMove(node.halfMoves, userColor);
            const parent = node.parent >= 0 ? nodes[node.parent] : null;
            if (parent && node.san !== null) {
                const key = moveKey(parent.boardState, node.san);
                // The side that moved to reach this node is the one not to move now.
                const userMoved = !userToMove;
                if (
                    removed[node.parent] ||
                    (userMoved && (node.mistake === true || removedMoves.has(key)))
                ) {
                    removed[nodeIndex] = true;
                    continue;
                }
                groups[nodeIndex] = groups[node.parent] ?? (userMoved ? null : key);
                const from = positions.get(parent.boardState)!;
                from.moves.set(node.san, node.boardState);
                from.covered.add(node.san);
                if (userMoved) {
                    const known = answers.get(node.parent);
                    if (known) known.push(node.san);
                    else answers.set(node.parent, [node.san]);
                }
            } else {
                roots.add(node.boardState);
            }

            let position = positions.get(node.boardState);
            if (!position) {
                position = {
                    boardState: node.boardState,
                    userToMove,
                    halfMoves: node.halfMoves,
                    moves: new Map(),
                    covered: new Set(),
                    predecessors: new Set(),
                    occurrences: [],
                    sources: [],
                };
                positions.set(node.boardState, position);
            }
            position.halfMoves = Math.min(position.halfMoves, node.halfMoves);
            const root = nodes[0].boardState;
            const group = groups[nodeIndex];
            const { occurrences } = position;
            if (!occurrences.some((place) => place.root === root && place.group === group)) {
                occurrences.push({ fileIndex, chapterIndex, nodeIndex, root, group });
            }
        }

        if (chapter.usable === false) continue;
        for (const [nodeIndex, sans] of answers) {
            const node = nodes[nodeIndex];
            if (!isInPracticeScope(node.path, start)) continue;
            positions.get(node.boardState)!.sources.push({
                fileIndex,
                chapter: chapter.chapter,
                order: rank + nodeIndex,
                answers: sans,
            });
        }
        rank += nodes.length;
    }

    const order = linkPositions(positions, roots);
    return {
        files,
        positions,
        order,
        ...linkFirstMoves(positions, order),
        options: new Map([...options].filter(([boardState]) => positions.has(boardState))),
        removedMoves,
    };
}

export function rowGames(row: PositionStats): number {
    return row.white + row.draw + row.black + row.unknown;
}

/** Number of selected games that reached a position, including `"*"` and unknown results. */
export function positionStatsGames(rows: readonly PositionStats[] | undefined): number {
    return (rows ?? []).reduce((sum, row) => sum + rowGames(row), 0);
}

/** After this many years a game counts half. */
const RECENCY_HALF_LIFE_YEARS = 3;
/** A game without a year counts as one this many years older than the newest. */
const UNDATED_GAME_AGE_YEARS = 10;
/** The general frequency weighs as much as this many of the opponent's newest games. */
const PRIOR_GAMES = 0.5;
const MIN_PRIOR = 1e-6;

export type Likelihood = {
    /** How likely each position is, given that the user plays the repertoire (0 to 1, above 0). */
    reach: ReadonlyMap<string, number>;
    /** The share of the opponent's move at a position, covered by the repertoire or not. */
    moveShare: (boardState: string, san: string) => number;
};

/**
 * Estimates how likely the opponent's games reach each position of the graph. At the opponent's
 * moves his own games count, newer ones more, pulled slightly towards the general frequency; where
 * none of his games reached the position, those that reached the next one by another move order
 * do, and else the general frequency alone.
 */
export function preparationLikelihood(
    graph: PreparationGraph,
    stats: ReadonlyMap<string, readonly PositionStats[]>,
    reference: TreeStatistics | null,
): Likelihood {
    const newestYear = latestGameYear([...stats.values()].flat());
    const rowWeight = (row: PositionStats): number => {
        let dated = 0;
        let weight = 0;
        for (const { year, count } of row.year_counts) {
            if (year <= 0 || newestYear === null) continue;
            dated += count;
            weight += count * 0.5 ** ((newestYear - year) / RECENCY_HALF_LIFE_YEARS);
        }
        const undated = Math.max(0, rowGames(row) - dated);
        return weight + undated * 0.5 ** (UNDATED_GAME_AGE_YEARS / RECENCY_HALF_LIFE_YEARS);
    };
    const positionWeight = (boardState: string) =>
        (stats.get(boardState) ?? []).reduce((sum, row) => sum + rowWeight(row), 0);

    type Shares = { own: Map<string, number>; total: number; prior: (san: string) => number };
    const known = new Map<string, Shares>();
    const sharesAt = (position: GraphPosition): Shares => {
        let shares = known.get(position.boardState);
        if (!shares) known.set(position.boardState, (shares = computeShares(position)));
        return shares;
    };
    const computeShares = (position: GraphPosition): Shares => {
        const own = new Map<string, number>();
        const rows = stats.get(position.boardState) ?? [];
        if (positionStatsGames(rows) > 0) {
            for (const row of rows) own.set(row.move, rowWeight(row));
        } else {
            for (const [san, child] of position.moves) own.set(san, positionWeight(child));
        }
        const entry = reference?.get(position.boardState);
        const replies = position.moves.size;
        const priors = new Map<string, number>();
        for (const san of position.moves.keys()) {
            // A recorded move without a counted result still has some chance.
            priors.set(san, recordedMoveShare(entry, san, replies) || MIN_PRIOR);
        }
        const priorSum = [...priors.values()].reduce((sum, value) => sum + value, 0);
        const scale = priorSum > 1 ? 1 / priorSum : 1;
        return {
            own,
            total: [...own.values()].reduce((sum, value) => sum + value, 0),
            prior: (san) => {
                const covered = priors.get(san);
                if (covered !== undefined) return covered * scale;
                // A move the repertoire lacks: only what the reference database records.
                const recorded = entry?.moves.some((move) => move.move === san);
                return recorded ? recordedMoveShare(entry, san, replies) * scale : 0;
            },
        };
    };
    const shareOf = ({ own, total, prior }: Shares, san: string) =>
        Math.min(1, ((own.get(san) ?? 0) + PRIOR_GAMES * prior(san)) / (total + PRIOR_GAMES));

    const startGames = positionStatsGames(stats.get(INITIAL_BOARD_STATE));
    const reach = new Map<string, number>();
    for (const boardState of graph.order) {
        const position = graph.positions.get(boardState)!;
        if (position.predecessors.size === 0) {
            reach.set(
                boardState,
                boardState === INITIAL_BOARD_STATE
                    ? 1
                    : Math.min(
                          1,
                          (positionStatsGames(stats.get(boardState)) + PRIOR_GAMES) /
                              (startGames + PRIOR_GAMES),
                      ),
            );
        }
        const here = Math.min(1, reach.get(boardState)!);
        reach.set(boardState, here);
        const shares = position.userToMove ? null : sharesAt(position);
        for (const [san, child] of position.moves) {
            const passed = shares ? here * shareOf(shares, san) : here;
            reach.set(child, (reach.get(child) ?? 0) + passed);
        }
    }

    return {
        reach,
        moveShare: (boardState, san) => {
            const position = graph.positions.get(boardState);
            return position ? shareOf(sharesAt(position), san) : 0;
        },
    };
}

/**
 * The key a group's or a line's tick is kept under; `null` is the group of lines without a move of
 * the opponent.
 */
export function tickKey(identity: string | null): string {
    return digest64(identity ?? "");
}

/** What the user ticked or unticked; everything else has its default. */
export type PreparationTicks = {
    groups: Readonly<Record<string, boolean>>;
    lines: Readonly<Record<string, boolean>>;
};

export const NO_TICKS: PreparationTicks = { groups: {}, lines: {} };

/** The line positions a selection is made from, and the opponent's first moves ticked at first. */
export type SelectionInput = {
    graph: PreparationGraph;
    playedPositions: ReadonlySet<string>;
    linePositions: readonly string[];
    /** First moves that start unticked. */
    oldGroups: ReadonlySet<MoveKey>;
};

export type PreparationSelection = {
    isGroupTicked: (group: MoveKey | null) => boolean;
    isLineTicked: (boardState: string) => boolean;
    /** Trainable positions of the opponent's games that lead to a ticked line. */
    his: ReadonlySet<string>;
    /** Trainable positions below them that his games never reached. */
    replies: ReadonlySet<string>;
};

/** The played positions on played paths to `ends`; `passes` decides per first move. */
function playedPathsTo(
    { graph, playedPositions }: Pick<SelectionInput, "graph" | "playedPositions">,
    ends: Iterable<string>,
    passes: (from: GraphPosition, to: string) => boolean,
): Set<string> {
    const covered = new Set(ends);
    const queue = [...covered];
    while (queue.length > 0) {
        const to = queue.pop()!;
        for (const key of graph.positions.get(to)!.predecessors) {
            if (covered.has(key) || !playedPositions.has(key)) continue;
            if (!passes(graph.positions.get(key)!, to)) continue;
            covered.add(key);
            queue.push(key);
        }
    }
    return covered;
}

function trainableOf(graph: PreparationGraph, positions: Iterable<string>): Set<string> {
    const result = new Set<string>();
    for (const key of positions) if (graph.positions.get(key)!.sources.length > 0) result.add(key);
    return result;
}

/** Whether some move from `from` to `to` is not one of the first moves `blocked` names. */
function hasOpenMove(
    from: GraphPosition,
    to: string,
    blocked: (move: MoveKey) => boolean,
): boolean {
    for (const [san, child] of from.moves) {
        if (child === to && !blocked(moveKey(from.boardState, san))) return true;
    }
    return false;
}

/**
 * Per position the opponent's first moves that lead there over played positions only (`null`: he
 * has not moved yet); no entry where none does.
 */
export function playedFirstMoves(
    graph: PreparationGraph,
    playedPositions: ReadonlySet<string>,
): Map<string, ReadonlySet<MoveKey | null>> {
    const ways = new Map<string, Set<MoveKey | null>>();
    for (const key of graph.order) {
        if (!playedPositions.has(key)) continue;
        const { predecessors, moves, userToMove } = graph.positions.get(key)!;
        if (predecessors.size === 0) ways.set(key, new Set([null]));
        for (const [san, child] of moves) {
            if (!playedPositions.has(child)) continue;
            for (const before of ways.get(key) ?? []) {
                const way = userToMove || before !== null ? before : moveKey(key, san);
                const known = ways.get(child);
                if (known) known.add(way);
                else ways.set(child, new Set([way]));
            }
        }
    }
    return ways;
}

/** The trainable positions on the played paths to `lines` that `belongs` names. */
export function groupPositions(
    input: Pick<SelectionInput, "graph" | "playedPositions">,
    lines: ReadonlySet<string>,
    belongs: (boardState: string) => boolean,
): Set<string> {
    const covered = [...playedPathsTo(input, lines, () => true)];
    return trainableOf(
        input.graph,
        covered.filter((key) => lines.has(key) || belongs(key)),
    );
}

/** What the ticks train: the opponent's own positions and the replies below them. */
export function selectPreparation(
    input: SelectionInput,
    ticks: PreparationTicks,
): PreparationSelection {
    const { graph, playedPositions, linePositions, oldGroups } = input;
    const isGroupTicked = (group: MoveKey | null) =>
        ticks.groups[tickKey(group)] ?? (group === null || !oldGroups.has(group));
    const blockedMove = (move: MoveKey) => graph.groupMoves.has(move) && !isGroupTicked(move);

    const played = playedFirstMoves(graph, playedPositions);
    /** His games' own ways decide; any way only where his games came by none of the repertoire's. */
    const waysTo = (key: string) => played.get(key) ?? new Set(graph.firstMoves.get(key)!.keys());
    const isOpen = (key: string) => [...waysTo(key)].some(isGroupTicked);

    const lineOverride = (key: string) => ticks.lines[tickKey(key)];
    const isLineTicked = (key: string) => lineOverride(key) ?? isOpen(key);
    const ticked = linePositions.filter(isLineTicked);
    const covered = playedPathsTo(
        input,
        ticked.filter(isOpen),
        (from, to) =>
            hasOpenMove(from, to, blockedMove) &&
            // What comes before his first move belongs to every line.
            (isOpen(from.boardState) || waysTo(from.boardState).has(null)),
    );
    const own = ticked.filter((key) => lineOverride(key) === true);
    for (const key of playedPathsTo(input, own, () => true)) covered.add(key);

    const replies = new Set<string>();
    const queue = [...covered];
    const visited = new Set(covered);
    while (queue.length > 0) {
        const position = graph.positions.get(queue.pop()!)!;
        for (const [san, child] of position.moves) {
            if (visited.has(child) || playedPositions.has(child)) continue;
            if (blockedMove(moveKey(position.boardState, san))) continue;
            visited.add(child);
            replies.add(child);
            queue.push(child);
        }
    }

    return {
        isGroupTicked,
        isLineTicked,
        his: trainableOf(graph, covered),
        replies: trainableOf(graph, replies),
    };
}
