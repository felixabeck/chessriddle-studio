import type { DrawShape } from "@lichess-org/chessground/draw";
import { notifications } from "@mantine/notifications";
import type { Move } from "chessops";
import { makeFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import equal from "fast-deep-equal";
import { type Draft, freeze, produce } from "immer";
import { createStore, type StateCreator, type StoreApi } from "zustand";
import { persist, type PersistStorage } from "zustand/middleware";
import type { GameAnalysis, Outcome, Score } from "@/bindings";
import i18n from "@/i18n";
import { writeClipboardText } from "@/utils/clipboard";
import type { PauseChange } from "@/utils/oneReplyTraining";
import { persistStorageWriteError } from "../storageWriteError";
import {
    prepareTreeForStorage,
    tabStorage,
    TREE_STORAGE_VERSION,
    type TabTreeStorageStatus,
} from "./tabStorage";
import { boundPuzzleSession } from "@/state/puzzleSession";
import { reportPersistError } from "@/state/persistError";
import type { ReportMarksMode } from "@/state/reportSettings";
import { MAX_CLOCK_SECONDS } from "@/utils/clock";
import { ANNOTATION_INFO, type Annotation, isBasicAnnotation, nagGlyph } from "@/utils/annotation";
import { getMainLine, getPGN, reportFingerprint } from "@/utils/chess";
import { isSameMove, positionFromFen } from "@/utils/chessops";
import { validateMoveSequence, type MoveSequenceResult } from "@/utils/puzzles";
export { validateMoveSequence, type MoveSequenceResult } from "@/utils/puzzles";
import { isPrefix } from "@/utils/misc";
import type { BoundedGoMode } from "@/utils/engines";
import {
    deriveReport,
    type DerivedReport,
    getReportMarkState,
    isGameAnnotatedByPlayer,
    moveQualityNagCodes,
    recordPlayerMarkEdit,
    recordPlayerMarkSet,
    recordReportMarkWrite,
    type ReviewJudgementEntry,
} from "@/utils/gameReview";
import { playMoveSound } from "@/utils/moveSound";
import {
    isValidFolderMark,
    isValidPositionName,
    normalizePositionName,
    replacePgnCommentText,
} from "@/utils/pgnComment";
import {
    isPlainScoresheetLine,
    findScoresheetStuckMove,
    planScoresheetContinuation,
    copyBlankClocks,
    replayScoresheetMoves,
    settleScoresheetUserMove,
} from "@/utils/scoresheet";
import { shownNode, shownTrialNode } from "./shownTree";
import { nextOpenVariation, type OpenVariationCheck } from "@/state/openVariations";
import {
    createNode,
    defaultTree,
    countMainPly,
    type GameHeaders,
    getMainlineEndNode,
    getNodeAtPath,
    type ListNode,
    stripScoresheetReviewMarks,
    withScoresheetReviewMarks,
    type ReportState,
    type TreeNode,
    type TreeState,
    savedAnalysis,
    treeIteratorMainLine,
    treeIteratorPlayedLine,
    getBoardState,
    getMemoizedBoardStateMap,
    normalizeFen,
    normalizeTreeHalfMoves,
    getEffectiveGameEnd,
    getEffectiveTermination,
    getResolvedPathLength,
    pathAcrossTrees,
    acceptsStartingComment,
    MAX_GAME_END_TERMINATION_LENGTH,
    MAX_POSITION_ORDER,
    treeIterator,
} from "@/utils/treeReducer";
import { engineScoreKeyAt, withEngineScore, withoutEngineScores } from "@/utils/engineScores";
import {
    editedHeaderFields,
    documentChanged,
    EMPTY_TREE_HISTORY,
    nextHistoryEdit,
    recordEdit,
    stepHistory,
    type TreeHistory,
} from "./treeHistory";

type CompleteTreeState = TreeState & Pick<TreeStoreState, "linkedSource">;

let nextDocumentId = 0;
const newDocumentId = () => ++nextDocumentId;
/** Tokens of the saves of commands made in Read, unique across stores. */
let readCommandSaves = 0;

async function copyPgnToClipboard(serialize: () => string): Promise<boolean> {
    try {
        await writeClipboardText(serialize());
        notifications.show({ message: i18n.t("Board.PgnCopied") });
        return true;
    } catch {
        notifications.show({ message: i18n.t("Board.CopyFailed"), color: "danger" });
        return false;
    }
}

export interface TreeStoreState extends TreeState {
    /** Identifies the installed document across ordinary edits. Never persisted. */
    documentId: number;
    /**
     * The main line up to the final position `makeMove` wrote `headers.result` for by itself, or
     * `null` when the result is the player's or the file's. Session-only.
     */
    ownResultLine: string[] | null;
    linkedSource?: import("@/bindings").LinkedGameLocator | null;
    setLinkedSource: (source: import("@/bindings").LinkedGameLocator | null) => void;
    /** Refresh after an operation's own transition, combine with its live-position/token guard. */
    capturePuzzleSessionOwner: () => () => boolean;
    /** Builds from the latest live frame and publishes only after durable admission. */
    transitionPuzzleSession: (update: (draft: Draft<TreeState>) => void) => SessionTransitionResult;
    currentNode: () => TreeNode;
    getNode: (path: number[]) => TreeNode | null;

    goToNext: () => void;
    /** Plays continuation `index` of nextContinuation; refused during a practice drill (d-20260923-04/-05). */
    goToContinuation: (index: number) => void;
    goToPrevious: () => void;
    goToStart: () => void;
    /** During a practice drill, does nothing unless its target is on practicePath up to and including the card (a prefix of practicePath; d-20260923-04/-05). */
    goToEnd: () => void;
    goToMove: (move: number[]) => void;
    /**
     * goToMove for a move that is played or chosen (clicked, entered again, or played in practice by
     * the user or by the replay to the card): plays the landed move's sound, as
     * stepping forward does.
     * Silent when the cursor does not move or the path names no move.
     */
    goToMoveWithSound: (move: number[]) => void;
    goToBranchStart: () => void;
    /** During a practice drill, does nothing unless its target is on practicePath up to and including the card (a prefix of practicePath; d-20260923-04/-05). */
    goToBranchEnd: () => void;
    /**
     * Inside a line, goes to its end. At a variation end, goes to the next sibling variation,
     * or child 0 of the same fork after the last sibling. Stays at the main line end.
     * During a practice drill, inside a line it does nothing unless the line end is a prefix of practicePath; at a line end it is refused.
     */
    goToBranchEndOrNextLine: () => void;
    /** During a practice drill, does nothing unless its target is on practicePath up to and including the card (a prefix of practicePath; d-20260923-04/-05). */
    nextBranch: () => void;
    /** During a practice drill, does nothing unless its target is on practicePath up to and including the card (a prefix of practicePath; d-20260923-04/-05). */
    previousBranch: () => void;
    /** During a practice drill, does nothing unless its target is on practicePath up to and including the card (a prefix of practicePath; d-20260923-04/-05). */
    nextBranching: () => void;
    previousBranching: () => void;
    /**
     * Goes to the next open variation in notation order, wrapping to the first one. `isOpen` gives
     * the rule for the store's current tree (the caller's file context); without it the rule looks
     * within this tree alone (`createOpenVariationCheck`). During a practice drill, does nothing
     * unless its target is on practicePath up to and including the card (a prefix of
     * practicePath; d-20260923-04/-05).
     */
    goToNextOpenVariation: (isOpen?: (root: TreeNode) => OpenVariationCheck) => void;

    /**
     * Jumps forward (wrapping) to the next move of `color` matching `annotation`, or—when
     * `mainlineIndices` is provided—ignores `annotation` and matches a main-line move by 1-based
     * index membership in `mainlineIndices` and mover parity (`halfMoves % 2`); an empty list or
     * no matching move does nothing. During a practice drill, does nothing unless its target is on
     * practicePath up to and including the card (a prefix of practicePath; d-20260923-04/-05).
     */
    goToAnnotation: (
        annotation: Annotation,
        color: "white" | "black",
        mainlineIndices?: readonly number[],
    ) => void;

    makeMove: (args: {
        payload: string | Move;
        changePosition?: boolean;
        mainline?: boolean;
        clock?: number;
        changeHeaders?: boolean;
    }) => void;

    appendMove: (args: { payload: Move; clock?: number }) => void;

    makeMoves: (args: {
        payload: string[];
        mainline?: boolean;
        changeHeaders?: boolean;
    }) => MoveSequenceResult;
    /**
     * Adds moves played in Read to the document: the shown part of the trial line (`line`, the
     * cursor goes to its last move) or the way back into the repertoire (`transposition`, the
     * cursor stays). Changes nothing and fails unless the tab is in Read and the record belongs to
     * this document and still applies to it.
     */
    addReadMoves: (source: ReadMovesSource) => MoveSequenceResult;
    deleteMove: (path?: number[]) => void;
    /**
     * Deletes the subtrees at `paths` as one edit: repeated paths and paths below another path of
     * the batch count once, a path that does not resolve completely (or the root) is skipped.
     * Returns the number of moves removed; marks the tree unsaved only when it removed one.
     */
    deleteMoves: (paths: readonly (readonly number[])[]) => number;
    /** Deletes the whole side line `path` lies in, from its first move; a no-op on the main line. */
    deleteVariation: (path: number[]) => void;
    /** Deletes every move after `path`, keeping the move itself. */
    deleteMovesAfter: (path: number[]) => void;
    promoteVariation: (path: number[]) => void;
    promoteToMainline: (path: number[]) => void;
    copyPgn: () => Promise<boolean>;
    copyVariationPgn: (path: number[]) => Promise<boolean>;

    setStart: (start: number[]) => void;

    setAnnotation: (payload: Annotation) => void;
    /**
     * Sets or clears the remaining clock time in seconds of the move at `path` (default: the
     * current move); refused at the root, for a path that names no move, or out of bounds.
     */
    setClock: (seconds: number | undefined, path?: number[]) => void;
    setComment: (payload: string) => void;
    /** Deletes the Coach's comment on the current move. */
    deleteCoachComment: () => void;
    /** Appends the Coach's comment on the current move to the player's and deletes the Coach's. */
    moveCoachCommentToNote: () => void;
    /**
     * Replaces the prose of the comment in front of the current move, keeping the commands it
     * carries; empty prose with no commands removes it. Only where `acceptsStartingComment` holds.
     */
    setStartingComment: (payload: string) => void;
    /** Flips the diagram marker of the node at `path`; without a path, of the current node. */
    toggleDiagram: (path?: number[]) => void;
    setHeaders: (payload: GameHeaders) => void;
    setResult: (payload: Outcome) => void;
    /**
     * The end of a played game, in one step: its result, and its Termination on the last move of
     * the main line, which becomes the marked game end. Without a move both are header fields.
     */
    finishGame: (result: Outcome, termination: string) => void;
    setGameEnd: (path: number[]) => void;
    clearGameEnd: () => void;
    setTermination: (text: string) => void;
    setShapes: (shapes: DrawShape[]) => void;
    /** Records the live engine's evaluation of the current node; view-only, leaves `dirty` alone. */
    setEngineScore: (score: Score) => void;

    clearShapes: () => void;
    /**
     * Turns "a blank time is the time above" on or off for the game under scoresheet review. Not
     * undoable. The copied clocks follow in `withCopiedClocks`.
     */
    setScoresheetCopyBlankTimes: (enabled: boolean) => void;
    /** Clears the scoresheet unsure mark on the current node. Not undoable, leaves `dirty` unchanged. */
    clearUnsureMark: () => void;
    /** Drops the scoresheet review's photo layout only. Not undoable, leaves `dirty` unchanged. */
    clearScoresheetLayout: () => void;
    /**
     * Names the position at `path` (never the root). The name is normalised; an empty result
     * removes the name, an over-long one is refused. One undo step.
     */
    setPositionName: (path: number[], name: string) => void;
    /**
     * Ranks named positions 1, 2, … in the order of `paths`: at least two, each a named position,
     * none twice; anything else changes nothing. The caller passes one whole sibling group of the
     * named-position list (`siblingGroupPaths`, which keeps the nesting rule out of the entry
     * bundle). One undo step; in Read a command, saved at once.
     */
    setPositionOrder: (paths: number[][]) => void;
    /**
     * Sets or removes the folder mark of each move in `changes` (`folder` a folder mark, or
     * `undefined` to remove the node's own mark): all or nothing, so one empty or unresolved path
     * or one invalid mark changes nothing. One undo step; in Read a command, saved at once.
     */
    setFolderMarks: (changes: readonly FolderMarkChange[]) => void;
    /**
     * Pauses the training from the move at `path` on, or resumes the paused line the move is on: a
     * pause covers everything below it, so resuming takes off the mark on the move or above it.
     * Either way the line below keeps no mark of its own. Never the root; no change, no undo step.
     * One undo step; in Read a command, saved at once.
     */
    setTrainingPaused: (path: number[], paused: boolean) => void;
    /**
     * Sets or takes off the training pause of each move in `changes` itself, in order: a pause also
     * takes off the marks below it, a resume leaves them. All or nothing, so one unresolved path
     * changes nothing. One undo step; in Read a command, saved at once.
     */
    setTrainingPauses: (changes: readonly PauseChange[]) => void;
    /** Replays remaining moves from the scoresheet after a stop or a mid-game correction. One undo step. */
    continueScoresheet: () => void;
    /**
     * Plays `san` in place of the sheet move the reading could not play at the main line's end,
     * then the rest of the sheet up to the next move that does not fit, and goes to the new end.
     * Nothing happens when no sheet move is stuck or `san` is not legal there. One undo step.
     */
    fixScoresheetStop: (san: string) => void;

    setFen: (fen: string) => void;
    /**
     * Installs a game edited as PGN text (the Info panel) as the tab's unsaved document. One undo
     * step; refused in Read.
     */
    applyPgnEdit: (tree: CompleteTreeState) => void;

    /**
     * Writes a finished report onto the tree as one undoable edit, replacing the previous report.
     * Refused (returns false) unless `request` names the tab's current report operation and the
     * game it was started on.
     */
    applyReport: (result: GameAnalysis, request: ReportRequest) => boolean;

    /**
     * Shows a stored review on the game without making it part of it (`TreeNode.shownReview`): no
     * undo step, no unsaved change, nothing saved. With the move marks `request.marks` asks for,
     * beside the player's own, with the review's better lines when `request.lines` asks for them
     * (`TreeNode.shownLine`), and no novelty (O10).
     * Refused (returns false) while a report is running in the tab, or if the mainline no longer
     * matches `request.fingerprint` or `derived`'s lengths.
     */
    showStoredReview: (derived: DerivedReport, request: StoredReviewRequest) => boolean;
    /**
     * Makes the stored review that is only shown part of the game: its evaluations, marks and
     * better lines are saved with it from now on. One undo step; nothing without such a review.
     */
    saveShownReview: () => void;

    setReportInProgress: (value: boolean) => void;
    setReportOperationId: (value: string | null) => void;

    practicePath: number[] | null;
    setPracticePath: (path: number[] | null) => void;

    setState: (state: CompleteTreeState) => void;
    /**
     * Installs a newer version of the tab's stored game. The same game with other annotations (a
     * Coach write or undo, an edit elsewhere) stays the same document: the tab keeps its
     * conversation, review, sessions and cursor (following its moves). Another game replaces it,
     * unless `sameDocument` says the tab's file is its document (a repertoire tree tab).
     */
    installStoredGame: (state: CompleteTreeState, options?: { sameDocument?: boolean }) => void;
    reset: () => void;
    save: (stamp?: string, revision?: string) => void;
    setSourceStamp: (stamp: string | null, revision?: string) => void;
    setAppendAttempted: (value: boolean) => void;
    setStoreAttempts: (destinations: string[]) => void;

    /** Session-only undo/redo of document edits. Never persisted. */
    history: TreeHistory;
    /**
     * Restores the document before the last edit; refused during a practice drill, and in Read
     * unless the step undoes a command.
     */
    undo: () => void;
    /**
     * Reapplies the last undone edit; refused during a practice drill, and in Read unless the
     * step redoes a command.
     */
    redo: () => void;

    /**
     * Read or Edit of a repertoire's tree tab; `null` for every other tab, where every action
     * works as it always did. Session-only: set by the tab's board on mount, never persisted.
     */
    editMode: EditMode | null;
    /** Changes the mode; refused (false) while a Read command is being saved. */
    setEditMode: (mode: EditMode | null) => boolean;
    /**
     * The moves played in Read that the repertoire does not hold: shown on the board, never part
     * of `root` (row 75). `position` stays on their anchor. Session-only.
     */
    readLine: ReadLine | null;
    /** The way back into the repertoire the last trial line took, offered as a transposition. Session-only. */
    readReturn: ReadReturn | null;
    /** Hides the trial line's notice; the moves stay. */
    hideReadLineNotice: () => void;
    /** Drops the transposition offer. */
    clearReadReturn: () => void;
    /** Shows trial move `ply` of the trial line (0 is its anchor); nothing without a trial line. */
    goToReadLinePly: (ply: number) => void;
    /** The reference figures of a position, published by the Repertoire panel. Session-only. */
    nextMoveFigures: NextMoveFigures | null;
    setNextMoveFigures: (figures: NextMoveFigures | null) => void;
    /**
     * The token of the command made in Read that is being saved, or `null`. While it is set,
     * commands, undo, redo and a mode change are refused, so a take-back can only remove its own
     * command. Installing a document ends it. Session-only.
     */
    readCommandSave: number | null;
    /**
     * Starts the save of a command made in Read and returns its token; `null` when the tab is not
     * in Read or another command is being saved.
     */
    beginReadCommandSave: () => number | null;
    /** Ends the save `token` keeping its change; nothing when that save has already ended. */
    endReadCommandSave: (token: number) => void;
    /**
     * Ends the save `token` by restoring the document from before its command. Refused (false)
     * unless that save is still the current one and the store is still in Read.
     */
    takeBackReadCommand: (token: number, before: ReadTakeBackPoint) => boolean;
}

export type EditMode = "read" | "edit";

/** One move's folder mark for `setFolderMarks`: a folder mark, or `undefined` to remove its own. */
export type FolderMarkChange = { path: number[]; folder: string | undefined };

/**
 * Moves played in Read that the repertoire does not hold, kept beside the document. `nodes` are
 * built from `anchor`'s position, each with no children, so nothing that walks a tree sees them;
 * `ply` of them are shown on the board (0 shows the anchor and keeps the line for the right arrow).
 */
export type ReadLine = {
    documentId: number;
    anchor: number[];
    nodes: TreeNode[];
    ply: number;
    noticeHidden: boolean;
};

/** A trial line that reached a position of the repertoire: `moves` from `anchor` lead to `arrival`. */
export type ReadReturn = {
    documentId: number;
    anchor: number[];
    moves: string[];
    arrival: number[];
};

/** Where "Add" in Read takes its moves from: the shown trial line, or the way back into the repertoire. */
export type ReadMovesSource = "line" | "transposition";

/** Games per move (SAN) of one position (`getBoardState`) in the reference database. */
export type NextMoveFigures = { boardState: string; games: Record<string, number> };

/** The document state a failed Read command returns to. */
export type ReadTakeBackPoint = Pick<
    TreeStoreState,
    | "documentId"
    | "root"
    | "headers"
    | "position"
    | "practicePath"
    | "history"
    | "dirty"
    | "readLine"
    | "readReturn"
>;

/** Session-only fields: never written to tab storage. */
type SessionOnlyField =
    | "documentId"
    | "ownResultLine"
    | "history"
    | "editMode"
    | "readLine"
    | "readReturn"
    | "nextMoveFigures"
    | "readCommandSave";

/** The store state written to tab storage: everything except the session-only fields. */
type PersistedTreeStoreState = Omit<TreeStoreState, SessionOnlyField>;

export type SessionTransitionResult =
    | { success: true; persistence: "saved" | "memory" }
    | { success: false; error: Error };

export type TreeStore = StoreApi<TreeStoreState>;
const installAdmittedTree = Symbol("installAdmittedTree");
type PersistedTreeStore = TreeStore & {
    [installAdmittedTree]: StoreApi<TreeStoreState>["setState"];
    persist: {
        rehydrate: () => Promise<void> | void;
        getOptions: () => { name?: string };
        setOptions: (options: {
            name: string;
            storage: PersistStorage<PersistedTreeStoreState>;
        }) => void;
    };
};

const reportOwners = new Map<string, object>();
const treeStores = new Map<string, PersistedTreeStore>();
const treeStoreCreatedListeners = new Set<(id: string, store: TreeStore) => void>();
const closingReportOwners = new Map<string, ReportOwnerInvalidation>();
const reportOwnerCloseListeners = new Map<object, Set<() => void>>();
const reviewEndedListeners = new Set<(tabId: string) => void>();

/** Registers a cleanup callback invoked when a tab's scoresheet review ends or its game is replaced. */
export function registerScoresheetReviewCleanup(listener: (tabId: string) => void): void {
    reviewEndedListeners.add(listener);
}

function notifyScoresheetReviewEnded(tabId: string): void {
    for (const listener of reviewEndedListeners) listener(tabId);
}

const storedGameReloadListeners = new Set<(tabId: string) => void>();

/**
 * Runs `listener` with the tab id whenever a reload of the same stored game keeps the tab's
 * document id (`installStoredGame`). View state that a fresh document id would have dropped, like
 * the repertoire notation's focus, clears itself here.
 */
export function registerStoredGameReloadCleanup(listener: (tabId: string) => void): void {
    storedGameReloadListeners.add(listener);
}

/** Notifies subscribers whenever a persisted per-tab tree store is created and cached. */
export function subscribeTreeStoreCreated(
    listener: (id: string, store: TreeStore) => void,
): () => void {
    treeStoreCreatedListeners.add(listener);
    return () => {
        treeStoreCreatedListeners.delete(listener);
    };
}

export function getCachedTreeStore(tab: string): TreeStore | undefined {
    return treeStores.get(tab);
}

/** Whether two trees hold the same game: the same start position and main line. */
export function sameMainLine(current: TreeNode, next: TreeNode): boolean {
    if (current.fen !== next.fen) return false;
    const a = getMainLine(current);
    const b = getMainLine(next);
    return a.length === b.length && a.every((move, index) => move === b[index]);
}

function treeReplacementState(tree: CompleteTreeState) {
    return {
        puzzleSession: undefined,
        // Another game ends any scoresheet review, unless the tree brings its own back.
        scoresheetReview: undefined,
        engineScores: undefined,
        // Another game was not added where this one may have been.
        storeAttempts: undefined,
        ...tree,
        documentId: newDocumentId(),
        ownResultLine: null,
        linkedSource: tree.linkedSource ?? null,
        practicePath: null,
        history: EMPTY_TREE_HISTORY,
        // Trial moves and their offer belong to the document they were played in.
        readLine: null,
        readReturn: null,
        // An installed document ends a Read command's save: it never takes back over it.
        readCommandSave: null,
    };
}

/** Prepare the adapter and state before admission, then install without queuing a seeded tree. */
export function prepareTreeStoreRetarget(tab: string, treeKey: string, tree: CompleteTreeState) {
    const store = treeStores.get(tab)!;
    const options = {
        name: treeKey,
        storage: tabStorage.storageFor<PersistedTreeStoreState>(treeKey !== tab),
    };
    const state = treeReplacementState(tree);
    const install = store[installAdmittedTree];
    return Object.assign(
        () => {
            notifyScoresheetReviewEnded(tab);
            store.persist.setOptions(options);
            install(state);
        },
        { state },
    );
}

/** Switch the cached logical owner's persistence generation after durable admission. */
export function retargetTreeStore(tab: string, treeKey: string, tree: CompleteTreeState): void {
    prepareTreeStoreRetarget(tab, treeKey, tree)();
}

export type ReportOwnerInvalidation = {
    previous: object | undefined;
    invalidated: object;
    decision: Promise<boolean>;
    decide: (restored: boolean) => void;
};

export function captureReportOwner(tab: string): object {
    const existing = reportOwners.get(tab);
    if (existing) return existing;
    const owner = {};
    reportOwners.set(tab, owner);
    return owner;
}

export function invalidateReportOwner(tab: string): ReportOwnerInvalidation {
    let decide: (restored: boolean) => void = () => undefined;
    const invalidation = {
        previous: reportOwners.get(tab),
        invalidated: {},
        decision: new Promise<boolean>((resolve) => {
            decide = resolve;
        }),
        decide: (restored: boolean) => decide(restored),
    };
    reportOwners.set(tab, invalidation.invalidated);
    closingReportOwners.set(tab, invalidation);
    return invalidation;
}

export function restoreReportOwner(tab: string, invalidation: ReportOwnerInvalidation): void {
    if (
        reportOwners.get(tab) !== invalidation.invalidated ||
        closingReportOwners.get(tab) !== invalidation
    )
        return;
    if (invalidation.previous) reportOwners.set(tab, invalidation.previous);
    else reportOwners.delete(tab);
    closingReportOwners.delete(tab);
    invalidation.decide(true);
}

export function isReportOwnerCurrent(tab: string, owner: object): boolean {
    return reportOwners.get(tab) === owner;
}

export async function waitForReportOwner(tab: string, owner: object): Promise<boolean> {
    if (isReportOwnerCurrent(tab, owner)) return true;
    const closing = closingReportOwners.get(tab);
    if (!closing || closing.previous !== owner) return false;
    const restored = await closing.decision;
    return restored && isReportOwnerCurrent(tab, owner);
}

/**
 * Registers a cleanup callback for when `tab`'s report `owner` is permanently closed via
 * `closeTreeStore`. Not invoked if a close is aborted and restored via `restoreReportOwner`.
 */
export function onReportOwnerClosed(tab: string, owner: object, listener: () => void): () => void {
    const closing = closingReportOwners.get(tab);
    if (!isReportOwnerCurrent(tab, owner) && (!closing || closing.previous !== owner)) {
        listener();
        return () => undefined;
    }
    let listeners = reportOwnerCloseListeners.get(owner);
    if (!listeners) {
        listeners = new Set();
        reportOwnerCloseListeners.set(owner, listeners);
    }
    listeners.add(listener);
    return () => {
        const current = reportOwnerCloseListeners.get(owner);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) reportOwnerCloseListeners.delete(owner);
    };
}

