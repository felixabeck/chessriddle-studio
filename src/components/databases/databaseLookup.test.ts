import { describe, expect, test } from "vitest";
import {
    databaseListingIncomplete,
    listedDefaultDatabaseFolder,
    inDatabaseFolder,
    lookupDatabaseByFilename,
} from "./databaseLookup";

const folder = (id: string) => ({ id: { id }, kind: "databaseFolder" }) as const;
const db = (filename: string, parent: ReturnType<typeof folder> | null = null) => ({
    filename,
    parent,
});
const unreadFolder = { filename: "Locked", error: "denied", kind: "folder" } as const;

describe("lookupDatabaseByFilename", () => {
    test("finds a database in a nested folder, also while another folder cannot be read", () => {
        const nested = db("me_lichess.db3", folder("online"));
        const databases = [db("other.db3"), nested];
        expect(lookupDatabaseByFilename(databases, [], "me_lichess.db3")).toEqual({
            kind: "found",
            database: nested,
        });
        expect(lookupDatabaseByFilename(databases, [unreadFolder], "me_lichess.db3")).toEqual({
            kind: "found",
            database: nested,
        });
    });

    test("is absent only when every folder was read", () => {
        expect(lookupDatabaseByFilename([db("other.db3")], [], "me.db3")).toEqual({
            kind: "absent",
        });
        expect(lookupDatabaseByFilename([db("other.db3")], [unreadFolder], "me.db3")).toEqual({
            kind: "unavailable",
            filenames: [],
        });
    });

    test("two databases of that name, or an unreadable one, are unavailable and never picked", () => {
        const duplicate = [db("me.db3"), db("me.db3", folder("a"))];
        expect(lookupDatabaseByFilename(duplicate, [], "me.db3")).toEqual({
            kind: "unavailable",
            filenames: ["me.db3", "me.db3"],
            error: undefined,
        });
        const unread = [{ filename: "me.db3", error: "locked", kind: "database" } as const];
        expect(lookupDatabaseByFilename([], unread, "me.db3")).toEqual({
            kind: "unavailable",
            filenames: ["me.db3"],
            error: "locked",
        });
        expect(lookupDatabaseByFilename([db("me.db3")], unread, "me.db3").kind).toBe("unavailable");
    });

    test("an unread folder never counts as a database of its name", () => {
        const folderNamedLikeIt = { filename: "me.db3", error: "denied", kind: "folder" } as const;
        expect(lookupDatabaseByFilename([db("me.db3")], [folderNamedLikeIt], "me.db3").kind).toBe(
            "found",
        );
        expect(databaseListingIncomplete([folderNamedLikeIt])).toBe(true);
        expect(
            databaseListingIncomplete([{ filename: "x.db3", error: "", kind: "database" }]),
        ).toBe(false);
    });
});

test("listedDefaultDatabaseFolder finds the folder of that name at the top only", () => {
    const top = { handle: folder("top"), name: "Opponents", parent: null };
    const nested = { handle: folder("nested"), name: "Online games", parent: folder("top") };
    expect(listedDefaultDatabaseFolder([nested, top], "opponents")).toEqual(folder("top"));
    expect(listedDefaultDatabaseFolder([nested, top], "onlineGames")).toBeNull();
});

test("inDatabaseFolder compares by capability, with null for the root", () => {
    expect(inDatabaseFolder(db("a.db3"), null)).toBe(true);
    expect(inDatabaseFolder({}, null)).toBe(true);
    expect(inDatabaseFolder(db("a.db3", folder("x")), null)).toBe(false);
    expect(inDatabaseFolder(db("a.db3", folder("x")), folder("x"))).toBe(true);
    expect(inDatabaseFolder(db("a.db3", folder("x")), folder("y"))).toBe(false);
    expect(inDatabaseFolder(db("a.db3"), folder("x"))).toBe(false);
});
