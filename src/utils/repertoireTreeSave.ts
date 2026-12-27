/**
 * Saving a repertoire's tree back into its games (f-20261212-08, O5 of the three-views plan; the
 * reviewed rules are C2 of `tasks/plans/2026-12-13-repertoire-tree-tab.md`). The games are the
 * stored truth and the tree is their merge: a save writes exactly the games the edit touches, into
 * the games that hold each changed move, and refuses what the games cannot express.
 *
 * Node identity is the move sequence from the tree's root: two children of one node are the same
 * move exactly when they reach the same board state, so the walk matches children level by level
 * by `getBoardState`, which also matches a castling move written either way. One game may hold the
 * same move twice below one node (the merge joins them), so a game holds a node through a list of
 * its own nodes.
 */
import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { isPgnContentError } from "@/platform/errors";
import { cancellationError } from "@/platform/tauri";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import { PGN_TEXT_MAX } from "@/state/store/tabStorage";
import {
    formatPgnEval,
    parsePGNWithLossReport,
    serializeTree,
    utf8ByteLength,
} from "@/utils/chess";
import { parseSanOrUci, positionFromFen } from "@/utils/chessops";
import {
    cloneShape,
    mergeRepertoireGames,
    repertoireSizeRefusal,
    shapeKey,
    type RepertoireMergeResult,
} from "@/utils/repertoireImport";
import {
    createNode,
    defaultTree,
    getBoardState,
    longestBoardStatePath,
    normalizeFen,
    treeIterator,
    type GameHeaders,
    type TreeNode,
    type TreeState,
} from "@/utils/treeReducer";

type ReadyDocument = Extract<RepertoireDocument, { status: "ready" }>;

export type TreeSaveRefusalReason =
    /** The games' own orders cannot produce the tree's order (moves of different games). */
    | "order"
    /** The written games would not merge back into the edited tree. */
    | "merge"
    /** A written game would exceed the PGN size or line bounds. */
    | "bound"
    /** The document has no tree to save into. */
    | "no-tree";

export type TreeSaveRefusal = { status: "refused"; reason: TreeSaveRefusalReason };

export type TreeSavePlan = {
    status: "plan";
    replace: { index: number; stamp: string; pgn: string }[];
    delete: { index: number; stamp: string }[];
    append: string[];
};

/** The annotation fields the merge reads, as a PGN round trip keeps them (C2.3). */
type MergedFields = {
    nags: string;
    shapes: string;
    comment: string;
    startingComment: string | undefined;
    commands: string;
    score: string;
    diagram: boolean;
    positionName: string | undefined;
    positionOrder: number | undefined;
    folder: string | undefined;
    coachComment: string | undefined;
};

function mergedFields(node: TreeNode): MergedFields {
    return {
        nags: [...new Set(node.nags)].sort((a, b) => a - b).join(","),
        shapes: [...new Set(node.shapes.map(shapeKey))].sort().join(";"),
        comment: node.comment.trim(),
        startingComment: node.startingComment,
        commands: node.commands || "",
        score: formatPgnEval(node),
        diagram: node.diagram === true,
        positionName: node.positionName,
        positionOrder: node.positionName === undefined ? undefined : node.positionOrder,
        folder: node.folder,
        coachComment: node.coachComment,
    };
}

const FIELD_NAMES = Object.keys(mergedFields(defaultTree().root)) as (keyof MergedFields)[];