/** The storage of a closed store: its tree was removed with the tab and is never written again. */
const CLOSED_TREE_STORAGE: PersistStorage<PersistedTreeStoreState> = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
};

/**
 * Ends a closed tab's tree store and its report owners. What the tab's panel reads (file freshness,
 * scoresheet photos, the stored tree) is given back by `reclaimTabLocalState`.
 */
export function closeTreeStore(tab: string): void {
    const closing = closingReportOwners.get(tab);
    const activeOwner = reportOwners.get(tab);
    closingReportOwners.delete(tab);
    // A change after the close (an unmounting panel's cleanup, a save that settles late) would
    // otherwise write the closed tab's tree back to storage as an orphan.
    const store = treeStores.get(tab);
    store?.persist.setOptions({
        name: store.persist.getOptions().name ?? tab,
        storage: CLOSED_TREE_STORAGE,
    });
    treeStores.delete(tab);
    reportOwners.delete(tab);
    const ownersToNotify = new Set<object>();
    if (activeOwner) ownersToNotify.add(activeOwner);
    if (closing?.previous) ownersToNotify.add(closing.previous);
    try {
        for (const owner of ownersToNotify) {
            const listeners = reportOwnerCloseListeners.get(owner);
            if (!listeners) continue;
            reportOwnerCloseListeners.delete(owner);
            for (const listener of [...listeners]) {
                try {
                    listener();
                } catch (error) {
                    console.error("Report owner close listener failed", error);
                }
            }
        }
    } finally {
        closing?.decide(false);
    }
}

/** Rehydrates the existing cached store after storage refused its initial tree read. */
export async function retryTreeStoreStorage(tab: string): Promise<TabTreeStorageStatus | null> {
    const store = treeStores.get(tab);
    if (!store) throw new Error("The tab has no cached tree store to retry.");
    await store.persist.rehydrate();
    if (treeStores.get(tab) !== store) return null;
    return tabStorage.getStatus(store.persist.getOptions().name!);
}

/** Discards an undecodable value and resets its cached store only after storage confirms removal. */
export function discardTreeStoreStorage(tab: string, treeKey = tab): boolean {
    if (!tabStorage.discardUnreadable(treeKey)) return false;
    treeStores.get(tab)?.getState().reset();
    return true;
}

function installRoot(state: Draft<TreeStoreState>, root: TreeNode): void {
    state.root = root;
    state.documentId = newDocumentId();
    state.scoresheetReview = undefined;
    state.engineScores = undefined;
    // A fresh headers object, never a mutation of the current one: in setHeaders it is the caller's
    // object, just assigned into the draft. The start path indexed the tree being replaced.
    const { start: _start, ...headers } = state.headers;
    state.headers = { ...headers, fen: root.fen };
    state.practicePath = null;
    state.position = [];
}

/** Makes `target` the one marked game end of the tree. */
function markGameEnd(root: TreeNode, target: TreeNode, termination: string | undefined): void {
    for (const { node } of treeIterator(root)) {
        if (node !== target) delete node.gameEnd;
    }
    const gameEnd = termination === undefined ? {} : { termination };
    if (!equal(target.gameEnd, gameEnd)) target.gameEnd = gameEnd;
}

/** Whether `path` runs through a report line that is only shown (`TreeNode.shownLine`). */
function leadsIntoShownLine(root: TreeNode, path: readonly number[]): boolean {
    let node = root;
    for (const index of path) {
        node = node.children[index];
        if (node.shownLine) return true;
    }
    return false;
}

/**
 * Where the game goes on from the cursor: its own children, else at a last move the first other
 * node of the same position with moves. An earlier occurrence on the cursor's own line is a
 * repetition, not a continuation: following it would walk the same moves in a circle.
 */
