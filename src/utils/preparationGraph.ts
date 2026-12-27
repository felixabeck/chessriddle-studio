/**
 * The user's repertoire as one graph of positions for an opponent preparation, how likely the
 * opponent is to reach each of them, and which positions a selection of lines trains.
 */
import { INITIAL_FEN } from "chessops/fen";
import type { PositionStats } from "@/bindings";
import {
    type IndexedRepertoireFile,
    indexedRepertoireColor,
    onLineFrom,
    onOwnMistakeLine,
    onPausedLine,
} from "@/state/repertoireIndex";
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
import type { OpponentGame } from "@/utils/preparationGames";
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

/**
 * The last step of a path to a position, with the path before it; `null` at a root. A step over a
 * transposition holds all of its moves.
 */
export type PathStep = { from: string; sans: readonly string[]; group: MoveKey | null } | null;

/**
 * A transposition: the opponent's games leave the files at a position with a move the files do not
 * hold there, and come back to a position of the files a few moves later.
 */
export type GraphBridge = {
    /** His move first, then the moves of both sides up to `to`. */
    sans: readonly string[];
    to: string;
    /** The share of his sample games with the first move here that took it. */
    fraction: number;
};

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
    /**
     * The transpositions his games take from here to a position they reach often enough; empty
     * without his games.
     */
    bridges: GraphBridge[];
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
    /**
     * The opponent's first moves: key → the position and move, with the position after it; `null`
     * when the move is not in the files and only his games' transpositions start with it.
     */
    groupMoves: ReadonlyMap<MoveKey, { parent: string; san: string; child: string | null }>;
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

/** Per node whether it stands at or below a move the choices take out. */
function onRemovedMoveLine(
    nodes: IndexedRepertoireFile["chapters"][number]["nodes"],
    removedMoves: ReadonlySet<MoveKey>,
    userColor: PreparationColor,
): boolean[] {
    return onLineFrom(
        nodes,
        ({ san }, from) =>
            san !== null &&
            isUserToMove(from.halfMoves, userColor) &&
            removedMoves.has(moveKey(from.boardState, san)),
    );
}

/**
 * The chapters without those that start from a position the choices take out: one that only stands
 * below a removed move, in a chapter that stays or in one that goes the same way. A chapter whose
 * start no other chapter's repertoire moves reach stays; a line below the user's own mistake or a
 * paused move reaches nothing.
 */
function chosenChapters(
    files: readonly IndexedRepertoireFile[],
    chapters: { fileIndex: number; chapterIndex: number }[],
    removedMoves: ReadonlySet<MoveKey>,
    userColor: PreparationColor,
): { fileIndex: number; chapterIndex: number }[] {
    const startingAt = new Map<string, number[]>();
    for (const [index, { fileIndex, chapterIndex }] of chapters.entries()) {
        const root = files[fileIndex].chapters[chapterIndex].nodes[0]?.boardState;
        if (root === undefined || root === INITIAL_BOARD_STATE) continue;
        const known = startingAt.get(root);
        if (known) known.push(index);
        else startingAt.set(root, [index]);
    }
    if (removedMoves.size === 0 || startingAt.size === 0) return chapters;

    /** Per chapter the chapters that start at one of its positions: still open, or taken out. */
    const leads = chapters.map(({ fileIndex, chapterIndex }) => {
        const { nodes } = files[fileIndex].chapters[chapterIndex];
        const open = new Set<number>();
        const takenOut = new Set<number>();
        const mistakeLine = onOwnMistakeLine(nodes, userColor);
        const paused = onPausedLine(nodes);
        const removed = onRemovedMoveLine(nodes, removedMoves, userColor);
        for (const [index, node] of nodes.entries()) {
            if (node.parent < 0 || mistakeLine[index] || paused[index]) continue;
            for (const start of startingAt.get(node.boardState) ?? []) {
                (removed[index] ? takenOut : open).add(start);
            }
        }
        return { open, takenOut };
    });
    const follow = (from: Iterable<number>, next: (chapter: number) => Iterable<number>) => {
        const found = new Set(from);
        // A set hands out what is added while it is walked.
        for (const chapter of found) for (const start of next(chapter)) found.add(start);
        return found;
    };
    // All that a removed move leads to; what an open way from elsewhere reaches too comes back below.
    const reachedByRemoved = follow(
        leads.flatMap(({ takenOut }) => [...takenOut]),
        (chapter) => [...leads[chapter].open, ...leads[chapter].takenOut],
    );
    const kept = follow(
        [...chapters.keys()].filter((chapter) => !reachedByRemoved.has(chapter)),
        (chapter) => leads[chapter].open,
    );
    return chapters.filter((_, index) => kept.has(index));
}