/** Writes `field` of `from` onto `to`, as the merge would read it back. */
function writeField(to: TreeNode, from: TreeNode, field: keyof MergedFields): void {
    switch (field) {
        case "nags":
            to.nags = [...from.nags];
            return;
        case "shapes":
            to.shapes = from.shapes.map(cloneShape);
            return;
        case "comment":
            to.comment = from.comment;
            return;
        case "startingComment":
            if (from.startingComment === undefined) delete to.startingComment;
            else to.startingComment = from.startingComment;
            return;
        case "commands":
            if (from.commands) to.commands = from.commands;
            else delete to.commands;
            return;
        case "score":
            to.score = from.score === null ? null : structuredClone(from.score);
            to.depth = from.score === null ? null : from.depth;
            return;
        case "diagram":
            if (from.diagram) to.diagram = true;
            else delete to.diagram;
            return;
        case "positionName":
        case "positionOrder":
            if (from.positionName === undefined) {
                delete to.positionName;
                delete to.positionOrder;
            } else {
                to.positionName = from.positionName;
                if (from.positionOrder === undefined) delete to.positionOrder;
                else to.positionOrder = from.positionOrder;
            }
            return;
        case "folder":
            if (from.folder === undefined) delete to.folder;
            else to.folder = from.folder;
            return;
        case "coachComment":
            if (from.coachComment === undefined) delete to.coachComment;
            else to.coachComment = from.coachComment;
            return;
    }
}

function differingFields(a: TreeNode, b: TreeNode): (keyof MergedFields)[] {
    const left = mergedFields(a);
    const right = mergedFields(b);
    return FIELD_NAMES.filter((name) => left[name] !== right[name]);
}

function childByBoardState(node: TreeNode, boardState: string): TreeNode | undefined {
    return node.children.find((child) => getBoardState(child.fen) === boardState);
}

/**
 * How two trees compare as repertoire trees: `equal` when they hold the same moves in the same
 * order with the same merged annotations, `order` when only some child order differs, else `merge`.
 */
export function compareRepertoireTrees(a: TreeNode, b: TreeNode): "equal" | "order" | "merge" {
    if (getBoardState(a.fen) !== getBoardState(b.fen)) return "merge";
    let orderOnly = false;
    const stack: [TreeNode, TreeNode][] = [[a, b]];
    while (stack.length > 0) {
        const [left, right] = stack.pop()!;
        if (differingFields(left, right).length > 0) return "merge";
        if (left.trainingPaused !== right.trainingPaused) return "merge";
        if (left.children.length !== right.children.length) return "merge";
        const rightStates = right.children.map((child) => getBoardState(child.fen));
        for (const [index, child] of left.children.entries()) {
            const state = getBoardState(child.fen);
            const match = right.children[rightStates.indexOf(state)];
            if (!match) return "merge";
            if (rightStates[index] !== state) orderOnly = true;
            stack.push([child, match]);
        }
    }
    return orderOnly ? "order" : "equal";
}

/** Per node of `root` whether its training is paused, by its own mark or one above it. */
function pausedStates(root: TreeNode): Map<TreeNode, boolean> {
    const states = new Map([[root, false]]);
    // Pre-order: a parent's state is known before its children's.
    for (const { node } of treeIterator(root)) {
        for (const child of node.children) {
            states.set(child, states.get(node)! || child.trainingPaused === true);
        }
    }
    return states;
}

/**
 * Brings the games' training pauses in line with the edited tree. A move whose state there differs
 * from `merged`, the merge of the games after the structural edits, gets the edited state in each
 * game holding it; every other move keeps its game's own. A pause covers everything below it, so a
 * game move above one that is trained becomes trained too, and the lines beside it keep their
 * pause by marks of their own. In the edited tree such a move is trained already, so the games
 * merge back to it.
 */
function settlePauses(
    edited: TreeNode,
    merged: TreeNode,
    holders: ReadonlyMap<TreeNode, readonly { game: EditedGame; node: TreeNode }[]>,
    games: readonly EditedGame[],
): void {
    const before = pausedStates(merged);
    const after = pausedStates(edited);
    /** The state the edit gives a game's node; a node without one keeps its own. */
    const wanted = new Map<TreeNode, boolean>();
    const stack: [TreeNode, TreeNode][] = [[edited, merged]];
    while (stack.length > 0) {
        const [target, held] = stack.pop()!;
        const paused = after.get(target)!;
        if (before.get(held) !== paused) {
            for (const { node } of holders.get(held) ?? []) wanted.set(node, paused);
        }
        for (const child of target.children) {
            const match = childByBoardState(held, getBoardState(child.fen));
            if (match) stack.push([child, match]);
        }
    }
    if (wanted.size === 0) return;
    for (const game of games) {
        const own = pausedStates(game.root);
        const settled = new Map<TreeNode, boolean>();
        // Children before their parent.
        for (const node of [...own.keys()].reverse()) {
            const paused = wanted.get(node) ?? own.get(node)!;
            settled.set(node, paused && node.children.every((child) => settled.get(child)));
        }
        if ([...own].every(([node, paused]) => settled.get(node) === paused)) continue;
        for (const node of own.keys()) {
            for (const child of node.children) {
                if (settled.get(child) && !settled.get(node)) child.trainingPaused = true;
                else delete child.trainingPaused;
            }
        }
        game.touched = true;
    }
}

