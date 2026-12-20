import { z } from "zod";
import type { GameSort, SortDirection } from "@/bindings";
import { databaseKeyedEntriesSchema, databaseKeyedOwnersSchema } from "./databaseKeyedEntries";
import { MAX_DATABASE_KEY_LENGTH } from "./explorerFilters";

/** The sort a database's game list opens with, as the user last chose it in the Games tab. */
export type GameListSort = { sort: GameSort; direction: SortDirection };

export type GameListSortEntry = { database: string } & GameListSort;

/** Remembered sorts are bounded; the database whose sort changed longest ago goes first. */
export const MAX_GAME_LIST_SORT_DATABASES = 200;

/** The sorts the Games tab's columns can set; any other stored value is dropped on read. */
export const GAME_LIST_SORTS = [
    "id",
    "date",
    "whiteElo",
    "blackElo",
    "plyCount",
    "white",
    "black",
    "result",
    "event",
    "site",
    "round",
    "timeControl",
] as const satisfies readonly GameSort[];

export function isGameListSort(sort: GameSort): sort is (typeof GAME_LIST_SORTS)[number] {
    return (GAME_LIST_SORTS as readonly GameSort[]).includes(sort);
}

const entrySchema = z
    .object({
        database: z.string().min(1).max(MAX_DATABASE_KEY_LENGTH),
        sort: z.enum(GAME_LIST_SORTS),
        direction: z.enum(["asc", "desc"]),
    })
    .strict();

export const gameListSortEntriesSchema = databaseKeyedEntriesSchema<GameListSortEntry>(
    entrySchema,
    MAX_GAME_LIST_SORT_DATABASES,
);

/** The database ids the remembered sorts own, for the startup path-owner snapshot. */
export const gameListSortOwnersSchema = databaseKeyedOwnersSchema;

export function gameListSortFor(
    entries: readonly GameListSortEntry[],
    database: string,
): GameListSort | undefined {
    const entry = entries.find((item) => item.database === database);
    return entry && { sort: entry.sort, direction: entry.direction };
}

/** Stores one database's sort as the most recently changed entry. */
export function withGameListSort(
    entries: readonly GameListSortEntry[],
    database: string,
    sort: GameListSort,
): GameListSortEntry[] {
    const current = entries.find((entry) => entry.database === database);
    if (current && current.sort === sort.sort && current.direction === sort.direction) {
        return entries as GameListSortEntry[];
    }
    return [
        ...entries.filter((entry) => entry.database !== database),
        { database, sort: sort.sort, direction: sort.direction },
    ].slice(-MAX_GAME_LIST_SORT_DATABASES);
}

/** Returns `entries` itself when it holds no sort for `database`. */
export function withoutGameListSort(
    entries: readonly GameListSortEntry[],
    database: string,
): GameListSortEntry[] {
    return entries.some((entry) => entry.database === database)
        ? entries.filter((entry) => entry.database !== database)
        : (entries as GameListSortEntry[]);
}

/**
 * Database `from` was replaced by `to`: its sort follows in place, replacing any sort `to` had.
 * Returns `entries` itself when it holds no sort for `from`.
 */
export function replaceGameListSortDatabase(
    entries: readonly GameListSortEntry[],
    from: string,
    to: string,
): GameListSortEntry[] {
    if (from === to || !entries.some((entry) => entry.database === from)) {
        return entries as GameListSortEntry[];
    }
    return entries
        .filter((entry) => entry.database !== to)
        .map((entry) => (entry.database === from ? { ...entry, database: to } : entry));
}
