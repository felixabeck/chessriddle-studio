import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import type { getDefaultStore } from "jotai";
import type { FileWorkspaceHandle } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { workspaceErrorMessage } from "@/components/files/workspaceError";
import {
    errorUnlessCancelled,
    normalizeError,
    safeFailureContext,
    warnSafely,
} from "@/platform/errors";
import { MAX_TREE_DEPTH, MAX_TREE_NODES } from "@/state/store/tabStorage";
import { getPGN } from "@/utils/chess";
import { createFile, ensureFileWorkspace } from "@/utils/files";
import { openFile } from "@/utils/openFile";
import {
    createRepertoireMerger,
    MAX_REPERTOIRE_IMPORT_GAMES,
    readRepertoireSource,
    RepertoireImportError,
    type RepertoireImportSource,
    type RepertoireMerger,
    type RepertoireMergeRefusalReason,
    type RepertoireMergeReport,
} from "@/utils/repertoireImport";
import type { SetTabs } from "@/utils/tabs";
import { defaultTree, type TreeState } from "@/utils/treeReducer";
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

/** Shows the post-import summary notification with read, skipped, unplaced and conflict counts. */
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
            conflicts: counts.report.conflicts,
        }),
    });
}

export type CreateRepertoireFromPgnResult =
    | {
          status: "opened";
          tabId: string;
          report: RepertoireMergeReport;
          read: number;
          skipped: number;
      }
    | { status: "created-in-library"; fileName: string }
    | { status: "cancelled" }
    | { status: "refused"; stage: "source" | "create"; message: string; error?: unknown };

