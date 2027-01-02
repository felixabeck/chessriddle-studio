/** Database choices of the explorer and puzzle pages, and account workflow state. */
import type { SetStateAction } from "react";
import { atom, type Getter } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import type {
    DatabaseHandle,
    CollectionDescriptor,
    ExplorerBook,
    FileWorkspaceHandle,
    OpeningBookHandle,
    PathRef,
} from "@/bindings";
import { EXPLORER_BOOKS_KEY, explorerBookKey, explorerBooksSchema } from "../explorerBooks";
import {
    type ExplorerFilterEntry,
    type ExplorerFilters,
    explorerFilterEntriesSchema,
    explorerFiltersFor,
    replaceExplorerFilterDatabase,
    withExplorerFilters,
    withoutExplorerFilters,
} from "../explorerFilters";
import {
    type GameListSort,
    type GameListSortEntry,
    gameListSortFor,
    gameListSortEntriesSchema,
    replaceGameListSortDatabase,
    withGameListSort,
    withoutGameListSort,
} from "../gameListSort";
import { withoutPlayerDatabase } from "../explorerPlayers";
import { replaceLastOpenedDatabase, withoutLastOpenedDatabase } from "../lastOpened";
import { type OpponentLink, opponentLinksSchema } from "../opponentLinks";
import {
    fileWorkspaceHandleSchema,
    databaseHandleSchema,
    comparisonSourceSchema,
    comparisonSourceReadSchema,
    type ComparisonSource,
    isDatabaseComparisonSource,
    isOpeningBookSource,
    isPlayersComparisonSource,
    fileWorkspaceKey,
    capabilityKey,
    pathRefSchema,
} from "../../utils/pathCapabilities";
import { createZodStorage, initializeBeforeUse } from "../utils";
import { fileWorkspaceAtom } from "./directories";
import { lastOpenedAtom } from "./recentFiles";
import { documentPreferences, initializeRendererState } from "./rendererState";

// Read at document initialization like the explorer's other database choices, so a write that
// follows a replaced database sees the stored reference although no consumer has mounted it.
const storedReferenceDbAtom = documentPreferences.atomWithStorage<DatabaseHandle | null>(
    "reference-database",
    null,
    createZodStorage(databaseHandleSchema.nullable(), localStorage),
);

const referenceCollectionOwnerAtom = documentPreferences.atomWithStorage(
    "reference-collection-owner",
    null as {
        database: DatabaseHandle;
        workspace: FileWorkspaceHandle;
        collection: string;
    } | null,
    createZodStorage(
        z
            .object({
                database: databaseHandleSchema,
                workspace: fileWorkspaceHandleSchema,
                collection: z.string().uuid(),
            })
            .nullable(),
        localStorage,
    ),
);

export const referenceDbAtom = atom(
    (get) => get(storedReferenceDbAtom),
    (get, set, update: SetStateAction<DatabaseHandle | null>) => {
        const previous = get(storedReferenceDbAtom);
        const next = typeof update === "function" ? update(previous) : update;
        if (previous?.id.id !== next?.id.id) set(referenceCollectionOwnerAtom, null);
        set(storedReferenceDbAtom, next);
    },
);

/** Retain one selected collection owner across reloads, so only its removal clears the preference. */
export const reconcileReferenceCollectionAtom = atom(
    null,
    (
        get,
        set,
        listing: {
            workspace: FileWorkspaceHandle | null;
            reference: DatabaseHandle | null;
            collections: readonly CollectionDescriptor[];
        },
    ) => {
        const reference = get(referenceDbAtom);
        const workspace = get(fileWorkspaceAtom);
        if (
            !reference ||
            !workspace ||
            reference.id.id !== listing.reference?.id.id ||
            fileWorkspaceKey(workspace) !==
                (listing.workspace ? fileWorkspaceKey(listing.workspace) : null)
        )
            return;
        const collection = listing.collections.find(
            (item) =>
                item.database?.id.id === reference.id.id ||
                item.retiredDatabase?.id.id === reference.id.id,
        );
        const owner = get(referenceCollectionOwnerAtom);
        if (collection) {
            if (
                owner?.collection !== collection.id ||
                owner.database.id.id !== reference.id.id ||
                fileWorkspaceKey(owner.workspace) !== fileWorkspaceKey(workspace)
            ) {
                set(referenceCollectionOwnerAtom, {
                    database: reference,
                    workspace,
                    collection: collection.id,
                });
            }
            return;
        }
        if (
            owner?.database.id.id === reference.id.id &&
            fileWorkspaceKey(owner.workspace) === fileWorkspaceKey(workspace) &&
            !listing.collections.some((item) => item.id === owner.collection)
        )
            set(referenceDbAtom, null);
    },
);

