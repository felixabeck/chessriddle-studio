import { produce } from "immer";
import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Move } from "chessops";
import { INITIAL_FEN, makeCastlingFen, makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import type { NoveltyOutcome, Outcome, ScoresheetLayoutBlock, Score } from "@/bindings";
import type { BoundedGoMode } from "@/utils/engines";
import type { EngineScores } from "@/utils/engineScores";
import type { ReviewFact, ReviewJudgementEntry } from "@/utils/gameReview";
import type { PuzzleSession } from "@/state/puzzleSession";
import { dropInvalidEpSquare, positionFromFen } from "@/utils/chessops";
import { hasMistakeNag } from "@/utils/annotation";
import { isInPracticeScope, isUserToMove } from "@/utils/practiceScope";

export interface ScoresheetReviewStop {
    /** 0-based sheet ply where reading stopped (number of legal plies before the first unplayable token). */
    ply: number;
    /** Sheet tokens from `ply` onward (`tokens[0]` is the token that did not fit). */
    tokens: string[];
    /** Optional per-token remaining clock times in seconds, parallel to `tokens` (`null` = absent). */
    clocks?: (number | null)[];
}

/** Where the move table sits on the photos a review was read from. */
export interface ScoresheetReviewLayout {
    /** Ids of the photos the layout belongs to; `null` when the photos could not be stored. */
    photoIds: string[] | null;
    blocks: ScoresheetLayoutBlock[];
}

export interface ScoresheetReview {
    stopped?: ScoresheetReviewStop;
    layout?: ScoresheetReviewLayout;
    /** A move without a written time takes its side's time above (`copyBlankClocks`). */
    copyBlankTimes?: true;
}

export interface TreeState {
    root: TreeNode;
    headers: GameHeaders;
    position: number[];
    dirty: boolean;
    sourceStamp: string | null;
    appendAttempted: boolean;
    storeAttempts?: string[];
    report: ReportState;
    puzzleSession?: PuzzleSession;
    /** Review state of a game imported from a scoresheet photo. Never saved into a PGN. */
    scoresheetReview?: ScoresheetReview;
    /** The live engine's evaluations, kept beside the tree: a score is no edit of the game. */
    engineScores?: EngineScores;
}

type BoardStateMap = Record<string, { node: TreeNode; path: number[] }[]>;

// Keep both callers' maps (whole tree [] and chapter Start path) per root without evicting each other.
const MAX_CACHED_START_PATHS_PER_ROOT = 2;
const boardStateMapCache = new WeakMap<TreeNode, Map<string, BoardStateMap>>();

export const GAME_END_COMMAND = "gameend";
export const GAME_END_PROSE = "Game ended here";
/**
 * Retired Studio mark of an imported own reply that differed from the repertoire (`[%crreview]`,
 * released in 1.4.0). Read and dropped: it sets nothing, and a save no longer writes it.
 */
export const REVIEW_MARK_COMMAND = "crreview";
/** Studio comment command naming a position: `[%crname <encoded text>]`. */
export const POSITION_NAME_COMMAND = "crname";
/**
 * Studio comment command ranking a named position among its siblings in the named-position list:
 * `[%crorder <n>]`, written right after the node's `crname`.
 */
export const POSITION_ORDER_COMMAND = "crorder";
/** Highest rank `[%crorder …]` holds; a larger number is not a rank and is kept verbatim. */
export const MAX_POSITION_ORDER = 999_999;
/**
 * Studio comment command putting the lines through a move into a folder of the repertoire's Folders
 * view: `[%crfolder <encoded name>]`, or a bare `[%crfolder]` for the Main folder. A mark covers
 * every line through its move unless a deeper mark says otherwise.
 */
export const FOLDER_COMMAND = "crfolder";
/** The folder mark of the Main folder (a bare `[%crfolder]`); lines without any mark are in Main too. */
export const MAIN_FOLDER = "";
/**
 * Retired Studio mark that kept an own reply beside the main one in training (`[%crkeep]`, never
 * released). Practice accepts every own reply now, so a bare one on a move is read and dropped.
 */
export const KEEP_BOTH_COMMAND = "crkeep";
/**
 * Bare Studio comment command on a move whose training is paused, with everything below it:
 * `[%crpause]`.
 */
export const PAUSE_COMMAND = "crpause";
/** Longest position name, in characters (code points). */
export const MAX_POSITION_NAME_LENGTH = 80;
/**
 * A name field's `maxLength`: one character can take two UTF-16 units, which is what the input
 * counts. The exact limit is checked on the normalised name.
 */
export const POSITION_NAME_INPUT_MAX_UNITS = MAX_POSITION_NAME_LENGTH * 2;
/** Studio comment command carrying the Coach's comment on a move: `[%crcoach <encoded text>]`. */
export const COACH_COMMENT_COMMAND = "crcoach";
/** Bare Studio comment command on the first move of a variation the Coach wrote. */
export const COACH_LINE_COMMAND = "crcoachline";
/** Longest Coach comment, in UTF-8 bytes (`MAX_COACH_COMMENT_BYTES` in `game_comment_edit.rs`). */
export const MAX_COACH_COMMENT_BYTES = 2048;
// Match the lexer's text bound so every parsed termination can survive tab hydration.
export const MAX_GAME_END_TERMINATION_LENGTH = 10 * 1024 * 1024;

export interface TreeNode {
    fen: string;
    move: Move | null;
    san: string | null;
    children: TreeNode[];
    /**
     * The game's own evaluation: read from the source PGN or written by a game report. Saved,
     * unless a stored review is shown over it (`shownReview`): read what is saved with
     * `savedAnalysis`.
     */
    score: Score | null;
    depth: number | null;
    halfMoves: number;
    shapes: DrawShape[];
    nags: number[];
    comment: string;
    /** Embedded `[%…]` commands the tree does not model, verbatim. */
    commands?: string;
    /** A variation's comment that precedes its first move, verbatim (commands included). */
    startingComment?: string;
    clock?: number;
    gameEnd?: { termination?: string };
    /** The notation shows a small board of this position (ChessBase's `[#]` comment marker). */
    diagram?: true;
    /**
     * First node of a better line a game report added. Session and tab storage only: never
     * written to PGN, so a saved and reopened line is an ordinary variation. A line the player
     * edits loses it and is theirs (`ownEditedReportLines`).
     */
    reportLine?: true;
    /**
     * With `reportLine`: the line belongs to a stored review that is only shown (`shownReview`),
     * so `writePGN` leaves it out. Session and tab storage only. Saving the review into the game,
     * or editing the line, ends it.
     */
    shownLine?: true;
    /**
     * NAG code of the move-quality mark a game report wrote on this move, so a later report can
     * tell its own marks from the user's. Only valid while it is the move's one move-quality
     * mark; a user edit of that mark removes it and sets `reportMarkOverridden`. Session and tab
     * storage only: never written to PGN, so no mark of a saved and reopened game counts as the
     * report's. Read it through `getReportMarkState` in `src/utils/gameReview.ts`.
     */
    reportMark?: number;
    /**
     * A game report wrote a move-quality mark here and the user changed or removed it since, so
     * the user's decision counts (or the move is no longer a key moment). Never set together with
     * `reportMark`. Session and tab storage only, like `reportMark`; read it through
     * `getReportMarkState`.
     */
    reportMarkOverridden?: true;
    /**
     * NAG code of the move-quality mark the user set by hand on this move (`setAnnotation`), so
     * the Coach can tell the player's own judgement from a mark of unknown origin. Only valid
     * while it is the move's one move-quality mark. Session and tab storage only, like
     * `reportMark`: a saved and reopened game, an import or any other source leaves every mark of
     * unknown origin. Read it through `getPlayerSetMark` in `src/utils/gameReview.ts`.
     */
    playerSetMark?: number;
    /**
     * A stored review is shown on this move without being part of the game: `score`, `depth` and,
     * with `mark`, the `reportMark` NAG are the review's, and this holds the game's own evaluation
     * beneath. Everything that saves or copies the game reads `savedAnalysis`. Session and tab
     * storage only; a report the user runs writes its values into the game and ends it.
     */
    shownReview?: ShownReview;
    /**
     * Move flagged for review during a scoresheet photo import. Session and tab storage only:
     * never written to PGN, and only active while `scoresheetReview` is present.
     */
    unsure?: true;
    /**
     * `clock` was not written on the scoresheet but copied from the side's time above
     * (`copyBlankClocks` in `src/utils/scoresheet.ts`). Session and tab storage only, and only
     * during a scoresheet review: the PGN holds an ordinary clock.
     */
    clockCopied?: true;
    /**
     * Name of this position (never on the root): normalised plain text, at most
     * `MAX_POSITION_NAME_LENGTH` characters. Persisted as `[%crname …]` in PGN and in tab storage.
     */
    positionName?: string;
    /**
     * Rank of this named position among its siblings in the named-position list (1 to
     * `MAX_POSITION_ORDER`), set by dragging the list. Ranked siblings come first by rank, the
     * others follow in tree order. Persisted as `[%crorder …]` beside the name, and only with it.
     */
    positionOrder?: number;
    /**
     * Folder of the lines through this move (never on the root), until a deeper move names
     * another: a folder name (`isValidFolderName`) or `MAIN_FOLDER`. Persisted as `[%crfolder …]`
     * in PGN and in tab storage.
     */
    folder?: string;
    /**
     * The Coach's comment on this move (never on the root), apart from the player's `comment`:
     * normalised text of at most `MAX_COACH_COMMENT_BYTES` UTF-8 bytes. Persisted as
     * `[%crcoach …]` in PGN and in tab storage.
     */
    coachComment?: string;
    /**
     * The move opens a variation the Coach wrote. Only on a variation's first move (never a first
     * child); persisted as a bare `[%crcoachline]` on that move.
     */
    coachLine?: true;
    /**
     * Training is paused from this move on (never on the root): it and everything below it is not
     * asked (`trainedNodes`), and stays part of the repertoire. Persisted as a bare `[%crpause]`.
     */
    trainingPaused?: true;
}

/** The game's own evaluation beneath a shown review, and whether the review's mark is shown. */
export type ShownReview = Pick<TreeNode, "score" | "depth"> & { mark?: true };

/** The evaluation and NAGs that belong to the game, without those of a review only shown on it. */
export function savedAnalysis(
    node: Pick<TreeNode, "score" | "depth" | "nags" | "reportMark" | "shownReview">,
): Pick<TreeNode, "score" | "depth" | "nags"> {
    const { score, depth, nags, reportMark, shownReview } = node;
    if (!shownReview) return { score, depth, nags };
    return {
        score: shownReview.score,
        depth: shownReview.depth,
        nags: shownReview.mark ? nags.filter((code) => code !== reportMark) : nags,
    };
}

/**
 * Whether the continuation `child` at `index` of its parent shows. The game's own continuation and
 * the player's variations always do; `showEngineLines` false hides the better lines a report added.
 */
export function isVisibleContinuation(
    child: Pick<TreeNode, "reportLine">,
    index: number,
    showEngineLines: boolean,
): boolean {
    return index === 0 || showEngineLines || child.reportLine !== true;
}

export type ListNode = {
    position: number[];
    node: TreeNode;
};

export type EffectiveGameEnd = ListNode & {
    node: TreeNode & { gameEnd: NonNullable<TreeNode["gameEnd"]> };
};

/**
 * Every node of the tree with its path, in tree order. With `enters`, a move it refuses is left out
 * together with everything below it.
 */
export function* treeIterator(
    node: TreeNode,
    enters?: (parent: TreeNode, child: TreeNode) => boolean,
): Generator<ListNode> {
    const stack: ListNode[] = [{ position: [], node }];
    while (stack.length > 0) {
        const { position, node } = stack.pop()!;
        yield { position, node };
        for (let i = node.children.length - 1; i >= 0; i--) {
            if (enters && !enters(node, node.children[i])) continue;
            stack.push({ position: [...position, i], node: node.children[i] });
        }
    }
}

export function* treeIteratorMainLine(node: TreeNode): Generator<ListNode> {
    let currentNode: TreeNode | undefined = node;
    let position: number[] = [];
    while (currentNode) {
        yield { position, node: currentNode };
        currentNode = currentNode.children[0];
        position = [...position, 0];
    }
}

/**
 * The moves the game was played with: the main line up to its marked end (`getEffectiveGameEnd`).
 * Moves added after the end continue the main line but are analysis, so a report reads this line.
 */
export function* treeIteratorPlayedLine(root: TreeNode): Generator<ListNode> {
    for (const entry of treeIteratorMainLine(root)) {
        yield entry;
        if (entry.node !== root && entry.node.gameEnd) return;
    }
}

/** The first marked mainline move is the played game's boundary. Root flags are inert. */
export function getEffectiveGameEnd(root: TreeNode): EffectiveGameEnd | undefined {
    let node: TreeNode | undefined = root.children[0];
    let depth = 1;
    while (node) {
        if (node.gameEnd) {
            return { position: Array<number>(depth).fill(0), node } as EffectiveGameEnd;
        }
        node = node.children[0];
        depth++;
    }
    return undefined;
}

export function getEffectiveTermination(
    tree: Pick<TreeState, "root" | "headers">,
): string | undefined {
    return (
        getEffectiveGameEnd(tree.root)?.node.gameEnd.termination ?? tree.headers.other?.Termination
    );
}

/** Apply only once final load headers are known, never during persisted-tab hydration. */
export function applyGameEndLoadDefault(tree: TreeState): TreeState {
    let endNode: EffectiveGameEnd["node"] | undefined = getEffectiveGameEnd(tree.root)?.node;
    if (!endNode && tree.headers.result !== "*") {
        const last = getMainlineEndNode(tree.root);
        if (last !== tree.root) {
            endNode = Object.assign(last, { gameEnd: {} });
        }
    }
    if (
        endNode &&
        endNode.gameEnd.termination === undefined &&
        tree.headers.other?.Termination !== undefined
    ) {
        endNode.gameEnd = { termination: tree.headers.other.Termination };
        delete tree.headers.other.Termination;
    }
    return tree;
}

export function sanitizeGameEndTermination(text: string): string {
    return text
        .replace(/[\]{}\r\n]/g, " ")
        .slice(0, MAX_GAME_END_TERMINATION_LENGTH)
        .trim();
}