/** The board states along `path` from `root`, or `null` when the path does not resolve. */
function boardStatesAlong(root: TreeNode, path: readonly number[]): string[] | null {
    const states: string[] = [];
    let node = root;
    for (const index of path) {
        const child = node.children[index];
        if (!child) return null;
        states.push(getBoardState(child.fen));
        node = child;
    }
    return states;
}

/**
 * An index path from `root` through moves reaching `states`, or `null` when no line of the game
 * holds them all. A game holding one move twice is searched through both.
 */
function pathOfBoardStates(root: TreeNode, states: readonly string[]): number[] | null {
    const path = longestBoardStatePath(root, states);
    return path.length === states.length ? path : null;
}

/**
 * Plays `source`'s move on `parent` (a node of a game, with that game's own position and move
 * count) and returns the new node, with `source`'s merged annotations; `null` when the move is not
 * legal there.
 */
function playInto(parent: TreeNode, source: TreeNode): TreeNode | null {
    const [position] = positionFromFen(parent.fen);
    if (!position) return null;
    let move = source.move && position.isLegal(source.move) ? source.move : null;
    if (!move && source.san) move = parseSanOrUci(position, source.san);
    if (!move || !position.isLegal(move)) return null;
    const san = makeSan(position, move);
    position.play(move);
    const node = createNode({
        fen: makeFen(position.toSetup()),
        move: { ...move },
        san,
        halfMoves: parent.halfMoves + 1,
    });
    for (const field of FIELD_NAMES) writeField(node, source, field);
    parent.children.push(node);
    return node;
}

/** Copies `source`'s whole subtree under `target` (a node of one game). */
function graft(target: TreeNode, source: TreeNode): boolean {
    const stack: [TreeNode, TreeNode][] = [[target, source]];
    while (stack.length > 0) {
        const [into, from] = stack.pop()!;
        for (const child of from.children) {
            const played = playInto(into, child);
            if (!played) return false;
            stack.push([played, child]);
        }
    }
    return true;
}

type EditedGame = {
    /** The game's index in the file, or `null` for a game the save appends. */
    index: number | null;
    stamp: string;
    headers: GameHeaders;
    root: TreeNode;
    /** The board states to the game's Start mark, when it has one. */
    startStates: string[] | null;
    touched: boolean;
    deleted: boolean;
};

/**
 * `edited`, the root of a whole tree from outside the tab, as a save and a reopen would give it
 * back in place of `current`, which starts from the same board state: merged by the document's
 * rules, so what no save writes (clock times, a game end, the move counters of the start position)
 * is not in it.
 */
export function asSavedTree(edited: TreeNode, current: TreeNode): RepertoireMergeResult {
    // The colour is only a header of the result, which holds the moves.
    return mergeRepertoireGames(current.fen, "white", [edited]);
}

/** Merges `games` in order with the document's rules, recording which game nodes form each node. */
function mergeGames(
    document: ReadyDocument,
    rootFen: string,
    games: readonly EditedGame[],
): { tree: TreeNode; holders: Map<TreeNode, { game: EditedGame; node: TreeNode }[]> } | null {
    const holders = new Map<TreeNode, { game: EditedGame; node: TreeNode }[]>();
    const result = mergeRepertoireGames(
        rootFen,
        document.color,
        games.map((game) => game.root),
        (merged, node, index) => {
            const list = holders.get(merged);
            const entry = { game: games[index], node };
            if (list) list.push(entry);
            else holders.set(merged, [entry]);
        },
    );
    return result.ok ? { tree: result.tree.root, holders } : null;
}

