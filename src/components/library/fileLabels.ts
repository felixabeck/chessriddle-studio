/*
 * How Library files and folders are named, and files told apart from others of their name. Its own
 * module, without imports: the repertoire index is part of the start of the app and must not bring the Library's
 * projection (`libraryData.ts`) with it.
 */

export type Translate = (key: string, options: { defaultValue: string }) => string;

/** The on-disk name of the top folder the app files the player's own online games into. */
export const ONLINE_GAMES_FOLDER_NAME = "Online games";

/**
 * The shown name of a top folder, as far as the Files and the Databases tree share it: the folder
 * of the player's own online games keeps a fixed English name on disk and is shown translated.
 * `databaseFolderDisplayName` adds the opponents' folder, which only the Databases tree has.
 */
export function topFolderDisplayName(name: string, t: Translate): string {
    return name === ONLINE_GAMES_FOLDER_NAME
        ? t("Library.Folders.OnlineGames", { defaultValue: "Online games" })
        : name;
}

/** The shown name of a Files entry: a top folder's as above, every other entry's name on disk. */
export function fileEntryDisplayName(
    entry: { name: string; topLevel?: boolean },
    t: Translate,
): string {
    return entry.topLevel ? topFolderDisplayName(entry.name, t) : entry.name;
}

/** The shown form of a native folder path from the Files root, its parts joined with "/". */
export function folderPathDisplayName(path: string, t: Translate): string {
    const [top, ...below] = path.split("/");
    return [topFolderDisplayName(top, t), ...below].join("/");
}

/** "Openings / White": the path of the entry `name` in the folder at path `parent` ("" for the root). */
export function childPath(parent: string, name: string): string {
    return parent ? `${parent} / ${name}` : name;
}

/** `files`, each with the label that tells it apart: its name, or its path when the name repeats. */
export function withLabels<F extends { name: string; path: string }>(
    files: readonly F[],
): (F & { label: string })[] {
    const uses = new Map<string, number>();
    for (const { name } of files) uses.set(name, (uses.get(name) ?? 0) + 1);
    return files.map((file) => ({
        ...file,
        label: uses.get(file.name) === 1 ? file.name : file.path,
    }));
}
