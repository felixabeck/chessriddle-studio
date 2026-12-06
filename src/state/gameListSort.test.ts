import { describe, expect, test } from "vitest";
import {
    type GameListSortEntry,
    gameListSortEntriesSchema,
    gameListSortFor,
    isGameListSort,
    MAX_GAME_LIST_SORT_DATABASES,
    replaceGameListSortDatabase,
    withGameListSort,
    withoutGameListSort,
} from "./gameListSort";

describe("remembered game-list sorts", () => {
    test("parse element by element: an invalid or repeated element goes, the rest stays", () => {
        const stored = [
            { database: "a", sort: "date", direction: "desc" },
            { database: "b", sort: "newest", direction: "desc" },
            { database: "c", sort: "white", direction: "sideways" },
            { database: "a", sort: "white", direction: "asc" },
            { database: "d", sort: "event", direction: "asc", extra: true },
            "not an entry",
            { database: "e", sort: "round", direction: "asc" },
        ];
        expect(gameListSortEntriesSchema.parse(stored)).toEqual([
            { database: "a", sort: "date", direction: "desc" },
            { database: "e", sort: "round", direction: "asc" },
        ]);
        expect(gameListSortEntriesSchema.parse({ a: 1 })).toEqual([]);
    });

    test("a valid stored list parses to itself", () => {
        const stored = [
            { database: "a", sort: "date", direction: "desc" },
            { database: "b", sort: "id", direction: "asc" },
        ];
        expect(gameListSortEntriesSchema.parse(stored)).toEqual(stored);
    });

    test("newest is not a sort the Games tab sets", () => {
        expect(isGameListSort("newest")).toBe(false);
        expect(isGameListSort("plyCount")).toBe(true);
    });

    test("a write moves the database to the most recent end and keeps the bound", () => {
        let entries: GameListSortEntry[] = Array.from(
            { length: MAX_GAME_LIST_SORT_DATABASES },
            (_, index) => ({ database: `db-${index}`, sort: "id", direction: "asc" }),
        );
        entries = withGameListSort(entries, "db-0", { sort: "date", direction: "desc" });
        expect(entries).toHaveLength(MAX_GAME_LIST_SORT_DATABASES);
        expect(entries.at(-1)).toEqual({ database: "db-0", sort: "date", direction: "desc" });
        entries = withGameListSort(entries, "new", { sort: "white", direction: "asc" });
        expect(entries).toHaveLength(MAX_GAME_LIST_SORT_DATABASES);
        expect(entries[0].database).toBe("db-2");
        expect(gameListSortFor(entries, "db-1")).toBeUndefined();
        expect(gameListSortFor(entries, "new")).toEqual({ sort: "white", direction: "asc" });
    });

    test("an unchanged write, a forget or a replace without the database return the same list", () => {
        const entries = [{ database: "a", sort: "date" as const, direction: "desc" as const }];
        expect(withGameListSort(entries, "a", { sort: "date", direction: "desc" })).toBe(entries);
        expect(withoutGameListSort(entries, "b")).toBe(entries);
        expect(replaceGameListSortDatabase(entries, "b", "c")).toBe(entries);
        expect(replaceGameListSortDatabase(entries, "a", "a")).toBe(entries);
        expect(withoutGameListSort(entries, "a")).toEqual([]);
    });

    test("a replaced database's sort follows its new key and replaces the new key's own", () => {
        const entries = [
            { database: "old", sort: "date" as const, direction: "desc" as const },
            { database: "new", sort: "white" as const, direction: "asc" as const },
        ];
        expect(replaceGameListSortDatabase(entries, "old", "new")).toEqual([
            { database: "new", sort: "date", direction: "desc" },
        ]);
    });
});