export function countMainPly(node: TreeNode): number {
    let count = 0;
    let cur = node;
    while (cur.children.length > 0) {
        count++;
        cur = cur.children[0];
    }
    return count;
}

/**
 * The one spelling a root FEN is installed with: trimmed, and without an en-passant square
 * the engine, game report and database would reject (f-20261115-25).
 */
export function normalizeFen(fen?: string): string {
    const trimmed = fen?.trim();
    return trimmed ? dropInvalidEpSquare(trimmed) : INITIAL_FEN;
}

export function defaultTree(fen?: string): TreeState {
    const normalizedFen = normalizeFen(fen);

    return {
        dirty: false,
        sourceStamp: null,
        appendAttempted: false,
        position: [],
        root: {
            fen: normalizedFen,
            move: null,
            san: null,
            children: [],
            score: null,
            depth: null,
            halfMoves: rootHalfMoves(normalizedFen),
            shapes: [],
            nags: [],
            comment: "",
        },
        headers: {
            id: 0,
            fen: normalizedFen,
            black: "",
            white: "",
            result: "*",
            event: "",
            site: "",
        },
        report: {
            inProgress: false,
            operationId: null,
        },
    };
}

export function rootHalfMoves(fen: string): number {
    return parseFen(fen).unwrap(
        (setup) => (setup.fullmoves - 1) * 2 + (setup.turn === "black" ? 1 : 0),
        () => 0,
    );
}

