import type { FileWorkspaceHandle, PgnBatchRefusal, WriteStamp } from "@/bindings";
import { type BlockingTab, scanBlockingTabs } from "@/state/quitGate";
import { normalizeError, type AppError } from "@/platform/errors";
import { recordFileWrite } from "@/platform/fileWrites";
import { tauri } from "@/platform/tauri";
import { MAX_PGN_SCANNER_LINE_BYTES, utf8ByteLength } from "@/utils/chess";
import { PGN_TEXT_MAX } from "@/state/store/tabStorage";
import { REPERTOIRE_BOUNDS } from "@/state/repertoireIndex";
import {
    acquireRepertoireDocument,
    prospectiveDocument,
    type DocumentBound,
    type RepertoireDocument,
} from "@/state/repertoireDocument";
import { readFileGame, setFileGameOrientation } from "@/utils/files";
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
 * Deletes `snapshots` from the file `handle` in one atomic native write pinned to the revision they
 * were read at (f-20261212-07, G1): the one delete path of the Games view and the board's game list.
 * One game goes through the single-game delete, which rewrites only its range; several go through
 * the batch.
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
                snapshots.length === 1
                    ? tauri
                          .deleteGame(handle, snapshots[0].index, snapshots[0].stamp, revision)
                          .then(() => undefined)
                    : applyFileBatch(handle, revision, {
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
        return batchWriteFailure(error);
    }
}

/**
 * What a failed batch write through `runFileStructureWrite` means, for the outcomes the batch
 * facades share: uncertain, stale (the file or a named game changed) or a game the native command
 * refused. Any other failure replaced nothing and is rethrown.
 */
function batchWriteFailure(
    error: unknown,
):
    | { status: "uncertain"; cause: unknown; written: boolean }
    | { status: "stale" }
    | { status: "refused"; refusal: PgnBatchRefusal } {
    if (error instanceof FileStructureWriteUncertain) {
        return { status: "uncertain", cause: error.cause, written: error.written };
    }
    const normalized = normalizeError(error);
    if (normalized.backendCategory === "stale-game" || normalized.pgnBatch?.reason === "stale") {
        return { status: "stale" };
    }
    if (normalized.pgnBatch) return { status: "refused", refusal: normalized.pgnBatch };
    throw error;
}

/** Why an append was refused before anything was written. */
export type AppendBound =
    /** The file is already over a document bound, so it was not read whole. */
    | "incomplete"
    /** A game would be larger than a game may be (10 MiB). */
    | "game-bytes"
    /** A game would hold a line longer than the scanner reads (1 MiB). */
    | "line-bytes"
    /** More than 2,000 games, more than 32 MB of game text, or a tree over its bounds. */
    | DocumentBound;

/** Why a game added to a repertoire is not part of its tree. */
export type OutsideTally = { color: number; start: number; unusable: number };

/**
 * What `appendFileGames` did. Only `added` and `uncertain` may have changed the file; every other
 * outcome left it as it was.
 */
export type AppendFileGamesOutcome =
    /** The file's tree tab, or a tab of its last game, holds unsaved work. */
    | { status: "blocked"; tab: BlockingTab }
    | { status: "unavailable"; error: AppError }
    | { status: "cancelled" }
    | { status: "bound"; bound: AppendBound }
    /** There was no game to add. */
    | { status: "nothing" }
    /** The file changed since it was read; nothing was written. */
    | { status: "stale" }
    /** A file open was in flight; nothing was written. */
    | { status: "busy" }
    | { status: "refused"; refusal: PgnBatchRefusal }
    /** The write may have replaced the file; the file's tabs are in conflict. Never retried. */
    | { status: "uncertain"; cause: unknown; written: boolean }
    | {
          status: "added";
          /** The number of the first added game, counted from 0. */
          first: number;
          /** The added games that are not part of the tree, by reason. */
          outside: OutsideTally;
          /** The file has no tree after the append (games from several start positions). */
          noTree: boolean;
      };

/**
 * A line break as a CRLF file holds it. The native batch writes the file's own line breaks, so a
 * text is measured as the larger of the two it may become.
 */
const CRLF_BYTES = 2;

/** The bytes a text may take once written: every line break counted as CRLF. */
function writtenBytes(text: string): number {
    return utf8ByteLength(text) + (text.match(/\n/g)?.length ?? 0) * (CRLF_BYTES - 1);
}