/** The user's trained moves at every choice point, from all files whatever is chosen. */
function defenceOptions(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
): Map<string, DefenceOption[]> {
    const userColor = userColorForOpponent(opponentColor);
    const found = new Map<string, Map<string, Set<string>>>();
    for (const { fileIndex, chapterIndex } of userChapters(files, opponentColor)) {
        const file = files[fileIndex];
        const { nodes } = file.chapters[chapterIndex];
        const mistakeLine = onOwnMistakeLine(nodes, userColor);
        const paused = onPausedLine(nodes);
        for (const [index, node] of nodes.entries()) {
            if (node.parent < 0 || node.san === null) continue;
            const parent = nodes[node.parent];
            const userMoved = isUserToMove(parent.halfMoves, userColor);
            if (!userMoved || mistakeLine[index] || paused[index]) continue;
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
            names.add(file.label);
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

/** The moves and transpositions out of a position: SANs and the position they lead to. */
export function outgoing(
    position: GraphPosition,
): { sans: readonly string[]; child: string; bridge: GraphBridge | null }[] {
    return [
        ...[...position.moves].map(([san, child]) => ({ sans: [san], child, bridge: null })),
        ...position.bridges.map((bridge) => ({ sans: bridge.sans, child: bridge.to, bridge })),
    ];
}

/**
 * Connects the positions: takes out each move that leads back to a position still open on the walk
 * from the roots (a repetition), enters the predecessors, and returns the positions ordered so that
 * each comes after all that lead to it. Nothing leads to the starting position, and the walk takes
 * the roots from the earliest on, so a return to an earlier one counts as the repetition. The
 * files' moves are linked first; a transposition that would close a repetition is left out, never
 * a move of the files.
 */
function linkPositions(positions: Map<string, GraphPosition>, roots: ReadonlySet<string>) {
    const state = new Map<string, "open" | "done">();
    const startOf = (root: string) =>
        root === INITIAL_BOARD_STATE ? -1 : positions.get(root)!.halfMoves;
    const starts = new Set(roots);
    if (positions.has(INITIAL_BOARD_STATE)) starts.add(INITIAL_BOARD_STATE);
    const ordered = [...starts].sort((a, b) => startOf(a) - startOf(b));
    for (const root of ordered) {
        if (state.has(root)) continue;
        state.set(root, "open");
        const stack = [{ key: root, moves: [...positions.get(root)!.moves], next: 0 }];
        while (stack.length > 0) {
            const top = stack[stack.length - 1];
            if (top.next === top.moves.length) {
                state.set(top.key, "done");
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

    // A transposition stays only when its target does not already lead back to where it starts.
    const leadsTo = (from: string, target: string) => {
        const seen = new Set([from]);
        const queue = [from];
        while (queue.length > 0) {
            const key = queue.pop()!;
            if (key === target) return true;
            for (const { child } of outgoing(positions.get(key)!)) {
                if (!seen.has(child)) {
                    seen.add(child);
                    queue.push(child);
                }
            }
        }
        return false;
    };
    // Only the files' moves and the transpositions already kept count for the walk.
    const candidates: { position: GraphPosition; bridge: GraphBridge }[] = [];
    for (const position of positions.values()) {
        for (const bridge of position.bridges) candidates.push({ position, bridge });
        position.bridges = [];
    }
    for (const { position, bridge } of candidates) {
        if (bridge.to === INITIAL_BOARD_STATE || leadsTo(bridge.to, position.boardState)) {
            continue;
        }
        position.bridges.push(bridge);
        positions.get(bridge.to)!.predecessors.add(position.boardState);
    }

    // Each position after all that lead to it.
    const done = new Set<string>();
    const finished: string[] = [];
    for (const root of ordered) {
        if (done.has(root)) continue;
        done.add(root);
        const stack = [{ key: root, edges: outgoing(positions.get(root)!), next: 0 }];
        while (stack.length > 0) {
            const top = stack[stack.length - 1];
            if (top.next === top.edges.length) {
                finished.push(top.key);
                stack.pop();
                continue;
            }
            const { child } = top.edges[top.next++];
            if (done.has(child)) continue;
            done.add(child);
            stack.push({ key: child, edges: outgoing(positions.get(child)!), next: 0 });
        }
    }
    return finished.reverse();
}

/** The opponent's first moves and which of them lead to each position (`PreparationGraph`). */
function linkFirstMoves(positions: ReadonlyMap<string, GraphPosition>, order: readonly string[]) {
    const firstMoves = new Map<string, Map<MoveKey | null, PathStep>>();
    const groupMoves = new Map<MoveKey, { parent: string; san: string; child: string | null }>();
    for (const key of order) {
        const position = positions.get(key)!;
        if (position.predecessors.size === 0) firstMoves.set(key, new Map([[null, null]]));
        for (const { sans, child, bridge } of outgoing(position)) {
            let found = firstMoves.get(child);
            if (!found) firstMoves.set(child, (found = new Map()));
            for (const before of firstMoves.get(key)!.keys()) {
                let group = before;
                if (!position.userToMove && before === null) {
                    group = moveKey(key, sans[0]);
                    // A transposition does not pass the position after his first move.
                    const after = bridge && sans.length > 1 ? null : child;
                    if (after !== null || !groupMoves.has(group)) {
                        groupMoves.set(group, { parent: key, san: sans[0], child: after });
                    }
                }
                if (!found.has(group)) found.set(group, { from: key, sans, group: before });
            }
        }
    }
    return { firstMoves, groupMoves };
}

/**
 * One path to the position by the opponent's first move `group`, from the root it starts at:
 * along `steps`, by default any path of the files (`PreparationGraph.firstMoves`).
 */
export function pathThrough(
    graph: PreparationGraph,
    boardState: string,
    group: MoveKey | null,
    steps: ReadonlyMap<string, ReadonlyMap<MoveKey | null, PathStep>> = graph.firstMoves,
): { moves: string[]; startHalfMoves: number } {
    const moves: string[] = [];
    let at = boardState;
    let step = steps.get(at)!.get(group)!;
    while (step !== null) {
        for (let index = step.sans.length - 1; index >= 0; index--) moves.push(step.sans[index]);
        at = step.from;
        step = steps.get(at)!.get(step.group)!;
    }
    return {
        moves: moves.reverse(),
        // A line that comes back to the starting position counts its moves from there again.
        startHalfMoves: at === INITIAL_BOARD_STATE ? 0 : graph.positions.get(at)!.halfMoves,
    };
}

/** At most this many half-moves after his move may pass before his game is back in the files. */
export const BRIDGE_MAX_PLIES = 12;

/**
 * What transpositions are found in: his games, and the positions they reached often enough to
 * count (`PreparationView.playedPositions`).
 */
export type TranspositionInput = {
    games: readonly OpponentGame[];
    played: ReadonlySet<string>;
};

/**
 * Finds where his games leave the files with a move of his and come back to a played position of
 * the files within `BRIDGE_MAX_PLIES` half-moves after it, at a position the game has not had
 * before. Each game is followed on from where it came back.
 */
function attachBridges(
    positions: ReadonlyMap<string, GraphPosition>,
    opponent: TranspositionInput,
) {
    const taken = new Map<string, { from: string; sans: string[]; to: string; games: number }>();
    /** Per position and move of his outside the files: the sample games that played it. */
    const played = new Map<string, number>();
    for (const game of opponent.games) {
        const seen = new Set([INITIAL_BOARD_STATE]);
        let at = INITIAL_BOARD_STATE;
        for (let index = 0; index < game.length; index++) {
            const from = positions.get(at);
            const { san } = game[index];
            if (from && !from.userToMove && !from.covered.has(san)) {
                const moveKeyHere = moveKey(at, san);
                played.set(moveKeyHere, (played.get(moveKeyHere) ?? 0) + 1);
                const last = Math.min(game.length - 1, index + BRIDGE_MAX_PLIES);
                const ahead = new Set<string>();
                for (let next = index; next <= last; next++) {
                    const target = game[next].boardState;
                    if (
                        positions.has(target) &&
                        opponent.played.has(target) &&
                        !seen.has(target) &&
                        !ahead.has(target)
                    ) {
                        const sans = game.slice(index, next + 1).map((step) => step.san);
                        const key = `${at}\u0000${sans.join(" ")}`;
                        const known = taken.get(key);
                        if (known) known.games++;
                        else taken.set(key, { from: at, sans, to: target, games: 1 });
                        for (let passed = index; passed < next; passed++) {
                            seen.add(game[passed].boardState);
                        }
                        index = next;
                        break;
                    }
                    ahead.add(target);
                }
            }
            at = game[index].boardState;
            seen.add(at);
        }
    }
    for (const { from, sans, to, games } of taken.values()) {
        positions.get(from)!.bridges.push({
            sans,
            to,
            fraction: games / played.get(moveKey(from, sans[0]))!,
        });
    }
}

/**
 * Builds the graph of every chapter of the user's colour. The user's moves marked as a mistake,
 * the moves the choices take out and all that follows them, also in chapters that start there
 * (`chosenChapters`), are no part of it. Nor are the lines whose training is paused; their moves
 * only count as covered, so they are no gap. A choice whose move
 * the files no longer offer has no effect. With his games, the transpositions they take into the
 * files are part of it too.
 */
export function buildPreparationGraph(
    files: readonly IndexedRepertoireFile[],
    opponentColor: PreparationColor,
    choices: DefenceChoices = {},
    opponent: TranspositionInput | null = null,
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
    /** The moves on paused lines: held by the files, though nothing below them is trained. */
    const pausedMoves: { from: string; san: string }[] = [];
    let rank = 0;

    const chapters = userChapters(files, opponentColor);
    for (const { fileIndex, chapterIndex } of chosenChapters(
        files,
        chapters,
        removedMoves,
        userColor,
    )) {
        const chapter = files[fileIndex].chapters[chapterIndex];
        const { nodes } = chapter;
        const start = chapter.headers.start ?? [];
        const mistakeLine = onOwnMistakeLine(nodes, userColor);
        const paused = onPausedLine(nodes);
        const removed = onRemovedMoveLine(nodes, removedMoves, userColor);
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
                if (mistakeLine[nodeIndex] || removed[nodeIndex]) continue;
                if (paused[nodeIndex]) {
                    pausedMoves.push({ from: parent.boardState, san: node.san });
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
                    bridges: [],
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

    // Once every chapter is in, so the order of the chapters does not matter.
    for (const { from, san } of pausedMoves) positions.get(from)?.covered.add(san);
    if (opponent) attachBridges(positions, opponent);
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
/**
 * At his first move a game counts half after this many years: a first move he gave up fades
 * faster than an old reply deep in a line (decided with agy, 2026-12-20).
 */
const FIRST_MOVE_HALF_LIFE_YEARS = 1.5;
/** A game without a year counts as one this many years older than the newest. */
const UNDATED_GAME_AGE_YEARS = 10;
/** The general frequency weighs as much as this many of the opponent's newest games. */
const PRIOR_GAMES = 0.5;
const MIN_PRIOR = 1e-6;

export type Likelihood = {
    /**
     * How likely each position is, given that the user plays the repertoire and, where it holds
     * several moves of the user, the one most likely to lead there (0 to 1, above 0).
     */
    reach: ReadonlyMap<string, number>;
    /** The share of the opponent's move at a position, covered by the repertoire or not. */
    moveShare: (boardState: string, san: string) => number;
};

/**
 * Estimates how likely the opponent's games reach each position of the graph. At the opponent's
 * moves his own games count, newer ones more, pulled slightly towards the general frequency; where
 * none of his games reached the position, those that reached the next one by another move order
 * do, and else the general frequency alone. Ways that part at a move of the opponent add up; of
 * ways that part at a move of the user only one can be played, so the likeliest counts.
 */
export function preparationLikelihood(
    graph: PreparationGraph,
    stats: ReadonlyMap<string, readonly PositionStats[]>,
    reference: TreeStatistics | null,
): Likelihood {
    const newestYear = latestGameYear([...stats.values()].flat());
    const rowWeight = (row: PositionStats, halfLife = RECENCY_HALF_LIFE_YEARS): number => {
        let dated = 0;
        let weight = 0;
        for (const { year, count } of row.year_counts) {
            if (year <= 0 || newestYear === null) continue;
            dated += count;
            weight += count * 0.5 ** ((newestYear - year) / halfLife);
        }
        // An undated game keeps its weight at his first move too: nothing says he gave it up.
        const undated = Math.max(0, rowGames(row) - dated);
        return weight + undated * 0.5 ** (UNDATED_GAME_AGE_YEARS / RECENCY_HALF_LIFE_YEARS);
    };
    /** Where he is to move and has not moved yet on some way there: his first move. */
    const isFirstMove = (position: GraphPosition) =>
        !position.userToMove && graph.firstMoves.get(position.boardState)?.has(null) === true;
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
            const halfLife = isFirstMove(position)
                ? FIRST_MOVE_HALF_LIFE_YEARS
                : RECENCY_HALF_LIFE_YEARS;
            for (const row of rows) own.set(row.move, rowWeight(row, halfLife));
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

    // Positions by their place in `graph.order`: what leads to one has a lower number.
    const { order } = graph;
    const placeOf = new Map(order.map((boardState, place) => [boardState, place]));
    /** The ways on from each position, with the share of games that take them (1: a user's move). */
    const ways = order.map((boardState) => {
        const position = graph.positions.get(boardState)!;
        const shares = position.userToMove ? null : sharesAt(position);
        return outgoing(position).map(({ sans, child, bridge }) => ({
            child: placeOf.get(child)!,
            share: shares ? shareOf(shares, sans[0]) * (bridge?.fraction ?? 1) : 1,
        }));
    });
    const before = order.map((boardState) =>
        Array.from(graph.positions.get(boardState)!.predecessors, (key) => placeOf.get(key)!),
    );
    /** Per position how likely play goes on from there to the target `reachOf` walks back from. */
    const chances = new Float64Array(order.length);
    const chanceFrom = (place: number) => {
        const { userToMove } = graph.positions.get(order[place])!;
        let chance = 0;
        for (const { child, share } of ways[place]) {
            const way = share * chances[child];
            chance = userToMove ? Math.max(chance, way) : chance + way;
        }
        return chance;
    };

    const startGames = positionStatsGames(stats.get(INITIAL_BOARD_STATE));
    const startReach = (boardState: string) =>
        boardState === INITIAL_BOARD_STATE
            ? 1
            : (positionStatsGames(stats.get(boardState)) + PRIOR_GAMES) /
              (startGames + PRIOR_GAMES);
    const reached = new Float64Array(order.length);
    /**
     * Walks back from the position over what leads there, the nearest first, until all ways pass
     * one position or start.
     */
    const reachOf = (target: number) => {
        chances.fill(0, 0, target);
        chances[target] = 1;
        const pending = new Set(before[target]);
        let total = 0;
        for (let place = target - 1; pending.size > 0; place--) {
            if (!pending.delete(place)) continue;
            const chance = chanceFrom(place);
            if (pending.size === 0 || before[place].length === 0) {
                total += reached[place] * chance;
                continue;
            }
            chances[place] = chance;
            for (const earlier of before[place]) pending.add(earlier);
        }
        return total;
    };
    for (const [place, boardState] of order.entries()) {
        const here = before[place].length === 0 ? startReach(boardState) : reachOf(place);
        reached[place] = Math.min(1, here);
    }
    const reach = new Map(order.map((boardState, place) => [boardState, reached[place]]));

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
    for (const { sans, child } of outgoing(from)) {
        if (child === to && !blocked(moveKey(from.boardState, sans[0]))) return true;
    }
    return false;
}

/** A step of his games' way to a position; `bridged` when the way passes a transposition. */
export type PlayedStep = (NonNullable<PathStep> & { bridged: boolean }) | null;

/**
 * Per position the ways his games take there from a start of the files over played positions
 * only, per first move of his (`null`: he has not moved yet), each with its last step: a move of
 * the files before a transposition. No entry where none does.
 */
export function playedRoutes(
    graph: PreparationGraph,
    playedPositions: ReadonlySet<string>,
): Map<string, Map<MoveKey | null, PlayedStep>> {
    const routes = new Map<string, Map<MoveKey | null, PlayedStep>>();
    for (const key of graph.order) {
        if (!playedPositions.has(key)) continue;
        const position = graph.positions.get(key)!;
        if (position.predecessors.size === 0) routes.set(key, new Map([[null, null]]));
        const here = routes.get(key);
        if (!here) continue;
        for (const { sans, child, bridge } of outgoing(position)) {
            if (!playedPositions.has(child)) continue;
            let there = routes.get(child);
            if (!there) routes.set(child, (there = new Map()));
            for (const [before, step] of here) {
                const way = position.userToMove || before !== null ? before : moveKey(key, sans[0]);
                const bridged = bridge !== null || step?.bridged === true;
                const known = there.get(way);
                if (known === undefined || (known?.bridged && !bridged)) {
                    there.set(way, { from: key, sans, group: before, bridged });
                }
            }
        }
    }
    return routes;
}

/**
 * Per position the opponent's first moves that lead there over played positions only (`null`: he
 * has not moved yet); no entry where none does.
 */
export function playedFirstMoves(
    routes: ReadonlyMap<string, ReadonlyMap<MoveKey | null, PlayedStep>>,
): Map<string, ReadonlySet<MoveKey | null>> {
    return new Map([...routes].map(([key, ways]) => [key, new Set(ways.keys())]));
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

    const played = playedFirstMoves(playedRoutes(graph, playedPositions));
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