export function nextContinuation(
    state: Pick<TreeStoreState, "root" | "position" | "headers" | "practicePath">,
): { path: number[]; children: TreeNode[] } | null {
    const node = getNodeAtPath(state.root, state.position);
    if (!node) return null;
    if (node.children.length > 0) return { path: state.position, children: node.children };
    if (state.practicePath !== null) return null;

    const currentFen = getBoardState(node.fen);
    const entries =
        getMemoizedBoardStateMap(state.root, state.headers.start ?? [])[currentFen] || [];
    const target = entries.find(
        (e) =>
            !isPrefix(e.path, state.position) &&
            e.node.children.length > 0 &&
            !leadsIntoShownLine(state.root, e.path),
    );
    if (!target) return null;
    return { path: target.path, children: target.node.children };
}

/**
 * The continuation a Read tab's right arrow takes without a drill: the move played most often in
 * the reference database when the position's figures are loaded, else (and on a tie) the first.
 */
function mostPlayedContinuation(
    state: Pick<TreeStoreState, "root" | "nextMoveFigures">,
    c: { path: number[]; children: TreeNode[] },
): number {
    const figures = state.nextMoveFigures;
    if (!figures || c.children.length < 2) return 0;
    const node = getNodeAtPath(state.root, c.path);
    if (!node || getBoardState(node.fen) !== figures.boardState) return 0;
    let best = 0;
    let bestGames = 0;
    for (const [index, child] of c.children.entries()) {
        const games = child.san ? (figures.games[child.san] ?? 0) : 0;
        if (games > bestGames) {
            best = index;
            bestGames = games;
        }
    }
    return best;
}

/**
 * A step through a transposition: the right arrow at the leaf `origin` went on at `target`, the
 * first other node of the same position with moves (`nextContinuation`). Session-only, never
 * persisted; the store's own subscription drops it (`dropStaleJumps`).
 */
type TranspositionJump = { origin: number[]; target: number[]; boardState: string };

function nodeOnPath(root: TreeNode, path: readonly number[]): TreeNode | null {
    return getResolvedPathLength(root, path) === path.length
        ? getNodeAtPath(root, [...path])
        : null;
}

/**
 * Whether `jump` still names the two nodes it was taken between. Annotation writes copy the tree
 * but keep both nodes on their paths; an edit that moves or removes either one ends the jump.
 */
function jumpHolds(jump: TranspositionJump, root: TreeNode): boolean {
    const origin = nodeOnPath(root, jump.origin);
    const target = nodeOnPath(root, jump.target);
    return (
        origin !== null &&
        target !== null &&
        target.children.length > 0 &&
        getBoardState(origin.fen) === jump.boardState &&
        getBoardState(target.fen) === jump.boardState
    );
}

/**
 * The one place jumps are forgotten, run on every state change: a practice drill clears them, and
 * from the top every jump goes whose nodes moved or whose continuation the cursor has left (a click
 * elsewhere). Moving on below the target keeps it. Actions only push.
 */
function dropStaleJumps(
    jumps: TranspositionJump[],
    state: Pick<TreeStoreState, "root" | "position" | "practicePath">,
): void {
    if (jumps.length === 0) return;
    if (state.practicePath !== null) {
        jumps.length = 0;
        return;
    }
    while (jumps.length > 0) {
        const top = jumps[jumps.length - 1];
        const below =
            state.position.length > top.target.length && isPrefix(top.target, state.position);
        if (below && jumpHolds(top, state.root)) return;
        jumps.pop();
    }
}

/**
 * Remembers the step from `position` into continuation `c` when it goes through a transposition
 * into another line, so the left arrow can come back. The cursor's own children and, for a move
 * played by hand in Read (`heldContinuation`), a repetition on its own line (`c` an ancestor, the
 * root included) are no jump: the left arrow walks that line anyway, as the transposition marker
 * treats own-line occurrences (d-20261124-06).
 */
function rememberJump(
    jumps: TranspositionJump[],
    state: Pick<TreeStoreState, "root" | "position">,
    c: { path: number[] },
): void {
    if (isPrefix(c.path, state.position) || isPrefix(state.position, c.path)) return;
    const origin = getNodeAtPath(state.root, state.position);
    jumps.push({
        origin: [...state.position],
        target: [...c.path],
        boardState: getBoardState(origin.fen),
    });
}

/** The next sibling variation's start, or the same fork's main move. No target on the main line. */
export function nextSiblingVariationOrMainMove(
    root: TreeNode,
    position: number[],
): number[] | null {
    let lastVariation = position.length - 1;
    while (lastVariation >= 0 && position[lastVariation] === 0) lastVariation -= 1;
    if (lastVariation < 0) return null;
    const prefix = position.slice(0, lastVariation);
    const parent = getNodeAtPath(root, prefix);
    const next = position[lastVariation] + 1;
    return [...prefix, next < parent.children.length ? next : 0];
}

/**
 * Shared cursor assignment of the jump actions (`stepSibling`, `goToAnnotation`, `goToEnd`,
 * `goToBranchEnd`, `nextBranching`, `goToNextOpenVariation`). d-20260923-04/-05: during a practice drill they may only land
 * on the drill line up to the card position; anything past or beside it shows the answer.
 */
function moveCursorWithinDrill(state: Draft<TreeStoreState>, target: number[]): void {
    if (state.practicePath === null || isPrefix(target, state.practicePath))
        state.position = target;
}

function stepIntoChild(
    path: number[],
    children: TreeNode[],
    index: number,
    sound: boolean,
): Partial<TreeStoreState> {
    const child = children[index];
    if (!child?.move || !child.san) return {};
    if (sound) playMoveSound(child.san);
    return { position: [...path, index] };
}

type TreeSet = Parameters<StateCreator<TreeStoreState>>[0];
type TreeGet = Parameters<StateCreator<TreeStoreState>>[1];
/** Whether this store's move sounds are on now; asked each time a move is played or stepped into. */
type MoveSoundEnabled = () => boolean;
const MOVE_SOUND_ALWAYS_ENABLED: MoveSoundEnabled = () => true;

type TreeNavigationActions = Pick<
    TreeStoreState,
    | "currentNode"
    | "getNode"
    | "goToNext"
    | "goToContinuation"
    | "goToPrevious"
    | "goToAnnotation"
    | "goToEnd"
    | "goToStart"
    | "goToMove"
    | "goToMoveWithSound"
    | "goToBranchStart"
    | "goToBranchEnd"
    | "goToBranchEndOrNextLine"
    | "nextBranch"
    | "previousBranch"
    | "nextBranching"
    | "previousBranching"
    | "goToNextOpenVariation"
    | "goToReadLinePly"
>;

type TreeMutationActions = Pick<
    TreeStoreState,
    | "setFen"
    | "makeMove"
    | "appendMove"
    | "makeMoves"
    | "addReadMoves"
    | "deleteMove"
    | "deleteMoves"
    | "deleteVariation"
    | "deleteMovesAfter"
    | "promoteVariation"
    | "promoteToMainline"
    | "continueScoresheet"
    | "fixScoresheetStop"
    | "applyPgnEdit"
>;

type TreeMarkupActions = Pick<
    TreeStoreState,
    | "copyPgn"
    | "copyVariationPgn"
    | "setStart"
    | "setAnnotation"
    | "setClock"
    | "setComment"
    | "deleteCoachComment"
    | "moveCoachCommentToNote"
    | "setStartingComment"
    | "toggleDiagram"
    | "setGameEnd"
    | "clearGameEnd"
    | "setTermination"
    | "setHeaders"
    | "setResult"
    | "finishGame"
    | "setShapes"
    | "setEngineScore"
    | "applyReport"
    | "showStoredReview"
    | "setReportInProgress"
    | "setReportOperationId"
    | "saveShownReview"
    | "clearShapes"
    | "clearUnsureMark"
    | "setScoresheetCopyBlankTimes"
    | "clearScoresheetLayout"
    | "setPositionName"
    | "setPositionOrder"
    | "setFolderMarks"
    | "setTrainingPaused"
    | "setTrainingPauses"
>;

/** Takes the pause marks off `top` and every move below it. */
function clearTrainingPauses(top: TreeNode) {
    for (const { node } of treeIterator(top)) {
        if (node.trainingPaused) delete node.trainingPaused;
    }
}

/**
 * The `set` producer for nextBranch (`1`) / previousBranch (`-1`): steps to the adjacent sibling,
 * wrapping around the fork. On a single-child move that opens a fork it steps among that fork's
 * children instead.
 */
function stepSibling(step: 1 | -1) {
    return produce((state: Draft<TreeStoreState>) => {
        if (state.position.length === 0) return;

        const target = [...state.position];
        let parent = getNodeAtPath(state.root, target.slice(0, -1));
        let branchIndex = target[target.length - 1];
        const node = parent.children[branchIndex];

        // Makes the navigation more fluid and compatible with next/previous branching
        if (node.children.length >= 2 && parent.children.length <= 1) {
            target.push(0);
            parent = getNodeAtPath(state.root, target.slice(0, -1));
            branchIndex = target[target.length - 1];
        }

        const count = parent.children.length;
        target[target.length - 1] = (branchIndex + count + step) % count;
        moveCursorWithinDrill(state, target);
    });
}

/** Navigation that leaves a trial line: every action except the steps along it. */
const LINE_ENDING_NAVIGATION = [
    "goToAnnotation",
    "goToEnd",
    "goToStart",
    "goToMove",
    "goToMoveWithSound",
    "goToBranchStart",
    "goToBranchEnd",
    "goToBranchEndOrNextLine",
    "nextBranch",
    "previousBranch",
    "nextBranching",
    "previousBranching",
    "goToNextOpenVariation",
] as const satisfies readonly (keyof TreeNavigationActions)[];

/** Cursor movement. Never edits the tree, so none of these mark the document dirty. */
function treeNavigationActions(
    set: TreeSet,
    get: TreeGet,
    moveSoundEnabled: MoveSoundEnabled,
    jumps: TranspositionJump[],
): TreeNavigationActions {
    const actions: TreeNavigationActions = {
        currentNode: () => shownNode(get()),
        getNode: (path: number[]) => getNodeAtPath(get().root, path),

        goToNext: () => {
            set((state) => {
                // On a trial line (or back at its anchor) the right arrow steps along it.
                const line = state.readLine;
                if (line !== null) {
                    if (line.ply >= line.nodes.length) return {};
                    const node = line.nodes[line.ply];
                    if (node.san && moveSoundEnabled()) playMoveSound(node.san);
                    return { readLine: { ...line, ply: line.ply + 1 } };
                }
                const { practicePath } = state;
                if (
                    practicePath !== null &&
                    (!isPrefix(state.position, practicePath) ||
                        state.position.length >= practicePath.length)
                )
                    return {};

                const c = nextContinuation(state);
                if (!c) return {};
                const index =
                    practicePath !== null
                        ? practicePath[state.position.length]
                        : state.editMode === "read"
                          ? mostPlayedContinuation(state, c)
                          : 0;
                const step = stepIntoChild(c.path, c.children, index, moveSoundEnabled());
                if (step.position) rememberJump(jumps, state, c);
                return step;
            });
        },
        goToContinuation: (index) => {
            set((state) => {
                if (state.practicePath !== null || shownTrialNode(state) !== null) return {};
                const c = nextContinuation(state);
                if (!c) return {};
                const step = stepIntoChild(c.path, c.children, index, moveSoundEnabled());
                if (step.position) rememberJump(jumps, state, c);
                return { ...step, readLine: null };
            });
        },
        goToPrevious: () => {
            set((state) => {
                // On a trial move the left arrow steps back along the trial line, down to its anchor.
                const line = state.readLine;
                if (line !== null && line.ply > 0)
                    return { readLine: { ...line, ply: line.ply - 1 } };
                const parent = state.position.slice(0, -1);
                // On the first move after a transposition jump: back to where the jump came from.
                const jump = jumps[jumps.length - 1];
                if (
                    state.practicePath === null &&
                    jump !== undefined &&
                    jump.target.length === parent.length &&
                    isPrefix(jump.target, parent) &&
                    jumpHolds(jump, state.root)
                ) {
                    return { position: [...jump.origin], readLine: null };
                }
                return { position: parent, readLine: null };
            });
        },

        goToAnnotation: (annotation, color, mainlineIndices) =>
            set(
                produce((state) => {
                    if (mainlineIndices !== undefined && mainlineIndices.length === 0) {
                        return;
                    }
                    const indexSet =
                        mainlineIndices !== undefined ? new Set(mainlineIndices) : null;
                    const colorN = color === "white" ? 1 : 0;

                    let p: number[] = [...state.position];
                    let node = getNodeAtPath(state.root, p);
                    const end = getEffectiveGameEnd(state.root)?.position;
                    const searchLimit = countMainPly(node) + countMainPly(state.root) + 1;
                    for (let i = 0; i < searchLimit; i++) {
                        node = getNodeAtPath(state.root, p);
                        // Moves added after the game's end are not among the counted marks, also
                        // when the cursor stands on one.
                        const atGameEnd =
                            end !== undefined &&
                            p.length >= end.length &&
                            p.every((step) => step === 0);
                        if (node.children.length === 0 || atGameEnd) {
                            p = [];
                        } else {
                            p = [...p, 0];
                        }

                        node = getNodeAtPath(state.root, p);

                        const matches =
                            indexSet !== null
                                ? p.length > 0 &&
                                  p.every((step) => step === 0) &&
                                  indexSet.has(p.length)
                                : node.nags.some((code) => nagGlyph(code) === annotation);

                        if (matches && node.halfMoves % 2 === colorN) {
                            moveCursorWithinDrill(state, p);
                            return;
                        }
                    }
                }),
            ),

        goToEnd: () =>
            set(
                produce((state) => {
                    const target: number[] = [];
                    let currentNode = state.root;
                    while (currentNode.children.length > 0) {
                        target.push(0);
                        currentNode = currentNode.children[0];
                    }
                    moveCursorWithinDrill(state, target);
                }),
            ),
        goToStart: () =>
            set((state) => ({
                ...state,
                position: state.headers.start || [],
            })),
        goToMove: (move) =>
            set((state) => ({
                ...state,
                position: move,
            })),
        goToMoveWithSound: (move) => {
            const state = get();
            const moved =
                move.length !== state.position.length ||
                move.some((index, depth) => index !== state.position[depth]);
            // getNodeAtPath stops at the deepest valid prefix, so only a fully resolved path sounds.
            const san =
                moved && getResolvedPathLength(state.root, move) === move.length
                    ? getNodeAtPath(state.root, move).san
                    : null;
            if (san && moveSoundEnabled()) playMoveSound(san);
            state.goToMove(move);
        },
        goToBranchStart: () => {
            set(
                produce((state) => {
                    if (
                        state.position.length > 0 &&
                        state.position[state.position.length - 1] !== 0
                    ) {
                        state.position = state.position.slice(0, -1);
                    }

                    while (
                        state.position.length > 0 &&
                        state.position[state.position.length - 1] === 0
                    ) {
                        state.position = state.position.slice(0, -1);
                    }
                }),
            );
        },

        goToBranchEnd: () => {
            set(
                produce((state) => {
                    const target = [...state.position];
                    let currentNode = getNodeAtPath(state.root, target);
                    while (currentNode.children.length > 0) {
                        target.push(0);
                        currentNode = currentNode.children[0];
                    }
                    moveCursorWithinDrill(state, target);
                }),
            );
        },

        goToBranchEndOrNextLine: () => {
            const state = get();
            const node = getNodeAtPath(state.root, state.position);
            if (node.children.length > 0) {
                state.goToBranchEnd();
                return;
            }
            if (state.practicePath !== null) return;
            const next = nextSiblingVariationOrMainMove(state.root, state.position);
            if (next) set({ position: next });
        },

        nextBranch: () => set(stepSibling(1)),
        previousBranch: () => set(stepSibling(-1)),

        nextBranching: () =>
            set(
                produce((state) => {
                    const target = [...state.position];
                    let node = getNodeAtPath(state.root, target);
                    let branchCount = node.children.length;

                    if (branchCount === 0) return;

                    do {
                        target.push(0);
                        node = node.children[0];
                        branchCount = node.children.length;
                    } while (branchCount === 1);
                    moveCursorWithinDrill(state, target);
                }),
            ),

        previousBranching: () =>
            set(
                produce((state) => {
                    let node = getNodeAtPath(state.root, state.position);
                    let branchCount = node.children.length;

                    if (state.position.length === 0) return;

                    do {
                        state.position = state.position.slice(0, -1);
                        node = getNodeAtPath(state.root, state.position);
                        branchCount = node.children.length;
                    } while (branchCount === 1 && state.position.length > 0);
                }),
            ),

        goToNextOpenVariation: (isOpen) => {
            // Walked outside the recipe: inside it, the walk would wrap every node in a draft.
            const { root, position } = get();
            const target = nextOpenVariation(root, position, isOpen?.(root));
            if (target === null) return;
            set(
                produce((state) => {
                    moveCursorWithinDrill(state, target);
                }),
            );
        },

        goToReadLinePly: (ply) => {
            const line = get().readLine;
            if (line === null || ply < 0 || ply > line.nodes.length || ply === line.ply) return;
            const san = ply > 0 ? line.nodes[ply - 1].san : undefined;
            if (san && moveSoundEnabled()) playMoveSound(san);
            set({ readLine: { ...line, ply } });
        },
    };
    // Any other movement leaves the trial line first, whether or not the cursor then moves.
    for (const name of LINE_ENDING_NAVIGATION) {
        const action = actions[name] as (...args: unknown[]) => void;
        (actions as Record<string, unknown>)[name] = (...args: unknown[]) => {
            if (get().readLine !== null) set({ readLine: null });
            action(...args);
        };
    }
    return actions;
}

