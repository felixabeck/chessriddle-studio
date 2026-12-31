import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import type { CollectionDescriptor } from "@/bindings";
import type { Entry, FileMetadata } from "@/components/files/file";
import type { ManagedDatabaseInfo } from "@/utils/db";
import { fileWorkspaceKey, capabilityKey } from "@/utils/pathCapabilities";
import {
    collectionFiles,
    joinLibraryCollections,
    labelledLibraryFiles,
    libraryFiles,
    projectLibrary,
    repertoireFolders,
    selectableSources,
    standaloneDatabases,
} from "./libraryData";

function file(id: string, type: "game" | "repertoire" = "game"): FileMetadata {
    return {
        type: "file",
        name: id,
        handle: { kind: "fileWorkspace", id: { id } },
        numGames: 1,
        metadata: { type, tags: [] },
        lastModified: 100,
    };
}
function collection(
    id: string,
    status: CollectionDescriptor["status"] = "ready",
): CollectionDescriptor {
    return {
        id,
        name: id,
        file: file(id).handle,
        database: { kind: "database", id: { id: `db-${id}` } },
        status,
        generation: "1",
        account: null,
        retiredDatabase: null,
        omitted: 0,
        fetchSinceMs: null,
    };
}
function database(id: string): ManagedDatabaseInfo {
    return {
        type: "error",
        file: { kind: "database", id: { id } },
        filename: id,
        indexed: false,
        error: "unavailable",
    };
}

describe("Library projection", () => {
    test("converts native seconds to milliseconds for file and collection modification times", () => {
        const seconds = Date.UTC(2026, 10, 8, 12) / 1000;
        const source = { ...file("file"), lastModified: seconds };
        const linkedSource = { ...file("collection"), lastModified: seconds - 60 };
        const result = projectLibrary({
            entries: [source, linkedSource],
            collections: [collection("collection")],
        });
        expect(result.rows.map(({ kind, modified }) => ({ kind, modified }))).toEqual([
            { kind: "file", modified: seconds * 1000 },
            { kind: "collection", modified: (seconds - 60) * 1000 },
        ]);
    });

    test("flattens nested repertoires, joins one linked row, excludes retired and trashed collections and conversion targets, and keeps external recents", () => {
        const nested = file("twelfth", "repertoire");
        const linked = collection("linked");
        const retired = collection("retired", "retired");
        const trashed = collection("trashed", "trashed");
        const converting = collection("converting");
        const entries: Entry[] = [
            {
                type: "directory",
                name: "folder",
                handle: file("folder").handle,
                lastModified: 0,
                children: [
                    nested,
                    file("linked"),
                    file("retired"),
                    file("trashed"),
                    file("converting"),
                ],
            },
        ];
        const outside = file("outside");
        const standalone = database("standalone");
        const target = database("target");
        const result = projectLibrary({
            entries,
            collections: [linked, retired, trashed, converting],
            databases: [standalone, target, { ...database("linked-db"), collection: linked }],
            conversions: [{ targetDatabase: converting.database }, { targetDatabase: target.file }],
            recents: [
                { handle: outside.handle, name: outside.name, type: "repertoire", lastOpened: 500 },
            ],
        });
        expect(result.rows.map((row) => row.name).sort()).toEqual([
            "linked",
            "outside",
            "retired",
            "standalone",
            "twelfth",
        ]);
        expect(result.rows.filter((row) => row.kind === "collection")).toHaveLength(1);
        expect(collectionFiles(entries)).toHaveLength(5);
    });

    test("keeps a listed PGN as a file row when its only collection descriptor is retired", () => {
        const source = file("retired-source");
        const result = projectLibrary({
            entries: [source],
            collections: [collection("retired-source", "retired")],
        });
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({
            kind: "file",
            key: fileWorkspaceKey(source.handle),
            file: source,
        });
        expect(result.rows.filter((row) => row.kind === "collection")).toEqual([]);
    });

    test("recorded opens outside the ten recents and game-table opens outrank newer never-opened files", () => {
        const outsideTen = file("outside-ten");
        const never = { ...file("never"), lastModified: 99999999 };
        const table = database("table");
        const recents = Array.from({ length: 10 }, (_, index) => ({
            name: `recent-${index}`,
            handle: file(`recent-${index}`).handle,
            type: "game" as const,
            lastOpened: index + 1,
        }));
        const result = projectLibrary({
            entries: [never, outsideTen],
            databases: [table],
            recents,
            lastOpened: {
                [fileWorkspaceKey(outsideTen.handle)]: 100,
                [capabilityKey(table.file)]: 200,
            },
        });
        expect(result.rows.slice(0, 2).map((row) => row.name)).toEqual(["table", "outside-ten"]);
        expect(result.rows.at(-1)?.name).toBe("never");
    });

    test("seeds opened sorting with the newest of recents and the record", () => {
        const first = file("first");
        const second = file("second");
        const result = projectLibrary({
            entries: [first, second],
            lastOpened: {
                [fileWorkspaceKey(first.handle)]: 10,
                [fileWorkspaceKey(second.handle)]: 20,
            },
            recents: [{ handle: first.handle, name: first.name, type: "game", lastOpened: 30 }],
        });
        expect(result.rows.map((row) => row.name)).toEqual(["first", "second"]);
    });

    test("preserves unreadable children, failed file metadata, and root failures", () => {
        const unread = {
            type: "unreadable" as const,
            name: "denied",
            key: "unread",
            category: "permission" as const,
        };
        const failure = new Error("listing unavailable");
        const result = projectLibrary({
            entries: [unread, { ...file("failed"), readError: "permission" }],
            listingError: failure,
        });
        expect(result.unread).toEqual([unread]);
        expect(result.failedFiles.map((entry) => entry.name)).toEqual(["failed"]);
        expect(result.listingError).toBe(failure);
    });

    test("offers a collection only files whose own collection keeps nothing but an index", () => {
        const own = { ...collection("own"), account: { provider: "lichess", account: "ann" } };
        const collections = [
            own,
            collection("plain"),
            { ...collection("account"), account: { provider: "lichess", account: "ben" } },
            { ...collection("batch"), pendingBatch: file("b").handle },
            { ...collection("archive"), retiredDatabase: collection("old").database },
            collection("original", "preservedOriginal"),
        ];
        const names = ["own", "plain", "account", "batch", "archive", "original", "unlinked"];
        const files = names.map((name) => ({ file: file(name), path: name }));
        expect(selectableSources(files, collections, own).map(({ path }) => path)).toEqual([
            "own",
            "plain",
            "unlinked",
        ]);
    });

    test("shares Library missing classification and standalone filtering", () => {
        const descriptors = [
            collection("ready"),
            collection("missing", "stale"),
            collection("retired", "retired"),
            collection("trash", "trashed"),
            collection("preserved", "preservedOriginal"),
        ];
        expect(
            joinLibraryCollections([file("ready")], descriptors).missing.map((item) => item.id),
        ).toEqual(["missing"]);
        expect(
            joinLibraryCollections([file("missing")], descriptors).byFile.get(
                fileWorkspaceKey(file("missing").handle),
            )?.id,
        ).toBe("missing");
        const target = database("target");
        expect(
            standaloneDatabases(
                [
                    target,
                    database("visible"),
                    { ...database("linked"), collection: descriptors[0] },
                ],
                [{ targetDatabase: target.file }],
            ).map((item) => item.filename),
        ).toEqual(["visible"]);
        expect(
            projectLibrary({ entries: [file("preserved")], collections: descriptors }).rows.some(
                (row) => row.kind === "file" && row.name === "preserved",
            ),
        ).toBe(true);
    });
});

