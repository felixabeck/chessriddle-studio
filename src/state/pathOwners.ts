import equal from "fast-deep-equal";
import { z } from "zod";
import type { PathOwnerFamily, PathRef, StartupPathOwners } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { isDatabaseRecent, recentFileSchema } from "./recentFiles";
import { EXPLORER_BOOKS_KEY, explorerBooksSchema } from "./explorerBooks";
import { explorerFilterOwnersSchema } from "./explorerFilters";
import { gameListSortOwnersSchema } from "./gameListSort";
import { parseDatabaseGameOpenedKey, storedLastOpenedOwnersSchema } from "./lastOpened";
import { decodeCompressedOrJson } from "./store/debouncedStorage";
import { RECENT_BOOKS_KEY, recentBooksSchema } from "./recentBooks";
import { PAGE_TABS_STORAGE_KEY } from "./pageTabs";
import {
    EXPANDED_DIRECTORIES_STORAGE_KEY,
    parseExpandedDirectoriesValue,
    repairExpandedDirectoriesAtStartup,
} from "./expandedDirectories";
import { tabSchema } from "./workspaceTypes";
import { reportPreferenceStorageFailure } from "./utils";
import { reportPersistError } from "./persistError";
import {
    comparisonSourceSchema,
    databaseHandleSchema,
    fileWorkspaceHandleSchema,
    fileWorkspaceKey,
    isDatabaseComparisonSource,
    isPlayersComparisonSource,
    openingBookHandleSchema,
    pathRefKey,
    pathRefSchema,
} from "@/utils/pathCapabilities";
import {
    collectOriginalEngineOwnerSnapshot,
    reconcileStartupEngineAttachments,
} from "./engineOwnerStorage";
import {
    ensurePracticeMigration,
    listPracticeDecks,
    reportPracticeInventoryAnomalies,
    retireMigratedLegacyDeckKeysFromBrowser,
    scanLegacyPracticeDeckKeys,
    type PracticeLegacyDeckScan,
} from "./practiceStorage";

type StorageRead = { present: false } | { present: true; value: unknown } | { failed: true };

function readJson(storage: Storage, key: string): StorageRead {
    try {
        const raw = storage.getItem(key);
        if (raw === null) return { present: false };
        return { present: true, value: JSON.parse(raw) as unknown };
    } catch {
        return { failed: true };
    }
}

function readCompressed(storage: Storage, key: string): StorageRead {
    try {
        const raw = storage.getItem(key);
        if (raw === null) return { present: false };
        const value = decodeCompressedOrJson(raw);
        return value === null ? { failed: true } : { present: true, value };
    } catch {
        return { failed: true };
    }
}

function collectOne<T>(
    read: StorageRead,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    consume: (value: T) => void,
): boolean {
    if ("failed" in read) return false;
    if (!read.present) return true;
    const parsed = schema.safeParse(read.value);
    if (!parsed.success || !equal(read.value, parsed.data)) return false;
    consume(parsed.data);
    return true;
}

type OriginalOwnerSnapshots = {
    pathOwners: StartupPathOwners;
    engineAttachmentIds: PathRef[] | null;
};

