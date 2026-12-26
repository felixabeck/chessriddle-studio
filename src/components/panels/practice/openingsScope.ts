import type { ComboboxData } from "@mantine/core";
import type { TFunction } from "i18next";
import { childPath, withLabels } from "@/components/library/fileLabels";
import type { RepertoireFolder } from "@/components/library/libraryData";

/** Every repertoire, one folder's (`folder:<key>`) or one file (`file:<key>`). */
export const ALL_OPENINGS = "all";

const FOLDER_SCOPE = "folder:";
const folderScope = (key: string) => FOLDER_SCOPE + key;
const fileScope = (key: string) => `file:${key}`;

export function isFolderScope(scope: string): boolean {
    return scope.startsWith(FOLDER_SCOPE);
}

type ScopeFile = { key: string; name: string };

/**
 * What Train openings can be limited to: the folders that hold one of `files` directly, and each
 * file. A file whose name another one has too is named with its folder.
 */
export function openingsScopeData(
    t: TFunction,
    files: readonly ScopeFile[],
    folders: readonly RepertoireFolder[],
): ComboboxData {
    const byName = (left: { label: string }, right: { label: string }) =>
        left.label.localeCompare(right.label);
    const folderItems = folders
        .filter((folder) => files.some((file) => folder.files.includes(file.key)))
        .map((folder) => ({ value: folderScope(folder.key), label: folder.path }))
        .sort(byName);
    const fileItems = withLabels(
        files.map(({ key, name }) => {
            const folder = folders.find((entry) => entry.files.includes(key));
            return { key, name, path: childPath(folder?.path ?? "", name) };
        }),
    )
        .map(({ key, label }) => ({ value: fileScope(key), label }))
        .sort(byName);
    return [
        { value: ALL_OPENINGS, label: t("Home.TrainOpenings.AllRepertoires") },
        ...(folderItems.length > 0
            ? [{ group: t("Home.TrainOpenings.Folders"), items: folderItems }]
            : []),
        { group: t("Home.Library.Repertoires"), items: fileItems },
    ];
}

/**
 * The file keys a scope trains, `null` for every repertoire: also when the folder or file it names
 * is gone.
 */
export function openingsScopeFiles(
    scope: string,
    files: readonly ScopeFile[],
    folders: readonly RepertoireFolder[],
): ReadonlySet<string> | null {
    const file = files.find((entry) => fileScope(entry.key) === scope);
    if (file) return new Set([file.key]);
    const folder = folders.find((entry) => folderScope(entry.key) === scope);
    const held = files.filter((entry) => folder?.files.includes(entry.key));
    return held.length > 0 ? new Set(held.map((entry) => entry.key)) : null;
}
