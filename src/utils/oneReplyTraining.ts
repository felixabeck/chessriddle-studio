/**
 * Training one own move per position (d-20261229-08, d-20261229-12): where a repertoire holds several own moves, one
 * stays in training and the others are paused. `decideOneReply` says which move each position keeps,
 * `decideMainMoves` does so without cutting a chapter's main line unasked, `pauseChangesFor` turns the decisions into pause marks of one tree. The Repertoire panel applies
 * them to the tab's tree, the Coach to each chapter.
 */
import type { RepertoireDocument } from "@/state/repertoireDocument";
import { isInPracticeScope, isUserToMove } from "./practiceScope";
import {
    getBoardState,
    getMemoizedBoardStateMap,
    isOwnMistake,
    type TreeNode,
} from "./treeReducer";

type Color = "white" | "black";

/** A pause mark to set on or take off the move at `path`. */
export type PauseChange = { path: number[]; paused: boolean };

/** The move a decided position keeps; one the player `chose` also loses a pause of its own. */
type KeptReply = { san: string; chosen: boolean };

/** A position with several own moves in training, or a chosen one, and what becomes of them. */
export type OneReplyDecision = {
    boardState: string;
    /** The place in the tree that decides it: the first one there is closest to the start. */
    path: number[];
    node: TreeNode;
    kept: KeptReply;
    /** The own moves that leave training here. */
    paused: string[];
};

export type OneReplyRequest = {
    color: Color;
    /** Practice's Start: among places at one depth, one it asks at decides the main move. */
    start?: readonly number[];
    /** Nodes that do not count as trained (`nodesOfPausedChapters`). */
    inactive?: ReadonlySet<TreeNode>;
    /** Chosen moves by position (`getBoardState`); elsewhere the main move is kept. */
    choices?: ReadonlyMap<string, string>;
    /** Whether a position (`getBoardState`) is decided at all; the others stay as they are. */
    decides?: (boardState: string) => boolean;
};

const NO_NODES: ReadonlySet<TreeNode> = new Set();
type Place = { node: TreeNode; path: number[] };

/**
 * The own moves on the chapters' main lines: per position (`getBoardState`) and move (SAN) the file
 * indices of the chapters whose main line plays it, ascending.
 */
export type MainLineMoves = ReadonlyMap<string, ReadonlyMap<string, readonly number[]>>;

/** Whether training reaches `child`, with the pause of the position's chosen move taken off. */
function isTrained(
    parent: TreeNode,
    child: TreeNode,
    color: Color,
    inactive: ReadonlySet<TreeNode>,
    chosen: string | undefined,
): boolean {
    if (child.san === null || inactive.has(child) || isOwnMistake(parent, child, color))
        return false;
    return !child.trainingPaused || (chosen !== undefined && child.san === chosen);
}

/** The children of `node` by the position each leads to. */
function childrenByState(node: TreeNode | undefined): ReadonlyMap<string, TreeNode> {
    return new Map(node?.children.map((child) => [getBoardState(child.fen), child]));
}

/**
 * The nodes of a tree tab's `root` that no chapter with active training trains, beyond the pauses the
 * merged tree shows: a chapter's `[Training "paused"]` leaves no mark in the merge, and its unmarked
 * move hides the pause another chapter has on the same move. A move the document does not hold (not
 * saved yet) goes with the move before it.
 */
export function nodesOfPausedChapters(
    root: TreeNode,
    document: Extract<RepertoireDocument, { status: "ready" }>,
): ReadonlySet<TreeNode> {
    const { tree, games } = document;
    if (!tree || !games.some((game) => game.inTree && game.trainingPaused)) return NO_NODES;
    // What the chapters with active training hold, and what of it they train.
    const held = new Set<TreeNode>();
    const trained = new Set<TreeNode>();
    for (const game of games) {
        if (!game.inTree || game.trainingPaused || !game.tree) continue;
        const pending = [{ node: game.tree.root, merged: tree.root, paused: false }];
        for (let frame = pending.pop(); frame; frame = pending.pop()) {
            const mergedChildren = childrenByState(frame.merged);
            for (const child of frame.node.children) {
                const merged = mergedChildren.get(getBoardState(child.fen));
                if (!merged) continue;
                const paused = frame.paused || child.trainingPaused === true;
                held.add(merged);
                if (!paused) trained.add(merged);
                pending.push({ node: child, merged, paused });
            }
        }
    }
    const inactive = new Set<TreeNode>();
    type Frame = { node: TreeNode; merged?: TreeNode; paused: boolean; inactive: boolean };
    const stack: Frame[] = [{ node: root, merged: tree.root, paused: false, inactive: false }];
    for (let frame = stack.pop(); frame; frame = stack.pop()) {
        const mergedChildren = childrenByState(frame.merged);
        for (const child of frame.node.children) {
            const merged = mergedChildren.get(getBoardState(child.fen));
            const paused = frame.paused || merged?.trainingPaused === true;
            // A pause the merged tree shows speaks for itself, and can be lifted in the active
            // chapters that hold the move.
            const isInactive =
                frame.inactive ||
                (merged !== undefined && !trained.has(merged) && !(paused && held.has(merged)));
            if (isInactive) inactive.add(child);
            stack.push({ node: child, merged, paused, inactive: isInactive });
        }
    }
    return inactive;
}