/**
 * Plans the save of `edited` (the tree tab's tree) into the games of `document` (C2). The document
 * must be the one the tab was built from; the caller checks its stamp first.
 */
export async function planTreeSave(
    document: ReadyDocument,
    edited: TreeState,
    options?: { signal?: AbortSignal },
): Promise<TreeSavePlan | TreeSaveRefusal> {
    const signal = options?.signal;
    if (signal?.aborted) throw cancellationError();
    const base = document.tree;
    if (!base || !document.membership) return { status: "refused", reason: "no-tree" };
    // The start position belongs to the games. A root with another FEN, if only its move counters,
    // was installed in place of this tree: its missing moves are not deletions (f-20261224-41).
    if (normalizeFen(base.root.fen) !== normalizeFen(edited.root.fen)) {
        return { status: "refused", reason: "merge" };
    }
    const membership = document.membership;

    const games: EditedGame[] = document.games
        .filter((game) => game.inTree && game.tree)
        .map((game) => ({
            index: game.index,
            stamp: game.stamp,
            headers: game.tree!.headers,
            root: structuredClone(game.tree!.root),
            startStates:
                game.start.length > 0 ? boardStatesAlong(game.tree!.root, game.start) : null,
            touched: false,
            deleted: false,
        }));
    const byIndex = new Map(games.map((game) => [game.index!, game]));

    // A tree without games: any change creates the first game (C2.2).
    if (games.length === 0) {
        if (compareRepertoireTrees(base.root, edited.root) === "equal") {
            return { status: "plan", replace: [], delete: [], append: [] };
        }
        const created = defaultTree(base.root.fen);
        created.headers = { ...created.headers, orientation: document.color };
        games.push({
            index: null,
            stamp: "",
            headers: created.headers,
            root: created.root,
            startStates: null,
            touched: true,
            deleted: false,
        });
    }

    // C2.1, C2.2, C2.4: structure. Each step pairs a node of T, its node in T' and the game nodes
    // holding it (several in one game when it holds the move twice).
    type Step = { base: TreeNode; edited: TreeNode; nodes: Map<EditedGame, TreeNode[]> };
    const rootNodes = new Map(games.map((game) => [game, [game.root]]));
    const stack: Step[] = [{ base: base.root, edited: edited.root, nodes: rootNodes }];
    while (stack.length > 0) {
        const step = stack.pop()!;
        const editedStates = new Set(step.edited.children.map((child) => getBoardState(child.fen)));
        // Removed moves leave every game that held them.
        for (const child of step.base.children) {
            const state = getBoardState(child.fen);
            if (editedStates.has(state)) continue;
            for (const index of membership.get(child) ?? []) {
                const game = byIndex.get(index);
                for (const node of (game && step.nodes.get(game)) ?? []) {
                    const kept = node.children.filter((c) => getBoardState(c.fen) !== state);
                    if (kept.length !== node.children.length) {
                        node.children = kept;
                        game!.touched = true;
                    }
                }
            }
        }
        // The games holding this node, in file order; the last one takes new moves.
        const holding = [...step.nodes.keys()];
        const last = holding[holding.length - 1];
        for (const child of step.edited.children) {
            const state = getBoardState(child.fen);
            const baseChild = childByBoardState(step.base, state);
            if (baseChild) {
                const nodes = new Map<EditedGame, TreeNode[]>();
                for (const [game, owned] of step.nodes) {
                    const own = owned.flatMap((node) =>
                        node.children.filter((c) => getBoardState(c.fen) === state),
                    );
                    if (own.length > 0) nodes.set(game, own);
                }
                stack.push({ base: baseChild, edited: child, nodes });
                continue;
            }
            // A new move goes into the last game holding its parent, with everything below it.
            const parent = last && step.nodes.get(last)?.at(-1);
            if (!last || !parent) return { status: "refused", reason: "merge" };
            const played = playInto(parent, child);
            if (!played || !graft(played, child)) return { status: "refused", reason: "merge" };
            last.touched = true;
        }
        // Each game orders its own children as the edited tree orders them (C2.4).
        const order = step.edited.children.map((child) => getBoardState(child.fen));
        for (const [game, owned] of step.nodes) {
            for (const node of owned) {
                const before = node.children.map((child) => getBoardState(child.fen));
                const sorted = [...node.children].sort(
                    (a, b) =>
                        order.indexOf(getBoardState(a.fen)) - order.indexOf(getBoardState(b.fen)),
                );
                if (sorted.some((child, at) => getBoardState(child.fen) !== before[at])) {
                    node.children = sorted;
                    game.touched = true;
                }
            }
        }
    }

    // C2.1: a game left without moves is deleted, unless it is the last member game left. Only a
    // removal touches a game here, so a game that was empty before is never among them.
    for (const game of games) {
        if (!game.touched || game.root.children.length > 0) continue;
        if (games.filter((other) => !other.deleted).length > 1) game.deleted = true;
    }
    const remaining = () => games.filter((game) => !game.deleted);

    // C2.3: annotations, compared with the merge of the games after the structural edits.
    const restructured = mergeGames(document, base.root.fen, remaining());
    if (!restructured) return { status: "refused", reason: "bound" };
    const annotate: [TreeNode, TreeNode][] = [[restructured.tree, edited.root]];
    while (annotate.length > 0) {
        const [merged, target] = annotate.pop()!;
        const fields = differingFields(merged, target);
        if (fields.length > 0) {
            for (const { game, node } of restructured.holders.get(merged) ?? []) {
                for (const field of fields) writeField(node, target, field);
                game.touched = true;
            }
        }
        for (const child of target.children) {
            const match = childByBoardState(merged, getBoardState(child.fen));
            if (match) annotate.push([match, child]);
        }
    }

    settlePauses(edited.root, restructured.tree, restructured.holders, remaining());

    // C2.5: a touched game's Start mark follows its move, or goes with it.
    for (const game of games) {
        if (!game.touched || game.deleted || !game.startStates) continue;
        const path = pathOfBoardStates(game.root, game.startStates);
        const headers = { ...game.headers };
        if (path && path.length > 0) headers.start = path;
        else delete headers.start;
        game.headers = headers;
    }

    // C2.6: serialise, parse back and merge; the result must be the edited tree.
    const written = new Map<EditedGame, string>();
    const reparsed: EditedGame[] = [];
    for (const game of remaining()) {
        if (!game.touched) {
            reparsed.push(game);
            continue;
        }
        const tree: TreeState = {
            ...defaultTree(game.root.fen),
            headers: game.headers,
            root: game.root,
        };
        const pgn = serializeTree(tree);
        if (repertoireSizeRefusal(tree) !== null || utf8ByteLength(pgn) > PGN_TEXT_MAX) {
            return { status: "refused", reason: "bound" };
        }
        written.set(game, pgn);
        let parsed: Awaited<ReturnType<typeof parsePGNWithLossReport>>;
        try {
            parsed = await parsePGNWithLossReport(pgn, undefined, options);
        } catch (error) {
            // A text the lexer refuses as content cannot be written as it is.
            if (!signal?.aborted && isPgnContentError(error)) {
                return { status: "refused", reason: "merge" };
            }
            throw error;
        }
        if (parsed.losses.length > 0) return { status: "refused", reason: "merge" };
        reparsed.push({ ...game, root: parsed.tree.root });
    }
    if (signal?.aborted) throw cancellationError();
    const check = mergeGames(document, base.root.fen, reparsed);
    if (!check) return { status: "refused", reason: "bound" };
    const verdict = compareRepertoireTrees(check.tree, edited.root);
    if (verdict !== "equal") return { status: "refused", reason: verdict };

    const plan: TreeSavePlan = { status: "plan", replace: [], delete: [], append: [] };
    for (const game of games) {
        if (game.index === null) {
            if (!game.deleted) plan.append.push(written.get(game)!);
        } else if (game.deleted) {
            plan.delete.push({ index: game.index, stamp: game.stamp });
        } else if (game.touched) {
            plan.replace.push({ index: game.index, stamp: game.stamp, pgn: written.get(game)! });
        }
    }
    return plan;
}
