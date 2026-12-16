import type { DatabaseHandle, ExplorerBook } from "@/bindings";
import type {
    ComparisonSource,
    ExplorerFirstSource,
    ExplorerFurtherColumn,
    ExplorerOnlineSource,
} from "@/state/atoms";
import {
    isDatabaseComparisonSource,
    isOpeningBookSource,
    isPlayersComparisonSource,
    type PlayerEntry,
    type PlayersComparison,
} from "@/utils/pathCapabilities";
import { type PlayerDatabaseStatus, selectedPlayer, shownPlayers } from "@/state/explorerPlayers";
import { explorerBookKey, findExplorerBook } from "@/state/explorerBooks";
import { databaseHandleKey, type ManagedDatabaseInfo } from "@/utils/db";
import { databaseDisplayName } from "@/components/databases/databaseLookup";

/** Three columns in total: the first column, the opponent column when shown, and further columns. */
export const PREPARATION_BOARD_COLUMN_LIMIT = 3;

export type ComparisonState =
    | { kind: "none" }
    | { kind: "database"; database: DatabaseHandle; title: string }
    | { kind: "online"; source: ExplorerOnlineSource }
    | { kind: "book"; book: ExplorerBook }
    | { kind: "unreadable"; name: string }
    | {
          kind: "players";
          value: PlayersComparison;
          /** The tabs shown, in stored order (`shownPlayers`). */
          shown: PlayerEntry[];
          /** The searched tab (`selectedPlayer`). */
          selected: PlayerEntry;
      };

export type ShownFirstSource =
    | { kind: "local" }
    | { kind: "online"; source: ExplorerOnlineSource }
    | { kind: "book"; book: ExplorerBook };

/**
 * The tab's first source as it is shown. A stored book that is no longer listed shows the local
 * database, and so does every book on a tab pinned to a database; the stored choice stays.
 */
export function shownFirstSource({
    stored,
    books,
    pinned,
}: {
    stored: ExplorerFirstSource;
    books: readonly ExplorerBook[];
    pinned: boolean;
}): ShownFirstSource {
    if (stored === "local") return { kind: "local" };
    if (!isOpeningBookSource(stored)) return { kind: "online", source: stored };
    const book = pinned ? undefined : findExplorerBook(books, stored);
    return book ? { kind: "book", book } : { kind: "local" };
}

/** Whether a player tab's database is readable, listed but unreadable, or gone from the list. */
export function playerDatabaseStatus(
    databases: readonly ManagedDatabaseInfo[],
): (entry: PlayerEntry) => PlayerDatabaseStatus {
    return (entry) => {
        const key = databaseHandleKey(entry.database);
        const listed = databases.find((database) => databaseHandleKey(database.file) === key);
        if (!listed) return "unlisted";
        return listed.type === "success" ? "readable" : "unreadable";
    };
}

/**
 * Player tabs as a comparison: only tabs whose database is readable are shown, and one of them may
 * use the first column's own database (two players of the reference database is the common case).
 */
function playersState(
    value: PlayersComparison,
    databases: readonly ManagedDatabaseInfo[],
): ComparisonState {
    // Each shown tab carries the list's own handle, not the stored copy, like a database source.
    const shown = shownPlayers(value, playerDatabaseStatus(databases)).map((entry) => {
        const key = databaseHandleKey(entry.database);
        const listed = databases.find((database) => databaseHandleKey(database.file) === key);
        return listed ? { ...entry, database: listed.file } : entry;
    });
    const selected = selectedPlayer(shown, value.selected);
    return selected ? { kind: "players", value, shown, selected } : { kind: "none" };
}

function listedSource(
    candidate: DatabaseHandle,
    databases: readonly ManagedDatabaseInfo[],
): ComparisonState {
    const key = databaseHandleKey(candidate);
    const entry = databases.find((database) => databaseHandleKey(database.file) === key);
    if (!entry) return { kind: "none" };
    return entry.type === "success"
        ? { kind: "database", database: entry.file, title: databaseDisplayName(entry) }
        : { kind: "unreadable", name: databaseDisplayName(entry) };
}

/**
 * What a panel shows as its second source. An unpinned board compares against the app-wide
 * `stored` choice once its first source is set (a readable local database, or a Lichess source).
 * A tab pinned to a database compares against its own `pinnedComparison` and never against
 * `stored`. `databases` is `undefined` while the list is pending or failed. A Lichess second
 * source beside a Lichess first source does not depend on that list; a local source on either
 * side does. A book is shown while it is listed in `books`.
 */
export function comparisonState({
    first,
    pinned,
    primary,
    stored,
    pinnedComparison,
    databases,
    books,
}: {
    first: ShownFirstSource;
    pinned: boolean;
    primary: DatabaseHandle | null;
    stored: ComparisonSource;
    pinnedComparison: PlayersComparison | null;
    databases: readonly ManagedDatabaseInfo[] | undefined;
    books: readonly ExplorerBook[];
}): ComparisonState {
    if (pinned) {
        if (first.kind !== "local" || !primary || !pinnedComparison || !databases) {
            return { kind: "none" };
        }
        return playersState(pinnedComparison, databases);
    }

    const firstSet = first.kind !== "local" || primary !== null;
    if (!firstSet || stored == null) return { kind: "none" };

    if (isPlayersComparisonSource(stored)) {
        return databases ? playersState(stored, databases) : { kind: "none" };
    }

    if (isOpeningBookSource(stored)) {
        const book = findExplorerBook(books, stored);
        const isFirst =
            book && first.kind === "book" && explorerBookKey(first.book) === explorerBookKey(book);
        return book && !isFirst ? { kind: "book", book } : { kind: "none" };
    }

    if (!isDatabaseComparisonSource(stored)) {
        if (first.kind === "online" && first.source === stored) return { kind: "none" };
        return { kind: "online", source: stored };
    }

    if (!databases) return { kind: "none" };
    if (
        first.kind === "local" &&
        primary &&
        databaseHandleKey(stored) === databaseHandleKey(primary)
    ) {
        return { kind: "none" };
    }
    return listedSource(stored, databases);
}

