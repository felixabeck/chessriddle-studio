import { describe, expect, test } from "vitest";
import type { CollectionDescriptor, DatabaseHandle } from "@/bindings";
import { EMPTY_OWN_GAMES_IDENTITY, excludeGameSource } from "@/state/ownGamesIdentity";
import type { DatabaseList, ManagedDatabaseInfo } from "@/utils/db";
import {
    resolveActiveSources,
    resolveGameSourceCatalog,
    resolveSourceDatabase,
} from "./gameSources";

const handle = (id: string) => ({ id }) as unknown as DatabaseHandle;

function accountCollection(id: string, name: string): CollectionDescriptor {
    return {
        id,
        name,
        status: "ready",
        database: handle(`index-${id}`),
        account: { provider: "chesscom", account: "felix" },
    } as unknown as CollectionDescriptor;
}

function database(
    filename: string,
    title: string,
    collection?: CollectionDescriptor,
): ManagedDatabaseInfo {
    return {
        type: "success",
        filename,
        title,
        file: collection?.database ?? handle(filename),
        collection,
    } as unknown as ManagedDatabaseInfo;
}

describe("resolveGameSourceCatalog", () => {
    test("lists a collection once, under its own name, and leaves out an opponent's download", () => {
        const collection = accountCollection("col-1", "chesscom-felix.pgn");
        const catalog = resolveGameSourceCatalog({
            collectionsSupported: true,
            collections: [collection],
            databases: [
                database("mine.db3", "My games"),
                // The collection's search index, still titled as the file was first called.
                database("chesscom-felix.pgn", "chesscom-felix-0f0f0f0f.pgn", collection),
                database(
                    "opponent-11111111-2222-3333-4444-555555555555-0a1b2c3d.db3",
                    "Opponent (online)",
                ),
            ],
            unread: [],
            sessions: [],
            identity: EMPTY_OWN_GAMES_IDENTITY,
        });

        expect(catalog.map((item) => [item.sourceId, item.title])).toEqual([
            ["collection:col-1", "chesscom-felix.pgn"],
            ["database:mine.db3", "My games"],
        ]);
    });

    test("an account's source is active until the user switches it off", () => {
        const collection = accountCollection("col-1", "chesscom-felix.pgn");
        const params = {
            collectionsSupported: true,
            collections: [collection],
            databases: [database("mine.db3", "My games")],
            unread: [],
            sessions: [],
        };

        const on = resolveGameSourceCatalog({ ...params, identity: EMPTY_OWN_GAMES_IDENTITY });
        expect(on[0]).toMatchObject({ automatic: true, active: true });
        expect(on[1]).toMatchObject({ automatic: false, active: false });

        const identity = excludeGameSource(EMPTY_OWN_GAMES_IDENTITY, {
            kind: "collection",
            id: "col-1",
        });
        const off = resolveGameSourceCatalog({ ...params, identity });
        expect(off[0]).toMatchObject({ automatic: true, active: false });

        // The reviewer no longer reads it; its stored reviews wait hidden.
        expect(resolveActiveSources({ ...params, identity })).toEqual({
            resolved: [],
            missing: [],
            allKnownSourceIds: [],
            switchedOffSourceIds: ["collection:col-1", "database:mine.db3"],
        });
        expect(
            resolveActiveSources({ ...params, identity: EMPTY_OWN_GAMES_IDENTITY }).resolved,
        ).toEqual([{ sourceId: "collection:col-1", database: collection.database }]);
    });

    test("an account database is switched off the same way where collections are unsupported", () => {
        const params = {
            collectionsSupported: false,
            collections: [],
            databases: [database("felix_lichess.db3", "felix Lichess")],
            unread: [],
            sessions: [{ lichess: { username: "felix" } as never, updatedAt: 1 }],
        };
        const identity = excludeGameSource(EMPTY_OWN_GAMES_IDENTITY, {
            kind: "database",
            fileName: "felix_lichess.db3",
        });

        expect(
            resolveActiveSources({ ...params, identity: EMPTY_OWN_GAMES_IDENTITY }).resolved,
        ).toHaveLength(1);
        expect(resolveActiveSources({ ...params, identity }).resolved).toEqual([]);
    });

    test("a leaf name shared by two databases, or by a database and an unread copy, is not ready", () => {
        const twin = (folder: string) =>
            ({
                ...database("games.db3", `games in ${folder}`),
                file: handle(`games-${folder}`),
            }) as ManagedDatabaseInfo;
        for (const params of [
            { databases: [twin("a"), twin("b")], unread: [] },
            {
                databases: [twin("a")],
                unread: [{ filename: "games.db3", error: "Unreadable", kind: "database" as const }],
            },
        ]) {
            const catalog = resolveGameSourceCatalog({
                collectionsSupported: false,
                collections: [],
                sessions: [],
                identity: {
                    ...EMPTY_OWN_GAMES_IDENTITY,
                    sources: [{ kind: "database", fileName: "games.db3" }],
                },
                ...params,
            });
            const games = catalog.filter((item) => item.sourceId === "database:games.db3");
            expect(games).toHaveLength(1);
            expect(games[0]).toMatchObject({ status: "notReady", database: null });
        }
        // An unread folder never names a database.
        const folderOnly = resolveGameSourceCatalog({
            collectionsSupported: false,
            collections: [],
            sessions: [],
            identity: EMPTY_OWN_GAMES_IDENTITY,
            databases: [twin("a")],
            unread: [{ filename: "games.db3", error: "Unreadable", kind: "folder" }],
        });
        expect(folderOnly.find((item) => item.sourceId === "database:games.db3")?.status).toBe(
            "ready",
        );
    });

    test("an unavailable account database stays a known source so its reviews are kept", () => {
        const summary = resolveActiveSources({
            collectionsSupported: false,
            collections: [],
            databases: [],
            unread: [{ filename: "felix_lichess.db3", error: "Unreadable", kind: "database" }],
            sessions: [{ lichess: { username: "felix" } as never, updatedAt: 1 }],
            identity: EMPTY_OWN_GAMES_IDENTITY,
        });
        expect(summary.resolved).toEqual([]);
        expect(summary.allKnownSourceIds).toContain("database:felix_lichess.db3");
        expect(summary.switchedOffSourceIds).toEqual([]);
    });

    test("an unreadable database that is not a source is switched off, not gone; a folder is neither", () => {
        const summary = resolveActiveSources({
            collectionsSupported: false,
            collections: [],
            databases: [],
            unread: [
                { filename: "other.db3", error: "Unreadable", kind: "database" },
                { filename: "folder", error: "Unreadable", kind: "folder" },
                { filename: "bad\nname.db3", error: "Unreadable", kind: "database" },
            ],
            sessions: [],
            identity: EMPTY_OWN_GAMES_IDENTITY,
        });
        expect(summary.allKnownSourceIds).toEqual([]);
        expect(summary.switchedOffSourceIds).toEqual(["database:other.db3"]);
    });
});

