import type { TFunction } from "i18next";
import { normalizeError } from "@/platform/errors";

/**
 * The message for a refusal owned by the Databases tree (a folder that is not empty, a move to
 * another drive, a database in use), or `null` for any other error. Checked before the generic
 * conflict wording, which would otherwise call these "the collection changed".
 */
export function databaseTreeRefusalMessage(
    error: unknown,
    t: TFunction | ((key: string, options?: { defaultValue: string }) => string),
): string | null {
    const failure = normalizeError(error);
    if (failure.folderNotEmpty === true)
        return t("Library.Folders.NotEmpty", {
            defaultValue: "The folder is not empty. Move or delete what it holds first.",
        });
    if (failure.crossDevice === true)
        return t("Library.Folders.CrossDevice", {
            defaultValue: "Databases can only be moved within the same drive.",
        });
    if (failure.databaseBusy === true)
        return t("Library.Folders.Busy", {
            defaultValue: "A database in it is in use. Try again when the work on it has finished.",
        });
    return null;
}
