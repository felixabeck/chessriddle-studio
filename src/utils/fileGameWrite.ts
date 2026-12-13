import type { FileWorkspaceHandle, PgnBatchRefusal, WriteStamp } from "@/bindings";
import { type BlockingTab, scanBlockingTabs } from "@/state/quitGate";
import { normalizeError } from "@/platform/errors";
import { cancellationError } from "@/platform/tauri";
import { parsePGNWithLossReport } from "@/utils/chess";
import { readFileGame, setFileGameOrientation, writeFileGame } from "@/utils/files";
import {
    createRepertoireMerger,
    type RepertoireMergeRefusalReason,
} from "@/utils/repertoireImport";
import { beginFileStructureChange, hasFileOpenInFlight } from "@/state/fileStructureChange";
import { invalidateFileStructureCaches, markFileTabsFreshness } from "@/state/fileStructureEffects";
import { setFileFreshness } from "@/state/fileFreshness";
import { applyFileBatch, withFileWrite } from "@/utils/files";
import {
    getTabDestinationFile,
    isFileBackedTab,
    isTreeTab,
    rebindFileTabsAfterStructureChange,
    serializeTree,
    type FileTabPrecondition,
    type SetTabs,
    type Tab,
} from "@/utils/tabs";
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
    /** A tab not counted: the tree tab whose own save writes the game. */
    except?: string,
): BlockingTab | null {
    return firstBlockingTabOfFileGames(tabs, handle, (game) => game === gameNumber, except);
}

/**
 * The first open tab of a game of `handle` that `writes` names, or of the file's tree tab, that
 * is dirty, in conflict or cannot be inspected (`scanBlockingTabs`), or `null`. A write into
 * those games refuses on it.
 */
