import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import type { getDefaultStore } from "jotai";
import type { FileWorkspaceHandle } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { durabilityUncertainMessage } from "@/components/common/ConfirmModal";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import {
    createFileErrorMessage,
    filesMutationErrorMessage,
    pgnBatchRefusalMessage,
    type CreateFileStage,
} from "@/components/files/workspaceError";
import {
    errorUnlessCancelled,
    normalizeError,
    safeFailureContext,
    warnSafely,
} from "@/platform/errors";
import {
    prospectiveDocument,
    type RepertoireColor,
    writtenGamesFacts,
    type WrittenGamesFacts,
} from "@/state/repertoireDocument";
import { REPERTOIRE_BOUNDS } from "@/state/repertoireIndex";
import { MAX_TREE_DEPTH, MAX_TREE_NODES } from "@/state/store/tabStorage";
import { getPGN, utf8ByteLength } from "@/utils/chess";
import type { AppendFileGamesOutcome } from "@/utils/fileGameWrite";
import { createFile, ensureFileWorkspace } from "@/utils/files";
import { openFile } from "@/utils/openFile";
import {
    MAX_REPERTOIRE_IMPORT_GAMES,
    readRepertoireSource,
    RepertoireImportError,
    type RepertoireImportSource,
    type RepertoireMergeRefusalReason,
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

/**
 * Why an append of games to a repertoire (Import PGN, Add lines) wrote nothing, or could not
 * confirm what it wrote (f-20261212-07); `null` for a cancelled run.
 */
function appendFailureMessage(
    outcome: Exclude<AppendFileGamesOutcome, { status: "added" }>,
    t: TFunction,
): string | null {
    switch (outcome.status) {
        case "cancelled":
            return null;
        case "blocked":
            return t("Repertoire.Combine.Error.OpenTab", { tab: outcome.tab.name });
        case "unavailable":
            return filesMutationErrorMessage(outcome.error, t("Files.OperationFailed"), t);
        case "nothing":
            return t("Repertoire.Append.Error.Nothing");
        case "stale":
            return t("Repertoire.Append.Error.Stale");
        case "busy":
            return t("Repertoire.Append.Error.Busy");
        case "refused":
            return pgnBatchRefusalMessage(outcome.refusal, t, { repertoire: true });
        case "uncertain":
            return durabilityUncertainMessage(t);
        case "bound":
            switch (outcome.bound) {
                case "incomplete":
                    return t("Repertoire.Append.Error.Incomplete");
                case "games":
                    return t("Repertoire.Append.Error.TooManyGames", {
                        max: REPERTOIRE_BOUNDS.games,
                    });
                case "bytes":
                    return t("Repertoire.Import.Error.MaxBytes");
                case "game-bytes":
                    return t("Repertoire.Append.Error.GameTooLarge");
                case "line-bytes":
                    return t("Repertoire.Import.Error.MaxLineBytes");
                default:
                    return repertoireMergeRefusalMessage(outcome.bound, t);
            }
    }
}

/** The lines that say which of the written games are not part of the tree, and why. */
export function outsideTreeLines(t: TFunction, { outside, noTree }: WrittenGamesFacts): string[] {
    if (noTree === "starts") return [t("Repertoire.Import.NoTree")];
    if (noTree === "bound") return [t("Repertoire.Import.NoTreeBound")];
    const lines: string[] = [];
    if (outside.color > 0)
        lines.push(t("Repertoire.Import.OutsideColor", { count: outside.color }));
    if (outside.start + outside.unusable > 0)
        lines.push(
            t("Repertoire.Import.OutsideStart", { count: outside.start + outside.unusable }),
        );
    return lines;
}

/**
 * The summary of games read from a PGN into a repertoire (a new one, or one they were added to):
 * the games it now holds from the PGN and, when some were left out, which ones (numbered from 1 in
 * the source), then the new repertoire's colour when it is not the chosen one, and which of the
 * games are outside the tree.
 */
export function notifyRepertoireGames(
    t: TFunction,
    counts: {
        read: number;
        skipped: number;
        leftOut: readonly number[];
        facts: WrittenGamesFacts;
        /** The name of the existing repertoire the games were added to. */
        addedTo?: string;
        /** The new repertoire's colour, when the PGN's own colours made it another than the chosen. */
        overruledBy?: RepertoireColor;
    },
): void {
    const added = counts.addedTo !== undefined;
    const lines = added
        ? [t("Repertoire.Import.AddedGames", { count: counts.read, name: counts.addedTo })]
        : [t("Repertoire.Import.SuccessGames", { count: counts.read })];
    if (counts.skipped > 0)
        lines.push(
            t("Repertoire.Import.LeftOut", {
                count: counts.skipped,
                list: counts.leftOut.map((index) => index + 1).join(", "),
            }),
        );
    if (counts.overruledBy === "white") lines.push(t("Repertoire.Import.ColorWhite"));
    if (counts.overruledBy === "black") lines.push(t("Repertoire.Import.ColorBlack"));
    lines.push(...outsideTreeLines(t, counts.facts));
    showGamesNotice(
        t(added ? "Repertoire.Import.AddedTitle" : "Repertoire.Import.SuccessTitle"),
        lines,
    );
}

/**
 * A report of games written into a repertoire: its first line says what was done; any further
 * line is something to look at, so the notice then warns and stays until it is closed.
 */
export function showGamesNotice(title: string, lines: readonly string[]): void {
    const warn = lines.length > 1;
    notifications.show({
        color: warn ? "warning" : "success",
        autoClose: warn ? false : undefined,
        title,
        message: lines.join("\n"),
        style: { whiteSpace: "pre-line" },
    });
}

/**
 * Runs an append of games for a dialog (Import PGN, Add lines; f-20261212-07) and reports how it
 * ended. A refusal that wrote nothing is shown in the dialog while it is open, else as a notice.
 * An uncertain write is a notice and closes the dialog, so it is not tried again blindly. Any other
 * failure is a notice, also once the dialog is gone; a cancellation stays quiet.
 */
export async function reportRepertoireAppend({
    append,
    t,
    title,
    isMounted,
    setError,
    close,
    onAdded,
}: {
    append: () => Promise<AppendFileGamesOutcome>;
    t: TFunction;
    /** The title of a notice about a failure. */
    title: string;
    isMounted: () => boolean;
    setError: (message: string) => void;
    close: () => void;
    onAdded: (outcome: Extract<AppendFileGamesOutcome, { status: "added" }>) => void;
}): Promise<void> {
    let outcome: AppendFileGamesOutcome;
    try {
        outcome = await append();
    } catch (cause) {
        // Nothing was replaced; the failure is named also after Cancel or once the dialog is gone.
        notifyUnlessCancelled(t("Common.Error"), cause, "files");
        return;
    }
    if (outcome.status === "added") {
        onAdded(outcome);
        if (isMounted()) close();
        return;
    }
    const message = appendFailureMessage(outcome, t);
    if (message === null) return;
    if (outcome.status !== "uncertain" && isMounted()) {
        setError(message);
        return;
    }
    notifications.show({ color: "warning", title, message });
    if (isMounted()) close();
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
        message: createFileErrorMessage(error, fileStage, t, { repertoire: true }),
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
        const message = createFileErrorMessage(error, "create", t, { repertoire: true });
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
            announce: ({ facts, color: created }) =>
                notifyRepertoireGames(t, {
                    read,
                    skipped,
                    leftOut,
                    facts,
                    ...(created !== color ? { overruledBy: created } : {}),
                }),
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
    /** Shows the run's closing report, given the new file's colour and which games its tree holds. */
    announce: (created: { color: RepertoireColor; facts: WrittenGamesFacts }) => void;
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
    const document = prospectiveDocument(null, games);
    const report = { color: document.color, facts: writtenGamesFacts(document, 0) };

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
            stage.announce(report);
            return notifyCreatedInLibrary(t, fileInfo.name);
        }
        stage.announce(report);
        return { status: "opened", tabId, read };
    } catch (error) {
        if (errorUnlessCancelled(error) !== null) {
            warnSafely(
                `Repertoire created in library could not open: ${safeFailureContext(error).message}`,
            );
        }
        stage.announce(report);
        return notifyCreatedInLibrary(t, fileInfo.name);
    }
}
