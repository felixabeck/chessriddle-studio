import equal from "fast-deep-equal";
import type { EngineScores } from "@/utils/engineScores";
import type { GameHeaders, ReportState, ReportSummary, TreeNode } from "@/utils/treeReducer";

/** The editable document at one point in time. Immer shares unchanged subtrees between snapshots. */
export type TreeSnapshot = {
    root: TreeNode;
    headers: GameHeaders;
    position: number[];
    documentId: number;
    /** `TreeStoreState.ownResultLine`: whether `headers.result` is Studio's own. */
    ownResultLine: string[] | null;
    /** The report summary that describes `root`; the run flags are never part of a snapshot. */
    reportSummary: ReportSummary | null;
    /** The live engine's scores then: a step over a report or to another document restores them. */
    engineScores?: EngineScores;
    /**
     * The action whose edit leads from this snapshot to the next state of the document: what an
     * undo to it takes back, or a redo from it applies again. A Read tab steps only over commands.
     */
    edit?: string;
};

/** The store state a snapshot is taken from. */
type SnapshotSource = Omit<TreeSnapshot, "reportSummary"> & { report: ReportState };

/**
 * Undo/redo for one tab's game. Session-only: never persisted, and replaced with an empty history
 * whenever another document is installed in the store.
 */
export type TreeHistory = {
    past: readonly TreeSnapshot[];
    future: readonly TreeSnapshot[];
    /** Consecutive edits recorded with the same key merge into one step (typing in one comment). */
    mergeKey: string | null;
};

/** Steps kept per tab. The oldest step is dropped beyond it. */
export const TREE_HISTORY_LIMIT = 100;

export const EMPTY_TREE_HISTORY: TreeHistory = { past: [], future: [], mergeKey: null };

function treeSnapshot(state: SnapshotSource): TreeSnapshot {
    return {
        root: state.root,
        headers: state.headers,
        position: state.position,
        documentId: state.documentId,
        ownResultLine: state.ownResultLine,
        reportSummary: state.report.summary ?? null,
        engineScores: state.engineScores,
    };
}

/**
 * The header fields whose values differ, sorted. Board orientation is a view choice stored in the
 * headers, so flipping the board is never an undoable edit and is left out.
 */
export function editedHeaderFields(a: GameHeaders, b: GameHeaders): string[] {
    if (a === b) return [];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])]
        .filter(
            (key) =>
                key !== "orientation" &&
                !equal(a[key as keyof GameHeaders], b[key as keyof GameHeaders]),
        )
        .sort();
}

/**
 * Whether an action edited the document: a new tree (Immer copies it on any node change), a new
 * report summary, or an edited header field. Cursor position, document identity and board
 * orientation do not count.
 */
export function documentChanged(before: SnapshotSource, after: SnapshotSource): boolean {
    return (
        before.root !== after.root ||
        (before.report.summary ?? null) !== (after.report.summary ?? null) ||
        editedHeaderFields(before.headers, after.headers).length > 0
    );
}

/** The history after an edit that turned `before` into the current document. */
export function recordEdit(
    history: TreeHistory,
    before: SnapshotSource,
    mergeKey: string | null,
    edit?: string,
): TreeHistory {
    if (mergeKey !== null && mergeKey === history.mergeKey && history.future.length === 0) {
        return history;
    }
    const past = [...history.past, { ...treeSnapshot(before), edit }];
    return {
        past: past.length > TREE_HISTORY_LIMIT ? past.slice(-TREE_HISTORY_LIMIT) : past,
        future: [],
        mergeKey,
    };
}

/** The action recorded for the step an undo (`past`) or a redo (`future`) would take, if any. */
export function nextHistoryEdit(
    history: TreeHistory,
    direction: "undo" | "redo",
): string | undefined {
    return (direction === "undo" ? history.past : history.future).at(-1)?.edit;
}

/**
 * Takes the newest step of `past` (undo) or `future` (redo) and files `current` on the other
 * side. Returns the snapshot to restore and the new history, or null with nothing to step to.
 */
export function stepHistory(
    history: TreeHistory,
    current: SnapshotSource,
    direction: "undo" | "redo",
): { restore: TreeSnapshot; history: TreeHistory } | null {
    const source = direction === "undo" ? history.past : history.future;
    const restore = source.at(-1);
    if (!restore) return null;
    const remaining = source.slice(0, -1);
    const target = direction === "undo" ? history.future : history.past;
    // The step keeps the action it records on whichever side it is filed.
    const pushed = [...target, { ...treeSnapshot(current), edit: restore.edit }];
    return {
        restore,
        history:
            direction === "undo"
                ? { past: remaining, future: pushed, mergeKey: null }
                : { past: pushed, future: remaining, mergeKey: null },
    };
}