/**
 * The board explorer's saved filters per local database, keyed by the opaque database id. The
 * Databases page and the player opening tree do not read them.
 */
export const explorerDatabaseFiltersAtom = documentPreferences.atomWithStorage<
    ExplorerFilterEntry[]
>(
    // Read once at document initialization, so a write from a page that never mounted the
    // explorer still starts from the stored list.
    "explorer-database-filters",
    [],
    createZodStorage(explorerFilterEntriesSchema, localStorage),
);

/**
 * The online accounts linked to database players, least recently changed first. A link names its
 * player and its database file by value; both are matched against what a database lists whenever
 * they are read, so nothing here keeps a path capability alive.
 */
export const opponentLinksAtom = documentPreferences.atomWithStorage<OpponentLink[]>(
    "opponent-links",
    [],
    createZodStorage(opponentLinksSchema, localStorage),
);

/** Running downloads of online games by link id, each with its ticket once the import has one. */
export const opponentImportsAtom = atom<ReadonlyMap<string, string | null>>(new Map());

export type { ComparisonSource };
export {
    comparisonSourceSchema,
    isDatabaseComparisonSource,
    isOpeningBookSource,
    isPlayersComparisonSource,
};

/**
 * The app-wide second source of the board explorer, shown beside the first column. What a panel
 * shows is derived from it on read; the stored choice is never reset by that derivation. A handle
 * and `null` keep their present shape; player tabs are read leniently (a bad tab drops alone); a
 * value that does not parse becomes `null`.
 */
export const comparisonDbAtom = documentPreferences.atomWithStorage<ComparisonSource>(
    "comparison-database",
    null,
    createZodStorage(comparisonSourceReadSchema, localStorage),
);

/** The ChessBase opening books the board explorer offers on every tab. */
export const explorerBooksAtom = documentPreferences.atomWithStorage<ExplorerBook[]>(
    EXPLORER_BOOKS_KEY,
    [],
    createZodStorage(explorerBooksSchema, localStorage),
);

/**
 * Takes a book off the explorer's list and out of the app-wide second source. A tab that still
 * names it shows its database again (`shownFirstSource`). The file stays where it is.
 */
export const removeExplorerBookAtom = atom(null, (get, set, book: OpeningBookHandle) => {
    const key = capabilityKey(book);
    set(
        explorerBooksAtom,
        get(explorerBooksAtom).filter((entry) => explorerBookKey(entry) !== key),
    );
    const comparison = get(comparisonDbAtom);
    if (isOpeningBookSource(comparison) && capabilityKey(comparison) === key) {
        set(comparisonDbAtom, null);
    }
});

export const setExplorerFiltersAtom = atom(
    null,
    (get, set, change: { database: DatabaseHandle; update: SetStateAction<ExplorerFilters> }) => {
        const entries = get(explorerDatabaseFiltersAtom);
        const key = capabilityKey(change.database);
        const next =
            typeof change.update === "function"
                ? change.update(explorerFiltersFor(entries, key))
                : change.update;
        set(explorerDatabaseFiltersAtom, withExplorerFilters(entries, key, next));
    },
);

/**
 * The Games tab's sort per database, as the user last set it, keyed by the opaque database id.
 * Each key is reported at start as an owner of its database (`src/state/pathOwners.ts`), which keeps
 * the database's id and so the sort. A database whose id is gone opens in file order.
 */
export const gameListSortsAtom = documentPreferences.atomWithStorage<GameListSortEntry[]>(
    "database-game-sort",
    [],
    createZodStorage(gameListSortEntriesSchema, localStorage),
);

/** Database `from` was replaced by `to`: every stored choice keyed on it follows. */
export const replaceExplorerDatabaseAtom = atom(
    null,
    (get, set, change: { from: DatabaseHandle; to: DatabaseHandle }) => {
        const from = capabilityKey(change.from);
        const to = capabilityKey(change.to);
        if (from === to) return;
        const entries = get(explorerDatabaseFiltersAtom);
        if (entries.some((entry) => entry.database === from)) {
            set(explorerDatabaseFiltersAtom, replaceExplorerFilterDatabase(entries, from, to));
        }
        const sorts = get(gameListSortsAtom);
        const movedSorts = replaceGameListSortDatabase(sorts, from, to);
        if (movedSorts !== sorts) set(gameListSortsAtom, movedSorts);
        // The game list's last opened game of the database follows its new handle.
        const lastOpened = get(lastOpenedAtom);
        const movedLastOpened = replaceLastOpenedDatabase(lastOpened, from, to);
        if (movedLastOpened !== lastOpened) set(lastOpenedAtom, movedLastOpened);
        const reference = get(referenceDbAtom);
        if (reference && capabilityKey(reference) === from) set(referenceDbAtom, change.to);
        const comparison = get(comparisonDbAtom);
        if (isDatabaseComparisonSource(comparison) && capabilityKey(comparison) === from) {
            set(comparisonDbAtom, change.to);
        }
        // Player ids are database-local: tabs of the replaced database go instead of following.
        if (isPlayersComparisonSource(comparison)) {
            const kept = withoutPlayerDatabase(comparison, from);
            if (kept !== comparison) set(comparisonDbAtom, kept);
        }
    },
);