/** The longest line of a text once written, its CRLF line break included. */
function longestLineBytes(text: string): number {
    let longest = 0;
    for (const line of text.split("\n")) {
        longest = Math.max(longest, utf8ByteLength(line) + CRLF_BYTES);
    }
    return longest;
}

/**
 * Appends games to the repertoire file `handle` in one native batch pinned to the revision of a
 * fresh read of its document (f-20261212-07, G2). `games` gives the games to append from that
 * document (Add lines takes the repertoire's colour from it). Bounds and which added games join
 * the tree are judged on the document the append produces. Refused, writing nothing, while the
 * file's tree tab or a tab of its last game (whose separating line breaks an append may complete)
 * holds unsaved work. `signal` is honoured until the write starts. A failure other than those
 * named in `AppendFileGamesOutcome` is thrown before anything was replaced.
 */
export async function appendFileGames({
    handle,
    games,
    setTabs,
    getTabs,
    unavailableMessage,
    signal,
}: {
    handle: FileWorkspaceHandle;
    games: (document: Extract<RepertoireDocument, { status: "ready" }>) => readonly TreeState[];
    setTabs: SetTabs;
    getTabs: () => readonly Tab[];
    unavailableMessage: string;
    signal?: AbortSignal;
}): Promise<AppendFileGamesOutcome> {
    if (signal?.aborted) return { status: "cancelled" };
    const lease = acquireRepertoireDocument(handle);
    let document: RepertoireDocument;
    try {
        document = await lease.refresh();
    } finally {
        lease.release();
    }
    if (signal?.aborted) return { status: "cancelled" };
    if (document.status !== "ready") return { status: "unavailable", error: document.error };
    if (!document.complete) return { status: "bound", bound: "incomplete" };
    const trees = games(document);
    if (trees.length === 0) return { status: "nothing" };
    if (document.gameCount + trees.length > REPERTOIRE_BOUNDS.games) {
        return { status: "bound", bound: "games" };
    }
    const texts = trees.map((tree) => serializeTree(tree));
    let bytes = document.bytes;
    for (const text of texts) {
        const size = writtenBytes(text);
        if (size > PGN_TEXT_MAX) return { status: "bound", bound: "game-bytes" };
        if (longestLineBytes(text) > MAX_PGN_SCANNER_LINE_BYTES) {
            return { status: "bound", bound: "line-bytes" };
        }
        bytes += size;
    }
    if (bytes > REPERTOIRE_BOUNDS.bytes) return { status: "bound", bound: "bytes" };
    const after = prospectiveDocument(document, trees);
    if (after.noTree?.reason === "bound") return { status: "bound", bound: after.noTree.bound };

    const last = document.gameCount - 1;
    const blocking = firstBlockingTabOfFileGames(getTabs(), handle, (game) => game === last);
    if (blocking) return { status: "blocked", tab: blocking };
    if (signal?.aborted) return { status: "cancelled" };

    const revision = document.revision;
    const first = document.gameCount;
    try {
        const outcome = await runFileStructureWrite({
            handle,
            setTabs,
            getTabs,
            originalCount: first,
            numGames: first + texts.length,
            deleted: [],
            write: () =>
                applyFileBatch(handle, revision, { replace: [], delete: [], append: texts }).then(
                    () => undefined,
                ),
            unavailableMessage,
        });
        if (outcome !== "written") return { status: outcome === "busy" ? "busy" : "stale" };
    } catch (error) {
        return batchWriteFailure(error);
    }
    const outside: OutsideTally = { color: 0, start: 0, unusable: 0 };
    for (const game of after.games.slice(first)) {
        if (game.inTree) continue;
        if (game.outside === "color") outside.color += 1;
        else if (game.outside === "start") outside.start += 1;
        else outside.unusable += 1;
    }
    return { status: "added", first, outside, noTree: after.tree === null };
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
 * failure stops the run and is thrown. Open views of the file read it again once the run ended.
 */
export async function writeGamesOrientation(
    handle: FileWorkspaceHandle,
    games: Iterable<number>,
    color: "white" | "black",
): Promise<void> {
    let attempted = false;
    try {
        for (const index of games) {
            let game: Awaited<ReturnType<typeof readFileGame>>;
            try {
                game = await readFileGame(handle, index);
            } catch (cause) {
                if (normalizeError(cause).backendCategory === "resource-limit") continue;
                throw cause;
            }
            if (!game.present || game.omission) continue;
            attempted = true;
            await setFileGameOrientation(handle, index, color, game.stamp, game.revision);
        }
    } finally {
        // A failed run may have written some games already.
        if (attempted) recordFileWrite(handle);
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