export type ReferenceSourceState =
    | { kind: "none" }
    | { kind: "database"; database: DatabaseHandle; title: string };

/**
 * The reference database shown as a further source on a pinned tab. Unlike `comparisonState`, it
 * may be the same database as the primary one, and a missing or unreadable reference database
 * stays absent without an error.
 */
export function pinnedReferenceState({
    pinned,
    primary,
    reference,
    databases,
}: {
    pinned: boolean;
    primary: DatabaseHandle | null;
    reference: DatabaseHandle | null;
    databases: readonly ManagedDatabaseInfo[] | undefined;
}): ReferenceSourceState {
    if (!pinned || !primary || !reference || !databases) {
        return { kind: "none" };
    }
    const key = databaseHandleKey(reference);
    const entry = databases.find((database) => databaseHandleKey(database.file) === key);
    if (!entry || entry.type !== "success") return { kind: "none" };
    return { kind: "database", database: entry.file, title: databaseDisplayName(entry) };
}

export type ShownFurtherColumn =
    | { id: "reference"; database: DatabaseHandle; title: string }
    | { id: ExplorerOnlineSource };

const FURTHER_COLUMN_IDS: readonly ExplorerFurtherColumn[] = ["reference", "lch_all", "lch_master"];

function occupiedColumnCount(comparisonShown: boolean, furtherShown: number): number {
    return 1 + (comparisonShown ? 1 : 0) + furtherShown;
}

/**
 * Further columns that can be shown, in list order, never beyond three columns in total. The
 * reference database appears only while it is readable; each Lichess source is always showable.
 */
export function shownFurtherColumns({
    columns,
    pinned,
    primary,
    comparisonShown,
    reference,
    databases,
}: {
    columns: readonly ExplorerFurtherColumn[];
    pinned: boolean;
    primary: DatabaseHandle | null;
    comparisonShown: boolean;
    reference: DatabaseHandle | null;
    databases: readonly ManagedDatabaseInfo[] | undefined;
}): ShownFurtherColumn[] {
    if (!pinned || !primary) return [];
    const shown: ShownFurtherColumn[] = [];
    for (const id of columns) {
        if (occupiedColumnCount(comparisonShown, shown.length) >= PREPARATION_BOARD_COLUMN_LIMIT) {
            break;
        }
        if (id === "reference") {
            const source = pinnedReferenceState({
                pinned: true,
                primary,
                reference,
                databases,
            });
            if (source.kind === "database") {
                shown.push({
                    id: "reference",
                    database: source.database,
                    title: source.title,
                });
            }
            continue;
        }
        shown.push({ id });
    }
    return shown;
}

/**
 * Adds a further column after dropping list entries that are not shown, so an unreadable
 * reference database does not reappear as a fourth column once it becomes readable.
 */
export function addFurtherColumn(
    columns: readonly ExplorerFurtherColumn[],
    add: ExplorerFurtherColumn,
    context: {
        pinned: boolean;
        primary: DatabaseHandle | null;
        comparisonShown: boolean;
        reference: DatabaseHandle | null;
        databases: readonly ManagedDatabaseInfo[] | undefined;
    },
): ExplorerFurtherColumn[] {
    const shownIds = shownFurtherColumns({ columns, ...context }).map((column) => column.id);
    const kept = columns.filter((id) => shownIds.includes(id));
    if (kept.includes(add)) return kept;
    const next = [...kept, add];
    if (shownFurtherColumns({ columns: next, ...context }).length > shownIds.length) return next;
    return kept;
}

/** Further sources not yet shown, while fewer than three columns are shown. */
export function furtherColumnChoices(
    columns: readonly ExplorerFurtherColumn[],
    context: {
        pinned: boolean;
        primary: DatabaseHandle | null;
        comparisonShown: boolean;
        reference: DatabaseHandle | null;
        databases: readonly ManagedDatabaseInfo[] | undefined;
    },
): ExplorerFurtherColumn[] {
    const shown = shownFurtherColumns({ columns, ...context });
    if (
        occupiedColumnCount(context.comparisonShown, shown.length) >= PREPARATION_BOARD_COLUMN_LIMIT
    ) {
        return [];
    }
    const shownIds = new Set(shown.map((column) => column.id));
    return FURTHER_COLUMN_IDS.filter((id) => {
        if (shownIds.has(id)) return false;
        if (id !== "reference") return true;
        return (
            pinnedReferenceState({
                pinned: true,
                primary: context.primary,
                reference: context.reference,
                databases: context.databases,
            }).kind === "database"
        );
    });
}
