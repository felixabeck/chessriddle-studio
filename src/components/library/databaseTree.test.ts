import { describe, expect, it } from "vitest";
import type { DatabaseFolderDescriptor, DatabaseFolderHandle } from "@/bindings";
import { databaseFolderDisplayName, databaseFolderKey, databaseTreeRows } from "./databaseTree";

const handle = (id: string): DatabaseFolderHandle => ({ id: { id }, kind: "databaseFolder" });
const folder = (id: string, name: string, parent: string | null): DatabaseFolderDescriptor => ({
    handle: handle(id),
    name,
    parent: parent ? handle(parent) : null,
});
type Db = { name: string; parent: DatabaseFolderHandle | null };
type Unread = { filename: string; parent: DatabaseFolderHandle | null };

const folders = [
    folder("online", "Online games", null),
    folder("year", "2025", "online"),
    folder("empty", "Empty", null),
];
const databases: Db[] = [
    { name: "top", parent: null },
    { name: "alice", parent: handle("online") },
    { name: "archive", parent: handle("year") },
];
const unread: Unread[] = [{ filename: "locked.db3", parent: handle("online") }];

function rows(options: { expanded?: string[]; search?: string; databasesOnly?: boolean } = {}) {
    const search = options.search ?? "";
    return databaseTreeRows<Db, Unread>({
        folders,
        databases,
        unread,
        expanded: options.expanded ?? [],
        filtering: Boolean(search || options.databasesOnly),
        foldersMatch: (entry) =>
            !options.databasesOnly && entry.name.toLowerCase().includes(search),
        databaseMatches: (item) => item.name.includes(search),
        unreadMatches: (item) => item.filename.includes(search),
    }).map((row) =>
        row.kind === "folder"
            ? `${"  ".repeat(row.depth)}[${row.open ? "-" : "+"}${row.empty ? " empty" : ""}] ${row.folder.name}`
            : row.kind === "database"
              ? `${"  ".repeat(row.depth)}${row.item.name}`
              : `${"  ".repeat(row.depth)}! ${row.item.filename}`,
    );
}

describe("databaseTreeRows", () => {
    it("shows closed folders first and only the root's databases", () => {
        expect(rows()).toEqual(["[+ empty] Empty", "[+] Online games", "top"]);
    });

    it("shows an open folder's folders, databases and unreadable entries, nested", () => {
        expect(rows({ expanded: [databaseFolderKey(handle("online"))] })).toEqual([
            "[+ empty] Empty",
            "[-] Online games",
            "  [+] 2025",
            "  alice",
            "  ! locked.db3",
            "top",
        ]);
    });

    it("opens every folder above a search match and hides the rest", () => {
        expect(rows({ search: "archive" })).toEqual([
            "[-] Online games",
            "  [-] 2025",
            "    archive",
        ]);
    });

    it("shows a folder whose own name matches, but not for a database-only filter", () => {
        expect(rows({ search: "empty" })).toEqual(["[+ empty] Empty"]);
        expect(rows({ databasesOnly: true, search: "top" })).toEqual(["top"]);
    });

    it("places an entry whose folder is not listed at the top level", () => {
        const orphan = databaseTreeRows<Db, Unread>({
            folders: [],
            databases: [{ name: "orphan", parent: handle("gone") }],
            unread: [],
            expanded: [],
            filtering: false,
            foldersMatch: () => true,
            databaseMatches: () => true,
            unreadMatches: () => true,
        });
        expect(orphan).toEqual([
            { kind: "database", item: expect.objectContaining({ name: "orphan" }), depth: 0 },
        ]);
    });
});

it("the download folders at the top are shown translated, every other folder by its name", () => {
    const t = (key: string, options: { defaultValue: string }) => `${key}|${options.defaultValue}`;
    const handle = { id: { id: "f" }, kind: "databaseFolder" } as const;
    const top = (name: string) => ({ handle, name, parent: null });
    expect(databaseFolderDisplayName(top("Online games"), t)).toBe(
        "Library.Folders.OnlineGames|Online games",
    );
    expect(databaseFolderDisplayName(top("Opponents"), t)).toBe(
        "Library.Folders.Opponents|Opponents",
    );
    expect(databaseFolderDisplayName(top("Club"), t)).toBe("Club");
    expect(databaseFolderDisplayName({ handle, name: "Opponents", parent: handle }, t)).toBe(
        "Opponents",
    );
});