/** Tree edits; the node bookkeeping lives in the module-level helpers (`installRoot`, `makeMove`, `deleteMove`, `promoteVariation`). */
function treeMutationActions(
    set: TreeSet,
    get: TreeGet,
    moveSoundEnabled: MoveSoundEnabled,
    tabId?: string,
): TreeMutationActions {
    return {
        setFen: (fen) => {
            if (!holdsOneGame(get())) return;
            set(
                produce((state) => {
                    installRoot(state, defaultTree(fen).root);
                }),
            );
            if (tabId) notifyScoresheetReviewEnded(tabId);
        },

        applyPgnEdit: (tree) => {
            if (tabId) notifyScoresheetReviewEnded(tabId);
            // The same game, edited as text: one more undo step on the steps before it.
            set((state) => ({
                ...treeReplacementState({
                    ...tree,
                    storeAttempts: state.storeAttempts,
                    dirty: true,
                }),
                history: state.history,
            }));
        },

        makeMove: ({ payload, changePosition, mainline, clock, changeHeaders = true }) => {
            set(
                produce((state) => {
                    const move = moveAtNode(getNodeAtPath(state.root, state.position), payload);
                    if (!move) return;
                    makeMove({
                        state,
                        move,
                        last: false,
                        changePosition,
                        changeHeaders: changeHeaders && holdsOneGame(state),
                        mainline,
                        clock,
                        sound: moveSoundEnabled(),
                    });
                }),
            );
        },

        appendMove: ({ payload, clock }) =>
            set(
                produce((state) => {
                    makeMove({
                        state,
                        move: payload,
                        last: true,
                        changeHeaders: holdsOneGame(state),
                        clock,
                        sound: moveSoundEnabled(),
                    });
                }),
            ),

        makeMoves: ({ payload, mainline, changeHeaders = true }) => {
            if (payload.length === 0) return { success: true, moves: [] };
            const state = get();
            const node = getNodeAtPath(state.root, state.position);
            const result = validateMoveSequence(node.fen, payload);
            if (!result.success) return result;
            set(
                produce((state) => {
                    for (const [i, move] of result.moves.entries()) {
                        makeMove({
                            state,
                            move,
                            last: false,
                            mainline,
                            sound: i === payload.length - 1 && moveSoundEnabled(),
                            changeHeaders: changeHeaders && holdsOneGame(state),
                        });
                    }
                    // Moves that a report line already contains add no node, so `ownEditedReportLines` sees
                    // no edit. The player still chose this line, so it becomes theirs here.
                    ownReportLinesOnPath(state, state.position);
                }),
            );
            return result;
        },

        addReadMoves: (source) => {
            const state = get();
            if (state.editMode !== "read") return readMovesRefused();
            const line = state.readLine;
            const offer = state.readReturn;
            const record =
                source === "line"
                    ? line && line.ply > 0
                        ? {
                              documentId: line.documentId,
                              anchor: line.anchor,
                              moves: line.nodes.slice(0, line.ply).map((node) => node.san ?? ""),
                          }
                        : null
                    : offer;
            if (
                record === null ||
                record.moves.length === 0 ||
                record.documentId !== state.documentId ||
                getResolvedPathLength(state.root, record.anchor) !== record.anchor.length
            )
                return readMovesRefused();
            const result = validateMoveSequence(
                getNodeAtPath(state.root, record.anchor).fen,
                record.moves,
            );
            if (!result.success) return result;
            const cursor = [...state.position];
            set(
                produce((draft) => {
                    draft.position = [...record.anchor];
                    for (const move of result.moves) {
                        makeMove({
                            state: draft,
                            move,
                            last: false,
                            changeHeaders: false,
                            sound: false,
                        });
                    }
                    // A new move is appended after the existing ones, so the cursor's path still
                    // names the position the way back reached.
                    if (source === "transposition") draft.position = cursor;
                    draft.readLine = null;
                    draft.readReturn = null;
                }),
            );
            return result;
        },

        deleteMove: (path) =>
            set(
                produce((state) => {
                    deleteMove(state, path ?? state.position);
                }),
            ),
        deleteMoves: (paths) => {
            const targets = deletionTargets(get().root, paths);
            if (targets.length === 0) return 0;
            let removed = 0;
            set(
                produce((state) => {
                    for (const path of targets) {
                        removed += countNodes(getNodeAtPath(state.root, path));
                        deleteMove(state, path);
                    }
                }),
            );
            return removed;
        },
        deleteVariation: (path) =>
            set(
                produce((state) => {
                    const start = variationStartPath(path);
                    if (!start) return;
                    deleteMove(state, start);
                }),
            ),
        deleteMovesAfter: (path) =>
            set(
                produce((state) => {
                    // getNodeAtPath falls back to the deepest resolved node; a stale path must not
                    // clear an ancestor's moves.
                    if (getResolvedPathLength(state.root, path) !== path.length) return;
                    const node = getNodeAtPath(state.root, path);
                    if (node.children.length === 0) return;
                    node.children = [];
                    rebaseTrackedPaths(
                        state,
                        (target) =>
                            target.length > path.length && isPrefix(path, target)
                                ? undefined
                                : target,
                        { position: path, start: undefined, practicePath: path },
                    );
                }),
            ),
        promoteVariation: (path) =>
            set(
                produce((state) => {
                    if (!variationStartPath(path)) return;
                    promoteVariation(state, path);
                }),
            ),
        promoteToMainline: (path) =>
            set(
                produce((state) => {
                    let p = path;
                    while (p.some((v) => v !== 0)) {
                        p = promoteVariation(state, p);
                    }
                }),
            ),
        fixScoresheetStop: (san) =>
            set(
                produce((state) => {
                    const stuck = findScoresheetStuckMove(state.root, state.scoresheetReview);
                    if (!stuck) return;
                    const endPath = Array.from({ length: countMainPly(state.root) }, () => 0);
                    const tail = getNodeAtPath(state.root, endPath);
                    const replayed = replayScoresheetMoves(tail, [
                        {
                            san,
                            unsure: false,
                            ...(stuck.clock !== undefined ? { clock: stuck.clock } : {}),
                        },
                        ...stuck.rest,
                    ]);
                    if (replayed === 0) return;
                    // A move the user played right on the stopped sheet move is settled as Continue does.
                    const stoppedPly = state.scoresheetReview?.stopped?.ply;
                    if (stoppedPly !== undefined && endPath.length === stoppedPly + 1) {
                        settleScoresheetUserMove(tail, stuck.stoppedPlyClock);
                    }
                    state.position = [...endPath, ...Array.from({ length: replayed }, () => 0)];
                }),
            ),
        continueScoresheet: () =>
            set(
                produce((state) => {
                    const plan = planScoresheetContinuation(
                        state.root,
                        state.position,
                        state.scoresheetReview,
                    );
                    if (!plan) return;

                    if (plan.kind === "after-stop") {
                        const userNode = getNodeAtPath(state.root, state.position);
                        settleScoresheetUserMove(userNode, plan.stoppedPlyClock);
                        replayScoresheetMoves(userNode, plan.moves);
                        return;
                    }

                    const userPath = [...state.position];
                    const userNode = getNodeAtPath(state.root, userPath);
                    delete userNode.unsure;

                    const replayed = replayScoresheetMoves(userNode, plan.moves);
                    const allOldReplayed = replayed >= plan.oldMainLineMoveCount;

                    promoteVariation(state, userPath);
                    const oldLinePath = [...plan.parentPath, 1];
                    const oldLineNode = getNodeAtPath(state.root, oldLinePath);

                    // A copied clock stays with neither: it is worked out again for the new line.
                    if (
                        userNode.clock === undefined &&
                        oldLineNode.clock !== undefined &&
                        !oldLineNode.clockCopied
                    ) {
                        userNode.clock = oldLineNode.clock;
                        delete oldLineNode.clock;
                    }

                    const oldLastNode = getMainlineEndNode(oldLineNode);
                    if (allOldReplayed && oldLastNode.gameEnd !== undefined) {
                        let counterpart = userNode;
                        for (let i = 0; i < plan.oldMainLineMoveCount; i += 1) {
                            counterpart = counterpart.children[0];
                        }
                        counterpart.gameEnd = { ...oldLastNode.gameEnd };
                        delete oldLastNode.gameEnd;
                    }

                    if (allOldReplayed && isPlainScoresheetLine(oldLineNode)) {
                        deleteMove(state, oldLinePath);
                    } else {
                        for (const { node } of treeIterator(oldLineNode)) {
                            if (node.unsure !== undefined) delete node.unsure;
                        }
                    }
                }),
            ),
    };
}