/** A deleted database keeps no stored explorer choice, game-list sort, last-opened time or game keys. */
export const forgetExplorerDatabaseAtom = atom(null, (get, set, database: DatabaseHandle) => {
    const key = capabilityKey(database);
    const entries = get(explorerDatabaseFiltersAtom);
    if (entries.some((entry) => entry.database === key)) {
        set(explorerDatabaseFiltersAtom, withoutExplorerFilters(entries, key));
    }
    const comparison = get(comparisonDbAtom);
    if (isDatabaseComparisonSource(comparison) && capabilityKey(comparison) === key) {
        set(comparisonDbAtom, null);
    }
    if (isPlayersComparisonSource(comparison)) {
        const kept = withoutPlayerDatabase(comparison, key);
        if (kept !== comparison) set(comparisonDbAtom, kept);
    }
    const sorts = get(gameListSortsAtom);
    const remainingSorts = withoutGameListSort(sorts, key);
    if (remainingSorts !== sorts) set(gameListSortsAtom, remainingSorts);
    // Its last-opened keys would otherwise keep the deleted database's path alive at startup.
    const lastOpened = get(lastOpenedAtom);
    const remaining = withoutLastOpenedDatabase(lastOpened, key);
    if (remaining !== lastOpened) set(lastOpenedAtom, remaining);
});

/** The stored choices naming one database that a new copy of it can take over. */
export type DatabaseChoices = {
    reference: boolean;
    comparison: boolean;
    filters: ExplorerFilters | undefined;
    sort: GameListSort | undefined;
};

/** Reads the choices that name `database`, before an update deletes it. */
export function readDatabaseChoices(get: Getter, database: DatabaseHandle): DatabaseChoices {
    const key = capabilityKey(database);
    const reference = get(referenceDbAtom);
    const comparison = get(comparisonDbAtom);
    return {
        reference: reference !== null && capabilityKey(reference) === key,
        comparison: isDatabaseComparisonSource(comparison) && capabilityKey(comparison) === key,
        filters: get(explorerDatabaseFiltersAtom).find((entry) => entry.database === key)?.filters,
        sort: gameListSortFor(get(gameListSortsAtom), key),
    };
}

/**
 * Gives choices read earlier to the copy that replaced their database; whatever was chosen meanwhile
 * wins. Player and game ids are local to the old copy, so the filtered player, player tabs and
 * last-opened games do not follow.
 */
export const restoreDatabaseChoicesAtom = atom(
    null,
    (get, set, change: { choices: DatabaseChoices; database: DatabaseHandle }) => {
        const { choices, database } = change;
        const key = capabilityKey(database);
        if (choices.reference && get(referenceDbAtom) === null) set(referenceDbAtom, database);
        if (choices.comparison && get(comparisonDbAtom) === null) set(comparisonDbAtom, database);
        const filters = get(explorerDatabaseFiltersAtom);
        if (choices.filters && !filters.some((entry) => entry.database === key)) {
            set(
                explorerDatabaseFiltersAtom,
                withExplorerFilters(filters, key, { ...choices.filters, player: null }),
            );
        }
        const sorts = get(gameListSortsAtom);
        if (choices.sort && !gameListSortFor(sorts, key)) {
            set(gameListSortsAtom, withGameListSort(sorts, key, choices.sort));
        }
    },
);

export const selectedPuzzleDbAtom = initializeBeforeUse(
    atomWithStorage<PathRef | null>(
        "puzzle-db",
        null,
        createZodStorage(pathRefSchema.nullable(), localStorage),
    ),
    initializeRendererState,
);
/** In-memory invalidation signal shared by Settings, the local picker, and Puzzle tabs. */
export const puzzleWorkspaceGenerationAtom = atom(0);

/** In-memory only: account keys mapped to their pending download ticket; owned by AccountCard's download action. */
export const accountDownloadsInFlightAtom = atom<ReadonlyMap<string, string | null>>(new Map());

/**
 * In-memory only: account keys whose current download was started from this card while the
 * account's database was known to be empty. Absent keys show count only. Owned by AccountCard's
 * download action and cleared on every exit path.
 */
export const accountDownloadsStartedEmptyAtom = atom<ReadonlySet<string>>(new Set<string>());

/** Native account workflows survive the document's in-memory download tickets. */
export const accountCompletionsAtom = atom<
    ReadonlyMap<string, import("@/bindings").AccountCompletion>
>(new Map());
