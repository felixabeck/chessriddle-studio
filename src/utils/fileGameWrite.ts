import type { FileWorkspaceHandle, WriteStamp } from "@/bindings";
import { type BlockingTab, scanBlockingTabs } from "@/state/quitGate";
import { normalizeError } from "@/platform/errors";
import { cancellationError } from "@/platform/tauri";
import { parsePGNWithLossReport } from "@/utils/chess";
import { readFileGame, setFileGameOrientation, writeFileGame } from "@/utils/files";
import {
    createRepertoireMerger,
    type RepertoireMergeRefusalReason,
} from "@/utils/repertoireImport";
import { getTabDestinationFile, isTabOfFileGame, serializeTree, type Tab } from "@/utils/tabs";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { TreeState } from "@/utils/treeReducer";

export type TagWriteIdentity = { stamp: string; revision: string };

export function fileGameHasBlockingOpenTab(
    tabs: readonly Tab[],
    handle: FileWorkspaceHandle,
    gameNumber: number,
): boolean {
    return firstBlockingTabOfFileGame(tabs, handle, gameNumber) !== null;
}

/**
 * The first open tab of game `gameNumber` of `handle` that is dirty, in conflict or cannot be
 * inspected (`scanBlockingTabs`), or `null`. A write into that game refuses on it.
 */
export function firstBlockingTabOfFileGame(
    tabs: readonly Tab[],
    handle: FileWorkspaceHandle,
    gameNumber: number,
): BlockingTab | null {
    return (
        scanBlockingTabs(tabs.filter((tab) => isTabOfFileGame(tab, handle, gameNumber)))[0] ?? null
    );
}

/**
 * The first open tab of any game of the file `handle`, or of a new game drafted for it, that is
 * dirty, in conflict or cannot be inspected (`scanBlockingTabs`), or `null`. A run that reads the
 * whole file refuses on it.
 */
export function firstBlockingTabOfFile(
    tabs: readonly Tab[],
    handle: FileWorkspaceHandle,
): BlockingTab | null {
    const key = fileWorkspaceKey(handle);
    const ofFile = tabs.filter((tab) => {
        // A new game drafted for the file counts too: its moves are not in the file yet.
        const file = getTabDestinationFile(tab);
        return file !== undefined && fileWorkspaceKey(file.handle) === key;
    });
    return scanBlockingTabs(ofFile)[0] ?? null;
}

/** The first of `games` that an open tab with unsaved work holds, or `null` when none is. */
export function firstBlockedFileGame(
    tabs: readonly Tab[],
    handle: FileWorkspaceHandle,
    games: Iterable<number>,
): number | null {
    for (const game of games) {
        if (fileGameHasBlockingOpenTab(tabs, handle, game)) return game;
    }
    return null;
}

/**
 * Writes `color` as the `Orientation` tag of each of `games` in `handle`, in order. A game that is
 * no longer present, is omitted as too large, or exceeds the read limit is skipped; any other
 * failure stops the run and is thrown.
 */
export async function writeGamesOrientation(
    handle: FileWorkspaceHandle,
    games: Iterable<number>,
    color: "white" | "black",
): Promise<void> {
    for (const index of games) {
        let game: Awaited<ReturnType<typeof readFileGame>>;
        try {
            game = await readFileGame(handle, index);
        } catch (cause) {
            if (normalizeError(cause).backendCategory === "resource-limit") continue;
            throw cause;
        }
        if (!game.present || game.omission) continue;
        await setFileGameOrientation(handle, index, color, game.stamp, game.revision);
    }
}

export function certainWriteIdentity(written: WriteStamp): TagWriteIdentity | null {
    if (!written.stamp || !written.revision) return null;
    return { stamp: written.stamp, revision: written.revision };
}

export function advanceRowsAfterTagWrite<Row extends { identity?: TagWriteIdentity }>(
    rows: Iterable<readonly [number, Row]>,
    index: number,
    written: TagWriteIdentity,
    previousRevision: string,
    updateEdited: (row: Row) => Row = (row) => row,
): Map<number, Row> {
    return new Map(
        Array.from(rows, ([rowIndex, row]) => [
            rowIndex,
            rowIndex === index
                ? { ...updateEdited(row), identity: written }
                : row.identity?.revision === previousRevision
                  ? { ...row, identity: { ...row.identity, revision: written.revision } }
                  : row,
        ]),
    );
}