function emptyList(databases: ManagedDatabaseInfo[]): DatabaseList {
    return {
        databases,
        folders: [],
        unread: [],
        workspaceFilenames: databases.map((database) => database.filename),
        root: { id: { id: "root" }, kind: "databaseRoot" } as DatabaseList["root"],
    };
}

describe("resolveSourceDatabase", () => {
    test("matches a unique readable database, including an opponent file, and skips a collection that is not ready", async () => {
        const mine = database("mine.db3", "My games");
        const opponent = database(
            "opponent-11111111-2222-3333-4444-555555555555-0a1b2c3d.db3",
            "Opponent (online)",
        );
        const ready = accountCollection("col-ready", "Ready");
        const readyDb = database("ready.db3", "Ready", ready);
        const stale = accountCollection("col-stale", "Stale");
        stale.status = "stale";
        const staleDb = database("stale.db3", "Stale", stale);
        const list = emptyList([mine, opponent, readyDb, staleDb]);

        expect(
            await resolveSourceDatabase("database:mine.db3", {
                listDatabases: async () => list,
            }),
        ).toEqual({ database: mine.file, databaseTitle: "My games" });
        expect(
            await resolveSourceDatabase("opponent:11111111-2222-3333-4444-555555555555", {
                listDatabases: async () => list,
            }),
        ).toEqual({ database: opponent.file, databaseTitle: "Opponent (online)" });
        expect(
            await resolveSourceDatabase("collection:col-ready", {
                listDatabases: async () => list,
            }),
        ).toEqual({ database: ready.database, databaseTitle: "Ready" });
        expect(
            await resolveSourceDatabase("collection:col-stale", {
                listDatabases: async () => list,
            }),
        ).toBeNull();
    });

    test("two readable databases with the same source key resolve to nothing", async () => {
        const first = { ...database("games.db3", "A"), file: handle("a") };
        const second = { ...database("games.db3", "B"), file: handle("b") };
        expect(
            await resolveSourceDatabase("database:games.db3", {
                listDatabases: async () => emptyList([first, second]),
            }),
        ).toBeNull();
    });
});
