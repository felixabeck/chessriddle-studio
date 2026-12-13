import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import type { getDefaultStore } from "jotai";
import type { FileWorkspaceHandle } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { createFileErrorMessage, type CreateFileStage } from "@/components/files/workspaceError";
import {
    errorUnlessCancelled,
    normalizeError,
    safeFailureContext,
    warnSafely,
} from "@/platform/errors";
import { REPERTOIRE_BOUNDS } from "@/state/repertoireIndex";
import { MAX_TREE_DEPTH, MAX_TREE_NODES } from "@/state/store/tabStorage";
import { getPGN, utf8ByteLength } from "@/utils/chess";
import { createFile, ensureFileWorkspace } from "@/utils/files";
import { openFile } from "@/utils/openFile";
import {
    MAX_REPERTOIRE_IMPORT_GAMES,
    readRepertoireSource,
    RepertoireImportError,
    type RepertoireImportSource,
    type RepertoireMergeRefusalReason,
    type RepertoireMergeReport,
} from "@/utils/repertoireImport";
import type { SetTabs } from "@/utils/tabs";
import type { TreeState } from "@/utils/treeReducer";
import type { WorkspaceListingCache } from "@/utils/workspaceListing";

/** Maps a PGN source or read error to a translated user-facing message. */
export function repertoireImportErrorMessage(error: unknown, t: TFunction): string {
    if (!(error instanceof RepertoireImportError)) {
        return normalizeError(error).message;
    }
    switch (error.code) {
        case "too-many-games":
            return t("Repertoire.Import.Error.TooManyGames", { max: MAX_REPERTOIRE_IMPORT_GAMES });
        case "too-large":
            return error.reason
                ? repertoireMergeRefusalMessage(error.reason, t)
                : t("Repertoire.Import.Error.MaxNodes", { max: MAX_TREE_NODES });
        case "file-changed":
            return t("Repertoire.Import.Error.FileChanged");
        case "no-usable-games":
            return t("Repertoire.Import.Error.NoUsableGames");
        case "io":
            return error.message;
    }
}

/** Maps a `createRepertoireMerger` refusal reason to a translated user-facing message. */
export function repertoireMergeRefusalMessage(
    reason: RepertoireMergeRefusalReason,
    t: TFunction,
): string {
    switch (reason) {
        case "max-nodes":
            return t("Repertoire.Import.Error.MaxNodes", { max: MAX_TREE_NODES });
        case "max-depth":
            return t("Repertoire.Import.Error.MaxDepth", { max: MAX_TREE_DEPTH });
        case "max-bytes":
            return t("Repertoire.Import.Error.MaxBytes");
        case "max-line-bytes":
            return t("Repertoire.Import.Error.MaxLineBytes");
    }
}

/** Shows the post-import summary notification with read, skipped and unplaced counts. */
export function notifyRepertoireImportSuccess(
    t: TFunction,
    counts: { read: number; skipped: number; report: RepertoireMergeReport },
): void {
    notifications.show({
        color: "success",
        title: t("Repertoire.Import.SuccessTitle"),
        message: t("Repertoire.Import.SuccessSummary", {
            read: counts.read,
            skipped: counts.skipped,
            unplaced: counts.report.unplaced,
        }),
    });
}

/**
 * The summary of a repertoire created from PGN: the games it holds and, when some were left out,
 * which ones (numbered from 1 in the source).
 */
function notifyRepertoireCreated(
    t: TFunction,
    counts: { read: number; skipped: number; leftOut: readonly number[] },
): void {
    const lines = [t("Repertoire.Import.SuccessGames", { count: counts.read })];
    if (counts.skipped > 0)
        lines.push(
            t("Repertoire.Import.LeftOut", {
                count: counts.skipped,
                list: counts.leftOut.map((index) => index + 1).join(", "),
            }),
        );
    notifications.show({
        color: counts.skipped > 0 ? "warning" : "success",
        autoClose: counts.skipped > 0 ? false : undefined,
        title: t("Repertoire.Import.SuccessTitle"),
        message: lines.join("\n"),
        style: { whiteSpace: "pre-line" },
    });
}

export type CreateRepertoireFromPgnResult =
    | {
          status: "opened";
          tabId: string;
          /** Games in the new file. */
          read: number;
      }
    | { status: "created-in-library"; fileName: string }
    | { status: "cancelled" }
    | { status: "refused"; stage: "source" | "create"; message: string; error?: unknown };