/** Clipboard export, annotations, comments, game end, headers, shapes, scores, analysis and report flags. */
function treeMarkupActions(set: TreeSet, get: TreeGet, tabId?: string): TreeMarkupActions {
    return {
        copyVariationPgn: (path) => {
            const { root } = get();
            return copyPgnToClipboard(() =>
                getPGN(root, {
                    headers: null,
                    comments: false,
                    extraMarkups: false,
                    glyphs: true,
                    variations: false,
                    path,
                }),
            );
        },
        copyPgn: () => {
            const { root, headers } = get();
            return copyPgnToClipboard(() =>
                getPGN(root, {
                    headers,
                    comments: true,
                    extraMarkups: true,
                    glyphs: true,
                    variations: true,
                }),
            );
        },
        setStart: (start) =>
            set(
                produce((state) => {
                    state.headers.start = start;
                }),
            ),
        setAnnotation: (payload) =>
            set(
                produce((state) => {
                    if (state.position.length === 0) {
                        return;
                    }
                    const node = getNodeAtPath(state.root, state.position);
                    if (node) {
                        // The user set, changed or removed the move-quality mark: from now on it
                        // is theirs (or gone), and a mark a report wrote becomes an override.
                        if (isBasicAnnotation(payload)) recordPlayerMarkEdit(node);
                        if (node.nags.some((code) => nagGlyph(code) === payload)) {
                            node.nags = node.nags.filter((code) => nagGlyph(code) !== payload);
                        } else {
                            node.nags = replaceInGroup(node.nags, payload);
                        }
                        if (isBasicAnnotation(payload)) recordPlayerMarkSet(node);
                    }
                }),
            ),
        setClock: (seconds, path) =>
            set(
                produce((state) => {
                    const target = path ?? state.position;
                    if (
                        target.length === 0 ||
                        getResolvedPathLength(state.root, target) !== target.length
                    )
                        return;
                    if (
                        seconds !== undefined &&
                        (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_CLOCK_SECONDS)
                    ) {
                        return;
                    }
                    const normalized = seconds === 0 ? 0 : seconds;
                    const node = getNodeAtPath(state.root, target);
                    // The time already shown, entered over a copied one, is a written time.
                    if (node.clock === normalized && !node.clockCopied) return;
                    // A blank time stays the time above while the review copies it.
                    if (normalized === undefined && node.clockCopied) return;
                    delete node.clockCopied;
                    if (normalized === undefined) delete node.clock;
                    else node.clock = normalized;
                }),
            ),
        setComment: (payload) =>
            set(
                produce((state) => {
                    const node = getNodeAtPath(state.root, state.position);
                    if (node) {
                        node.comment = payload;
                    }
                }),
            ),
        deleteCoachComment: () =>
            set(
                produce((state) => {
                    const node = getNodeAtPath(state.root, state.position);
                    if (node?.coachComment === undefined) return;
                    delete node.coachComment;
                }),
            ),
        moveCoachCommentToNote: () =>
            set(
                produce((state) => {
                    const node = getNodeAtPath(state.root, state.position);
                    if (node?.coachComment === undefined) return;
                    node.comment =
                        node.comment.trim() === ""
                            ? node.coachComment
                            : `${node.comment.trimEnd()}\n${node.coachComment}`;
                    delete node.coachComment;
                }),
            ),
        setStartingComment: (payload) =>
            set(
                produce((state) => {
                    if (!acceptsStartingComment(state.root, state.position)) return;
                    const node = getNodeAtPath(state.root, state.position);
                    const next = replacePgnCommentText(node.startingComment ?? "", payload);
                    if (next === (node.startingComment ?? "")) return;
                    if (next === "") delete node.startingComment;
                    else node.startingComment = next;
                }),
            ),
        toggleDiagram: (path) =>
            set(
                produce((state) => {
                    const target = path ?? state.position;
                    if (
                        !Array.isArray(target) ||
                        getResolvedPathLength(state.root, target) !== target.length
                    )
                        return;
                    const node = getNodeAtPath(state.root, target);
                    if (node.diagram) delete node.diagram;
                    else node.diagram = true;
                }),
            ),
        setGameEnd: (path) =>
            set(
                produce((state) => {
                    if (
                        !Array.isArray(path) ||
                        path.length === 0 ||
                        !path.every((index) => index === 0) ||
                        getResolvedPathLength(state.root, path) !== path.length
                    )
                        return;
                    const termination = getEffectiveTermination(state);
                    const target = getNodeAtPath(state.root, path);
                    markGameEnd(state.root, target, termination);
                }),
            ),
        clearGameEnd: () =>
            set(
                produce((state) => {
                    for (const { node } of treeIterator(state.root)) delete node.gameEnd;
                }),
            ),
        setTermination: (text) =>
            set(
                produce((state) => {
                    if (typeof text !== "string" || text.length > MAX_GAME_END_TERMINATION_LENGTH)
                        return;
                    const end = getEffectiveGameEnd(state.root);
                    if (!end) return;
                    const gameEnd = text === "" ? {} : { termination: text };
                    if (!equal(end.node.gameEnd, gameEnd)) end.node.gameEnd = gameEnd;
                    if (state.headers.other) delete state.headers.other.Termination;
                }),
            ),
        setHeaders: (headers) => {
            const current = get();
            if (
                headers.fen &&
                !holdsOneGame(current) &&
                normalizeFen(headers.fen) !== normalizeFen(current.root.fen)
            )
                return;
            let rootReplaced = false;
            set(
                produce((state) => {
                    const previousResult = state.headers.result;
                    // Store and compare the spelling a root is installed with, so a tag that only
                    // differs by a dropped en-passant square neither replaces the tree on an edit
                    // nor leaves headers.fen disagreeing with root.fen.
                    state.headers = headers.fen
                        ? { ...headers, fen: normalizeFen(headers.fen) }
                        : headers;
                    if (state.headers.result !== previousResult) state.ownResultLine = null;
                    if (headers.fen && state.headers.fen !== normalizeFen(state.root.fen)) {
                        installRoot(state, defaultTree(headers.fen).root);
                        rootReplaced = true;
                    }
                }),
            );
            if (rootReplaced && tabId) notifyScoresheetReviewEnded(tabId);
        },
        setResult: (result) =>
            set(
                produce((state) => {
                    state.headers.result = result;
                    state.ownResultLine = null;
                }),
            ),
        finishGame: (result, termination) =>
            set(
                produce((state) => {
                    state.headers.result = result;
                    state.ownResultLine = null;
                    const last = getMainlineEndNode(state.root);
                    if (last === state.root) {
                        state.headers.other ??= {};
                        state.headers.other.Termination = termination;
                        return;
                    }
                    markGameEnd(state.root, last, termination);
                    if (state.headers.other) delete state.headers.other.Termination;
                }),
            ),
        setShapes: (shapes) =>
            set(
                produce((state) => {
                    setShapes(state, shapes);
                }),
            ),
        setEngineScore: (score) =>
            set((state) => ({
                engineScores: withEngineScore(
                    state.engineScores,
                    engineScoreKeyAt(state.root, state.position),
                    score,
                ),
            })),
        applyReport: (result, request) => {
            let applied = false;
            set(
                produce((state: Draft<TreeStoreState>) => {
                    applied = applyReport(state, result, request);
                }),
            );
            return applied;
        },

        showStoredReview: (derived, request) => {
            let applied = false;
            set(
                produce((state: Draft<TreeStoreState>) => {
                    if (state.report.inProgress) return;
                    applied = applyDerivedReport(state, derived, {
                        fingerprint: request.fingerprint,
                        engine: request.engine,
                        goMode: request.goMode,
                        // A review that opens by itself never takes the player's own marks away.
                        marks: request.marks === "all" ? "unmarked" : request.marks,
                        lines: request.lines,
                        createdAt: request.createdAt,
                        shownOnly: true,
                    });
                }),
            );
            return applied;
        },

        saveShownReview: () =>
            set(
                produce((state: Draft<TreeStoreState>) => {
                    const { summary } = state.report;
                    if (!summary?.shownOnly) return;
                    for (const { node } of treeIterator(state.root)) {
                        delete node.shownReview;
                        delete node.shownLine;
                    }
                    delete summary.shownOnly;
                    delete summary.lines;
                }),
            ),

        setReportInProgress: (value: boolean) => {
            set(
                produce((state: Draft<TreeStoreState>) => {
                    state.report.inProgress = value;
                }),
            );
        },

        setReportOperationId: (value: string | null) => {
            set(
                produce((state: Draft<TreeStoreState>) => {
                    state.report.operationId = value;
                }),
            );
        },

        clearShapes: () =>
            set(
                produce((state) => {
                    const node = getNodeAtPath(state.root, state.position);
                    if (node && node.shapes.length > 0) {
                        node.shapes = [];
                    }
                }),
            ),

        clearUnsureMark: () =>
            set(
                produce((state) => {
                    if (!state.scoresheetReview) return;
                    const target = state.position;
                    if (
                        target.length === 0 ||
                        getResolvedPathLength(state.root, target) !== target.length
                    )
                        return;
                    const node = getNodeAtPath(state.root, target);
                    if (node.unsure) delete node.unsure;
                }),
            ),

        setScoresheetCopyBlankTimes: (enabled) =>
            set(
                produce((state) => {
                    if (!state.scoresheetReview) return;
                    if (enabled) state.scoresheetReview.copyBlankTimes = true;
                    else delete state.scoresheetReview.copyBlankTimes;
                }),
            ),

        clearScoresheetLayout: () =>
            set(
                produce((state) => {
                    if (state.scoresheetReview?.layout) delete state.scoresheetReview.layout;
                }),
            ),

        setPositionName: (path, name) =>
            set(
                produce((state) => {
                    if (
                        !Array.isArray(path) ||
                        path.length === 0 ||
                        typeof name !== "string" ||
                        getResolvedPathLength(state.root, path) !== path.length
                    ) {
                        return;
                    }
                    const node = getNodeAtPath(state.root, path);
                    const normalized = normalizePositionName(name);
                    // Empty removes the name; an over-long one is refused and changes nothing.
                    if (normalized !== "" && !isValidPositionName(normalized)) return;
                    const next = normalized === "" ? undefined : normalized;
                    if (node.positionName === next) return;
                    // The rank stands beside the name and goes with it; a renamed position keeps
                    // its place, a newly named one joins the end of its sibling group.
                    if (next === undefined || node.positionName === undefined) {
                        delete node.positionOrder;
                    }
                    if (next === undefined) delete node.positionName;
                    else node.positionName = next;
                }),
            ),

        setPositionOrder: (paths) =>
            set(
                produce((state) => {
                    if (!Array.isArray(paths) || paths.length < 2) return;
                    if (paths.length > MAX_POSITION_ORDER) return;
                    const nodes = new Set<TreeNode>();
                    for (const path of paths) {
                        if (
                            !Array.isArray(path) ||
                            path.length === 0 ||
                            getResolvedPathLength(state.root, path) !== path.length
                        )
                            return;
                        const node = getNodeAtPath(state.root, path);
                        if (node.positionName === undefined || nodes.has(node)) return;
                        nodes.add(node);
                    }
                    [...nodes].forEach((node, index) => {
                        node.positionOrder = index + 1;
                    });
                }),
            ),

        setFolderMarks: (changes) =>
            set(
                produce((state) => {
                    if (!Array.isArray(changes) || changes.length === 0) return;
                    const targets: [TreeNode, string | undefined][] = [];
                    for (const change of changes) {
                        const { path, folder } = change ?? {};
                        if (
                            !Array.isArray(path) ||
                            path.length === 0 ||
                            getResolvedPathLength(state.root, path) !== path.length ||
                            (folder !== undefined && !isValidFolderMark(folder))
                        )
                            return;
                        targets.push([getNodeAtPath(state.root, path), folder]);
                    }
                    for (const [node, folder] of targets) {
                        if (folder === undefined) delete node.folder;
                        else node.folder = folder;
                    }
                }),
            ),

        setTrainingPaused: (path, paused) =>
            set(
                produce((state) => {
                    if (
                        !Array.isArray(path) ||
                        path.length === 0 ||
                        getResolvedPathLength(state.root, path) !== path.length
                    ) {
                        return;
                    }
                    // The paused line's first move on the way to `path`, else the move at `path`.
                    let top: TreeNode = state.root;
                    for (const index of path) {
                        top = top.children[index];
                        if (top.trainingPaused) break;
                    }
                    if ((top.trainingPaused === true) === paused) return;
                    clearTrainingPauses(top);
                    if (paused) top.trainingPaused = true;
                }),
            ),

        setTrainingPauses: (changes) =>
            set(
                produce((state) => {
                    const resolves = ({ path }: PauseChange) =>
                        path.length > 0 && getResolvedPathLength(state.root, path) === path.length;
                    if (!changes.every(resolves)) return;
                    for (const { path, paused } of changes) {
                        const node = getNodeAtPath(state.root, path);
                        if ((node.trainingPaused === true) === paused) continue;
                        if (paused) {
                            clearTrainingPauses(node);
                            node.trainingPaused = true;
                        } else {
                            delete node.trainingPaused;
                        }
                    }
                }),
            ),
    };
}

/**
 * Tree and header edits a user can undo. The other mutation and markup actions are listed in
 * `NOT_UNDOABLE`. Navigation actions never change the document and are in neither list.
 */
export const UNDOABLE_EDITS = [
    "setFen",
    "applyPgnEdit",
    "makeMove",
    "appendMove",
    "makeMoves",
    "addReadMoves",
    "deleteMove",
    "deleteMoves",
    "deleteVariation",
    "deleteMovesAfter",
    "promoteVariation",
    "promoteToMainline",
    "continueScoresheet",
    "fixScoresheetStop",
    "setStart",
    "setAnnotation",
    "setClock",
    "setComment",
    "deleteCoachComment",
    "moveCoachCommentToNote",
    "setStartingComment",
    "toggleDiagram",
    "setGameEnd",
    "clearGameEnd",
    "setTermination",
    "setHeaders",
    "setResult",
    "finishGame",
    "setShapes",
    "applyReport",
    "saveShownReview",
    "clearShapes",
    "setPositionName",
    "setPositionOrder",
    "setFolderMarks",
    "setTrainingPaused",
    "setTrainingPauses",
] as const;

/**
 * Not recorded for undo: clipboard export, the engine's view-only score, report bookkeeping, a
 * stored review shown on the game, and scoresheet review controls.
 */
const NOT_UNDOABLE = [
    "copyPgn",
    "copyVariationPgn",
    "setEngineScore",
    "setReportInProgress",
    "setReportOperationId",
    "showStoredReview",
    "clearUnsureMark",
    "setScoresheetCopyBlankTimes",
    "clearScoresheetLayout",
] as const;

type UndoableEdit = (typeof UNDOABLE_EDITS)[number];
/** The edits that write a report into the game, its lines included. */
const REPORT_EDITS: ReadonlySet<UndoableEdit> = new Set(["applyReport", "saveShownReview"]);
type EditActions = TreeMutationActions & TreeMarkupActions;
// A new mutation or markup action must be classified, or this assignment stops compiling.
const _everyEditActionClassified: Exclude<
    keyof EditActions,
    UndoableEdit | (typeof NOT_UNDOABLE)[number]
> extends never
    ? true
    : never = true;

/**
 * Typing into one comment, one header field or the termination text is one step, not one per
 * keystroke. Any other edit, undo or redo ends the merge.
 */
function editMergeKey(
    name: UndoableEdit,
    before: TreeStoreState,
    after: TreeStoreState,
): string | null {
    if (name === "setComment") return `comment:${before.position.join(".")}`;
    if (name === "setStartingComment") return `startingComment:${before.position.join(".")}`;
    if (name === "setTermination") return "termination";
    if (name === "setHeaders" && before.root === after.root) {
        return `headers:${editedHeaderFields(before.headers, after.headers).join(",")}`;
    }
    return null;
}

/**
 * `update` with the copied clocks of a scoresheet review settled for the document it results in.
 * They derive from the written times, the time control and the review's switch, so every edit and
 * every undo or redo step passes here instead of each keeping them right on its own.
 */
function withCopiedClocks<Update extends Partial<TreeStoreState>>(
    state: TreeStoreState,
    update: Update,
): Update | (Update & Pick<TreeStoreState, "root" | "dirty">) {
    const next = { ...state, ...update };
    const { root, headers, scoresheetReview } = next;
    if (
        scoresheetReview === undefined ||
        (root === state.root &&
            headers === state.headers &&
            scoresheetReview === state.scoresheetReview)
    ) {
        return update;
    }
    const settled = copyBlankClocks(root, headers, scoresheetReview.copyBlankTimes === true);
    return settled === root ? update : { ...update, root: settled, dirty: true };
}

/**
 * Whether the tab shows one game, not a repertoire's tree of games (the only tabs with a mode).
 * Only a game takes a new start position: in a tree it belongs to the games, and the empty root
 * put in place of the tree would read as every move deleted (f-20261224-41).
 */
function holdsOneGame(state: Pick<TreeStoreState, "editMode">): boolean {
    return state.editMode === null;
}

/** Whether the main line of `root` still runs through the final position `ownResultLine` ends in. */
function reachesOwnResult(root: TreeNode, ownResultLine: readonly string[]): boolean {
    const mainLine = getMainLine(root);
    return ownResultLine.every((move, index) => mainLine[index] === move);
}

/**
 * `update` with the result Studio wrote by itself taken back once the main line no longer reaches
 * the final position it was written for. A result the player chose or the file holds stays.
 */
function withoutStaleOwnResult<Update extends Partial<TreeStoreState>>(
    state: TreeStoreState,
    update: Update,
): Update | (Update & Pick<TreeStoreState, "headers" | "ownResultLine">) {
    const { root, headers, ownResultLine } = { ...state, ...update };
    if (ownResultLine === null || root === state.root || reachesOwnResult(root, ownResultLine))
        return update;
    return { ...update, headers: { ...headers, result: "*" }, ownResultLine: null };
}

/**
 * Builds the mutation and markup actions on a setter that records the replaced document and marks
 * the game unsaved in the same state write, so an edit notifies subscribers and queues persistence
 * once, and a call that changed nothing leaves both alone. Only a call to an action in
 * `UNDOABLE_EDITS` does so, with the action's name; the `NOT_UNDOABLE` actions write through the
 * same setter with no edit active. In a Read tab every action passes the `READ_ACCESS` guard
 * first; its move actions follow held continuations instead (`readMoveActions`, which records
 * transposition steps in `jumps`).
 */