/**
 * Where a position (a `getBoardState` key) is in the tree now. The tree may have changed since
 * `path` was remembered, so the path is used only if it still resolves completely and still leads
 * to that position; otherwise the first node with the position is taken. `accept` narrows which
 * nodes count. `null` when the tree has none.
 */
export function locateBoardState(
    root: TreeNode,
    path: readonly number[],
    boardState: string,
    accept: (node: TreeNode) => boolean = () => true,
): { node: TreeNode; position: number[] } | null {
    const matches = (node: TreeNode) => getBoardState(node.fen) === boardState && accept(node);
    if (getResolvedPathLength(root, path) === path.length) {
        const node = getNodeAtPath(root, [...path]);
        if (matches(node)) return { node, position: [...path] };
    }
    for (const item of treeIterator(root)) {
        if (matches(item.node)) return { node: item.node, position: item.position };
    }
    return null;
}

/**
 * Where the position `fen` at that absolute half-move count is in the tree: the main line's node
 * first, then the first one anywhere, so a position the game repeats is found at its own moment.
 * `null` when the tree has none; a position before the root cannot be in it.
 */
export function locatePositionAt(root: TreeNode, fen: string, halfMoves: number): number[] | null {
    const boardState = getBoardState(fen);
    // The iterator visits the whole main line before any variation.
    for (const { node, position } of treeIterator(root)) {
        if (node.halfMoves === halfMoves && getBoardState(node.fen) === boardState) return position;
    }
    return null;
}