function createRefusal(
    error: unknown,
    fileStage: CreateFileStage,
    t: TFunction,
): CreateRepertoireFromPgnResult {
    return {
        status: "refused",
        stage: "create",
        message: createFileErrorMessage(error, fileStage, t),
        error,
    };
}

function notifyCreatedInLibrary(t: TFunction, fileName: string): CreateRepertoireFromPgnResult {
    notifications.show({
        color: "warning",
        title: t("Repertoire.Import.CreatedInLibraryTitle"),
        message: t("Repertoire.Import.CreatedInLibraryBody", { name: fileName }),
    });
    return { status: "created-in-library", fileName };
}

/**
 * Shared submission/outcome router for dialogs calling `createRepertoireFromPgn`.
 */
export async function submitCreateRepertoireFromPgn({
    runAbortable,
    isMounted,
    t,
    request,
    onCreateRefusal,
    onSourceRefusal,
    onComplete,
}: {
    runAbortable: (
        operation: (signal: AbortSignal) => Promise<CreateRepertoireFromPgnResult>,
    ) => Promise<CreateRepertoireFromPgnResult>;
    isMounted: () => boolean;
    t: TFunction;
    request: (signal: AbortSignal) => Promise<CreateRepertoireFromPgnResult>;
    onCreateRefusal: (message: string) => void;
    onSourceRefusal: (message: string) => void;
    onComplete: (
        outcome: Extract<
            CreateRepertoireFromPgnResult,
            { status: "opened" | "created-in-library" }
        >,
    ) => void;
}): Promise<void> {
    let outcome: CreateRepertoireFromPgnResult;
    try {
        outcome = await runAbortable(request);
    } catch (error) {
        if (errorUnlessCancelled(error) === null) return;
        const message = createFileErrorMessage(error, "create", t);
        if (!isMounted()) {
            notifyUnlessCancelled(t("Common.Error"), error, "files", message);
            return;
        }
        onCreateRefusal(message);
        return;
    }

    if (!isMounted()) {
        if (outcome.status === "refused" && outcome.stage === "create") {
            notifyUnlessCancelled(
                t("Common.Error"),
                outcome.error ?? new Error(outcome.message),
                "files",
                outcome.message,
            );
        }
        return;
    }
    if (outcome.status === "cancelled") return;
    if (outcome.status === "refused") {
        if (outcome.stage === "create") onCreateRefusal(outcome.message);
        else onSourceRefusal(outcome.message);
        return;
    }
    onComplete(outcome);
}

/**
 * Creates a repertoire file from a PGN file or pasted PGN text: every readable game that saves
 * without loss becomes one game of the new file, `Orientation` set to the chosen colour where it
 * has none; the others are left out and named. The file is opened.
 */
export async function createRepertoireFromPgn({
    source,
    ...options
}: RepertoireCreationOptions & {
    source: RepertoireImportSource;
}): Promise<CreateRepertoireFromPgnResult> {
    const { color, t } = options;
    let read = 0;
    let skipped = 0;
    const leftOut: number[] = [];
    return runRepertoireCreation({
        ...options,
        stage: {
            parent: null,
            collect: async (signal) => {
                const games: TreeState[] = [];
                const result = await readRepertoireSource(source, {
                    signal,
                    lossless: true,
                    onSkipped: (index) => leftOut.push(index),
                    onGame: (game) => {
                        game.headers = {
                            ...game.headers,
                            orientation: game.headers.orientation ?? color,
                        };
                        games.push(game);
                        return null;
                    },
                });
                read = result.read;
                skipped = result.skipped;
                return { games };
            },
            created: async () => undefined,
            announce: () => notifyRepertoireCreated(t, { read, skipped, leftOut }),
        },
    });
}

export type RepertoireCreationOptions = {
    name: string;
    color: "white" | "black";
    listingCache: WorkspaceListingCache;
    setTabs: SetTabs;
    t: TFunction;
    signal?: AbortSignal;
    ownerId?: string;
    store?: ReturnType<typeof getDefaultStore>;
};

/**
 * What a creation adds around the one pipeline: where the file goes, its games (from a PGN source,
 * or from the files a combine takes) and the report shown once it is created.
 */