const t = ((key: string) => key) as TFunction;
const folder = (id: string, children: Entry[]): Entry => ({
    type: "directory",
    name: id,
    handle: { kind: "fileWorkspace", id: { id } },
    children,
    lastModified: 1,
});

test("repertoire folders hold their own readable repertoire files, nested ones under their path", () => {
    const broken = { ...file("broken", "repertoire"), readError: "io" as const };
    const entries = [
        file("top", "repertoire"),
        folder("Openings", [
            folder("Black", [file("caro", "repertoire"), file("games"), broken]),
            folder("Games", [file("mine")]),
        ]),
    ];
    const expected = [
        {
            key: fileWorkspaceKey({ kind: "fileWorkspace", id: { id: "Black" } }),
            path: "Openings / Black",
            files: [fileWorkspaceKey(file("caro").handle)],
        },
    ];
    expect(repertoireFolders(entries, t)).toEqual(expected);
});

test("a file is labelled with its path only when another file has its name", () => {
    const named = (id: string, name: string): FileMetadata => ({ ...file(id), name });
    const entries = [
        named("root", "Sidelines"),
        folder("Openings", [
            folder("White", [named("white", "Sidelines"), named("london", "London")]),
            folder("Black", [named("black", "Sidelines")]),
        ]),
    ];
    expect(
        labelledLibraryFiles(entries, t).map(({ file, label }) => [file.handle.id.id, label]),
    ).toEqual([
        ["root", "Sidelines"],
        ["white", "Openings / White / Sidelines"],
        ["london", "London"],
        ["black", "Openings / Black / Sidelines"],
    ]);
});

test("paths show the top folder of own online games translated, a nested one by its name", () => {
    const german = ((key: string) =>
        key === "Library.Folders.OnlineGames" ? "Online-Partien" : key) as TFunction;
    const entries: Entry[] = [
        {
            type: "directory",
            name: "Online games",
            topLevel: true,
            handle: { kind: "fileWorkspace", id: { id: "top" } },
            children: [folder("Archive", [file("old", "repertoire")])],
            lastModified: 1,
        },
        folder("Club", [folder("Online games", [file("club", "repertoire")])]),
    ];
    expect(libraryFiles(entries, german).map(({ path }) => path)).toEqual([
        "Online-Partien / Archive / old",
        "Club / Online games / club",
    ]);
    const twice = [...entries, file("old", "repertoire")];
    expect(labelledLibraryFiles(twice, german).map(({ label }) => label)).toEqual([
        "Online-Partien / Archive / old",
        "club",
        "old",
    ]);
    expect(repertoireFolders(entries, german).map(({ path }) => path)).toEqual([
        "Online-Partien / Archive",
        "Club / Online games",
    ]);
});