function recordingEditActions(
    set: TreeSet,
    get: TreeGet,
    moveSoundEnabled: MoveSoundEnabled,
    jumps: TranspositionJump[],
    tabId?: string,
): EditActions {
    let active: UndoableEdit | null = null;
    const recordingSet = ((partial: Parameters<TreeSet>[0], replace?: boolean) =>
        set(
            (state) => {
                const written = withCopiedClocks(
                    state,
                    typeof partial === "function" ? partial(state) : partial,
                );
                if (active === null) return written;
                const update = withoutStaleOwnResult(state, written);
                const next = { ...state, ...update };
                if (!documentChanged(state, next)) {
                    // The side the board is seen from is no undo step, but it is saved.
                    return next.headers.orientation === state.headers.orientation
                        ? update
                        : { ...update, dirty: true };
                }
                // A report writes its own lines; every other edit of one makes it the player's.
                if (!REPORT_EDITS.has(active) && state.report.summary)
                    next.root = ownEditedReportLines(state.root, next.root);
                return {
                    ...update,
                    root: next.root,
                    // Following moves the game holds can make a saved report line the player's own.
                    // That mark is not in the file, so `makeMoves` says itself what is unsaved.
                    dirty: active === "makeMoves" ? next.dirty : true,
                    history: recordEdit(
                        state.history,
                        state,
                        editMergeKey(active, state, next),
                        active,
                    ),
                };
            },
            replace as false | undefined,
        )) as TreeSet;
    const actions: EditActions = {
        ...treeMutationActions(recordingSet, get, moveSoundEnabled, tabId),
        ...treeMarkupActions(recordingSet, get, tabId),
    };
    const recorded: Record<string, unknown> = { ...actions };
    for (const name of UNDOABLE_EDITS) {
        const action = actions[name] as (...args: unknown[]) => unknown;
        recorded[name] = (...args: unknown[]) => {
            active = name;
            try {
                return action(...args);
            } finally {
                active = null;
            }
        };
    }
    const readMoves = readMoveActions(set, get, moveSoundEnabled, jumps);
    const guarded: Record<string, unknown> = {};
    for (const name of Object.keys(READ_ACCESS) as (keyof EditActions)[]) {
        const action = recorded[name] as (...args: unknown[]) => unknown;
        const access = READ_ACCESS[name];
        const refused = () =>
            name === "addReadMoves" ? readMovesRefused() : READ_REFUSED_VALUE[name];
        guarded[name] = (...args: unknown[]) => {
            const state = get();
            // A trial move's engine score would land on its anchor, the document node at the cursor.
            if (name === "setEngineScore" && shownTrialNode(state) !== null) return undefined;
            if (state.editMode !== "read" || access === "view") return action(...args);
            if (access === "command" && shownTrialNode(state) !== null) {
                // Commands name document paths and the cursor is the trial line's anchor: on a
                // trial move only adding the line works, and the Delete key drops trial moves.
                if (name === "deleteMove" && args[0] === undefined) return dropShownTrialMoves(set);
                if (name !== "addReadMoves") return refused();
            }
            if (access === "command" && state.readCommandSave === null) return action(...args);
            if (access === "move") {
                return name === "makeMoves"
                    ? readMoves.makeMoves(args[0] as Parameters<EditActions["makeMoves"]>[0])
                    : readMoves.makeMove(args[0] as Parameters<EditActions["makeMove"]>[0]);
            }
            return refused();
        };
    }
    return guarded as EditActions;
}

/**
 * What an edit action may do in a Read tab (a repertoire's tree looked at, not edited): a
 * `command` names its change and runs (the tab saves it at once), a `move` follows a continuation
 * the repertoire holds or is played beside the document (`readMoveActions`, row 75), a `view`
 * action changes no document, and an `edit` is refused. Every edit action is listed, or this
 * table stops compiling.
 */
export const READ_ACCESS: Record<keyof EditActions, "command" | "move" | "view" | "edit"> = {
    deleteMove: "command",
    deleteMoves: "command",
    deleteVariation: "command",
    deleteMovesAfter: "command",
    setPositionName: "command",
    setPositionOrder: "command",
    setFolderMarks: "command",
    setTrainingPaused: "command",
    setTrainingPauses: "command",
    makeMove: "move",
    makeMoves: "move",
    addReadMoves: "command",
    copyPgn: "view",
    copyVariationPgn: "view",
    setEngineScore: "view",
    setReportInProgress: "view",
    setReportOperationId: "view",
    // The main line's end has no continuation to follow.
    appendMove: "edit",
    setFen: "edit",
    applyPgnEdit: "edit",
    promoteVariation: "edit",
    promoteToMainline: "edit",
    continueScoresheet: "edit",
    fixScoresheetStop: "edit",
    setStart: "edit",
    setAnnotation: "edit",
    setClock: "edit",
    setComment: "edit",
    deleteCoachComment: "edit",
    moveCoachCommentToNote: "edit",
    setStartingComment: "edit",
    toggleDiagram: "edit",
    setGameEnd: "edit",
    clearGameEnd: "edit",
    setTermination: "edit",
    setHeaders: "edit",
    setResult: "edit",
    finishGame: "edit",
    setShapes: "edit",
    applyReport: "edit",
    saveShownReview: "edit",
    showStoredReview: "edit",
    clearShapes: "edit",
    clearUnsureMark: "edit",
    setScoresheetCopyBlankTimes: "edit",
    clearScoresheetLayout: "edit",
};

/** What a refused action returns in Read: its "nothing happened" value where it has a result. */
const READ_REFUSED_VALUE: Partial<Record<keyof EditActions, unknown>> = {
    applyReport: false,
    showStoredReview: false,
    deleteMoves: 0,
};

/** The result of an "Add" in Read that cannot run (not in Read, nothing to add, a stale record). */
function readMovesRefused(): MoveSequenceResult {
    return { success: false, error: new Error(i18n.t("Repertoire.Mode.CannotAdd")) };
}

/** Drops the shown trial move and those after it; the line ends with its first move. */
function dropShownTrialMoves(set: TreeSet): void {
    set((state) => {
        const line = state.readLine;
        if (line === null || line.ply === 0) return {};
        const ply = line.ply - 1;
        return {
            readLine: ply === 0 ? null : { ...line, nodes: line.nodes.slice(0, ply), ply },
        };
    });
}

/** Whether `edit` names an action that may change a Read tab's document. */
function isReadCommand(edit: string | undefined): boolean {
    return edit !== undefined && READ_ACCESS[edit as keyof EditActions] === "command";
}

/** `payload` as a move from `node`'s position: a SAN is parsed there; `undefined` if it is not legal SAN. */
function moveAtNode(node: TreeNode | null | undefined, payload: string | Move): Move | undefined {
    if (typeof payload !== "string") return payload;
    const [pos] = node ? positionFromFen(node.fen) : [null];
    return pos ? parseSan(pos, payload) : undefined;
}

/**
 * Where the repertoire holds `san` at the node at `path`: the node's own continuation, else
 * (outside a drill) another occurrence of the same board state that holds it, as the Repertoire
 * table counts it. `null` when the repertoire does not hold the move there.
 */
function heldContinuation(
    state: TreeStoreState,
    path: number[],
    node: TreeNode,
    san: string,
): { continuation: { path: number[]; children: TreeNode[] }; childIndex: number } | null {
    const own = nextContinuation({ ...state, position: path });
    const ownIndex = own?.children.findIndex((child) => child.san === san) ?? -1;
    if (own && ownIndex !== -1) return { continuation: own, childIndex: ownIndex };
    if (state.practicePath !== null) return null;
    const entries =
        getMemoizedBoardStateMap(state.root, state.headers.start ?? [])[getBoardState(node.fen)] ??
        [];
    for (const entry of entries) {
        if (entry.node === node) continue;
        const childIndex = entry.node.children.findIndex((child) => child.san === san);
        if (childIndex !== -1)
            return {
                continuation: { path: entry.path, children: entry.node.children },
                childIndex,
            };
    }
    return null;
}

/**
 * The move actions of a Read tab (row 75). Legality is checked first, at the node on the board (an
 * illegal move does nothing). From a node of the document a move the repertoire holds is followed
 * (`heldContinuation`). Any other move is played beside the document: into a position the
 * repertoire holds, the cursor goes to that position's first occurrence and the way there is
 * offered as a transposition (`readReturn`); otherwise it becomes the next move of the trial line
 * (`readLine`), whose later moves it replaces. The document itself never changes. In a drill a
 * move the drill does not hold does nothing.
 */
function readMoveActions(
    set: TreeSet,
    get: TreeGet,
    moveSoundEnabled: MoveSoundEnabled,
    jumps: TranspositionJump[],
) {
    const follow = (moves: Move[]): boolean => {
        const state = get();
        const boardStates = () => getMemoizedBoardStateMap(state.root, state.headers.start ?? []);
        let path = state.position;
        let line = state.readLine;
        let offer = state.readReturn;
        const taken: { from: number[]; continuation: { path: number[] } }[] = [];
        let lastSan: string | undefined;
        for (const move of moves) {
            const onTrial = line !== null && line.ply > 0;
            const node = onTrial ? line!.nodes[line!.ply - 1] : getNodeAtPath(state.root, path);
            const [pos] = node ? positionFromFen(node.fen) : [null];
            if (!pos || !pos.isLegal(move)) return false;
            const san = makeSan(pos, move);
            lastSan = san;
            if (!onTrial) {
                const held = heldContinuation(state, path, node, san);
                if (held) {
                    taken.push({ from: path, continuation: held.continuation });
                    path = [...held.continuation.path, held.childIndex];
                    line = null;
                    continue;
                }
                if (state.practicePath !== null) return false;
            }
            pos.play(move);
            const fen = makeFen(pos.toSetup());
            const anchor = onTrial ? line!.anchor : path;
            const before = onTrial ? line!.nodes.slice(0, line!.ply) : [];
            const known = boardStates()[getBoardState(fen)]?.[0];
            if (known) {
                offer = {
                    documentId: state.documentId,
                    anchor: [...anchor],
                    moves: [...before.map((trial) => trial.san ?? ""), san],
                    arrival: [...known.path],
                };
                path = known.path;
                line = null;
                continue;
            }
            const nodes = [
                ...before,
                createNode({ fen, move, san, halfMoves: node.halfMoves + 1 }),
            ];
            if (!onTrial) offer = null;
            line = {
                documentId: state.documentId,
                anchor: onTrial ? line!.anchor : [...path],
                nodes,
                ply: nodes.length,
                noticeHidden: onTrial ? line!.noticeHidden : false,
            };
        }
        for (const step of taken) {
            rememberJump(jumps, { root: state.root, position: step.from }, step.continuation);
        }
        if (lastSan !== undefined && moveSoundEnabled()) playMoveSound(lastSan);
        // Held moves after the way back can leave the position it reached: the offer ends there.
        if (offer !== null && !isPrefix(offer.arrival, path)) offer = null;
        set({
            ...(path !== state.position ? { position: path } : {}),
            readLine: line,
            readReturn: offer,
        });
        return true;
    };
    return {
        makeMove: ({ payload }: Parameters<EditActions["makeMove"]>[0]) => {
            const move = moveAtNode(shownNode(get()), payload);
            if (move) follow([move]);
        },
        makeMoves: ({ payload }: Parameters<EditActions["makeMoves"]>[0]): MoveSequenceResult => {
            if (payload.length === 0) return { success: true, moves: [] };
            const result = validateMoveSequence(shownNode(get()).fen, payload);
            if (!result.success) return result;
            return follow(result.moves)
                ? result
                : { success: false, error: new Error(i18n.t("Repertoire.Mode.NotInRepertoire")) };
        },
    };
}

/** Recorded headers with the board orientation the user has now (a view choice, never restored). */
function withLiveOrientation(recorded: GameHeaders, live: GameHeaders): GameHeaders {
    const { orientation: _recorded, ...headers } = recorded;
    const { orientation } = live;
    return orientation === undefined ? headers : { ...headers, orientation };
}

/** Restores a recorded document. The board orientation stays as the user has it now. */
function applyHistoryStep(
    state: TreeStoreState,
    direction: "undo" | "redo",
): Partial<TreeStoreState> {
    if (state.practicePath !== null) return {};
    const edit = nextHistoryEdit(state.history, direction);
    // In Read only a command's step may be undone or redone, and not while one is being saved.
    if (state.editMode === "read" && (state.readCommandSave !== null || !isReadCommand(edit)))
        return {};
    const step = stepHistory(state.history, state, direction);
    if (!step) return {};
    return withCopiedClocks(state, {
        root: step.restore.root,
        headers: withLiveOrientation(step.restore.headers, state.headers),
        position: step.restore.position,
        documentId: step.restore.documentId,
        ownResultLine: step.restore.ownResultLine,
        // The summary belongs to the tree it describes; the run flags belong to the live run.
        report: { ...state.report, summary: step.restore.reportSummary },
        // Live scores are no edit and stay, except over a step that dropped them: a report, or one
        // that installed another document (a new start position, the game edited as PGN text).
        ...(edit === "applyReport" || step.restore.documentId !== state.documentId
            ? { engineScores: step.restore.engineScores }
            : {}),
        dirty: true,
        history: step.history,
    });
}

/**
 * `moveSoundEnabled` silences the store's move sounds while it returns false, for a board that does not
 * show the tree's moves (the ChessRiddle training with Show moves off).
 */