export function normalizeTreeHalfMoves(root: TreeNode): void {
    const initial = rootHalfMoves(root.fen);
    for (const { node, position } of treeIterator(root)) {
        node.halfMoves = initial + position.length;
    }
}

export function createNode({
    fen,
    move,
    san,
    halfMoves,
    clock,
}: {
    move: Move;
    san: string;
    fen: string;
    halfMoves: number;
    clock?: number;
}): TreeNode {
    return {
        fen,
        move,
        san,
        clock: clock === undefined ? undefined : clock / 1000,
        children: [],
        score: null,
        depth: null,
        halfMoves,
        shapes: [],
        nags: [],
        comment: "",
    };
}

export type FideNames = { white?: string; black?: string };

export type GameHeaders = {
    id: number;
    fen: string;
    event: string;
    site: string;
    date?: string | null;
    time?: string | null;
    round?: string | null;
    white: string;
    white_elo?: number | null;
    black: string;
    black_elo?: number | null;
    result: Outcome;
    time_control?: string | null;
    white_time_control?: string | null;
    black_time_control?: string | null;
    eco?: string | null;
    variant?: string | null;
    other?: Record<string, string>;
    /** The names the FIDE IDs in `other` were read with; a side's ID is written only beside it. */
    fide_names?: FideNames;
    // Repertoire headers
    start?: number[];
    orientation?: "white" | "black";
};

export function getGameName(headers: GameHeaders) {
    if ((headers.white && headers.white !== "?") || (headers.black && headers.black !== "?")) {
        return `${headers.white} - ${headers.black}`;
    }
    if (headers.event) {
        return headers.event;
    }
    return "Unknown";
}

export const getNodeAtPath = (node: TreeNode, path: number[]): TreeNode => {
    let currentNode = node;
    for (const index of path) {
        if (!currentNode.children || index >= currentNode.children.length) {
            return currentNode;
        }
        currentNode = currentNode.children[index];
    }
    return currentNode;
};

/** The last node of the unique children[0] mainline, which is `root` when it has no moves. */
export function getMainlineEndNode(root: TreeNode): TreeNode {
    let node = root;
    while (node.children.length > 0) node = node.children[0];
    return node;
}

/**
 * A side line that stops after its first move: an alternative (never `children[0]`, the
 * continuation) with nothing below it. Its comment, NAGs and evaluation do not enter into it.
 * This is the structural half of the open-variation rule; whether the position goes on elsewhere
 * is `createOpenVariationCheck` (`src/state/openVariations.ts`), which every consumer goes through.
 */
export function isOneMoveSideLine(parent: TreeNode, childIndex: number): boolean {
    return childIndex >= 1 && parent.children[childIndex]?.children.length === 0;
}

/**
 * The path of the first move after the cursor in notation order that `matches`, wrapping to the
 * first one in the tree, or null when none matches. Notation order prints a move, then each of its
 * alternatives with everything below it, then the move's own continuation.
 */
export function nextInNotationOrder(
    root: TreeNode,
    position: number[],
    matches: (parent: TreeNode, index: number, path: number[]) => boolean,
): number[] | null {
    const cursor = getNodeAtPath(root, position);
    // Root is never popped as a child; wrapping from an unpassed cursor is the first match.
    let passedCursor = false;
    let first: number[] | null = null;
    let found: number[] | null = null;
    const visit = (parent: TreeNode, index: number, path: number[]) => {
        if (matches(parent, index, path)) {
            if (passedCursor) found = path;
            else first ??= path;
        }
        if (parent.children[index] === cursor) passedCursor = true;
    };
    const pending: { parent: TreeNode; index: number; path: number[] }[] = [];
    const queueChildren = (parent: TreeNode, path: number[]) => {
        if (parent.children.length === 0) return;
        // Notation order: the continuation move itself is printed before its alternatives, so it
        // is visited here; what stands below it is printed after every alternative and everything
        // below those (stack order: pushed first, so popped last).
        const continuation = [...path, 0];
        visit(parent, 0, continuation);
        pending.push({ parent, index: 0, path: continuation });
        for (let index = parent.children.length - 1; index >= 1; index -= 1) {
            pending.push({ parent, index, path: [...path, index] });
        }
    };

    queueChildren(root, []);
    while (pending.length > 0 && found === null) {
        const { parent, index, path } = pending.pop()!;
        if (index !== 0) visit(parent, index, path);
        if (found === null) queueChildren(parent.children[index], path);
    }
    return found ?? first;
}

/**
 * Whether practice can ask for the reply `child`: not one marked as a mistake (`?`, `??` or `?!`,
 * `hasMistakeNag`), which is a "why not this move" line, and not one whose training is paused.
 */
