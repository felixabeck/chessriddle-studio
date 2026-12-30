import { tauri } from "@/platform/tauri";
import { chessBaseGuideAtom } from "@/components/library/chessBaseGuideState";
import { Result } from "@badrap/result";
import { recordFileWrite } from "@/platform/fileWrites";
import { platform } from "@/platform/native";
import { errorUnlessCancelled, normalizeError, runWithAppliedRecovery } from "@/platform/errors";
import { defaultGame, makePgn } from "chessops/pgn";
import { getDefaultStore } from "jotai";
import useSWR from "swr";
import type { FileMetadata, FileType } from "@/components/files/file";
import { lineTitleOf } from "./lineTitle";
import { reconcileWorkspaceListing, type WorkspaceListingCache } from "./workspaceListing";
import type {
    FileWorkspaceDescriptor,
    FileWorkspaceHandle,
    GameNamesEdit,
    GameStampRef,
    PgnBatch,
    PgnBatchResult,
    WorkspaceFileContent,
    WriteExpectation,
    WriteStamp,
} from "@/bindings";
import {
    fileWorkspaceAtom,
    fileWorkspaceDisplayNameAtom,
    trainingPauseRevisionAtom,
} from "@/state/atoms";
import { beginFileWrite } from "@/state/fileFreshness";
import { isAbsentHeader } from "@/state/gameSignature";
import { parsePGN } from "./chess";
import { fileWorkspaceKey } from "./pathCapabilities";
import { getGameName, type GameHeaders } from "./treeReducer";