export const createTreeStore = (
    id?: string,
    initTree?: CompleteTreeState,
    treeKey = id,
    moveSoundEnabled: MoveSoundEnabled = MOVE_SOUND_ALWAYS_ENABLED,
) => {
    if (id) {
        const existing = treeStores.get(id);
        if (existing) return existing;
    }
    const initialTree = initTree ?? defaultTree();
    let install!: StoreApi<TreeStoreState>["setState"];
    let isCurrent = () => true;
    let persistenceKey = () => treeKey;
    /**
     * A change to one of the tab's sessions: built from the latest live frame, written durably,
     * and installed only after that write was admitted.
     */
    const admitSessionTransition = (
        get: () => TreeStoreState,
        update: (draft: Draft<TreeState>) => void,
    ): SessionTransitionResult => {
        let candidate: TreeStoreState;
        try {
            if (!isCurrent()) throw new Error("The tab's tree owner has retired.");
            candidate = produce(get(), update);
            candidate = freeze({ ...candidate, ...prepareTreeForStorage(candidate) }, true);
            if (id) tabStorage.seed(persistenceKey()!, candidate);
        } catch (cause) {
            const error = persistStorageWriteError(cause);
            reportPersistError(error);
            return { success: false, error };
        }
        // Subscriber failures occur after installation. They must not be reported as a
        // refused save or invite a retry of a transition that is already durable.
        install(candidate);
        return { success: true, persistence: id ? "saved" : "memory" };
    };
    const treeStoreState = (
        set: TreeSet,
        get: TreeGet,
        jumps: TranspositionJump[],
    ): TreeStoreState => ({
        ...initialTree,
        documentId: newDocumentId(),
        ownResultLine: null,
        history: EMPTY_TREE_HISTORY,
        undo: () => set((state) => applyHistoryStep(state, "undo")),
        redo: () => set((state) => applyHistoryStep(state, "redo")),

        editMode: null,
        setEditMode: (mode) => {
            const state = get();
            if (state.editMode === mode) return true;
            if (state.readCommandSave !== null) return false;
            // Trial moves are not carried into Edit, which would add them unasked: the cursor
            // stays on their anchor, the last position of the repertoire.
            set({ editMode: mode, readLine: null, readReturn: null });
            return true;
        },
        readLine: null,
        readReturn: null,
        hideReadLineNotice: () =>
            set((state) =>
                state.readLine ? { readLine: { ...state.readLine, noticeHidden: true } } : {},
            ),
        clearReadReturn: () => set({ readReturn: null }),
        nextMoveFigures: null,
        setNextMoveFigures: (figures) => set({ nextMoveFigures: figures }),
        readCommandSave: null,
        beginReadCommandSave: () => {
            const state = get();
            if (state.editMode !== "read" || state.readCommandSave !== null) return null;
            const token = ++readCommandSaves;
            set({ readCommandSave: token });
            return token;
        },
        endReadCommandSave: (token) => {
            if (get().readCommandSave === token) set({ readCommandSave: null });
        },
        takeBackReadCommand: (token, before) => {
            const state = get();
            if (
                state.editMode !== "read" ||
                state.readCommandSave !== token ||
                state.documentId !== before.documentId
            )
                return false;
            set({
                root: before.root,
                headers: withLiveOrientation(before.headers, state.headers),
                position: before.position,
                practicePath: before.practicePath,
                history: before.history,
                dirty: before.dirty,
                readCommandSave: null,
                // The moves the command added go back to being played beside the repertoire.
                readLine: before.readLine,
                readReturn: before.readReturn,
            });
            return true;
        },

        capturePuzzleSessionOwner: () => {
            const key = persistenceKey();
            const session = get().puzzleSession;
            return () => isCurrent() && persistenceKey() === key && get().puzzleSession === session;
        },

        transitionPuzzleSession: (update) =>
            admitSessionTransition(get, (draft) => {
                update(draft);
                if (draft.puzzleSession)
                    draft.puzzleSession = boundPuzzleSession(draft.puzzleSession);
            }),

        practicePath: null,
        setPracticePath: (path) => set({ practicePath: path }),

        setState: (state) => {
            if (id) notifyScoresheetReviewEnded(id);
            set(() => treeReplacementState(state));
        },

        installStoredGame: (stored, options) => {
            const tree = { ...stored, headers: headersAfterReload(get().headers, stored.headers) };
            // A repertoire tree tab reloading its own file stays its document while it starts
            // from the same position (f-20261212-07): an added game can extend the main line.
            const sameDocument =
                options?.sameDocument === true &&
                getBoardState(get().root.fen) === getBoardState(tree.root.fen);
            if (!sameDocument && !sameMainLine(get().root, tree.root)) {
                get().setState(tree);
                return;
            }
            set((state) => ({
                ...treeReplacementState(tree),
                root: state.scoresheetReview
                    ? withScoresheetReviewMarks(tree.root, state.root)
                    : tree.root,
                documentId: state.documentId,
                scoresheetReview: state.scoresheetReview,
                puzzleSession: state.puzzleSession,
                report: reportAfterReload(state.report),
                position: pathAcrossTrees(state.root, state.position, tree.root),
            }));
            if (id) for (const listener of storedGameReloadListeners) listener(id);
        },

        reset: () => {
            if (id) notifyScoresheetReviewEnded(id);
            set(() => treeReplacementState(defaultTree()));
        },

        save: (stamp, revision) => {
            set((state) => ({
                ...state,
                dirty: false,
                sourceStamp: stamp ?? state.sourceStamp,
                linkedSource:
                    state.linkedSource && stamp && revision
                        ? { ...state.linkedSource, stamp, generation: revision }
                        : state.linkedSource,
                appendAttempted: false,
            }));
        },

        setAppendAttempted: (value) => set({ appendAttempted: value }),
        setStoreAttempts: (destinations) => set({ storeAttempts: destinations }),
        setSourceStamp: (stamp, revision) =>
            set((state) => ({
                sourceStamp: stamp,
                linkedSource:
                    state.linkedSource && stamp && revision
                        ? { ...state.linkedSource, stamp, generation: revision }
                        : state.linkedSource,
            })),
        setLinkedSource: (linkedSource) => set({ linkedSource }),

        ...treeNavigationActions(set, get, moveSoundEnabled, jumps),
        ...recordingEditActions(set, get, moveSoundEnabled, jumps, id),
    });
    const stateCreator: StateCreator<TreeStoreState> = (set, get, api) => {
        // Transposition jumps of this store; its subscription is the only place they are dropped.
        const jumps: TranspositionJump[] = [];
        api.subscribe((state) => dropStaleJumps(jumps, state));
        // Trial moves and the transposition offer belong to the document as it was when they were
        // played: another document, a recorded edit (a command, undo, redo), a mode change or a
        // drill ends them, unless that same change set them (a take-back restores them). The offer
        // also ends when the cursor leaves the position it reached and the moves below it.
        api.subscribe((state, previous) => {
            // Hydration installs the first state with no previous one, and with neither record.
            if ((state.readLine === null && state.readReturn === null) || !previous) return;
            const ended =
                state.documentId !== previous.documentId ||
                state.history !== previous.history ||
                state.editMode !== previous.editMode ||
                (state.practicePath !== null && previous.practicePath === null);
            const endLine =
                state.readLine !== null && state.readLine === previous.readLine && ended;
            const endOffer =
                state.readReturn !== null &&
                state.readReturn === previous.readReturn &&
                (ended || !isPrefix(state.readReturn.arrival, state.position));
            if (endLine || endOffer)
                set({
                    ...(endLine ? { readLine: null } : {}),
                    ...(endOffer ? { readReturn: null } : {}),
                });
        });
        return treeStoreState(set, get, jumps);
    };

    if (id) {
        const persistedCreator = persist(stateCreator, {
            name: treeKey!,
            version: TREE_STORAGE_VERSION,
            storage: tabStorage.storageFor<PersistedTreeStoreState>(treeKey !== id),
            partialize: ({
                documentId: _documentId,
                ownResultLine: _ownResultLine,
                history: _history,
                editMode: _editMode,
                readLine: _readLine,
                readReturn: _readReturn,
                nextMoveFigures: _nextMoveFigures,
                readCommandSave: _readCommandSave,
                ...state
            }) =>
                state.scoresheetReview
                    ? state
                    : { ...state, root: stripScoresheetReviewMarks(state.root) },
            // A rehydrated tree replaces the shown one, so its Read or Edit mode is decided again
            // from the stored tree: kept, the change would count as a Read command and be saved.
            merge: (persisted, current) => ({
                ...current,
                ...(persisted as Partial<PersistedTreeStoreState>),
                ownResultLine: null,
                editMode: null,
                readLine: null,
                readReturn: null,
            }),
            onRehydrateStorage: () => (state, error) => {
                if (!error && state) {
                    // A renderer reload cannot resume the JavaScript completion owner that
                    // registered this operation. Treat persisted report identity as stale;
                    // ordinary provider remounts reuse the live store and never rehydrate.
                    state.report.inProgress = false;
                    state.report.operationId = null;
                    // The rehydrated tree replaces the one any recorded step belongs to.
                    state.history = EMPTY_TREE_HISTORY;
                    normalizeTreeHalfMoves(state.root);
                    // A tab persisted before roots were normalized keeps its rejected en-passant
                    // square otherwise, and the engine, report and database refuse it.
                    const fen = normalizeFen(state.root.fen);
                    if (fen !== state.root.fen) {
                        if (state.headers.fen === state.root.fen) state.headers.fen = fen;
                        state.root.fen = fen;
                    }
                }
            },
        });
        const capturedCreator: typeof persistedCreator = (set, get, api) => {
            // Capture the original setter outside persist so installing an already durably
            // seeded tree does not queue another persistence write.
            install = set;
            return persistedCreator(set, get, api);
        };
        const store = createStore<TreeStoreState>()(capturedCreator);
        const ownedStore = Object.assign(store, {
            [installAdmittedTree]: install,
        });
        treeStores.set(id, ownedStore);
        for (const listener of treeStoreCreatedListeners) listener(id, ownedStore);
        isCurrent = () => treeStores.get(id) === ownedStore;
        persistenceKey = () => ownedStore.persist.getOptions().name;
        return ownedStore;
    }

    const store = createStore<TreeStoreState>()(stateCreator);
    install = store.setState;
    return store;
};

export const getOrCreateTreeStore = (
    id: string,
    initTree?: CompleteTreeState,
    treeKey = id,
): TreeStore => createTreeStore(id, initTree, treeKey);

export function makeMove({
    state,
    move,
    last,
    changePosition = true,
    changeHeaders = true,
    mainline = false,
    clock,
    sound = true,
}: {
    state: TreeState & { practicePath?: number[] | null; ownResultLine?: string[] | null };
    move: Move;
    last: boolean;
    changePosition?: boolean;
    changeHeaders?: boolean;
    mainline?: boolean;
    clock?: number;
    sound?: boolean;
}) {
    const mainLine = Array.from(treeIteratorMainLine(state.root));
    const position = last ? mainLine[mainLine.length - 1].position : state.position;
    const moveNode = getNodeAtPath(state.root, position);
    if (!moveNode) return;
    const [pos] = positionFromFen(moveNode.fen);
    if (!pos) return;
    if (!pos.isLegal(move)) return;
    const san = makeSan(pos, move);
    pos.play(move);
    if (sound) {
        playMoveSound(san);
    }
    const existingIndex = moveNode.children.findIndex((n) => n.san === san);
    const targetIndex =
        existingIndex !== -1 ? existingIndex : mainline ? 0 : moveNode.children.length;
    const endsMainLine =
        position.every((index) => index === 0) &&
        targetIndex === 0 &&
        (existingIndex === -1 || moveNode.children[existingIndex].children.length === 0);
    // Adjudication only applies when the move ends the main line, so a variation never rewrites the game's Result.
    const end = getEffectiveGameEnd(state.root);
    const endOnResultingPath =
        end &&
        targetIndex === 0 &&
        position.every((index) => index === 0) &&
        (end.position.length <= position.length ||
            (existingIndex === 0 && end.position.length === position.length + 1));
    const adjudicate = changeHeaders && endsMainLine && !endOnResultingPath;
    const newFen = makeFen(pos.toSetup());
    // The rules end a game by mate, stalemate or missing material. A draw by repetition or 50 moves
    // needs a claim, so it never replaces a result the player or the file gave.
    let finalResult: Outcome | null = null;
    if (adjudicate) {
        if (pos.isCheckmate()) finalResult = pos.turn === "white" ? "0-1" : "1-0";
        else if (pos.isStalemate() || pos.isInsufficientMaterial()) finalResult = "1/2-1/2";
        else if (
            (state.headers.result === "*" || state.ownResultLine) &&
            (isThreeFoldRepetition(state, newFen, position) || is50MoveRule(newFen))
        )
            finalResult = "1/2-1/2";
    }
    const writesResult = finalResult !== null && finalResult !== state.headers.result;
    if (finalResult !== null && writesResult) {
        state.headers.result = finalResult;
        state.dirty = true;
    }

    const i = existingIndex;
    if (i !== -1) {
        if (changePosition) {
            if (state.position === position) {
                state.position.push(i);
            } else {
                state.position = [...position, i];
            }
        }
    } else {
        state.dirty = true;
        const newMoveNode = createNode({
            fen: newFen,
            move,
            san,
            halfMoves: moveNode.halfMoves + 1,
            clock,
        });
        if (mainline) {
            moveNode.children.unshift(newMoveNode);
            rebaseTrackedPaths(state, (target) => rebasePathAfterPrepend(target, position), {
                position: state.position,
                start: state.headers.start,
                practicePath: state.practicePath,
            });
        } else {
            moveNode.children.push(newMoveNode);
        }
        if (changePosition) {
            if (state.position === position) {
                if (mainline) {
                    state.position.push(0);
                } else {
                    state.position.push(moveNode.children.length - 1);
                }
            } else {
                state.position = [...position, moveNode.children.length - 1];
            }
        }
    }

    // Studio's own result belongs to the first final position on the main line that gave it.
    if (
        finalResult !== null &&
        (writesResult ||
            (state.ownResultLine && !reachesOwnResult(state.root, state.ownResultLine)))
    )
        state.ownResultLine = getMainLine(state.root);
}

function isThreeFoldRepetition(state: TreeState, fen: string, position: number[]): boolean {
    const targetState = getBoardState(fen);
    let matchCount = 0;

    if (getBoardState(state.root.fen) === targetState) {
        matchCount++;
    }

    let node = state.root;
    for (const i of position) {
        node = node.children[i];
        if (getBoardState(node.fen) === targetState) {
            matchCount++;
        }
    }

    // `fen` is the candidate about to be appended, so it is the final occurrence.
    return matchCount + 1 >= 3;
}

function is50MoveRule(fen: string) {
    const halfmoveClock = Number.parseInt(fen.trim().split(/\s+/)[4], 10);
    return halfmoveClock >= 100;
}

function rebasePathAfterDelete(target: number[], deleted: number[]): number[] | undefined {
    if (isPrefix(deleted, target)) return undefined;
    const parentDepth = deleted.length - 1;
    if (
        target.length > parentDepth &&
        isPrefix(deleted.slice(0, -1), target) &&
        target[parentDepth] > deleted[parentDepth]
    ) {
        const rebased = [...target];
        rebased[parentDepth] -= 1;
        return rebased;
    }
    return target;
}

function rebasePathAfterPromotion(target: number[], parent: number[], promotedIndex: number) {
    if (target.length <= parent.length || !isPrefix(parent, target)) return target;
    const rebased = [...target];
    const siblingIndex = rebased[parent.length];
    if (siblingIndex === promotedIndex) rebased[parent.length] = 0;
    else if (siblingIndex < promotedIndex) rebased[parent.length] += 1;
    return rebased;
}

function rebasePathAfterPrepend(target: number[], parent: number[]): number[] {
    if (target.length <= parent.length || !isPrefix(parent, target)) return target;
    const rebased = [...target];
    rebased[parent.length] += 1;
    return rebased;
}

function rebaseTrackedPaths(
    state: TreeState & { practicePath?: number[] | null },
    rebase: (target: number[]) => number[] | undefined,
    fallback: {
        position: number[];
        start: number[] | undefined;
        practicePath: number[] | null | undefined;
    },
) {
    state.position = rebase(state.position) ?? fallback.position;
    if (state.headers.start) state.headers.start = rebase(state.headers.start) ?? fallback.start;
    if (state.practicePath != null)
        state.practicePath = rebase(state.practicePath) ?? fallback.practicePath;
}

/**
 * The paths of `paths` that `deleteMoves` removes, in an order where no removal shifts a later
 * one: complete, non-root paths of `root`, each once, none below another, deepest-last sibling
 * first (numeric, element by element, descending).
 */
function deletionTargets(root: TreeNode, paths: readonly (readonly number[])[]): number[][] {
    const resolved = paths.filter(
        (path) => path.length > 0 && getResolvedPathLength(root, [...path]) === path.length,
    );
    const unique = [...new Map(resolved.map((path) => [path.join("."), [...path]])).values()];
    const outermost = unique.filter(
        (path) => !unique.some((other) => other !== path && isPrefix(other, path)),
    );
    return outermost.sort(comparePathsDescending);
}

function comparePathsDescending(a: readonly number[], b: readonly number[]): number {
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
        if (a[index] !== b[index]) return b[index] - a[index];
    }
    return b.length - a.length;
}