export function isPracticeReply(child: TreeNode): boolean {
    return child.san !== null && !hasMistakeNag(child.nags) && !child.trainingPaused;
}

/** The move practice asks for at a node: its first `isPracticeReply`; without one it asks nothing. */
function practiceAnswer(node: TreeNode): string | undefined {
    return node.children.find(isPracticeReply)?.san ?? undefined;
}

/** Whether `child` is a move of `color`'s own side marked as a mistake (`hasMistakeNag`). */
export function isOwnMistake(parent: TreeNode, child: TreeNode, color: "white" | "black"): boolean {
    return isUserToMove(parent.halfMoves, color) && hasMistakeNag(child.nags);
}

/**
 * The nodes `color`'s repertoire consists of, in tree order: the tree without the "why not" lines,
 * an own move marked as a mistake and everything below it. A player does not play such a line, so
 * nothing in it is prepared, asked or missing. The index's form of the same rule is
 * `onOwnMistakeLine` (`src/state/repertoireIndex.ts`).
 */
export function repertoireNodes(root: TreeNode, color: "white" | "black"): Generator<ListNode> {
    return treeIterator(root, (parent, child) => !isOwnMistake(parent, child, color));
}

/** Whether training goes on through `child`: neither an own mistake nor paused from there on. */
export function isTrainedMove(parent: TreeNode, child: TreeNode, color: "white" | "black") {
    return !child.trainingPaused && !isOwnMistake(parent, child, color);
}

/**
 * The nodes training reaches, in tree order: `repertoireNodes` without the moves whose training is
 * paused and everything below them. Only training reads it: a paused line stays part of the
 * repertoire, so coverage, gaps and lists walk `repertoireNodes` (d-20261227-02).
 */
export function trainedNodes(root: TreeNode, color: "white" | "black"): Generator<ListNode> {
    return treeIterator(root, (parent, child) => isTrainedMove(parent, child, color));
}

/** Whether a move on `path` from `root`, its last one included, has its training paused. */
export function isPausedLine(root: TreeNode, path: readonly number[]): boolean {
    let node = root;
    for (const index of path) {
        node = node.children[index];
        if (!node) return false;
        if (node.trainingPaused) return true;
    }
    return false;
}

const repertoireNodeSets = {
    white: new WeakMap<TreeNode, ReadonlySet<TreeNode>>(),
    black: new WeakMap<TreeNode, ReadonlySet<TreeNode>>(),
};

/** The nodes of `repertoireNodes`, computed once per tree (every edit makes a new root). */
export function repertoireNodeSet(root: TreeNode, color: "white" | "black"): ReadonlySet<TreeNode> {
    let nodes = repertoireNodeSets[color].get(root);
    if (!nodes) {
        nodes = new Set(Array.from(repertoireNodes(root, color), ({ node }) => node));
        repertoireNodeSets[color].set(root, nodes);
    }
    return nodes;
}

/**
 * The card nodes of a tree, in tree order: the first occurrence of each position of the repertoire
 * training reaches (`trainedNodes`) inside the practice scope with the repertoire's side to move and a reply to play (`practiceAnswer`). The one
 * definition of where practice asks; the deck (`firstPracticeCards`) and part counts read it.
 */
export function* practiceCardNodes(
    root: TreeNode,
    color: "white" | "black",
    start: number[],
): Generator<ListNode & { boardState: string; answer: string }> {
    const seen = new Set<string>();
    for (const { node, position } of trainedNodes(root, color)) {
        const answer = practiceAnswer(node);
        if (
            !answer ||
            !isInPracticeScope(position, start) ||
            !isUserToMove(node.halfMoves, color)
        ) {
            continue;
        }
        const boardState = getBoardState(node.fen);
        if (seen.has(boardState)) continue;
        seen.add(boardState);
        yield { node, position, boardState, answer };
    }
}

/**
 * The path to the first mainline node (the root included) that has the same position as the
 * earliest-listed of `fens` the mainline reaches, or null. The list is in order of preference.
 * Database games are stored and searched as a mainline, so variations are not walked.
 */
export function findMainlinePath(root: TreeNode, fens: readonly string[]): number[] | null {
    const reached = new Map<string, number[]>();
    for (const { position, node } of treeIteratorMainLine(root)) {
        const board = getBoardState(node.fen);
        if (!reached.has(board)) reached.set(board, position);
    }
    for (const fen of fens) {
        const path = reached.get(getBoardState(fen));
        if (path) return path;
    }
    return null;
}

/**
 * A new tree whose mainline is the unique path from `root` to `position`. Sibling variations,
 * comments, NAGs, shapes and scores are dropped. The cursor sits at the end of that line.
 */
export function lineToTree(
    root: TreeNode,
    orientation: GameHeaders["orientation"],
    position: number[],
): TreeState {
    const tree = defaultTree(root.fen);
    tree.headers.orientation = orientation;
    const sources = lineNodes(root, position);
    tree.position = copyLine(tree.root, sources, (source) =>
        createNode({
            fen: source.fen,
            move: source.move!,
            san: source.san!,
            halfMoves: source.halfMoves,
        }),
    );
    return tree;
}

/**
 * A new tree whose mainline is the whole path from `root` to `position`, as the tree holds it:
 * every field a PGN keeps on the root and on each move (comments, NAGs, shapes, commands, clocks,
 * evaluations, diagram, game end, names) is copied, the session-only ones are not, and sibling
 * variations are dropped. The start position is `root`'s; `orientation` and `variant` come from
 * `headers`; the cursor sits on the line's move at `cursorDepth`. `null` when `position` does not resolve
 * completely or `cursorDepth` lies outside the line.
 */