/**
 * The own moves on the main line of each chapter with active training. A main line follows the first
 * move in training at every position, the one practice asks there.
 */
export function mainLineMoves(
    document: Extract<RepertoireDocument, { status: "ready" }>,
): MainLineMoves {
    const { color, games } = document;
    const moves = new Map<string, Map<string, number[]>>();
    for (const game of games) {
        if (!game.inTree || game.trainingPaused || !game.tree) continue;
        const next = (node: TreeNode) =>
            node.children.find((child) => isTrained(node, child, color, NO_NODES, undefined));
        let node = game.tree.root;
        for (let child = next(node); child; node = child, child = next(node)) {
            if (!isUserToMove(node.halfMoves, color)) continue;
            const position = getBoardState(node.fen);
            const played = moves.get(position) ?? new Map<string, number[]>();
            moves.set(position, played);
            const chapters = played.get(child.san!) ?? [];
            played.set(child.san!, chapters);
            // A main line that repeats a position plays there once more.
            if (chapters.at(-1) !== game.index) chapters.push(game.index);
        }
    }
    return moves;
}

export type MainMovesRequest = OneReplyRequest & {
    mainLines: MainLineMoves;
    /** Whether a position (`getBoardState`) keeps its main move whatever main line that pauses. */
    accepts?: (boardState: string) => boolean;
};

/**
 * `decideOneReply` that leaves a position as it is where its main move would pause a move on a
 * chapter's main line, unless the position's move is chosen or `accepts` names the position: which of the two chapters stays in training is the player's decision. `conflicts` holds
 * what would be decided at each position left for that reason.
 */
export function decideMainMoves(
    root: TreeNode,
    { mainLines, accepts, ...request }: MainMovesRequest,
): { decisions: OneReplyDecision[]; conflicts: ReadonlyMap<string, OneReplyDecision> } {
    const conflicts = new Map<string, OneReplyDecision>();
    for (;;) {
        const decisions = decideOneReply(root, {
            ...request,
            decides: (position) =>
                !conflicts.has(position) && request.decides?.(position) !== false,
        });
        const cut = decisions.filter(
            ({ boardState, kept, paused }) =>
                !kept.chosen &&
                !accepts?.(boardState) &&
                paused.some((san) => mainLines.get(boardState)?.has(san)),
        );
        if (cut.length === 0) return { decisions, conflicts };
        // What stays in training here may bring positions further down back: decide again.
        for (const decision of cut) conflicts.set(decision.boardState, decision);
    }
}

/**
 * One kept move for each position where several own moves are in training, and for each one
 * `choices` names. Positions are decided from the start on, so one that only moves leaving training
 * reach is not decided any more, and the place that decides a position stays trained. A chosen move
 * that training would not reach afterwards is not taken: the position keeps its main move, the one
 * practice asks there.
 */
export function decideOneReply(root: TreeNode, request: OneReplyRequest): OneReplyDecision[] {
    const choices = new Map(request.choices);
    for (;;) {
        const { decisions, reached } = decideOnce(root, { ...request, choices });
        const lost = decisions.filter(
            ({ boardState, kept }) => kept.chosen && !reached.has(boardState),
        );
        if (lost.length === 0) return decisions;
        for (const { boardState } of lost) choices.delete(boardState);
    }
}

