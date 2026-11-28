import { describe, expect, test } from "vitest";
import type { CollectionDescriptor, DatabaseHandle } from "@/bindings";
import { EMPTY_OWN_GAMES_IDENTITY, excludeGameSource } from "@/state/ownGamesIdentity";
import type { ManagedDatabaseInfo } from "@/utils/db";
import { resolveActiveSources, resolveGameSourceCatalog } from "./gameSources";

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

        // The reviewer no longer reads it and no longer counts it as a known source, so its
        // stored reviews are pruned like those of an unmarked source.
        expect(resolveActiveSources({ ...params, identity })).toEqual({
            resolved: [],
            missing: [],
            allKnownSourceIds: [],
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
});
