import type { TFunction } from "i18next";
import type { CollectionDescriptor, DatabaseHandle } from "@/bindings";
import type { Directory, Entry, FileMetadata, UnreadableEntry } from "@/components/files/file";
import type { LastOpened } from "@/state/lastOpened";
import type { RecentFile } from "@/state/recentFiles";
import { databaseHandleKey, sameDatabaseHandle, type ManagedDatabaseInfo } from "@/utils/db";
import { databaseDisplayName } from "@/components/databases/databaseLookup";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { childPath, fileEntryDisplayName, withLabels } from "./fileLabels";

/** A Library file and its shown path from the root, which tells files of the same name apart. */
export type LibraryFile = { file: FileMetadata; path: string };

export function libraryFiles(entries: readonly Entry[], t: TFunction, parent = ""): LibraryFile[] {
    return entries.flatMap((entry) => {
        if (entry.type === "unreadable") return [];
        return entry.type === "file"
            ? [{ file: entry, path: childPath(parent, entry.name) }]
            : libraryFiles(entry.children, t, childPath(parent, fileEntryDisplayName(entry, t)));
    });
}

export function collectionFiles(entries: readonly Entry[]): FileMetadata[] {
    return entries.flatMap((entry) => {
        if (entry.type === "unreadable") return [];
        return entry.type === "file" ? [entry] : collectionFiles(entry.children);
    });
}

/**
 * Every listed Library file with its label. Filter the result, not `entries`: a name shared with a
 * file that is not offered (the board's own, one with a read error) must still show its folder.
 */
export function labelledLibraryFiles(
    entries: readonly Entry[],
    t: TFunction,
): { file: FileMetadata; label: string }[] {
    return withLabels(
        libraryFiles(entries, t).map(({ file, path }) => ({ file, name: file.name, path })),
    );
}

/** Every Library folder below `entries` with its shown path from the root. */
export function libraryFolders(
    entries: readonly Entry[],
    t: TFunction,
    parent = "",
): { folder: Directory; path: string }[] {
    return entries.flatMap((entry) => {
        if (entry.type !== "directory") return [];
        const path = childPath(parent, fileEntryDisplayName(entry, t));
        return [{ folder: entry, path }, ...libraryFolders(entry.children, t, path)];
    });
}

/** A Library folder that holds repertoire files directly: its path and those files' keys. */
export type RepertoireFolder = { key: string; path: string; files: string[] };

export function repertoireFolders(entries: readonly Entry[], t: TFunction): RepertoireFolder[] {
    return libraryFolders(entries, t).flatMap(({ folder, path }) => {
        const files = folder.children.flatMap((child) =>
            child.type === "file" && child.metadata.type === "repertoire" && !child.readError
                ? [fileWorkspaceKey(child.handle)]
                : [],
        );
        return files.length > 0 ? [{ key: fileWorkspaceKey(folder.handle), path, files }] : [];
    });
}

export function collectionsByFile(collections: readonly CollectionDescriptor[]) {
    const byFile = new Map<string, CollectionDescriptor>();
    for (const collection of collections) {
        const key = fileWorkspaceKey(collection.file);
        if (collection.status !== "retired" && !byFile.has(key)) byFile.set(key, collection);
    }
    return byFile;
}

export function joinLibraryCollections(
    entries: readonly Entry[],
    collections: readonly CollectionDescriptor[],
) {
    const files = collectionFiles(entries);
    const byFile = collectionsByFile(collections);
    const missing = collections.filter(
        (collection) =>
            !["trashed", "retired", "preservedOriginal", "ready"].includes(collection.status) &&
            !files.some(
                (file) => fileWorkspaceKey(file.handle) === fileWorkspaceKey(collection.file),
            ),
    );
    return { files, byFile, missing };
}

/**
 * The files `collection` can take as its source: its own, and each one whose own collection keeps
 * nothing but a search index. The native side refuses every other file.
 */
export function selectableSources(
    files: readonly LibraryFile[],
    collections: readonly CollectionDescriptor[],
    collection: CollectionDescriptor,
): LibraryFile[] {
    const refused = new Set(
        collections
            .filter(
                (other) =>
                    other.id !== collection.id &&
                    (other.account !== null ||
                        other.retiredDatabase !== null ||
                        !!other.pendingBatch ||
                        other.status === "preservedOriginal"),
            )
            .map((other) => fileWorkspaceKey(other.file)),
    );
    return files.filter(({ file }) => !refused.has(fileWorkspaceKey(file.handle)));
}

export function standaloneDatabases(
    databases: readonly ManagedDatabaseInfo[],
    conversions: readonly { targetDatabase: DatabaseHandle | null }[],
) {
    return databases.filter(
        (item) =>
            !item.collection &&
            !conversions.some((entry) => sameDatabaseHandle(item.file, entry.targetDatabase)),
    );
}