export function annotatedLineToTree(
    root: TreeNode,
    headers: Pick<GameHeaders, "orientation" | "variant">,
    position: readonly number[],
    cursorDepth: number,
): TreeState | null {
    if (!Number.isSafeInteger(cursorDepth) || cursorDepth < 0 || cursorDepth > position.length) {
        return null;
    }
    // `lineNodes` stops at the first index without a child, so a short line is an unresolved path.
    const sources = lineNodes(root, position);
    if (sources.length !== position.length) return null;
    const tree = defaultTree(root.fen);
    tree.headers.orientation = headers.orientation;
    if (headers.variant) tree.headers.variant = headers.variant;
    tree.root = { ...persistedNodeFields(root), children: [] };
    copyLine(tree.root, sources, (source) => ({ ...persistedNodeFields(source), children: [] }));
    tree.position = Array<number>(cursorDepth).fill(0);
    return tree;
}

/** The moves on the resolved part of `position`, stopping at the first node without a move. */
function lineNodes(root: TreeNode, position: readonly number[]): TreeNode[] {
    const nodes: TreeNode[] = [];
    let node = root;
    for (const index of position) {
        const child = node.children[index];
        if (!child || child.move === null || child.san === null) break;
        nodes.push(child);
        node = child;
    }
    return nodes;
}

/** Hangs a copy of each of `sources` below the previous one, from `root`; the mainline path. */
function copyLine(
    root: TreeNode,
    sources: readonly TreeNode[],
    copy: (source: TreeNode) => TreeNode,
): number[] {
    let dest = root;
    for (const source of sources) {
        const next = copy(source);
        dest.children = [next];
        dest = next;
    }
    return sources.map(() => 0);
}

/**
 * A node's fields for a single-line copy: without its children, the session-only ones a PGN
 * never holds, and the Coach line mark, since every move of one line is a first child.
 */
function persistedNodeFields(node: TreeNode): Omit<TreeNode, "children"> {
    const {
        children: _children,
        coachLine: _coachLine,
        reportLine: _reportLine,
        shownLine: _shownLine,
        reportMark: _reportMark,
        reportMarkOverridden: _reportMarkOverridden,
        playerSetMark: _playerSetMark,
        shownReview: _shownReview,
        unsure: _unsure,
        clockCopied: _clockCopied,
        ...kept
    } = node;
    const { score, depth, nags } = savedAnalysis(node);
    return {
        ...kept,
        score,
        depth,
        nags: [...nags],
        shapes: kept.shapes.map((shape) =>
            shape.modifiers ? { ...shape, modifiers: { ...shape.modifiers } } : { ...shape },
        ),
        ...(kept.gameEnd ? { gameEnd: { ...kept.gameEnd } } : {}),
    };
}

type PathWalkNode = { readonly children: readonly PathWalkNode[] };

// Number.isSafeInteger already rejects non-numbers; this only lets TypeScript see that.
const isSafeIndex = (value: unknown): value is number => Number.isSafeInteger(value);

/**
 * Returns how many leading indices of an untrusted path resolve to nodes in this tree. Only the
 * child links are read, so an in-memory tree and a freshly parsed persisted one both qualify.
 */
export function getResolvedPathLength(root: PathWalkNode, path: readonly unknown[]): number {
    let currentNode = root;
    let resolvedLength = 0;
    for (const index of path) {
        if (!isSafeIndex(index) || index < 0 || index >= currentNode.children.length) {
            return resolvedLength;
        }
        currentNode = currentNode.children[index];
        resolvedLength += 1;
    }
    return resolvedLength;
}

/**
 * The path in `next` that plays the moves `path` plays in `current`, as far as `next` holds them:
 * a cursor kept across a newer version of the same game follows its moves, never its indices.
 */
export function pathAcrossTrees(
    current: TreeNode,
    path: readonly number[],
    next: TreeNode,
): number[] {
    const result: number[] = [];
    let from = current;
    let to = next;
    for (const index of path) {
        const child = from.children[index];
        if (!child) break;
        const at = to.children.findIndex((candidate) => candidate.san === child.san);
        if (at < 0) break;
        result.push(at);
        from = child;
        to = to.children[at];
    }
    return result;
}

/**
 * Whether the move at `path` can carry a comment in front of it. PGN keeps one comment slot
 * between two moves of a line, so a separate "before" comment exists only where a move opens a
 * variation: it is an alternative to its parent's main continuation. A move that already carries
 * one (a promoted variation) stays editable so the comment can be changed or cleared.
 */
export function acceptsStartingComment(root: TreeNode, path: readonly number[]): boolean {
    if (path.length === 0 || getResolvedPathLength(root, path) !== path.length) return false;
    return path[path.length - 1] > 0 || !!getNodeAtPath(root, [...path]).startingComment;
}

export function buildTranspositionMaps(root: TreeNode, startPath: number[] = []): BoardStateMap {
    const map: BoardStateMap = {};
    const startNode = getNodeAtPath(root, startPath);

    const stack: { node: TreeNode; path: number[] }[] = [
        {
            node: startNode,
            path: [...startPath],
        },
    ];
    while (stack.length > 0) {
        const { node, path } = stack.pop()!;
        const boardFen = getBoardState(node.fen);
        if (!map[boardFen]) map[boardFen] = [];
        map[boardFen].push({ node, path });
        for (let i = node.children.length - 1; i >= 0; i -= 1) {
            stack.push({ node: node.children[i], path: [...path, i] });
        }
    }
    return map;
}

