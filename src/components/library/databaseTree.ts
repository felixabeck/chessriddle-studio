import type { DatabaseFolderDescriptor, DatabaseFolderHandle } from "@/bindings";
import { DEFAULT_DATABASE_FOLDER_NAMES } from "@/components/databases/databaseLookup";
import { capabilityKey } from "@/utils/pathCapabilities";

type Translate = (key: string, options: { defaultValue: string }) => string;

/**
 * The name the Library shows for a folder. The folders the app files downloads into keep a fixed
 * English name on disk and are shown translated; every other folder shows its name on disk.
 */
export function databaseFolderDisplayName(folder: DatabaseFolderDescriptor, t: Translate): string {
    if (folder.parent !== null) return folder.name;
    if (folder.name === DEFAULT_DATABASE_FOLDER_NAMES.onlineGames)
        return t("Library.Folders.OnlineGames", { defaultValue: "Online games" });
    if (folder.name === DEFAULT_DATABASE_FOLDER_NAMES.opponents)
        return t("Library.Folders.Opponents", { defaultValue: "Opponents" });
    return folder.name;
}

/** The destination key of the Databases root, in the Move dialog and as a drop target. */
export const DATABASE_ROOT_KEY = "databases-root";

/** The key of a database folder, in the expansion state and as a tree row key. */
export function databaseFolderKey(folder: DatabaseFolderHandle): string {
    return capabilityKey(folder);
}

export type DatabaseTreeRow<D, U> =
    | {
          kind: "folder";
          folder: DatabaseFolderDescriptor;
          depth: number;
          open: boolean;
          /** No database, folder or unreadable entry below it: the only folders that can be deleted. */
          empty: boolean;
      }
    | { kind: "database"; item: D; depth: number }
    | { kind: "unread"; item: U; depth: number };

type Parented = { parent?: DatabaseFolderHandle | null };

/**
 * Flattens the Databases tree into visible rows: folders first, then databases, then unreadable
 * entries, at each level. Without a search or type filter, a folder shows its contents only when
 * it is open. With one, matching entries are shown with every folder above them, open; a folder
 * whose own name matches is shown too, unless the type filter asks for databases only.
 */
export function databaseTreeRows<D extends Parented, U extends Parented>({
    folders,
    databases,
    unread,
    expanded,
    filtering,
    foldersMatch,
    databaseMatches,
    unreadMatches,
}: {
    folders: readonly DatabaseFolderDescriptor[];
    databases: readonly D[];
    unread: readonly U[];
    expanded: readonly string[];
    filtering: boolean;
    /** Whether a folder may appear for its own name (false when only a file type is wanted). */
    foldersMatch: (folder: DatabaseFolderDescriptor) => boolean;
    databaseMatches: (item: D) => boolean;
    unreadMatches: (item: U) => boolean;
}): DatabaseTreeRow<D, U>[] {
    const known = new Set(folders.map((folder) => databaseFolderKey(folder.handle)));
    // An entry whose folder is not in the listing (an unread or vanished one) shows at the top.
    const parentKey = (parent: DatabaseFolderHandle | null | undefined) => {
        if (!parent) return "";
        const key = databaseFolderKey(parent);
        return known.has(key) ? key : "";
    };
    const childFolders = new Map<string, DatabaseFolderDescriptor[]>();
    for (const folder of folders) {
        const key = parentKey(folder.parent);
        childFolders.set(key, [...(childFolders.get(key) ?? []), folder]);
    }
    const childDatabases = new Map<string, D[]>();
    for (const item of databases) {
        const key = parentKey(item.parent);
        childDatabases.set(key, [...(childDatabases.get(key) ?? []), item]);
    }
    const childUnread = new Map<string, U[]>();
    for (const item of unread) {
        const key = parentKey(item.parent);
        childUnread.set(key, [...(childUnread.get(key) ?? []), item]);
    }
    for (const list of childFolders.values())
        list.sort((left, right) => left.name.localeCompare(right.name));

    const isEmpty = (key: string) =>
        !childFolders.get(key)?.length &&
        !childDatabases.get(key)?.length &&
        !childUnread.get(key)?.length;

    const rows: DatabaseTreeRow<D, U>[] = [];
    // Returns whether anything below `key` is visible under the filter.
    const visit = (key: string, depth: number, into: DatabaseTreeRow<D, U>[]): boolean => {
        let any = false;
        for (const folder of childFolders.get(key) ?? []) {
            const folderKey = databaseFolderKey(folder.handle);
            if (!filtering) {
                const open = expanded.includes(folderKey);
                into.push({ kind: "folder", folder, depth, open, empty: isEmpty(folderKey) });
                if (open) visit(folderKey, depth + 1, into);
                any = true;
                continue;
            }
            const nested: DatabaseTreeRow<D, U>[] = [];
            const hasMatches = visit(folderKey, depth + 1, nested);
            if (hasMatches || foldersMatch(folder)) {
                into.push({
                    kind: "folder",
                    folder,
                    depth,
                    open: hasMatches,
                    empty: isEmpty(folderKey),
                });
                into.push(...nested);
                any = true;
            }
        }
        for (const item of childDatabases.get(key) ?? []) {
            if (filtering && !databaseMatches(item)) continue;
            into.push({ kind: "database", item, depth });
            any = true;
        }
        for (const item of childUnread.get(key) ?? []) {
            if (filtering && !unreadMatches(item)) continue;
            into.push({ kind: "unread", item, depth });
            any = true;
        }
        return any;
    };
    visit("", 0, rows);
    return rows;
}