function decideOnce(
    root: TreeNode,
    { color, start = [], inactive = NO_NODES, choices, decides }: OneReplyRequest,
): { decisions: OneReplyDecision[]; reached: ReadonlySet<string> } {
    const startPath = [...start];
    const stateOf = new Map<TreeNode, string>();
    for (const [boardState, places] of Object.entries(getMemoizedBoardStateMap(root, []))) {
        for (const { node } of places) stateOf.set(node, boardState);
    }
    const choiceAt = (boardState: string) =>
        decides?.(boardState) === false ? undefined : choices?.get(boardState);
    const chosenAt = (node: TreeNode) =>
        isUserToMove(node.halfMoves, color) ? choiceAt(stateOf.get(node)!) : undefined;
    const trainedChildren = (node: TreeNode) =>
        node.children.filter((child) => isTrained(node, child, color, inactive, chosenAt(node)));

    // The own moves in training per position, before anything is decided.
    const replies = new Map<string, Set<string>>();
    const pending = [root];
    for (let node = pending.pop(); node; node = pending.pop()) {
        const children = trainedChildren(node);
        pending.push(...children);
        if (!isUserToMove(node.halfMoves, color)) continue;
        const boardState = stateOf.get(node)!;
        const known = replies.get(boardState) ?? new Set();
        for (const { san } of children) if (san !== null) known.add(san);
        replies.set(boardState, known);
    }

    const decided = new Map<string, OneReplyDecision>();
    const reached = new Set<string>();
    let level: Place[] = [{ node: root, path: [] }];
    while (level.length > 0) {
        // Everything before this depth is decided, so the places here stay trained.
        const here = new Map<string, Place[]>();
        for (const place of level) {
            const boardState = stateOf.get(place.node)!;
            if (!isUserToMove(place.node.halfMoves, color) || decided.has(boardState)) continue;
            const known = here.get(boardState);
            if (known) known.push(place);
            else here.set(boardState, [place]);
        }
        for (const [boardState, places] of here) {
            if (decides?.(boardState) === false) continue;
            const trained = replies.get(boardState)!;
            const wanted = choiceAt(boardState);
            const chosen = wanted !== undefined && trained.has(wanted);
            if (!chosen && trained.size < 2) continue;
            const answering = places.filter(({ node }) => trainedChildren(node).length > 0);
            const place =
                answering.find(({ path }) => isInPracticeScope(path, startPath)) ?? answering[0];
            // Only places further down answer here: the first of them decides, at its depth.
            if (!place) continue;
            const san = chosen ? wanted : trainedChildren(place.node)[0].san!;
            decided.set(boardState, { boardState, ...place, kept: { san, chosen }, paused: [] });
        }
        level = level.flatMap(({ node, path }) => {
            const decision = isUserToMove(node.halfMoves, color)
                ? decided.get(stateOf.get(node)!)
                : undefined;
            const trained = new Set(trainedChildren(node));
            return node.children.flatMap((child, index) => {
                if (!trained.has(child)) return [];
                if (decision && child.san !== decision.kept.san) {
                    if (!decision.paused.includes(child.san!)) decision.paused.push(child.san!);
                    return [];
                }
                if (decision) reached.add(decision.boardState);
                return [{ node: child, path: [...path, index] }];
            });
        });
    }
    // Moves further down may have left training with a line above them: nothing is then decided.
    const decisions = [...decided.values()].filter(
        ({ kept, paused }) => kept.chosen || paused.length > 0,
    );
    return { decisions, reached };
}

/**
 * The pause marks that bring `decisions` about in one tree, a move before those below it: the tree
 * they were decided on, or a chapter of it. A move below another pause needs no mark, and only
 * lines in training change. `kept` are the positions whose kept move this tree trains afterwards: of
 * several chapters one at least must, or the position would leave training.
 */
export function pauseChangesFor(
    root: TreeNode,
    color: Color,
    decisions: readonly OneReplyDecision[],
    inactive: ReadonlySet<TreeNode> = NO_NODES,
): { changes: PauseChange[]; kept: ReadonlySet<string> } {
    const keptAt = new Map(decisions.map(({ boardState, kept }) => [boardState, kept]));
    const changes: PauseChange[] = [];
    const keptHere = new Set<string>();
    const stack: Place[] = [{ node: root, path: [] }];
    for (let place = stack.pop(); place; place = stack.pop()) {
        const { node, path } = place;
        const kept = isUserToMove(node.halfMoves, color)
            ? keptAt.get(getBoardState(node.fen))
            : undefined;
        const next: Place[] = [];
        for (const [index, child] of node.children.entries()) {
            const chosen = kept?.chosen ? kept.san : undefined;
            if (!isTrained(node, child, color, inactive, chosen)) continue;
            const childPath = [...path, index];
            if (kept && child.san !== kept.san) {
                changes.push({ path: childPath, paused: true });
                continue;
            }
            if (kept) keptHere.add(getBoardState(node.fen));
            if (child.trainingPaused) changes.push({ path: childPath, paused: false });
            next.push({ node: child, path: childPath });
        }
        stack.push(...next.reverse());
    }
    return { changes, kept: keptHere };
}

/**
 * The positions (`getBoardState`) of the player's first move of the game. Several first moves
 * (1. e4 and 1. d4) often stand for whole repertoires, so settling all positions at once leaves
 * them out.
 */
export function firstMovePositions(root: TreeNode, color: Color): ReadonlySet<string> {
    const nodes = isUserToMove(root.halfMoves, color) ? [root] : root.children;
    return new Set(nodes.map((node) => getBoardState(node.fen)));
}
