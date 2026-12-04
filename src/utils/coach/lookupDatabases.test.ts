import { createStore } from "jotai";
import { describe, expect, test } from "vitest";
import type { CollectionDescriptor, DatabaseHandle } from "@/bindings";
import {
    coachLookupAtom,
    ownGamesIdentityAtom,
    referenceDbAtom,
    sessionsAtom,
} from "@/state/atoms";
import { withLookup, type CoachLookupPreference } from "@/state/coachLookup";
import {
    EMPTY_OWN_GAMES_IDENTITY,
    excludeGameSource,
    markGameSource,
} from "@/state/ownGamesIdentity";
import type { DatabaseList, ManagedDatabaseInfo } from "@/utils/db";
import type { Session } from "@/utils/session";
import { resolveActiveSources } from "./gameSources";
import { loadLookupInput } from "./lookupDatabases";

const handle = (id: string): DatabaseHandle => ({ id: { id }, kind: "database" });

function database(filename: string, title: string, collection?: CollectionDescriptor) {
    return {
        type: "success",
        filename,
        title,
        game_count: 5,
        file: collection?.database ?? handle(filename),
        collection,
    } as unknown as ManagedDatabaseInfo;
}

const accountCollection = {
    id: "col-1",
    name: "Chess.com felix",
    status: "ready",
    database: handle("index-col-1"),
    account: { provider: "chesscom", account: "felix" },
} as unknown as CollectionDescriptor;

const chessCom = { chessCom: { username: "felix", stats: {} }, updatedAt: 1 } as unknown as Session;

function listing(withCollections: boolean): DatabaseList {
    return {
        databases: [
            database("mega.db3", "Mega"),
            database("club.db3", "Club"),
            ...(withCollections ? [database("x.db3", "x", accountCollection)] : []),
        ],
        unread: [],
        folders: [],
        workspaceFilenames: [],
        root: {} as DatabaseList["root"],
        ...(withCollections ? { collections: [accountCollection] } : {}),
    };
}

function titles(input: Awaited<ReturnType<typeof loadLookupInput>>) {
    return input.kind === "list"
        ? input.databases.map((db) => [db.title, db.ownGames])
        : input.kind;
}

describe("loadLookupInput", () => {
    test("an unreadable Library makes the list unavailable", async () => {
        const store = createStore();
        const input = await loadLookupInput(store, async () => {
            throw new Error("listing failed");
        });
        expect(input).toEqual({ kind: "unavailable" });
    });

    test("marks the reference database and the own-games sources", async () => {
        const store = createStore();
        store.set(referenceDbAtom, handle("mega.db3"));
        store.set(
            ownGamesIdentityAtom,
            markGameSource(EMPTY_OWN_GAMES_IDENTITY, { kind: "database", fileName: "club.db3" }),
        );
        const input = await loadLookupInput(store, async () => listing(false));
        expect(
            input.kind === "list" &&
                input.databases.map((db) => [db.title, db.reference, db.ownGames]),
        ).toEqual([
            ["Mega", true, false],
            ["Club", false, true],
        ]);
    });

    for (const withCollections of [false, true]) {
        test(`the look-up switch and the own-games switch are independent (${withCollections ? "with" : "without"} linked collections)`, async () => {
            const store = createStore();
            store.set(sessionsAtom, withCollections ? [chessCom] : []);
            const own = withCollections
                ? ({ kind: "collection", id: "col-1" } as const)
                : ({ kind: "database", fileName: "club.db3" } as const);
            if (!withCollections) {
                store.set(ownGamesIdentityAtom, markGameSource(EMPTY_OWN_GAMES_IDENTITY, own));
            }
            const list = listing(withCollections);
            const ownSources = () =>
                resolveActiveSources({
                    collectionsSupported: withCollections,
                    collections: list.collections ?? [],
                    databases: list.databases,
                    unread: [],
                    sessions: store.get(sessionsAtom),
                    identity: store.get(ownGamesIdentityAtom),
                }).resolved.map((source) => source.sourceId);
            const before = ownSources();
            expect(before).toHaveLength(1);

            // Switching the own-games source off for the look-ups keeps it among the own games.
            store.set(
                coachLookupAtom,
                withLookup(store.get(coachLookupAtom), own, false) as CoachLookupPreference,
            );
            expect(ownSources()).toEqual(before);
            expect(titles(await loadLookupInput(store, async () => list))).toEqual(
                [
                    ["Mega", false],
                    ["Club", false],
                ].filter(([title]) => withCollections || title !== "Club"),
            );

            // Excluding it from the own games keeps it a look-up database once switched on again.
            store.set(coachLookupAtom, { off: [] });
            store.set(
                ownGamesIdentityAtom,
                withCollections
                    ? excludeGameSource(store.get(ownGamesIdentityAtom), own)
                    : EMPTY_OWN_GAMES_IDENTITY,
            );
            expect(ownSources()).toEqual([]);
            const input = await loadLookupInput(store, async () => list);
            expect(input.kind === "list" && input.databases.length).toBe(withCollections ? 3 : 2);
        });
    }
});