function collectOriginalSnapshots(local?: Storage, session?: Storage): OriginalOwnerSnapshots {
    const ids = new Set<string>();
    const trusted = new Set<PathOwnerFamily>();
    const trust = (family: PathOwnerFamily, ok: boolean) => {
        if (ok) trusted.add(family);
    };

    try {
        local ??= globalThis.localStorage;
        session ??= globalThis.sessionStorage;
    } catch {
        return {
            pathOwners: { retainedIds: [], trustedFamilies: [] },
            engineAttachmentIds: null,
        };
    }

    trust(
        "downloadDestination",
        collectOne(
            readJson(local, "download-destination-capability"),
            pathRefSchema.nullable(),
            (value) => value && ids.add(pathRefKey(value)),
        ),
    );
    let currentWorkspaceId: string | null = null;
    const fileWorkspaceReadable = collectOne(
        readJson(local, "file-workspace"),
        fileWorkspaceHandleSchema.nullable(),
        (value) => {
            if (!value) return;
            currentWorkspaceId = fileWorkspaceKey(value);
            ids.add(pathRefKey(value.id));
        },
    );
    trust("fileWorkspace", fileWorkspaceReadable);
    const recentReadable = collectOne(
        readJson(local, "recent-files"),
        z.array(recentFileSchema),
        (values) =>
            values.forEach((entry) =>
                ids.add(pathRefKey(isDatabaseRecent(entry) ? entry.database.id : entry.handle.id)),
            ),
    );
    // The game list marks and lands on a database's last opened game from these keys, so their
    // databases stay alive like recent ones. An unreadable record withholds the purge.
    const lastOpenedReadable = collectOne(
        readCompressed(local, "last-opened"),
        storedLastOpenedOwnersSchema,
        (record) =>
            Object.keys(record.items).forEach((key) => {
                const game = parseDatabaseGameOpenedKey(key);
                if (game) ids.add(game.database);
            }),
    );
    // A recent book opens again without the picker, so its file's capability outlives its tab.
    const recentBooksReadable = collectOne(
        readJson(local, RECENT_BOOKS_KEY),
        recentBooksSchema,
        (books) => books.forEach((book) => ids.add(pathRefKey(book.handle.id))),
    );
    trust("recentFiles", recentReadable && lastOpenedReadable && recentBooksReadable);
    // The explorer's comparison database and saved filters own database ids like the reference
    // does. They share its family, so an unreadable value of any of the three keys withholds the
    // purge of database capabilities.
    const referenceReadable = collectOne(
        readJson(local, "reference-database"),
        databaseHandleSchema.nullable(),
        (value) => value && ids.add(pathRefKey(value.id)),
    );
    const explorerFiltersReadable = collectOne(
        readJson(local, "explorer-database-filters"),
        explorerFilterOwnersSchema,
        (entries) => entries.forEach((entry) => ids.add(entry.database)),
    );
    const comparisonReadable = collectOne(
        readJson(local, "comparison-database"),
        comparisonSourceSchema,
        (value) => {
            if (isDatabaseComparisonSource(value)) ids.add(pathRefKey(value.id));
            // Every player tab's database, shown or hidden.
            if (isPlayersComparisonSource(value)) {
                value.entries.forEach((entry) => ids.add(pathRefKey(entry.database.id)));
            }
        },
    );
    // A remembered game-list sort keeps its database's id too, or the next start would mint the
    // database a new id and the sort would no longer find it.
    const gameListSortsReadable = collectOne(
        readJson(local, "database-game-sort"),
        gameListSortOwnersSchema,
        (entries) => entries.forEach((entry) => ids.add(entry.database)),
    );
    trust(
        "referenceDatabase",
        referenceReadable && comparisonReadable && explorerFiltersReadable && gameListSortsReadable,
    );
    trust(
        "puzzleDatabase",
        collectOne(
            readJson(local, "puzzle-db"),
            pathRefSchema.nullable(),
            (value) => value && ids.add(pathRefKey(value)),
        ),
    );
    // Play's book and the explorer's list share the family: an unreadable value of either key
    // withholds the purge.
    const gameBookReadable = collectOne(
        readJson(local, "game-opening-book-handle"),
        openingBookHandleSchema.nullable(),
        (value) => value && ids.add(pathRefKey(value.id)),
    );
    const explorerBooksReadable = collectOne(
        readJson(local, EXPLORER_BOOKS_KEY),
        explorerBooksSchema,
        (books) => books.forEach((book) => ids.add(pathRefKey(book.handle.id))),
    );
    trust("openingBook", gameBookReadable && explorerBooksReadable);

    const engineOwners = collectOriginalEngineOwnerSnapshot(local);
    engineOwners.capabilityIds.forEach((id) => ids.add(id));
    trust("engines", engineOwners.trusted);

    const workspaceSchema = z.object({ tabs: z.array(tabSchema) }).passthrough();
    const tabsSchema = z.array(tabSchema);
    const consumeTabs = (tabs: z.output<typeof tabsSchema>) => {
        for (const tab of tabs) {
            if (
                tab.gameOrigin.kind === "file" ||
                tab.gameOrigin.kind === "temp_file" ||
                tab.gameOrigin.kind === "fileDraft" ||
                tab.gameOrigin.kind === "repertoireTree"
            ) {
                ids.add(pathRefKey(tab.gameOrigin.file.handle.id));
            } else if (
                tab.gameOrigin.kind === "database" ||
                tab.gameOrigin.kind === "databaseDraft"
            ) {
                ids.add(pathRefKey(tab.gameOrigin.database.id));
            }
            if (tab.explorer?.pinned) {
                ids.add(pathRefKey(tab.explorer.pinned.id));
            }
            const comparison = tab.explorer?.comparison;
            if (comparison && "kind" in comparison) {
                comparison.entries.forEach((entry) => ids.add(pathRefKey(entry.database.id)));
            } else if (comparison) {
                ids.add(pathRefKey(comparison.database.id));
            }
            if (tab.book) {
                ids.add(pathRefKey(tab.book.handle.id));
            }
        }
    };
    let workspaceTrusted = collectOne(
        readCompressed(session, "workspace"),
        workspaceSchema,
        (value) => consumeTabs(value.tabs),
    );
    workspaceTrusted =
        collectOne(readCompressed(session, "tabs"), tabsSchema, consumeTabs) && workspaceTrusted;
    trust("sessionWorkspace", workspaceTrusted);

    const expandedDirectoriesRead = readCompressed(session, EXPANDED_DIRECTORIES_STORAGE_KEY);
    let expandedDirectoriesTrusted = false;
    if (fileWorkspaceReadable && !("failed" in expandedDirectoriesRead)) {
        if (!expandedDirectoriesRead.present) {
            expandedDirectoriesTrusted = true;
        } else {
            const parsed = parseExpandedDirectoriesValue(expandedDirectoriesRead.value);
            if (parsed.kind === "record") {
                expandedDirectoriesTrusted = true;
                if (
                    currentWorkspaceId !== null &&
                    parsed.record.workspaceId === currentWorkspaceId
                ) {
                    parsed.ids.forEach((id) => ids.add(id));
                }
            }
        }
    }
    trust("expandedDirectories", expandedDirectoriesTrusted);
    // Database tabs live in the page tabs value. The reader never transforms (so a value it cannot
    // read whole leaves the family untrusted and native keeps every capability); an older list of
    // page ids holds no database.
    trust(
        "databaseView",
        collectOne(
            readCompressed(session, PAGE_TABS_STORAGE_KEY),
            z.union([
                z.array(z.string()),
                z
                    .object({
                        pages: z.array(z.unknown()),
                        databases: z.array(
                            z.object({ database: databaseHandleSchema }).passthrough(),
                        ),
                    })
                    .passthrough(),
            ]),
            (value) => {
                if (Array.isArray(value)) return;
                for (const record of value.databases) ids.add(pathRefKey(record.database.id));
            },
        ),
    );

    return {
        pathOwners: {
            retainedIds: [...ids].sort().map((id) => ({ id })),
            trustedFamilies: [...trusted].sort(),
        },
        engineAttachmentIds: engineOwners.attachmentIds?.map((id) => ({ id })) ?? null,
    };
}