/** Nodes at and below `node`, counted without recursion. */
function countNodes(node: TreeNode): number {
    let count = 0;
    const stack = [node];
    while (stack.length > 0) {
        const next = stack.pop()!;
        count += 1;
        stack.push(...next.children);
    }
    return count;
}

function deleteMove(state: TreeStoreState, path: number[]) {
    if (path.length === 0) return;
    const node = getNodeAtPath(state.root, path);
    if (!node) return;
    const parent = getNodeAtPath(state.root, path.slice(0, -1));
    if (!parent) return;
    const index = parent.children.findIndex((n) => n === node);
    if (index < 0) return;
    parent.children.splice(index, 1);
    // A Coach line mark belongs to a variation's first move; the new main move is none.
    const deletedParentPath = path.slice(0, -1);
    rebaseTrackedPaths(state, (target) => rebasePathAfterDelete(target, path), {
        position: deletedParentPath,
        start: undefined,
        practicePath: deletedParentPath,
    });
    // A better line that is only shown goes with the move it corrects: it never continues the game.
    if (index === 0) removeMarkedLines(state, parent, deletedParentPath, "shownLine", 0);
    if (index === 0 && parent.children[0]) delete parent.children[0].coachLine;
}

/**
 * Removes `parent`'s children from index `from` on that carry `marker`, rebasing the tracked paths
 * like `deleteMove`.
 */
function removeMarkedLines(
    state: TreeStoreState,
    parent: TreeNode,
    parentPath: number[],
    marker: "reportLine" | "shownLine",
    from: number,
) {
    for (let index = parent.children.length - 1; index >= from; index--) {
        if (parent.children[index][marker] !== true) continue;
        parent.children.splice(index, 1);
        const deleted = [...parentPath, index];
        rebaseTrackedPaths(state, (target) => rebasePathAfterDelete(target, deleted), {
            position: parentPath,
            start: undefined,
            practicePath: parentPath,
        });
    }
}

/** Makes every report line `path` runs through the player's own variation. */
function ownReportLinesOnPath(state: TreeStoreState, path: readonly number[]) {
    let node = state.root;
    for (const index of path) {
        node = node.children[index];
        if (index === 0 || node.reportLine !== true) continue;
        if (node.shownLine) state.dirty = true;
        delete node.reportLine;
        delete node.shownLine;
    }
}

/**
 * `after` with every report line an edit touched turned into the player's own variation, so it is
 * saved and no later report removes it. Immer shares untouched subtrees, so a line that is not the
 * identical node of `before` was edited. A shown line promoted to a main continuation belongs to
 * the game too.
 */
function ownEditedReportLines(before: TreeNode, after: TreeNode): TreeNode {
    if (before === after) return after;
    const untouched = new Set<TreeNode>();
    for (const { node } of treeIterator(before)) if (node.reportLine) untouched.add(node);
    if (untouched.size === 0) return after;
    const own: number[][] = [];
    for (const { node, position } of treeIterator(after)) {
        const promoted = position.at(-1) === 0 && node.shownLine === true;
        const edited = position.at(-1) !== 0 && node.reportLine === true && !untouched.has(node);
        if (promoted || edited) own.push(position);
    }
    if (own.length === 0) return after;
    return produce(after, (draft) => {
        for (const path of own) {
            const node = getNodeAtPath(draft, path);
            delete node.shownLine;
            if (path.at(-1) !== 0) delete node.reportLine;
        }
    });
}

/**
 * The path of the first move of the side line `path` lies in, or `null` when `path` is on the
 * main line. The side line starts at the last index that is not the first child.
 */
export function variationStartPath(path: number[]): number[] | null {
    const i = path.findLastIndex((v) => v !== 0);
    return i === -1 ? null : path.slice(0, i + 1);
}

function promoteVariation(state: TreeStoreState, path: number[]): number[] {
    const start = variationStartPath(path);
    if (!start) return path;

    const v = start[start.length - 1];
    const promotablePath = start.slice(0, -1);
    const node = getNodeAtPath(state.root, promotablePath);
    if (!node) return path;
    node.children.unshift(node.children.splice(v, 1)[0]);
    // The promoted move no longer opens a variation, so it no longer carries a Coach line mark.
    delete node.children[0].coachLine;
    rebaseTrackedPaths(state, (target) => rebasePathAfterPromotion(target, promotablePath, v), {
        position: state.position,
        start: state.headers.start,
        practicePath: state.practicePath,
    });
    return rebasePathAfterPromotion(path, promotablePath, v);
}

function setShapes(state: TreeState, shapes: DrawShape[]) {
    const node = getNodeAtPath(state.root, state.position);
    if (!node) return state;

    // Chessground reports the complete user drawing state, not a delta. Keeping it as
    // such preserves multiple arrows and square markers through any rerender/save cycle.
    if (equal(node.shapes, shapes)) return state;
    node.shapes = shapes.map((shape) =>
        shape.modifiers ? { ...shape, modifiers: { ...shape.modifiers } } : { ...shape },
    );

    return state;
}

function replaceInGroup(nags: readonly number[], annotation: Annotation): number[] {
    const next = nags.filter((code) => {
        const glyph = nagGlyph(code);
        return (
            !glyph ||
            !ANNOTATION_INFO[glyph].group ||
            ANNOTATION_INFO[glyph].group !== ANNOTATION_INFO[annotation].group
        );
    });
    next.push(ANNOTATION_INFO[annotation].nag);
    return next;
}

/** What a report run asked for, and which operation and game it belongs to. */
export type ReportRequest = {
    operationId: string;
    /** `reportFingerprint` of the game the run was started on. */
    fingerprint: string;
    engine: string;
    goMode: BoundedGoMode;
    /** Which main-line moves get the report's move-quality marks (P1). */
    marks: ReportMarksMode;
    /** Add the engine's better line after a mistake. */
    lines: boolean;
    createdAt: number;
};

/**
 * Removes every report line hanging off a mainline node (with `shownLine`, only those a stored
 * review shows): a marked child that is not its parent's mainline continuation.
 */
function removeReportLines(
    state: TreeStoreState,
    mainline: ListNode[],
    marker: "reportLine" | "shownLine",
) {
    for (const { node, position } of mainline) removeMarkedLines(state, node, position, marker, 1);
}

/** A review's better line from `parent`, as tree nodes, up to the first move that is not legal. */
function reportLineNodes(
    parent: TreeNode,
    line: readonly string[],
    evaluation: DerivedReport["evaluations"][number],
): TreeNode | null {
    const [position] = positionFromFen(parent.fen);
    if (!position) return null;
    let first: TreeNode | null = null;
    let last: TreeNode | null = null;
    let halfMoves = parent.halfMoves;
    for (const text of line) {
        const move = parseSan(position, text);
        if (!move) break;
        const san = makeSan(position, move);
        position.play(move);
        halfMoves += 1;
        const node = createNode({ fen: makeFen(position.toSetup()), move, san, halfMoves });
        if (last) last.children.push(node);
        else first = node;
        last = node;
    }
    if (!first) return null;
    first.score = evaluation.score;
    first.depth = evaluation.depth;
    first.reportLine = true;
    return first;
}

/**
 * The report state a tab keeps when its stored game is read again. A review that was only shown is
 * not in the stored game: without its summary the board shows it again.
 */
export function reportAfterReload(report: ReportState): ReportState {
    return report.summary?.shownOnly ? { ...report, summary: null } : report;
}

/**
 * The headers a tab shows when its stored game is read again. The side the board shows is often only
 * the tab's: it was inferred when the game was opened, and the stored game names none. A stored side
 * wins; another game (other players) keeps nothing of the one before it.
 */
export function headersAfterReload(shown: GameHeaders, stored: GameHeaders): GameHeaders {
    if (
        stored.orientation ||
        !shown.orientation ||
        stored.white !== shown.white ||
        stored.black !== shown.black
    ) {
        return stored;
    }
    return { ...stored, orientation: shown.orientation };
}

export type StoredReviewRequest = {
    fingerprint: string;
    engine: string;
    goMode: BoundedGoMode;
    /** Which main-line moves get the review's move-quality marks: the user's stored choice. */
    marks: ReportMarksMode;
    /** Show the review's better lines too: the user's stored choice. */
    lines: boolean;
    createdAt: number;
};

export type ApplyDerivedReportRequest = {
    fingerprint: string;
    engine: string;
    goMode: BoundedGoMode;
    marks: ReportMarksMode;
    lines: boolean;
    createdAt: number;
    novelty?: GameAnalysis["novelty"];
    /** Show the report on the game without making it part of it (`TreeNode.shownReview`). */
    shownOnly?: boolean;
};

/**
 * Writes a report's move-quality marks on the main line, never on the root (index 0), following
 * `getReportMarkState`:
 *
 * - `"report"` (an earlier report's mark still stands): every mode replaces it, or removes it when
 *   this report has no mark for the move or writes none at all.
 * - `"changed"` / `"removed"` (the player changed or removed an earlier report's mark): `all`
 *   writes this report's mark and ends the override; `unmarked` and `none` leave the move as the
 *   player left it and keep the override.
 * - `null` with a move-quality mark (the player's own): `all` replaces it, `unmarked` and `none`
 *   leave the move's marks exactly as they are.
 *
 * With `shownOnly` a mark an earlier report wrote into the game stays, because it is saved with it.
 */
function writeReportMarks(
    mainline: readonly ListNode[],
    marks: DerivedReport["marks"],
    mode: Exclude<ReportMarksMode, "unannotated">,
    shownOnly: boolean,
) {
    mainline.forEach(({ node }, index) => {
        if (index === 0) return;
        if (shownOnly && !node.shownReview?.mark && getReportMarkState(node) === "report") return;
        const present = moveQualityNagCodes(node.nags);
        const markState = getReportMarkState(node);
        if (mode !== "all" && markState !== "report") {
            if (markState === "changed" || markState === "removed") return;
            if (present.length > 0) {
                // The user's mark stays. A marker left behind by an edit outside `setAnnotation` goes.
                delete node.reportMark;
                return;
            }
        }
        const mark = mode === "none" ? null : marks[index];
        const code = mark ? ANNOTATION_INFO[mark].nag : undefined;
        if (present.length > 0 || code !== undefined) {
            const kept = node.nags.filter((nag) => !present.includes(nag));
            node.nags = code === undefined ? kept : [...kept, code];
        }
        recordReportMarkWrite(node, code);
        if (shownOnly && node.shownReview) {
            if (code === undefined) delete node.shownReview.mark;
            else node.shownReview.mark = true;
        }
    });
}

/**
 * Shared mutation core for applying a derived report to the tree store (O5).
 * Validates fingerprint and the number of played moves, removes earlier report lines, writes scores, depths,
 * the move marks `request.marks` asks for, optional novelty and engine lines, and records the
 * report summary.
 */
export function applyDerivedReport(
    state: TreeStoreState,
    derived: DerivedReport,
    request: ApplyDerivedReportRequest,
): boolean {
    if (reportFingerprint(state.root) !== request.fingerprint) return false;
    const mainline = Array.from(treeIteratorPlayedLine(state.root));
    if (
        derived.evaluations.length !== mainline.length ||
        derived.marks.length !== mainline.length
    ) {
        return false;
    }

    // Resolve `unannotated` once before removing report lines or writing any mark.
    const effectiveMarksMode: Exclude<ReportMarksMode, "unannotated"> =
        request.marks === "unannotated"
            ? isGameAnnotatedByPlayer(state.root)
                ? "none"
                : "unmarked"
            : request.marks;

    const shownOnly = request.shownOnly === true;
    // Index 0 is never removed, so the main line and its paths stay valid.
    // A line an earlier report hung after a game end marked since then goes too.
    const wholeMainline = Array.from(treeIteratorMainLine(state.root));
    removeReportLines(state, wholeMainline, shownOnly ? "shownLine" : "reportLine");

    const evaluated = new Set<string>();
    mainline.forEach(({ node, position }, index) => {
        const evaluation = derived.evaluations[index];
        if (shownOnly) node.shownReview ??= { score: node.score, depth: node.depth };
        node.score = evaluation.score;
        node.depth = evaluation.depth;
        if (evaluation.score !== null) evaluated.add(engineScoreKeyAt(state.root, position));
    });
    state.engineScores = withoutEngineScores(state.engineScores, evaluated);

    // Moves behind the end are not this report's: a stored review an earlier end showed there goes.
    for (const { node } of wholeMainline.slice(mainline.length)) {
        if (!node.shownReview) continue;
        const { mark } = node.shownReview;
        Object.assign(node, savedAnalysis(node));
        if (mark) delete node.reportMark;
        delete node.shownReview;
    }

    writeReportMarks(mainline, derived.marks, effectiveMarksMode, shownOnly);
    if (!shownOnly) for (const { node } of mainline) delete node.shownReview;

    const novelty = request.novelty ?? { kind: "notRequested" as const };
    if (novelty.kind === "found" || novelty.kind === "notFound") {
        const noveltyCode = ANNOTATION_INFO.N.nag;
        for (const { node } of mainline) {
            if (node.nags.includes(noveltyCode))
                node.nags = node.nags.filter((code) => code !== noveltyCode);
        }
        // The root is the start position, not a move: it never carries N.
        if (novelty.kind === "found" && novelty.position > 0) {
            const node = mainline[novelty.position]?.node;
            if (node) node.nags = [...node.nags, noveltyCode];
        }
    }

    if (request.lines) {
        for (const { mainlineIndex, betterLine } of derived.facts) {
            const parent = mainline[mainlineIndex - 1]?.node;
            if (!parent) continue;
            const evaluation = derived.evaluations[mainlineIndex - 1];
            const first = reportLineNodes(parent, betterLine, evaluation);
            const [position] = positionFromFen(parent.fen);
            if (!first?.move || !position) continue;
            const engineMove = first.move;
            const exists = parent.children.some(
                (child) => child.move && isSameMove(position, child.move, engineMove),
            );
            if (exists) continue;
            if (shownOnly) first.shownLine = true;
            parent.children.push(first);
        }
    }

    const judgement: ReviewJudgementEntry[] = [];
    for (let index = 1; index < derived.marks.length; index++) {
        const mark = derived.marks[index];
        if (mark !== null) {
            judgement.push({ mainlineIndex: index, mark });
        }
    }

    state.report.summary = {
        engine: request.engine,
        goMode: request.goMode,
        createdAt: request.createdAt,
        missingEvaluations: derived.missingEvaluations,
        novelty: novelty.kind,
        fingerprint: request.fingerprint,
        judgement,
        ...(derived.facts.length > 0 ? { facts: derived.facts } : {}),
        ...(shownOnly ? { shownOnly, lines: request.lines } : {}),
    };
    return true;
}

function applyReport(state: TreeStoreState, result: GameAnalysis, request: ReportRequest): boolean {
    if (state.report.operationId !== request.operationId) return false;
    if (reportFingerprint(state.root) !== request.fingerprint) return false;
    const mainline = Array.from(treeIteratorPlayedLine(state.root));
    if (result.positions.length !== mainline.length) return false;
    const derived = deriveReport(
        result.positions,
        mainline.map(({ node }) => node),
    );
    return applyDerivedReport(state, derived, {
        ...request,
        novelty: result.novelty,
    });
}
