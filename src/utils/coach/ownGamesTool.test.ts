import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { CollectionDescriptor, DatabaseHandle, OwnGamesRequest } from "@/bindings";
import { ownGamesIdentityAtom, sessionsAtom } from "@/state/atoms";
import {
    EMPTY_OWN_GAMES_IDENTITY,
    MAX_MARKED_SOURCES,
    MAX_OWN_NAME_LENGTH,
    MAX_OWN_NAMES,
} from "@/state/ownGamesIdentity";
import type { ManagedDatabaseInfo } from "@/utils/db";
import type { Session } from "@/utils/session";
import type { LoadedGameSources } from "./gameSources";

const mocks = vi.hoisted(() => ({ loadGameSources: vi.fn() }));

vi.mock("./gameSources", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    loadGameSources: mocks.loadGameSources,
}));

const { ownGames } = await import("./ownGamesTool");

const handle = (id: string) => ({ id }) as unknown as DatabaseHandle;

function database(filename: string, title: string): ManagedDatabaseInfo {
    return {
        type: "success",
        filename,
        title,
        file: handle(filename),
    } as unknown as ManagedDatabaseInfo;
}

const lichessCollection = {
    id: "col-1",
    name: "Lichess games",
    status: "ready",
    database: handle("index-col-1"),
    account: { provider: "lichess", account: "ggalileo" },
} as unknown as CollectionDescriptor;

const sources: LoadedGameSources = {
    collectionsSupported: true,
    collections: [lichessCollection],
    databases: [database("club.db3", "Club games"), database("masters.db3", "Masters")],
    unread: [],
};

let store: ReturnType<typeof createStore>;
const signal = new AbortController().signal;
const run = (request: OwnGamesRequest, stop = signal) => ownGames(store, request, stop);
const text = async (request: OwnGamesRequest) => {
    const answer = await run(request);
    if (answer.kind !== "ok") throw new Error(JSON.stringify(answer));
    return answer.text;
};

beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    store = createStore();
    mocks.loadGameSources.mockResolvedValue(sources);
    store.set(sessionsAtom, [
        {
            lichess: {
                handle: "credential-1",
                username: "GGalileo",
                account: { id: "ggalileo", revision: 1 },
            },
            alias: "Felix",
            updatedAt: 1,
        } as unknown as Session,
    ]);
});

