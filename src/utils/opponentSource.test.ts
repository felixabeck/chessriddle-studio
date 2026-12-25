import { beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { opponentDatabaseFilename, type OpponentLink } from "@/state/opponentLinks";

const mocks = vi.hoisted(() => ({
    getPlayers: vi.fn(),
    getPlayer: vi.fn(),
    getDatabases: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({
    tauri: { getPlayers: mocks.getPlayers, getPlayer: mocks.getPlayer },
}));
vi.mock("@/utils/db", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getDatabases: mocks.getDatabases,
}));

const { linkedOnlineSource, resolveOpponent } = await import("./opponentSource");

const handle = (id: string) => ({ id: { id }, kind: "database" }) as unknown as DatabaseHandle;
const lichess = (username: string) => ({ provider: "lichess", username }) as const;
const row = (filename: string, overrides = {}) => ({
    type: "success",
    filename,
    file: handle(filename),
    ...overrides,
});
const LINK_ID = "0123abcd-0000-4000-8000-0123456789ab";
const ONLINE = opponentDatabaseFilename(LINK_ID, "00000000");
const link: OpponentLink = {
    id: LINK_ID,
    playerName: "DOE, Jane",
    accounts: [{ provider: "lichess", username: "jdoe" }],
    filter: { years: null, timeControls: [] },
    database: ONLINE,
};
let listing: { databases: unknown[]; unread: unknown[] };

beforeEach(() => {
    vi.clearAllMocks();
    listing = { databases: [row("mega.db3"), row(ONLINE)], unread: [] };
    mocks.getDatabases.mockImplementation(async () => listing);
    mocks.getPlayers.mockImplementation(async (file: DatabaseHandle, query: { name: string }) => ({
        data:
            query.name === "Doe, Jane"
                ? [{ id: 42, name: "Doe, Jane" }]
                : query.name === "jdoe" && file.id.id === ONLINE
                  ? [{ id: 7, name: "jdoe" }]
                  : [],
    }));
});

const resolve = (overrides = {}) =>
    resolveOpponent({
        databaseFile: "mega.db3",
        playerName: "Doe, Jane",
        links: [link],
        signal: new AbortController().signal,
        ...overrides,
    });

test("finds the player by exact name with the linked online games", async () => {
    expect(await resolve()).toMatchObject({
        kind: "found",
        player: { id: 42 },
        online: { file: handle(ONLINE), playerId: 7 },
        onlineFailed: false,
    });
    expect(mocks.getPlayers).toHaveBeenCalledWith(
        handle("mega.db3"),
        expect.objectContaining({ name: "Doe, Jane", nameMatch: "exact" }),
    );
    expect(await resolve({ links: [] })).toMatchObject({ online: null, onlineFailed: false });
});

test("tells a missing database, an unreadable one and a missing player apart", async () => {
    expect(await resolve({ databaseFile: "gone.db3" })).toEqual({ kind: "database-missing" });
    expect(await resolve({ playerName: "Nobody" })).toEqual({ kind: "player-missing" });
    listing.databases[0] = row("mega.db3", { type: "error" });
    expect(await resolve()).toMatchObject({ kind: "failed" });
    const broken = new Error("disk");
    mocks.getDatabases.mockRejectedValue(broken);
    expect(await resolve()).toEqual({ kind: "failed", error: broken });
});

test("an opponent's online games are found in the file that holds them after an update", async () => {
    const saved = opponentDatabaseFilename(link.id, "aaaaaaaa");
    const current = opponentDatabaseFilename(link.id, "bbbbbbbb");
    listing.databases = [row("mega.db3"), row(current)];
    const updated = { ...link, database: current };
    expect(await resolve({ databaseFile: saved, links: [updated] })).toMatchObject({
        kind: "found",
        database: { filename: current },
        online: null,
    });
    const { database: _database, ...withoutGames } = link;
    const otherLink = { ...updated, id: "99999999-0000-4000-8000-0123456789ab" };
    for (const links of [[], [withoutGames], [otherLink]]) {
        expect(await resolve({ databaseFile: saved, links })).toEqual({ kind: "database-missing" });
    }
});

test("a kept name whose account was removed since still finds the opponent in his own file", async () => {
    const saved = opponentDatabaseFilename(LINK_ID, "aaaaaaaa");
    const online = { ...link, playerName: "foo", accounts: [lichess("bar")] };
    const inFile: Record<string, { id: number; name: string }[]> = {
        bar: [{ id: 7, name: "bar" }],
        rival: [{ id: 8, name: "rival" }],
    };
    mocks.getPlayers.mockImplementation(async (_: DatabaseHandle, query: { name: string }) => ({
        data: inFile[query.name] ?? [],
    }));
    mocks.getPlayer.mockImplementation(async (_: DatabaseHandle, id: number) =>
        id === 7 ? inFile.bar[0] : null,
    );
    const ask = (playerName: string, links: OpponentLink[], databaseFile = saved) =>
        resolve({ databaseFile, playerName, links });

    expect(await ask("Foo", [online])).toMatchObject({
        kind: "found",
        database: { filename: ONLINE },
        player: { id: 7, name: "bar" },
        online: null,
    });
    // A player who is in the file is himself, and a missing one is not the opponent.
    expect(await ask("rival", [online])).toMatchObject({ kind: "found", player: { id: 8 } });
    expect(await ask("other", [online])).toEqual({ kind: "player-missing" });
    // Outside the opponent's own file his link's name finds nobody.
    expect(await ask("foo", [online], "mega.db3")).toEqual({ kind: "player-missing" });
});

test("the linked games are asked for the accounts they were downloaded for", async () => {
    const jane = lichess("jdoe");
    const second = lichess("jane_two");
    const removed = { ...link, accounts: [second], downloadedAccounts: [jane, second] };
    expect(await resolve({ links: [removed] })).toMatchObject({ online: { playerId: 7 } });
    // A link stored without them is asked for its accounts.
    expect(await resolve({ links: [{ ...link, accounts: [second] }] })).toMatchObject({
        online: null,
    });
});

test("online games that cannot be read leave the opponent found and are named", async () => {
    mocks.getPlayers.mockImplementation(async (file: DatabaseHandle) => {
        if (file.id.id === ONLINE) throw new Error("locked");
        return { data: [{ id: 42, name: "Doe, Jane" }] };
    });
    expect(await resolve()).toMatchObject({ kind: "found", online: null, onlineFailed: true });
});

test("a linked database that is listed as unreadable is a failure, one that is gone is none", async () => {
    listing.databases.pop();
    expect(await resolve()).toMatchObject({ online: null, onlineFailed: false });
    listing.unread.push({ kind: "database", filename: ONLINE, error: null });
    expect(await resolve()).toMatchObject({ kind: "found", online: null, onlineFailed: true });
    listing.unread.pop();
    listing.databases.push(row(ONLINE, { type: "error" }));
    expect(await resolve()).toMatchObject({ kind: "found", online: null, onlineFailed: true });
});

test("the database asked for and a refused one are no second source", async () => {
    const signal = new AbortController().signal;
    const ask = (database: string, allowed?: () => boolean) =>
        linkedOnlineSource({
            links: [link],
            playerName: "doe, jane",
            database: handle(database),
            listing: mocks.getDatabases,
            signal,
            allowed,
        });
    expect((await ask("mega.db3")).source).not.toBeNull();
    expect(await ask(ONLINE)).toEqual({ source: null, failed: false });
    expect(await ask("mega.db3", () => false)).toEqual({ source: null, failed: false });
    // In the opponent's own file his account's name is his, although another link carries it.
    const namesake: OpponentLink = {
        ...link,
        id: "99999999-0000-4000-8000-0123456789ab",
        playerName: "jdoe",
        database: "opponent-99999999-0000-4000-8000-0123456789ab-00000000.db3",
    };
    listing.databases.push(row(namesake.database!));
    mocks.getPlayers.mockResolvedValue({ data: [{ id: 9, name: "jdoe" }] });
    const askNamesake = (database: string) =>
        linkedOnlineSource({
            links: [link, namesake],
            playerName: "jdoe",
            database: handle(database),
            listing: mocks.getDatabases,
            signal,
        });
    expect((await askNamesake("mega.db3")).source).not.toBeNull();
    expect(await askNamesake(ONLINE)).toEqual({ source: null, failed: false });
});

test("an abort is thrown, never reported as a failure", async () => {
    const controller = new AbortController();
    mocks.getPlayers.mockImplementation(async () => {
        controller.abort();
        return { data: [{ id: 42, name: "Doe, Jane" }] };
    });
    await expect(resolve({ signal: controller.signal })).rejects.toMatchObject({
        name: "AbortError",
    });
});