function createRefusal(error: unknown, t: TFunction): CreateRepertoireFromPgnResult {
    return {
        status: "refused",
        stage: "create",
        message: workspaceErrorMessage(error, normalizeError(error).message, t),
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
        if (!isMounted()) {
            notifyUnlessCancelled(t("Common.Error"), error, "files");
            return;
        }
        onCreateRefusal(workspaceErrorMessage(error, normalizeError(error).message, t));
        return;
    }

    if (!isMounted()) {
        if (outcome.status === "refused" && outcome.stage === "create") {
            notifyUnlessCancelled(
                t("Common.Error"),
                outcome.error ?? new Error(outcome.message),
                "files",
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
 * Creates a repertoire file from a PGN file or pasted PGN text, merges its lines under the chosen
 * color, writes the file with `Orientation` set, and opens it.
 */
export async function createRepertoireFromPgn({
    source,
    ...options
}: RepertoireCreationOptions & {
    source: RepertoireImportSource;
}): Promise<CreateRepertoireFromPgnResult> {
    return runRepertoireCreation({ ...options, sources: [source] });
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
 * The steps a creation from several sources adds to the pipeline (combining files into one
 * repertoire, `combineRepertoireFiles.ts`). The pipeline keeps reading, merging, error mapping,
 * cancel, creating and the open-or-notice ending; a stage only decides around them.
 */
export type RepertoireCreationStage = {
    /** The folder the new file is created in; the Library root when `null`. */
    parent: FileWorkspaceHandle | null;
    /** Whether the merger marks a differing own reply for review (`markConflicts`). */
    markConflicts: boolean;
    /** Runs before any source is read; a message refuses the run. */
    prepare: () => Promise<string | null>;
    /** Takes each game of source `index` instead of a plain merge. */
    onGame: (
        merger: RepertoireMerger,
        game: TreeState,
        index: number,
    ) => RepertoireMergeRefusalReason | null;
    /** Source `index` was read with `games` games delivered or skipped. */
    sourceRead: (index: number, games: number) => void;
    /** Source `index` failed with `message`: "skip" goes on without it, else the refusal shown. */
    sourceFailed: (error: unknown, index: number, message: string) => "skip" | string;
    /**
     * After every source, before the merger finishes: merges what the stage held back. A bound
     * refusal stays with the merger, which `finish` reports.
     */
    mergeHeldBack: (merger: RepertoireMerger) => void;
    /** The merge passed its bounds: the tree to write, or a refusal message. Cancel follows it. */
    complete: (tree: TreeState) => Promise<TreeState | { refusal: string }>;
    /** The file was created; runs before its tab opens. */
    created: (file: FileMetadata) => Promise<void>;
    /** Shows the run's closing report in place of the import summary. */
    announce: () => void;
};

/**
 * The one creation pipeline (O7 of the single-tree plan): reads every source, merges its games,
 * creates the file and ends by opening it or by the "created in the Library" notice. A `stage`
 * adds the steps of a combine. Cancel is honoured until the create starts; a create once started
 * is never reported as cancelled.
 */
export async function runRepertoireCreation({
    name,
    color,
    sources,
    stage,
    listingCache,
    setTabs,
    t,
    signal,
    ownerId,
    store,
}: RepertoireCreationOptions & {
    sources: readonly RepertoireImportSource[];
    stage?: RepertoireCreationStage;
}): Promise<CreateRepertoireFromPgnResult> {
    if (signal?.aborted) return { status: "cancelled" };
    if (stage) {
        const refusal = await stage.prepare();
        if (refusal !== null) return { status: "refused", stage: "source", message: refusal };
        if (signal?.aborted) return { status: "cancelled" };
    }

    const base = defaultTree();
    base.headers = { ...base.headers, event: name, orientation: color };
    // A stage merges into a fixed standard root; a single source may set the root position.
    const merger = createRepertoireMerger(base, color, {
        fixedRoot: stage !== undefined,
        markConflicts: stage?.markConflicts ?? true,
    });

    let read = 0;
    let skipped = 0;
    for (let index = 0; index < sources.length; index += 1) {
        const onGame = (game: TreeState) =>
            stage ? stage.onGame(merger, game, index) : merger.add(game);
        try {
            const result = await readRepertoireSource(sources[index], { signal, onGame });
            read += result.read;
            skipped += result.skipped;
            stage?.sourceRead(index, result.read + result.skipped);
        } catch (error) {
            if (errorUnlessCancelled(error) === null || signal?.aborted) {
                return { status: "cancelled" };
            }
            const message = repertoireImportErrorMessage(error, t);
            const handled = stage ? stage.sourceFailed(error, index, message) : message;
            if (handled === "skip") continue;
            return { status: "refused", stage: "source", message: handled, error };
        }
        if (signal?.aborted) return { status: "cancelled" };
    }

    stage?.mergeHeldBack(merger);
    const merged = merger.finish();
    if (!merged.ok) {
        return {
            status: "refused",
            stage: "source",
            message: repertoireMergeRefusalMessage(merged.reason, t),
        };
    }
    let tree = merged.tree;
    if (stage) {
        const completed = await stage.complete(tree);
        if ("refusal" in completed) {
            return { status: "refused", stage: "source", message: completed.refusal };
        }
        tree = completed;
        if (signal?.aborted) return { status: "cancelled" };
    }

    const pgn = getPGN(tree.root, {
        headers: tree.headers,
        comments: true,
        extraMarkups: true,
        glyphs: true,
        variations: true,
    });

    let fileInfo: FileMetadata;
    let createAttempted = false;
    try {
        const workspace = await ensureFileWorkspace();
        if (signal?.aborted || !workspace) return { status: "cancelled" };
        createAttempted = true;
        const createResult = await createFile({
            filename: name,
            filetype: "repertoire",
            content: { kind: "text", pgn },
            workspace,
            parent: stage?.parent ?? workspace,
            listingCache,
        });
        if (createResult.isErr) {
            return createRefusal(createResult.error, t);
        }
        fileInfo = createResult.value;
    } catch (error) {
        if (errorUnlessCancelled(error) === null || (!createAttempted && signal?.aborted)) {
            return { status: "cancelled" };
        }
        return createRefusal(error, t);
    }
    await stage?.created(fileInfo);

    try {
        const tabId = await openFile(fileInfo, setTabs, {
            tabName: fileInfo.name,
            ...(ownerId !== undefined ? { ownerId } : {}),
            ...(store !== undefined ? { store } : {}),
            ...(signal ? { signal } : {}),
        });
        if (tabId === null) {
            stage?.announce();
            return notifyCreatedInLibrary(t, fileInfo.name);
        }
        if (stage) stage.announce();
        else notifyRepertoireImportSuccess(t, { read, skipped, report: merged.report });
        return { status: "opened", tabId, report: merged.report, read, skipped };
    } catch (error) {
        if (errorUnlessCancelled(error) !== null) {
            warnSafely(
                `Repertoire created in library could not open: ${safeFailureContext(error).message}`,
            );
        }
        stage?.announce();
        return notifyCreatedInLibrary(t, fileInfo.name);
    }
}