export type RepertoireCreationStage = {
    /** The folder the new file is created in; the Library root when `null`. */
    parent: FileWorkspaceHandle | null;
    /** The new file's games in order, or a refusal message. A thrown error refuses the run. */
    collect: (signal?: AbortSignal) => Promise<{ games: TreeState[] } | { refusal: string }>;
    /** The file was created; runs before its tab opens. */
    created: (file: FileMetadata) => Promise<void>;
    /** Shows the run's closing report. */
    announce: () => void;
};

/** The games' PGN, each within the file's bounds (2,000 games, 32 MB), or a refusal message. */
function serializeGames(games: readonly TreeState[], t: TFunction): string[] | { refusal: string } {
    if (games.length > REPERTOIRE_BOUNDS.games)
        return {
            refusal: t("Repertoire.Import.Error.TooManyGames", { max: REPERTOIRE_BOUNDS.games }),
        };
    const pgns: string[] = [];
    let bytes = 0;
    for (const game of games) {
        const pgn = getPGN(game.root, {
            headers: game.headers,
            comments: true,
            extraMarkups: true,
            glyphs: true,
            variations: true,
        });
        bytes += utf8ByteLength(pgn);
        if (bytes > REPERTOIRE_BOUNDS.bytes)
            return { refusal: t("Repertoire.Import.Error.MaxBytes") };
        pgns.push(pgn);
    }
    return pgns;
}

/**
 * The one creation pipeline (f-20261212-08, C7): takes the games of the new repertoire (from one
 * PGN source, or from a `stage` such as a combine), creates the file holding exactly those games,
 * and ends by opening it or by the "created in the Library" notice. Cancel is honoured until the
 * create starts; a create once started is never reported as cancelled.
 */
export async function runRepertoireCreation({
    name,
    stage,
    listingCache,
    setTabs,
    t,
    signal,
    ownerId,
    store,
}: RepertoireCreationOptions & {
    stage: RepertoireCreationStage;
}): Promise<CreateRepertoireFromPgnResult> {
    if (signal?.aborted) return { status: "cancelled" };
    let collected: Awaited<ReturnType<RepertoireCreationStage["collect"]>>;
    try {
        collected = await stage.collect(signal);
    } catch (error) {
        if (errorUnlessCancelled(error) === null || signal?.aborted) {
            return { status: "cancelled" };
        }
        return {
            status: "refused",
            stage: "source",
            message: repertoireImportErrorMessage(error, t),
            error,
        };
    }
    if (signal?.aborted) return { status: "cancelled" };
    if ("refusal" in collected) {
        return { status: "refused", stage: "source", message: collected.refusal };
    }
    const games = collected.games;
    const read = games.length;

    const pgns = serializeGames(games, t);
    if ("refusal" in pgns) return { status: "refused", stage: "source", message: pgns.refusal };
    if (signal?.aborted) return { status: "cancelled" };

    let fileInfo: FileMetadata;
    let createAttempted = false;
    try {
        const workspace = await ensureFileWorkspace();
        if (signal?.aborted || !workspace) return { status: "cancelled" };
        createAttempted = true;
        // The native side writes exactly these games or nothing, naming a game it refuses.
        const createResult = await createFile({
            filename: name,
            filetype: "repertoire",
            content: { kind: "games", pgns },
            workspace,
            parent: stage.parent ?? workspace,
            listingCache,
        });
        if (createResult.isErr) {
            return createRefusal(createResult.error, "create", t);
        }
        fileInfo = createResult.value;
    } catch (error) {
        if (errorUnlessCancelled(error) === null || (!createAttempted && signal?.aborted)) {
            return { status: "cancelled" };
        }
        return createRefusal(error, createAttempted ? "create" : "collection", t);
    }
    await stage.created(fileInfo);

    try {
        const tabId = await openFile(fileInfo, setTabs, {
            tabName: fileInfo.name,
            ...(ownerId !== undefined ? { ownerId } : {}),
            ...(store !== undefined ? { store } : {}),
            ...(signal ? { signal } : {}),
        });
        if (tabId === null) {
            stage.announce();
            return notifyCreatedInLibrary(t, fileInfo.name);
        }
        stage.announce();
        return { status: "opened", tabId, read };
    } catch (error) {
        if (errorUnlessCancelled(error) !== null) {
            warnSafely(
                `Repertoire created in library could not open: ${safeFailureContext(error).message}`,
            );
        }
        stage.announce();
        return notifyCreatedInLibrary(t, fileInfo.name);
    }
}