export function collectOriginalPathOwners(local?: Storage, session?: Storage): StartupPathOwners {
    const snapshots = collectOriginalSnapshots(local, session).pathOwners;
    const scan = scanLegacyPracticeDeckKeys(local);
    const retainedIds = new Set(snapshots.retainedIds.map(({ id }) => id));
    scan.keys.forEach(({ identity }) => retainedIds.add(identity.file));
    return {
        retainedIds: [...retainedIds].sort().map((id) => ({ id })),
        trustedFamilies: scan.trusted
            ? [...new Set([...snapshots.trustedFamilies, "practiceDeck" as const])].sort()
            : snapshots.trustedFamilies,
    };
}

let originalSnapshots: OriginalOwnerSnapshots | undefined;

/** Capture original authority once, before any repair can replace its evidence. */
export function initializeOriginalPathOwners(): OriginalOwnerSnapshots {
    if (!originalSnapshots) {
        originalSnapshots = collectOriginalSnapshots();
        try {
            repairExpandedDirectoriesAtStartup(globalThis.sessionStorage);
        } catch (cause) {
            reportPreferenceStorageFailure("read", cause);
        }
    }
    return originalSnapshots;
}

let initialization: Promise<void> | undefined;
let legacyDeckScanComplete = false;

export function startupLegacyDeckScanComplete(): boolean {
    return legacyDeckScanComplete;
}

export function initializePathOwners(): Promise<void> {
    const {
        pathOwners: originalPathOwnersSnapshot,
        engineAttachmentIds: originalEngineAttachmentIds,
    } = initializeOriginalPathOwners();
    if (!initialization) {
        initialization = (async () => {
            const migration = await ensurePracticeMigration();

            let inventory: Awaited<ReturnType<typeof listPracticeDecks>> | null = null;
            let inventoryTrusted = true;
            try {
                inventory = await listPracticeDecks();
                reportPracticeInventoryAnomalies(inventory);
            } catch {
                inventoryTrusted = false;
            }
            const scan: PracticeLegacyDeckScan = scanLegacyPracticeDeckKeys();
            legacyDeckScanComplete = scan.complete;
            const retainedIds = new Set(originalPathOwnersSnapshot.retainedIds.map(({ id }) => id));
            inventory?.decks.forEach(({ fileId }) => retainedIds.add(fileId));
            // A repertoire file's own deck (f-20261212-09) keeps its file's capability as well.
            inventory?.fileDecks.forEach(({ fileId }) => retainedIds.add(fileId));
            inventory?.anomalies.forEach((anomaly) => {
                if (
                    (anomaly.kind === "OrphanShard" ||
                        anomaly.kind === "DamagedDeck" ||
                        anomaly.kind === "Unreadable") &&
                    anomaly.fileId
                ) {
                    retainedIds.add(anomaly.fileId);
                }
            });
            scan.keys.forEach(({ identity }) => retainedIds.add(identity.file));

            const trustedFamilies = new Set(originalPathOwnersSnapshot.trustedFamilies);
            if (inventoryTrusted && scan.trusted && inventory && inventory.anomalies.length === 0) {
                trustedFamilies.add("practiceDeck");
            }
            const owners = tauri.reconcileStartupPathOwners({
                retainedIds: [...retainedIds].sort().map((id) => ({ id })),
                trustedFamilies: [...trustedFamilies].sort(),
            });
            await reconcileStartupEngineAttachments(originalEngineAttachmentIds, owners);
            try {
                if (scan.complete) retireMigratedLegacyDeckKeysFromBrowser(migration.outcomes);
            } catch (error) {
                reportPersistError(error);
            }
        })();
    }
    const current = initialization;
    return current;
}

export function resetPathOwnerInitializationForTests() {
    initialization = undefined;
    legacyDeckScanComplete = false;
}