const NATIVE_TRIM =
    /^[\t\n\v\f\r\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+|[\t\n\v\f\r\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$/g;

export function getFileGameName(
    headers: GameHeaders,
    file: Pick<FileMetadata, "name" | "metadata">,
): string {
    if (file.metadata.type === "repertoire") {
        return lineTitleOf(headers).name ?? file.name.replace(/\.pgn$/i, "");
    }
    const name = getGameName(headers);
    return name === "Unknown" || name === "?" ? file.name.replace(/\.pgn$/i, "") : name;
}

function sameHeaderValue(
    a: string | null | undefined,
    b: string | null | undefined,
    kind: "name" | "date" | "round",
): boolean {
    const absentA = isAbsentHeader(a, kind);
    const absentB = isAbsentHeader(b, kind);
    return absentA || absentB ? absentA === absentB : a === b;
}

export function sameGameIdentity(a: GameHeaders, b: GameHeaders): boolean {
    return (
        sameHeaderValue(a.white, b.white, "name") &&
        sameHeaderValue(a.black, b.black, "name") &&
        sameHeaderValue(a.date, b.date, "date") &&
        sameHeaderValue(a.round, b.round, "round") &&
        a.fen === b.fen
    );
}

export function usePlatform() {
    const r = useSWR("os", async () => {
        return platform();
    });
    return { os: r.data, ...r };
}

/**
 * Runs a native file pick. A ChessBase file the pick refuses opens the ChessBase guide, and a
 * cancelled pick is `null`.
 */
async function pickWithChessBaseGuide(
    pick: () => Promise<FileWorkspaceDescriptor>,
): Promise<FileWorkspaceDescriptor | null> {
    try {
        return await pick();
    } catch (error) {
        if (normalizeError(error).chessBaseDatabase) {
            getDefaultStore().set(chessBaseGuideAtom, "selected");
            return null;
        }
        if (errorUnlessCancelled(error) === null) return null;
        throw error;
    }
}

/** Picks a PGN file to open. A ChessBase file opens the guide, which says how to import it. */
export async function pickPgnWorkspace() {
    return pickWithChessBaseGuide(() => tauri.issuePgnWorkspace());
}

/**
 * Picks a PGN file, a ChessBase database or archive, or a SCID database to import into a new
 * database. Only a ChessBase format that cannot be imported (.cbone, .cbf) opens the guide.
 */
export async function pickImportWorkspace() {
    return pickWithChessBaseGuide(() => tauri.issueImportWorkspace());
}

export async function pickPgnFile(
    destination: "existing" | "export" = "existing",
): Promise<FileMetadata | null> {
    let descriptor;
    try {
        descriptor =
            destination === "export"
                ? await tauri.issuePgnExportDestination(null)
                : await pickPgnWorkspace();
    } catch (error) {
        if (errorUnlessCancelled(error) === null) return null;
        throw error;
    }
    if (!descriptor) return null;
    return pgnFileMetadata(descriptor);
}

/** The name a PGN file goes by in the app. */
export function pgnFileName(descriptor: Pick<FileWorkspaceDescriptor, "displayName">): string {
    return descriptor.displayName.replace(/\.pgn$/i, "");
}

/** A natively granted PGN file as the file a tab opens, with its games counted. */
export async function pgnFileMetadata(
    descriptor: Pick<FileWorkspaceDescriptor, "handle" | "displayName">,
): Promise<FileMetadata> {
    const count = await tauri.countPgnGames(descriptor.handle);
    return {
        type: "file",
        handle: descriptor.handle,
        name: pgnFileName(descriptor),
        numGames: count,
        metadata: { type: "game", tags: [] },
        lastModified: Date.now(),
    };
}

/** Native get-or-create of the default PGN folder, writing handle and display name together. */
export async function writeDefaultFileWorkspace(): Promise<FileWorkspaceHandle> {
    const result = await tauri.getDefaultFileWorkspace();
    const store = getDefaultStore();
    store.set(fileWorkspaceAtom, result.handle);
    store.set(fileWorkspaceDisplayNameAtom, result.displayName);
    return result.handle;
}

export async function ensureFileWorkspace(): Promise<FileWorkspaceHandle | null> {
    const existing = getDefaultStore().get(fileWorkspaceAtom);
    if (existing) return existing;
    try {
        return await writeDefaultFileWorkspace();
    } catch (error) {
        if (errorUnlessCancelled(error) === null) return null;
        throw error;
    }
}

export async function readFileGame(
    handle: FileWorkspaceHandle,
    gameNumber: number,
    signal?: AbortSignal,
) {
    return tauri.readGame(handle, gameNumber, signal ? { signal } : undefined);
}

/** Marks the file as being written by the app for the duration of `mutation`, so the freshness
 * poll never classifies the app's own atomic replacement as another program's. */
export async function withFileWrite<T>(
    handle: FileWorkspaceHandle,
    mutation: () => Promise<T>,
): Promise<T> {
    const endWrite = beginFileWrite(fileWorkspaceKey(handle));
    try {
        return await mutation();
    } finally {
        endWrite();
    }
}

export async function writeFileGame(
    handle: FileWorkspaceHandle,
    gameNumber: number,
    pgn: string,
    expectation: WriteExpectation,
): Promise<WriteStamp> {
    return withFileWrite(handle, () => tauri.writeGame(handle, gameNumber, pgn, expectation));
}

export async function applyFileBatch(
    handle: FileWorkspaceHandle,
    revision: string,
    batch: PgnBatch,
): Promise<PgnBatchResult> {
    return withFileWrite(handle, () => tauri.applyPgnBatch(handle, revision, batch));
}

export async function setFileGameSection(
    handle: FileWorkspaceHandle,
    gameNumber: number,
    section: string | null,
    stamp: string,
    revision: string,
): Promise<WriteStamp> {
    return withFileWrite(handle, () =>
        tauri.setGameSection(handle, gameNumber, section, stamp, revision),
    );
}

/**
 * Pauses or resumes the training of the named chapters, or of every chapter when `games` is
 * null, in one write of the file at `revision`. A `null` revision or stamps in the result means
 * written but not read back: the caller refreshes. Every call moves `trainingPauseRevisionAtom` and
 * has the file's open views read it again.
 */
export async function setFileTrainingPaused(
    handle: FileWorkspaceHandle,
    revision: string,
    games: GameStampRef[] | null,
    paused: boolean,
): Promise<PgnBatchResult> {
    try {
        return await withFileWrite(handle, () =>
            tauri.setTrainingPaused(handle, revision, games, paused),
        );
    } finally {
        // Preparations and the file's own views read the pause again, also after a refusal, which
        // can follow a change made elsewhere.
        getDefaultStore().set(trainingPauseRevisionAtom, (count) => count + 1);
        recordFileWrite(handle);
    }
}

/** Renames one game in place: only its White, Black and Event tags change. */
export async function setFileGameNames(
    handle: FileWorkspaceHandle,
    gameNumber: number,
    names: GameNamesEdit,
    stamp: string,
    revision: string,
): Promise<WriteStamp> {
    return withFileWrite(handle, () =>
        tauri.setGameNames(handle, gameNumber, names, stamp, revision),
    );
}

export async function setFileGameOrientation(
    handle: FileWorkspaceHandle,
    gameNumber: number,
    orientation: "white" | "black",
    stamp: string,
    revision: string,
): Promise<WriteStamp> {
    return withFileWrite(handle, () =>
        tauri.setGameOrientation(handle, gameNumber, orientation, stamp, revision),
    );
}

export async function loadFileGame(
    handle: FileWorkspaceHandle,
    gameNumber: number,
    signal?: AbortSignal,
): Promise<
    Awaited<ReturnType<typeof readFileGame>> & {
        tree: Awaited<ReturnType<typeof parsePGN>> & {
            linkedSource?: import("@/bindings").LinkedGameLocator | null;
        };
    }
> {
    const game = await readFileGame(handle, gameNumber, signal);
    const tree = await parsePGN(game.pgn, undefined, { signal });
    tree.sourceStamp = game.stamp;
    const linkedSource = game.linked ?? null;
    if (signal?.aborted) throw new DOMException("Cancellation", "AbortError");
    return { ...game, tree: linkedSource ? { ...tree, linkedSource } : tree };
}

export async function createFile({
    filename,
    filetype,
    content,
    workspace,
    parent,
    listingCache,
}: {
    filename: string;
    filetype: FileType;
    content?: WorkspaceFileContent;
    workspace: FileWorkspaceHandle;
    parent: FileWorkspaceHandle;
    listingCache: WorkspaceListingCache;
}): Promise<Result<FileMetadata>> {
    try {
        // Mirror native pgn_name (Rust's str::trim, ASCII case-insensitive .pgn check, append) and
        // listing's case-sensitive repeated .pgn strip. Never case-fold names (d-20261018-04).
        // Trim Unicode White_Space, deliberately not JS trim(), which also strips U+FEFF.
        const trimmed = filename.replace(NATIVE_TRIM, "");
        const leaf = /\.pgn$/i.test(trimmed) ? trimmed : `${trimmed}.pgn`;
        const listedName = leaf.replace(/(?:\.pgn)+$/, "");
        const entry = await runWithAppliedRecovery(
            () =>
                tauri.createWorkspaceFile(
                    workspace,
                    parent,
                    filename,
                    { type: filetype, tags: [] },
                    content ?? { kind: "text", pgn: makePgn(defaultGame()) },
                ),
            async () => {
                const listing = await tauri.listFileWorkspace(parent);
                if (
                    listing.unread.some(
                        (candidate) =>
                            candidate.parent === null &&
                            candidate.kind !== "directory" &&
                            (candidate.name === listedName || candidate.name === leaf),
                    )
                ) {
                    return undefined;
                }
                const matches = listing.entries.filter(
                    (candidate) =>
                        candidate.kind === "file" &&
                        (candidate.name === listedName || candidate.name === leaf),
                );
                return matches.length === 1 ? matches[0] : undefined;
            },
            () => reconcileWorkspaceListing(workspace, listingCache),
        );
        if (!entry.metadata || entry.gameCount === null)
            return Result.err(Error("Native workspace returned incomplete file metadata"));
        // A reader of every repertoire file does not know this one yet.
        recordFileWrite(entry.handle);
        return Result.ok({
            type: "file",
            handle: entry.handle,
            name: entry.name,
            numGames: entry.gameCount,
            metadata: { type: entry.metadata.type, tags: entry.metadata.tags },
            lastModified: Number(entry.lastModified),
        });
    } catch (error) {
        return Result.err(error instanceof Error ? error : Error(String(error)));
    }
}