/** A small testable seam for the memoized derivation; callers should use getMemoizedBoardStateMap. */
export const boardStateMapBuilder = {
    build: (root: TreeNode, startPath: number[]): BoardStateMap =>
        buildTranspositionMaps(root, startPath),
};

/**
 * Lazily derives the repertoire map for the current root and start path. Roots are weakly keyed,
 * so an edited tree releases its old map when the old Immer tree is no longer referenced.
 * Up to two start paths are retained per root so the notation (whole tree) and practice/Next-key
 * callers (`headers.start`) do not evict each other.
 */
export function getMemoizedBoardStateMap(root: TreeNode, startPath: number[] = []): BoardStateMap {
    const startKey = startPath.join(",");
    let byStart = boardStateMapCache.get(root);
    const cached = byStart?.get(startKey);
    if (cached) {
        byStart!.delete(startKey);
        byStart!.set(startKey, cached);
        return cached;
    }

    const map = boardStateMapBuilder.build(root, startPath);
    if (!byStart) {
        byStart = new Map();
        boardStateMapCache.set(root, byStart);
    }
    byStart.set(startKey, map);
    if (byStart.size > MAX_CACHED_START_PATHS_PER_ROOT) {
        const oldest = byStart.keys().next().value!;
        byStart.delete(oldest);
    }
    return map;
}

/** What produced the report currently written on the tree, and which game it describes. */
export interface ReportSummary {
    engine: string;
    goMode: BoundedGoMode;
    /** Milliseconds since the epoch. */
    createdAt: number;
    /** Positions the engine could not evaluate (neither evaluated nor terminal). */
    missingEvaluations: number;
    novelty: NoveltyOutcome["kind"];
    /** `reportFingerprint` of the game the report describes. */
    fingerprint: string;
    /** Review facts for mainline mistakes (`?!`, `?`, `??`), capped at `MAX_REVIEW_FACTS`. */
    facts?: ReviewFact[];
    /**
     * Sparse engine move-quality marks in game order (`[]` when the review found none).
     * Absent only on summaries from earlier builds or dropped as malformed on read.
     */
    judgement?: ReviewJudgementEntry[];
    /** A stored review shown on the game (`TreeNode.shownReview`), not written into it. */
    shownOnly?: true;
    /**
     * With `shownOnly`: whether the review was shown with its better lines. Absent on summaries
     * from earlier builds, which showed none.
     */
    lines?: boolean;
}

export interface ReportState {
    inProgress: boolean;
    operationId: string | null;
    summary?: ReportSummary | null;
}

// A FEN's board state never changes, so it is computed once: parsing castling and en-passant
// through chessops cost about 250 ms of each edit of a 6,500-move repertoire (f-20261201-06),
// because every whole-tree pass asks for each node's key. Bounded: past the limit the oldest FEN
// is dropped (32,768 FENs of about 60 characters, a few MB at most).
export const BOARD_STATE_CACHE_LIMIT = 32_768;
const boardStateCache = new Map<string, string>();

export function getBoardState(fen: string): string {
    const cached = boardStateCache.get(fen);
    if (cached !== undefined) return cached;
    const boardState = computeBoardState(fen);
    if (boardStateCache.size >= BOARD_STATE_CACHE_LIMIT) {
        boardStateCache.delete(boardStateCache.keys().next().value!);
    }
    boardStateCache.set(fen, boardState);
    return boardState;
}

/**
 * The longest index path from `root` through moves reaching `states[0]`, `states[1]`, … in order;
 * `[]` when no child of `root` reaches `states[0]`. A tree holding one move twice below a node is
 * searched through both, and a path through all of `states` is preferred over a shorter one.
 */
export function longestBoardStatePath(root: TreeNode, states: readonly string[]): number[] {
    let best: number[] = [];
    const path: number[] = [];
    const search = (node: TreeNode): void => {
        if (path.length > best.length) best = [...path];
        for (const [index, child] of node.children.entries()) {
            if (getBoardState(child.fen) !== states[path.length]) continue;
            path.push(index);
            search(child);
            path.pop();
        }
    };
    search(root);
    return best;
}

/**
 * The index path of the SAN moves `line` from `root`, or `null` when the tree does not play them. A
 * tree can hold one move twice below a node: `preferred` is taken while it plays the line, else the
 * first path that does.
 */
export function pathOfSanLine(
    root: TreeNode,
    line: readonly string[],
    preferred?: readonly number[],
): number[] | null {
    if (line.length === 0) return [];
    const first = preferred?.[0];
    const rest = preferred?.slice(1);
    const indexes = [...root.children.keys()];
    // The preferred child is tried first, the others keep their order.
    const at = indexes.findIndex((index) => index === first);
    if (at !== -1) indexes.unshift(...indexes.splice(at, 1));
    for (const index of indexes) {
        const child = root.children[index];
        if (child.san !== line[0]) continue;
        const below = pathOfSanLine(child, line.slice(1), index === first ? rest : undefined);
        if (below) return [index, ...below];
    }
    return null;
}

// The board state a move leads to, computed once per position and move: the repertoire coverage
// asks it for every recorded move the tree does not hold, on each edit. Bounded like the cache above.
const boardStateAfterMoveCache = new Map<string, string | null>();

/**
 * The board state (`getBoardState`) after `san` is played from `fen` (a FEN or a board state), or
 * null when the move is not legal there.
 */