export function firstBlockingTabOfFileGames(
    tabs: readonly Tab[],
    handle: FileWorkspaceHandle,
    writes: (gameNumber: number) => boolean,
    /** A tab not counted: the tree tab whose own save writes the games. */
    except?: string,
): BlockingTab | null {
    const key = fileWorkspaceKey(handle);
    const holders = tabs.filter((tab) => {
        if (except !== undefined && tab.value === except) return false;
        // The file's tree tab holds every game of the file (f-20261212-08, O7).
        if (isTreeTab(tab)) return fileWorkspaceKey(tab.gameOrigin.file.handle) === key;
        return (
            isFileBackedTab(tab) &&
            fileWorkspaceKey(tab.gameOrigin.file.handle) === key &&
            writes(tab.gameOrigin.gameNumber)
        );
    });
    return scanBlockingTabs(holders)[0] ?? null;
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

/** A structure write whose outcome is unknown: it may have replaced the file. */
export class FileStructureWriteUncertain extends Error {
    constructor(
        override readonly cause: unknown,
        /** The native write returned; only the tabs' metadata could not be stored. */
        readonly written: boolean,
    ) {
        super(normalizeError(cause).message, { cause });
        this.name = "FileStructureWriteUncertain";
    }
}

/**
 * Runs a write that changes a file's games (deletes, appends) and keeps the open tabs right
 * (f-20261212-08, C4.6): refused while a file open is in flight, held as one structure change,
 * open game tabs are moved to their new numbers (a deleted game's tab becomes unavailable), every
 * tab of the file gets the new count and is checked again, and the file's structure caches are
 * dropped once the file may have changed. When the outcome is unknown every tab of the file is
 * put into conflict and `FileStructureWriteUncertain` is thrown; any other failure is rethrown
 * before anything was replaced.
 */
export async function runFileStructureWrite({
    handle,
    setTabs,
    getTabs,
    originalCount,
    numGames,
    deleted,
    optimisticOwner,
    prepare,
    write,
    onFailure,
    unavailableMessage,
    writer,
}: {
    handle: FileWorkspaceHandle;
    setTabs: SetTabs;
    getTabs: () => readonly Tab[];
    originalCount: number;
    numGames: number;
    /** The original indices of the deleted games. */
    deleted: readonly number[];
    /** A tab whose count the caller already set to `numGames` (see `prepare`). */
    optimisticOwner?: string;
    /** Runs inside the structure change before the write; `false` abandons the write. */
    prepare?: () => boolean;
    write: () => Promise<void>;
    /**
     * Runs inside the structure change after a failure, before it is rethrown (or replaced by
     * what this throws): a caller's rollback or recount happens before waiters resume.
     */
    onFailure?: (
        error: unknown,
        outcome: { uncertain: boolean; written: boolean },
    ) => Promise<void> | void;
    unavailableMessage: string;
    /**
     * The tab whose own save this write is (a tree tab saving into its games): it records the
     * written state itself, so it is not sent back to be checked. Checking it would show the
     * waiting panel over the board between the write and the tab's own record of it.
     */
    writer?: string;
}): Promise<"written" | "busy" | "abandoned"> {
    const fileKey = fileWorkspaceKey(handle);
    if (hasFileOpenInFlight(fileKey)) return "busy";
    const captured = new Map<string, FileTabPrecondition>(
        getTabs()
            .filter(
                (tab) =>
                    isFileBackedTab(tab) &&
                    fileWorkspaceKey(tab.gameOrigin.file.handle) === fileKey,
            )
            .map((tab) => {
                const origin = tab.gameOrigin as Extract<Tab["gameOrigin"], { kind: "file" }>;
                return [
                    tab.value,
                    { numGames: origin.file.numGames, gameNumber: origin.gameNumber },
                ];
            }),
    );
    const removed = new Set(deleted);
    const endStructureChange = beginFileStructureChange(fileKey);
    try {
        if (prepare && !prepare()) return "abandoned";
        let written = false;
        let mayBeInstalled = false;
        try {
            await withFileWrite(handle, async () => {
                try {
                    await write();
                    written = true;
                    mayBeInstalled = true;
                } catch (error) {
                    mayBeInstalled = normalizeError(error).category === "applied-despite-error";
                    throw error;
                }
            });
            const ordinals = new Map<number, number>();
            for (const { gameNumber } of captured.values()) {
                if (removed.has(gameNumber)) continue;
                let shift = 0;
                for (const index of removed) if (index < gameNumber) shift += 1;
                ordinals.set(gameNumber, gameNumber - shift);
            }
            const update = rebindFileTabsAfterStructureChange({
                setTabs,
                fileKey,
                captured,
                count: { kind: "changed", originalCount, numGames, optimisticOwner },
                ordinals,
            });
            if (!update.saved && update.matched) {
                throw new Error("Committed but durability uncertain: file structure tab metadata");
            }
            markFileTabsFreshness(getTabs(), fileKey, "unverified", writer);
            // A tab that had a deleted game open keeps its number, which now names another game
            // (or none). Withhold it rather than let its reconcile adopt that game.
            for (const tab of getTabs()) {
                if (
                    !isFileBackedTab(tab) ||
                    fileWorkspaceKey(tab.gameOrigin.file.handle) !== fileKey
                )
                    continue;
                const before = captured.get(tab.value)?.gameNumber;
                if (before === undefined || !removed.has(before)) continue;
                if (tab.gameOrigin.gameNumber !== before) continue;
                setFileFreshness(tab.value, "unavailable", {
                    gameReplaced: before < numGames,
                    errorMessage: unavailableMessage,
                });
            }
            return "written";
        } catch (error) {
            if (written || mayBeInstalled) {
                mayBeInstalled = true;
                markFileTabsFreshness(getTabs(), fileKey, "conflict");
                await onFailure?.(error, { uncertain: true, written });
                throw new FileStructureWriteUncertain(error, written);
            }
            await onFailure?.(error, { uncertain: false, written });
            throw error;
        } finally {
            if (mayBeInstalled) invalidateFileStructureCaches(fileKey);
        }
    } finally {
        endStructureChange();
    }
}

/** A game of a file as a list read it: its number, its stamp and the revision it was read at. */
export type FileGameSnapshot = { index: number; stamp: string; revision: string };

/**
 * What `deleteFileGames` did. Only `deleted` and `uncertain` may have changed the file; every
 * other outcome left it as it was.
 */
export type DeleteFileGamesOutcome =
    | { status: "deleted" }
    /** A tab of a chosen game, or the file's tree tab, holds unsaved work. */
    | { status: "blocked"; tab: BlockingTab }
    /** The games were read at different revisions, or the file changed since. */
    | { status: "stale" }
    /** A file open was in flight; nothing was written. */
    | { status: "busy" }
    /** The caller's `prepare` gave the write up. */
    | { status: "abandoned" }
    /** The native command refused a game. */
    | { status: "refused"; refusal: PgnBatchRefusal }
    /** The write may have replaced the file; the file's tabs are in conflict. Never retried. */
    | { status: "uncertain"; cause: unknown; written: boolean };

/**
 * Deletes `snapshots` from the file `handle` in one native batch pinned to the revision they were
 * read at (f-20261212-07, G1): the one delete path of the Games view and the board's game list.
 * Refused, writing nothing, while a tab of a chosen game or the file's tree tab holds unsaved work.
 * `prepare`, `optimisticOwner` and `onFailure` are passed to `runFileStructureWrite`. A failure
 * other than those named in `DeleteFileGamesOutcome` is thrown before anything was replaced.
 */
export async function deleteFileGames({
    handle,
    snapshots,
    originalCount,
    setTabs,
    getTabs,
    unavailableMessage,
    optimisticOwner,
    prepare,
    onFailure,
}: {
    handle: FileWorkspaceHandle;
    snapshots: readonly FileGameSnapshot[];
    originalCount: number;
    setTabs: SetTabs;
    getTabs: () => readonly Tab[];
    unavailableMessage: string;
    optimisticOwner?: string;
    prepare?: () => boolean;
    onFailure?: Parameters<typeof runFileStructureWrite>[0]["onFailure"];
}): Promise<DeleteFileGamesOutcome> {
    const revisions = new Set(snapshots.map((snapshot) => snapshot.revision));
    const indices = new Set(snapshots.map((snapshot) => snapshot.index));
    // One batch pins one revision; rows read at two can no longer name the same file.
    if (revisions.size !== 1 || indices.size !== snapshots.length) return { status: "stale" };
    const [revision] = revisions;
    const blocking = firstBlockingTabOfFileGames(getTabs(), handle, (game) => indices.has(game));
    if (blocking) return { status: "blocked", tab: blocking };
    try {
        const outcome = await runFileStructureWrite({
            handle,
            setTabs,
            getTabs,
            originalCount,
            numGames: originalCount - snapshots.length,
            deleted: [...indices],
            optimisticOwner,
            prepare,
            write: () =>
                applyFileBatch(handle, revision, {
                    replace: [],
                    delete: snapshots.map(({ index, stamp }) => ({ n: index, stamp })),
                    append: [],
                }).then(() => undefined),
            onFailure,
            unavailableMessage,
        });
        if (outcome === "written") return { status: "deleted" };
        return { status: outcome };
    } catch (error) {
        if (error instanceof FileStructureWriteUncertain) {
            return { status: "uncertain", cause: error.cause, written: error.written };
        }
        const normalized = normalizeError(error);
        if (
            normalized.backendCategory === "stale-game" ||
            normalized.pgnBatch?.reason === "stale"
        ) {
            return { status: "stale" };
        }
        if (normalized.pgnBatch) return { status: "refused", refusal: normalized.pgnBatch };
        throw error;
    }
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
    | { status: "added"; added: number };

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
    const merger = createRepertoireMerger(target);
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
    return { status: "added", added: merged.report.added };
}