/** Normalize a library file or recent-file row to FileMetadata for openFile and practice launch. */
export function libraryFileMetadata(
    file: FileMetadata | Extract<RecentFile, { handle: unknown }>,
): FileMetadata {
    if ("metadata" in file && "numGames" in file) return file;
    return {
        type: "file",
        name: file.name,
        handle: file.handle,
        numGames: 0,
        metadata: { type: "type" in file ? file.type : "repertoire", tags: [] },
        lastModified:
            "lastModified" in file && typeof file.lastModified === "number"
                ? file.lastModified
                : Date.now(),
    };
}

export type LibraryRow =
    | {
          kind: "file";
          key: string;
          name: string;
          modified: number;
          opened?: number;
          file: FileMetadata | Extract<RecentFile, { handle: unknown }>;
      }
    | {
          kind: "collection";
          key: string;
          name: string;
          modified: number;
          opened?: number;
          collection: CollectionDescriptor;
      }
    | {
          kind: "database";
          key: string;
          name: string;
          modified: number;
          opened?: number;
          database: ManagedDatabaseInfo;
      };

export type LibraryProjectionInput = {
    entries?: readonly Entry[];
    collections?: readonly CollectionDescriptor[];
    databases?: readonly ManagedDatabaseInfo[];
    conversions?: readonly { targetDatabase: DatabaseHandle | null }[];
    recents?: readonly RecentFile[];
    lastOpened?: LastOpened;
    listingError?: unknown;
    databaseError?: unknown;
};

/** Opened items precede never-opened items, whose fallback is modified time. */
export function compareLibraryRows(
    left: Pick<LibraryRow, "opened" | "modified" | "key">,
    right: Pick<LibraryRow, "opened" | "modified" | "key">,
): number {
    if (left.opened !== undefined || right.opened !== undefined) {
        if (left.opened === undefined) return 1;
        if (right.opened === undefined) return -1;
        if (left.opened !== right.opened) return right.opened - left.opened;
    }
    return (
        right.modified - left.modified || (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
    );
}

export function projectLibrary(input: LibraryProjectionInput) {
    const {
        entries = [],
        collections = [],
        databases = [],
        conversions = [],
        recents = [],
        lastOpened = {},
    } = input;
    const join = joinLibraryCollections(entries, collections);
    const rows = new Map<string, LibraryRow>();
    const unread: UnreadableEntry[] = [];
    const collectUnread = (nodes: readonly Entry[]) => {
        for (const node of nodes) {
            if (node.type === "unreadable") unread.push(node);
            else if (node.type === "directory") collectUnread(node.children);
        }
    };
    collectUnread(entries);
    const opened = new Map(Object.entries(lastOpened));
    for (const recent of recents) {
        const key =
            "kind" in recent ? databaseHandleKey(recent.database) : fileWorkspaceKey(recent.handle);
        opened.set(key, Math.max(opened.get(key) ?? 0, recent.lastOpened));
    }
    const hiddenCollection = (collection: CollectionDescriptor) =>
        ["retired", "trashed", "preservedOriginal"].includes(collection.status) ||
        conversions.some((conversion) =>
            sameDatabaseHandle(conversion.targetDatabase, collection.database),
        );
    const knownFiles = new Set(
        collections
            .filter(
                (collection) =>
                    collection.status !== "preservedOriginal" && collection.status !== "retired",
            )
            .map((collection) => fileWorkspaceKey(collection.file)),
    );
    for (const file of join.files) {
        const key = fileWorkspaceKey(file.handle);
        if (!knownFiles.has(key))
            rows.set(key, {
                kind: "file",
                key,
                name: file.name,
                file,
                // Projection timestamps are milliseconds, while source file metadata keeps native Unix seconds.
                modified: file.lastModified * 1000,
                opened: opened.get(key),
            });
    }
    for (const recent of recents) {
        if ("kind" in recent) continue;
        const key = fileWorkspaceKey(recent.handle);
        if (!rows.has(key) && !knownFiles.has(key))
            rows.set(key, {
                kind: "file",
                key,
                name: recent.name,
                file: recent,
                modified: 0,
                opened: opened.get(key),
            });
    }
    for (const collection of collections) {
        if (hiddenCollection(collection)) continue;
        const fileKey = fileWorkspaceKey(collection.file);
        const databaseKey = collection.database ? databaseHandleKey(collection.database) : "";
        const times = [opened.get(fileKey), opened.get(databaseKey)].filter(
            (time): time is number => time !== undefined,
        );
        rows.set(`linked:${collection.id}`, {
            kind: "collection",
            key: `linked:${collection.id}`,
            name: collection.name,
            collection,
            modified:
                (join.files.find((file) => fileWorkspaceKey(file.handle) === fileKey)
                    ?.lastModified ?? 0) * 1000,
            opened: times.length ? Math.max(...times) : undefined,
        });
    }
    for (const database of standaloneDatabases(databases, conversions)) {
        const key = databaseHandleKey(database.file);
        rows.set(key, {
            kind: "database",
            key,
            name: databaseDisplayName(database),
            database,
            modified: 0,
            opened: opened.get(key),
        });
    }
    return {
        rows: [...rows.values()].sort(compareLibraryRows),
        unread,
        failedFiles: join.files.filter((file) => file.readError),
        listingError: input.listingError,
        databaseError: input.databaseError,
    };
}