describe("own_games", () => {
    test("read lists the own names, the account names and every source, switched-on ones first", async () => {
        store.set(ownGamesIdentityAtom, {
            ...EMPTY_OWN_GAMES_IDENTITY,
            names: ["Beck, Felix"],
            sources: [{ kind: "database", fileName: "club.db3" }],
        });
        const answer = await text({ action: "read" });
        expect(answer).toContain('The player\'s own names: "Beck, Felix".');
        expect(answer).toContain('"GGalileo" (Lichess), "Felix" (an account\'s display name)');
        const lines = answer.split("\n").filter((line) => line.startsWith("- "));
        expect(lines).toEqual([
            '- collection:col-1: "Lichess games", on, a connected account\'s games',
            '- database:club.db3: "Club games", on, chosen by the player',
            '- database:masters.db3: "Masters", off, chosen by the player',
        ]);
    });

    test("add_name stores the name as the card does and says before and after", async () => {
        const answer = await text({ action: "addName", name: "FeliX-D" });
        expect(answer).toContain("Before: names: none;");
        expect(answer).toContain('Now: names: "FeliX-D";');
        expect(store.get(ownGamesIdentityAtom).names).toEqual(["FeliX-D"]);
        expect(JSON.parse(localStorage.getItem("own-games-identity")!).names).toEqual(["FeliX-D"]);
    });

    test("a refused name says why and changes nothing", async () => {
        store.set(ownGamesIdentityAtom, { ...EMPTY_OWN_GAMES_IDENTITY, names: ["FeliX-D"] });
        expect(await text({ action: "addName", name: "felix-d" })).toContain(
            "it is one of the player's own names already. Nothing was changed.",
        );
        expect(await text({ action: "addName", name: "Unknown" })).toContain(
            "never name the player",
        );
        expect(
            await text({ action: "addName", name: "x".repeat(MAX_OWN_NAME_LENGTH + 1) }),
        ).toContain(`longer than ${MAX_OWN_NAME_LENGTH} characters`);
        store.set(ownGamesIdentityAtom, {
            ...EMPTY_OWN_GAMES_IDENTITY,
            names: Array.from({ length: MAX_OWN_NAMES }, (_, index) => `Name ${index}`),
        });
        expect(await text({ action: "addName", name: "One more" })).toContain(
            `has ${MAX_OWN_NAMES} own names already`,
        );
        expect(store.get(ownGamesIdentityAtom).names).toHaveLength(MAX_OWN_NAMES);
    });

    test("remove_name removes a typed name; an account's name stays and says why", async () => {
        store.set(ownGamesIdentityAtom, { ...EMPTY_OWN_GAMES_IDENTITY, names: ["Beck, Felix"] });
        expect(await text({ action: "removeName", name: "ggalileo" })).toContain(
            "is the name of a connected account",
        );
        expect(await text({ action: "removeName", name: "Nobody" })).toContain(
            "is not one of the player's own names",
        );
        expect(store.get(ownGamesIdentityAtom).names).toEqual(["Beck, Felix"]);
        // The other spelling of the same name removes it.
        expect(await text({ action: "removeName", name: "Felix Beck" })).toContain("Changed.");
        expect(store.get(ownGamesIdentityAtom).names).toEqual([]);
    });

    test("switch_source marks a chosen source and excludes an account's, by identifier", async () => {
        expect(
            await text({ action: "switchSource", source: "database:club.db3", on: true }),
        ).toContain("sources on: collection:col-1, database:club.db3.");
        expect(
            await text({ action: "switchSource", source: "collection:col-1", on: false }),
        ).toContain("Now: names: none; sources on: database:club.db3.");
        expect(store.get(ownGamesIdentityAtom)).toEqual({
            names: [],
            sources: [{ kind: "database", fileName: "club.db3" }],
            excluded: [{ kind: "collection", id: "col-1" }],
        });
        expect(
            await text({ action: "switchSource", source: "database:club.db3", on: true }),
        ).toContain("is on already. Nothing was changed.");
        expect(
            await text({ action: "switchSource", source: "database:gone.db3", on: true }),
        ).toContain("No source has the identifier");
        // Neither answer changed anything.
        expect(store.get(ownGamesIdentityAtom)).toEqual({
            names: [],
            sources: [{ kind: "database", fileName: "club.db3" }],
            excluded: [{ kind: "collection", id: "col-1" }],
        });
    });

    test("switch_source turns a chosen source off, an account's back on, and removes a missing one", async () => {
        store.set(ownGamesIdentityAtom, {
            names: [],
            sources: [
                { kind: "database", fileName: "club.db3" },
                { kind: "database", fileName: "gone.db3" },
            ],
            excluded: [{ kind: "collection", id: "col-1" }],
        });
        expect(await text({ action: "read" })).toContain(
            '- database:gone.db3: "gone.db3", on, chosen by the player; no longer in the Library, switching it off removes it',
        );
        expect(
            await text({ action: "switchSource", source: "database:club.db3", on: false }),
        ).toContain("Changed.");
        expect(
            await text({ action: "switchSource", source: "collection:col-1", on: true }),
        ).toContain("Changed.");
        expect(
            await text({ action: "switchSource", source: "database:gone.db3", on: false }),
        ).toContain("Changed.");
        expect(store.get(ownGamesIdentityAtom)).toEqual({ names: [], sources: [], excluded: [] });
        expect(await text({ action: "read" })).not.toContain("gone.db3");
    });

    test("read says when a source is not ready", async () => {
        mocks.loadGameSources.mockResolvedValue({
            ...sources,
            collections: [{ ...lichessCollection, status: "importing", database: null }],
        });
        expect(await text({ action: "read" })).toContain(
            '- collection:col-1: "Lichess games", on, a connected account\'s games; not ready to be read',
        );
    });

    test("a full list of chosen sources refuses one more", async () => {
        const full = Array.from({ length: MAX_MARKED_SOURCES }, (_, index) => ({
            kind: "database" as const,
            fileName: `old-${index}.db3`,
        }));
        store.set(ownGamesIdentityAtom, { ...EMPTY_OWN_GAMES_IDENTITY, sources: full });
        expect(
            await text({ action: "switchSource", source: "database:club.db3", on: true }),
        ).toContain("too many sources are chosen");
        expect(store.get(ownGamesIdentityAtom).sources).toEqual(full);
    });

    test("a call stopped while the sources load changes nothing", async () => {
        const controller = new AbortController();
        mocks.loadGameSources.mockImplementation(async () => {
            controller.abort();
            return sources;
        });
        expect(await run({ action: "addName", name: "FeliX-D" }, controller.signal)).toEqual({
            kind: "error",
            code: "tooSlow",
        });
        expect(store.get(ownGamesIdentityAtom).names).toEqual([]);
    });

    test("a change the store does not take is not stored and the card keeps the stored value", async () => {
        const stop = store.sub(ownGamesIdentityAtom, () => {});
        const original = Storage.prototype.setItem;
        const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
            this: Storage,
            key: string,
            value: string,
        ) {
            if (key === "own-games-identity") throw new DOMException("full", "QuotaExceededError");
            original.call(this, key, value);
        });
        try {
            expect(await run({ action: "addName", name: "FeliX-D" })).toEqual({
                kind: "error",
                code: "notStored",
            });
            expect(store.get(ownGamesIdentityAtom).names).toEqual([]);
        } finally {
            setItem.mockRestore();
            stop();
        }
    });
});