export function boardStateAfterMove(fen: string, san: string): string | null {
    const key = `${fen}|${san}`;
    const cached = boardStateAfterMoveCache.get(key);
    if (cached !== undefined) return cached;
    const [position] = positionFromFen(fen);
    const move = position ? parseSan(position, san) : undefined;
    let result: string | null = null;
    if (position && move) {
        position.play(move);
        result = getBoardState(makeFen(position.toSetup()));
    }
    if (boardStateAfterMoveCache.size >= BOARD_STATE_CACHE_LIMIT) {
        boardStateAfterMoveCache.delete(boardStateAfterMoveCache.keys().next().value!);
    }
    boardStateAfterMoveCache.set(key, result);
    return result;
}

function computeBoardState(fen: string): string {
    // Same field separators chessops parseFen accepts (whitespace runs and "_").
    const fields = fen.split(/[\s_]+/).slice(0, 4);
    if ((fields[2] && fields[2] !== "-") || (fields[3] && fields[3] !== "-")) {
        const [position] = positionFromFen(fen);
        // Compare actual rights through the library, retaining raw fields for rejected positions.
        if (position) {
            const setup = position.toSetup();
            fields[2] = makeCastlingFen(setup.board, setup.castlingRights);
            if (fields[3] && setup.epSquare === undefined) fields[3] = "-";
        }
    }
    return fields.join(" ");
}

export interface ScoresheetRemaining {
    /** 0-based sheet ply of the next remaining token. */
    nextPly: number;
    /** 1-based move number of the next remaining token, anchored to `rootHalfMoves`. */
    moveNumber: number;
    /** Side to move of the next remaining token, anchored to `rootHalfMoves`. */
    color: "white" | "black";
    /** Remaining sheet tokens from `nextPly` onward. */
    tokens: string[];
    /** Optional per-token remaining clock times in seconds, parallel to `tokens`. */
    clocks?: (number | null)[];
}

/**
 * Derives what remains of a scoresheet stop from the immutable `stopped` record and the current
 * main-line length `L`. Returns `null` when nothing remains.
 *
 * - `L < ply`: the stop is at `ply` and all tokens remain (the game no longer ends at the stop).
 * - `L === ply`: the game still ends at the stop; `tokens[0]` is the token that did not fit and
 *   all tokens remain.
 * - `L > ply`: the next token is `tokens[L - ply]` and the tokens from there on remain, or `null`
 *   once `L - ply >= tokens.length`.
 */
export function deriveScoresheetRemaining(
    stopped: ScoresheetReviewStop | undefined,
    mainLineLength: number,
    initialHalfMoves = 0,
): ScoresheetRemaining | null {
    if (!stopped) return null;
    const { ply, tokens, clocks } = stopped;
    const offset = Math.max(0, mainLineLength - ply);
    if (offset >= tokens.length) return null;
    const nextPly = ply + offset;
    const remaining = tokens.slice(offset);
    const remainingClocks = clocks?.slice(offset);

    const halfMoves = initialHalfMoves + nextPly + 1;
    const color: "white" | "black" = halfMoves % 2 === 1 ? "white" : "black";
    const moveNumber = Math.ceil(halfMoves / 2);

    return {
        nextPly,
        moveNumber,
        color,
        tokens: remaining,
        ...(remainingClocks !== undefined ? { clocks: remainingClocks } : {}),
    };
}

/** Paths of main-line nodes currently marked `unsure`, in ply order (root is never included). */
export function getMainLineUnsurePaths(root: TreeNode): number[][] {
    const paths: number[][] = [];
    for (const { position, node } of treeIteratorMainLine(root)) {
        if (position.length > 0 && node.unsure === true) {
            paths.push(position);
        }
    }
    return paths;
}

/**
 * `root`, a stored version of the game under scoresheet review, with the review marks of `from`,
 * the version the tab showed: the PGN holds none. They follow the shared main line, and a clock
 * counts as copied only while it is still the copied one.
 */
export function withScoresheetReviewMarks(root: TreeNode, from: TreeNode): TreeNode {
    return produce(root, (draft) => {
        let target = draft.children[0];
        let source = from.children[0];
        while (target && source && target.san === source.san) {
            if (source.unsure) target.unsure = true;
            if (source.clockCopied && target.clock === source.clock) target.clockCopied = true;
            target = target.children[0];
            source = source.children[0];
        }
    });
}

/**
 * Returns `root` unchanged when no node carries a scoresheet review mark (`unsure`,
 * `clockCopied`); otherwise returns an iterative shallow copy of the tree without them. A copied
 * clock itself stays.
 */
export function stripScoresheetReviewMarks(root: TreeNode): TreeNode {
    let hasMark = false;
    for (const { node } of treeIterator(root)) {
        if (node.unsure !== undefined || node.clockCopied !== undefined) {
            hasMark = true;
            break;
        }
    }
    if (!hasMark) return root;

    const cloneNode = (node: TreeNode): TreeNode => {
        const { unsure: _unsure, clockCopied: _clockCopied, ...rest } = node;
        return { ...rest, children: [] };
    };

    const clonedRoot = cloneNode(root);
    const stack: Array<{ source: TreeNode; target: TreeNode }> = [
        { source: root, target: clonedRoot },
    ];
    while (stack.length > 0) {
        const { source, target } = stack.pop()!;
        for (let i = source.children.length - 1; i >= 0; i--) {
            const child = source.children[i];
            const clonedChild = cloneNode(child);
            target.children[i] = clonedChild;
            stack.push({ source: child, target: clonedChild });
        }
    }
    return clonedRoot;
}
