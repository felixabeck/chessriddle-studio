import type {
    DatabaseFolderDescriptor,
    DatabaseFolderHandle,
    DatabaseUnreadKind,
    DefaultDatabaseFolder,
} from "@/bindings";
import { ONLINE_GAMES_FOLDER_NAME } from "@/components/library/fileLabels";
import { capabilityKey } from "@/utils/pathCapabilities";

/** An unread row of the Databases tree: a database that could not be read, or a folder. */
type UnreadLeaf = { filename: string; kind?: DatabaseUnreadKind; error?: string };

export type DatabaseLookup<T> =
    | { kind: "found"; database: T }
    | { kind: "absent" }
    /**
     * More than one database has the name, the one that has it cannot be read, or none was
     * found while a folder could not be read and might hold it. Never a silent pick.
     */
    | { kind: "unavailable"; filenames: string[]; error?: string };

/** The name a database is shown under: its title, or its file name while no title is known. */
export function databaseDisplayName(database: { title?: string; filename: string }): string {
    return database.title || database.filename;
}

/** Whether a folder of the Databases tree could not be read, so the listing may lack databases. */
export function databaseListingIncomplete(unread: readonly UnreadLeaf[]): boolean {
    return unread.some((entry) => entry.kind === "folder");
}

/**
 * Finds the database named `filename` anywhere in the Databases tree. Opponent links, account
 * downloads and Coach sources name a database by its leaf, which the app keeps unique across the
 * tree; this keeps the lookup fail-closed when another program broke that.
 */
export function lookupDatabaseByFilename<T extends { filename: string }>(
    databases: readonly T[],
    unread: readonly UnreadLeaf[],
    filename: string,
): DatabaseLookup<T> {
    const found = databases.filter((database) => database.filename === filename);
    const unreadFound = unread.filter(
        (entry) => entry.kind !== "folder" && entry.filename === filename,
    );
    if (found.length + unreadFound.length > 1 || unreadFound.length > 0) {
        return {
            kind: "unavailable",
            filenames: [...found, ...unreadFound].map((entry) => entry.filename),
            error:
                found.length === 0 && unreadFound.length === 1 ? unreadFound[0].error : undefined,
        };
    }
    if (found.length === 1) return { kind: "found", database: found[0] };
    return databaseListingIncomplete(unread)
        ? { kind: "unavailable", filenames: [] }
        : { kind: "absent" };
}

/** The on-disk names of the folders the app files its downloads into (see DefaultDatabaseFolder). */
export const DEFAULT_DATABASE_FOLDER_NAMES: Record<DefaultDatabaseFolder, string> = {
    onlineGames: ONLINE_GAMES_FOLDER_NAME,
    opponents: "Opponents",
};

/**
 * The default folder directly below the Databases root, when the listing has it. A listing probe
 * only: the native `DatabaseCreateTarget::Default` finds or makes the folder.
 */
export function listedDefaultDatabaseFolder(
    folders: readonly DatabaseFolderDescriptor[],
    folder: DefaultDatabaseFolder,
): DatabaseFolderHandle | null {
    const name = DEFAULT_DATABASE_FOLDER_NAMES[folder];
    return folders.find((entry) => entry.parent === null && entry.name === name)?.handle ?? null;
}

/** Whether a database sits in `folder` (`null`: directly in the Databases root). */
export function inDatabaseFolder(
    database: { parent?: DatabaseFolderHandle | null },
    folder: DatabaseFolderHandle | null,
): boolean {
    const parent = database.parent ?? null;
    return parent === null || folder === null
        ? parent === folder
        : capabilityKey(parent) === capabilityKey(folder);
}
