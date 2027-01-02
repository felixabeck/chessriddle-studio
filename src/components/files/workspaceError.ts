import { databaseTreeRefusalMessage } from "@/components/databases/databaseTreeErrors";
import type { TFunction } from "i18next";
import type { PgnBatchRefusal } from "@/bindings";
import i18n from "@/i18n";
import {
    isOperationAndCleanup,
    normalizeError,
    runAppliedMutationWithRefresh,
} from "@/platform/errors";

/** Leaves unrelated failures on the caller's existing presentation. */
export function workspaceErrorMessage(
    error: unknown,
    fallback: string,
    t: TFunction = i18n.t,
): string {
    if (isOperationAndCleanup(error)) {
        return t("Files.OperationAndCleanupFailed", {
            defaultValue:
                "The file operation failed, and cleanup also failed. Files or folders may remain. Check the collection before trying again.",
        });
    }
    const failure = normalizeError(error);
    if (failure.nameTaken === true) return t("Common.NameAlreadyUsed");
    if (failure.databaseDiskFull === true) return t("Common.DiskFull");
    return fallback;
}

/**
 * Guidance for a refused Library mutation: the Files create, rename, metadata and move forms, and
 * the Databases tree's folder create, rename and move (whose own refusals come first).
 */
export function filesMutationErrorMessage(error: unknown, fallback: string, t: TFunction): string {
    const failure = normalizeError(error);
    if (
        isOperationAndCleanup(error) ||
        failure.nameTaken === true ||
        failure.databaseDiskFull === true
    )
        return workspaceErrorMessage(error, fallback, t);
    if (failure.category === "cancelled") return "";
    // A Library mutation meets this only when it colors a repertoire's chapters.
    if (failure.pgnBatch) return pgnBatchRefusalMessage(failure.pgnBatch, t, { repertoire: true });
    const databaseTreeRefusal = databaseTreeRefusalMessage(error, t);
    if (databaseTreeRefusal) return databaseTreeRefusal;
    if (failure.backendCategory === "resource-limit")
        return t("Files.Refusal.Limit", {
            defaultValue:
                "The operation reached a limit. Check the file details or try again after other operations finish.",
        });
    if (failure.backendCategory === "conflict")
        return t("Files.Refusal.Changed", {
            defaultValue:
                "The operation could not use the current collection state. Review the current files and choose the item or destination again.",
        });
    if (failure.category === "not-found")
        return t("Files.Refusal.Unavailable", {
            defaultValue:
                "The file or folder is unavailable. Review the current files and choose an available item or destination.",
        });
    if (failure.category === "permission")
        return t("Files.Refusal.Permission", {
            defaultValue: "Check the permissions of the file or folder before trying again.",
        });
    if (failure.category === "validation")
        return t("Files.Refusal.Invalid", {
            defaultValue: "Check the name or file details before submitting again.",
        });
    return fallback;
}

/**
 * How far a named-file creation got before it failed: `collection` when the PGN collection folder
 * itself could not be opened (nothing was written), `create` once the file write was attempted.
 */
export type CreateFileStage = "collection" | "create";

/**
 * Guidance for a refused creation of a named Library file (the repertoire dialogs and the import
 * dialog). Never shows the backend's label, such as "I/O failure", as the message.
 */
export function createFileErrorMessage(
    error: unknown,
    stage: CreateFileStage,
    t: TFunction,
    { repertoire = false }: { repertoire?: boolean } = {},
): string {
    if (normalizeError(error).category === "cancelled") return "";
    if (stage === "collection")
        return t("Files.Refusal.CollectionUnavailable", {
            defaultValue:
                "ChessRiddle Studio could not open the PGN collection folder. Choose a folder under {{location}} and try again.",
            location: [
                t("SideBar.Settings"),
                t("Settings.Directories"),
                t("Settings.Directories.Files"),
            ].join(" → "),
        });
    // A game the scan refused is named before the name and size refusals that share its category.
    const batch = normalizeError(error).pgnBatch;
    if (batch) return pgnBatchRefusalMessage(batch, t, { repertoire });
    if (normalizeError(error).backendCategory === "invalid-input")
        return t("Files.Refusal.InvalidName", {
            defaultValue:
                'You cannot use this name as a file name. Remove characters such as < > : " / \\ | ? * or choose another name.',
        });
    return filesMutationErrorMessage(error, t("Files.OperationFailed"), t);
}

/**
 * Why a batch of games was not written (f-20261212-08): the game it names, counted from 1 in the
 * games written, and what is wrong with it. A repertoire's games are called chapters.
 */
export function pgnBatchRefusalMessage(
    refusal: PgnBatchRefusal,
    t: TFunction,
    { repertoire = false }: { repertoire?: boolean } = {},
): string {
    const number = refusal.game + 1;
    switch (refusal.reason) {
        case "stale":
            return t("Files.PgnBatch.Stale", {
                defaultValue: "Game {{number}} changed on disk. Nothing was written.",
                number,
                context: repertoire ? "chapter" : undefined,
            });
        case "tooLarge":
            return t("Files.PgnBatch.TooLarge", {
                defaultValue: "Game {{number}} is larger than a game may be. Nothing was written.",
                number,
                context: repertoire ? "chapter" : undefined,
            });
        case "lineTooLong":
            return t("Files.PgnBatch.LineTooLong", {
                defaultValue: "Game {{number}} has a line that is too long. Nothing was written.",
                number,
                context: repertoire ? "chapter" : undefined,
            });
        case "unclosedComment":
            return t("Files.PgnBatch.UnclosedComment", {
                defaultValue:
                    "Game {{number}} has a comment that is never closed. Nothing was written.",
                number,
                context: repertoire ? "chapter" : undefined,
            });
        case "severalGames":
        case "notOneGame":
        case "boundary":
            return t("Files.PgnBatch.NotOneGame", {
                defaultValue:
                    "Game {{number}} would not be read back as one game. Nothing was written.",
                number,
                context: repertoire ? "chapter" : undefined,
            });
    }
}

/** Preserve the original refusal, including when the captured listing cannot be reconciled. */
export async function runFilesMutationWithRefresh<T>(
    run: () => Promise<T>,
    refresh: (cleanupFailure?: unknown) => unknown | Promise<unknown>,
    reconcile: () => unknown | Promise<unknown>,
): Promise<{ kind: "committed"; value: T | undefined } | { kind: "durability-uncertain" }> {
    let durabilityUncertain = false;
    const value = await runAppliedMutationWithRefresh(async () => {
        try {
            return await run();
        } catch (cause) {
            const failure = normalizeError(cause);
            durabilityUncertain = failure.backendCategory === "durability";
            if (
                failure.nameTaken !== true &&
                (failure.backendCategory === "conflict" || failure.category === "not-found")
            ) {
                try {
                    await reconcile();
                } catch {
                    // The listing owns its own failure surface.
                }
            }
            throw cause;
        }
    }, refresh);
    return durabilityUncertain ? { kind: "durability-uncertain" } : { kind: "committed", value };
}