/**
 * What `addLinesToFileGame` did. Only `added` and `uncertain` mean the file was written; every
 * other outcome left it as it was.
 */
export type AddLinesOutcome =
    /** An open tab of the target game is dirty, in conflict or cannot be inspected. */
    | { status: "blocked"; tab: BlockingTab }
    /** The target game is no longer in the file. */
    | { status: "missing" }
    /** The target game is omitted as too large or exceeds the read limit. */
    | { status: "too-large" }
    /** The target game holds content a rewrite would lose (the save's lossy-source check). */
    | { status: "lossy" }
    /** The merged tree would exceed a tree or file bound. */
    | { status: "refused"; reason: RepertoireMergeRefusalReason }
    /** The source's start position does not occur in the target. */
    | { status: "unplaced" }
    /** The target already holds every move and annotation of the source. */
    | { status: "nothing-new" }
    /** The target game changed between the read and the write. */
    | { status: "stale" }
    /** The write ran, but its result could not be confirmed. */
    | { status: "uncertain" }
    | { status: "added"; added: number; conflicts: number };

/**
 * Merges the tree `source` into game `gameNumber` of the repertoire file `handle` and writes it
 * there (O8 of the single-tree plan). `getTabs` is read before the read and again just before the
 * write, so a tab of the target that became dirty meanwhile still refuses. The target is read
 * once; the write carries that read's stamp and file revision, so any change in between is
 * `stale`. Cancellation through `signal` is honoured until the write starts and is thrown as the
 * platform's cancellation error. Failures outside the outcomes above (I/O, permission) are thrown.
 */
export async function addLinesToFileGame({
    getTabs,
    handle,
    gameNumber,
    source,
    signal,
}: {
    getTabs: () => readonly Tab[];
    handle: FileWorkspaceHandle;
    gameNumber: number;
    source: TreeState;
    signal?: AbortSignal;
}): Promise<AddLinesOutcome> {
    const blockingNow = (): AddLinesOutcome | null => {
        const tab = firstBlockingTabOfFileGame(getTabs(), handle, gameNumber);
        return tab ? { status: "blocked", tab } : null;
    };
    const checkCancelled = () => {
        if (signal?.aborted) throw cancellationError();
    };

    const blockedBefore = blockingNow();
    if (blockedBefore) return blockedBefore;

    let read: Awaited<ReturnType<typeof readFileGame>>;
    try {
        read = await readFileGame(handle, gameNumber, signal);
    } catch (cause) {
        const category = normalizeError(cause).backendCategory;
        if (category === "resource-limit") return { status: "too-large" };
        // The file is gone, or it lost this game and the ones after it (an index past the end).
        if (category === "missing-resource" || category === "invalid-input") {
            return { status: "missing" };
        }
        throw cause;
    }
    checkCancelled();
    if (!read.present) return { status: "missing" };
    if (read.omission) return { status: "too-large" };

    const parsed = await parsePGNWithLossReport(read.pgn, undefined, { signal });
    checkCancelled();
    if (parsed.losses.length > 0) return { status: "lossy" };

    const target = parsed.tree;
    const merger = createRepertoireMerger(target, target.headers.orientation || "white");
    const bound = merger.add(source);
    if (bound !== null) return { status: "refused", reason: bound };
    const merged = merger.finish();
    if (!merged.ok) return { status: "refused", reason: merged.reason };
    if (merged.report.unplaced > 0) return { status: "unplaced" };
    if (!merged.changed) return { status: "nothing-new" };

    checkCancelled();
    const blockedAfter = blockingNow();
    if (blockedAfter) return blockedAfter;

    let written: WriteStamp;
    try {
        written = await writeFileGame(handle, gameNumber, serializeTree(merged.tree), {
            kind: "gameAtRevision",
            stamp: read.stamp,
            revision: read.revision,
        });
    } catch (cause) {
        const category = normalizeError(cause).backendCategory;
        // A game index past the file's end means the file lost games since the read.
        if (category === "stale-game" || category === "invalid-input") return { status: "stale" };
        if (category === "durability") return { status: "uncertain" };
        if (category === "missing-resource") return { status: "missing" };
        // The written text ends in two line breaks the merge's byte check does not count.
        if (category === "resource-limit") return { status: "refused", reason: "max-bytes" };
        throw cause;
    }
    if (certainWriteIdentity(written) === null) return { status: "uncertain" };
    return { status: "added", added: merged.report.added, conflicts: merged.report.conflicts };
}
