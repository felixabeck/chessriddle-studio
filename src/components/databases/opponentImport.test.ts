import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type {
    DatabaseDescriptor,
    DatabaseHandle,
    ErrorPayload,
    OpponentImportOutcome,
    OpponentImportRequest,
    PlayerQuery,
} from "@/bindings";

const mocks = vi.hoisted(() => ({
    importOpponentGames: vi.fn(),
    withDownloadTicket: vi.fn(),
    getDatabaseWorkspace: vi.fn(),
    listWorkspaceDatabases: vi.fn(),
    deleteDatabase: vi.fn(),
    cancelDownload: vi.fn(),
    getPlayer: vi.fn(),
    getPlayers: vi.fn(),
    forgetDeletedDatabase: vi.fn(),
    publishDatabaseList: vi.fn(),
    warn: vi.fn(),
}));

vi.mock("@/platform/tauri", async () => {
    const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
    return {
        ...actual,
        tauri: {
            ...actual.tauri,
            importOpponentGames: mocks.importOpponentGames,
            getDatabaseWorkspace: mocks.getDatabaseWorkspace,
            listWorkspaceDatabases: mocks.listWorkspaceDatabases,
            deleteDatabase: mocks.deleteDatabase,
            cancelDownload: mocks.cancelDownload,
            getPlayer: mocks.getPlayer,
            getPlayers: mocks.getPlayers,
        },
        withDownloadTicket: mocks.withDownloadTicket,
    };
});
vi.mock("@/platform/errors", async (original) => ({
    ...(await original<typeof import("@/platform/errors")>()),
    warnSafely: mocks.warn,
}));
vi.mock("@/hooks/useDatabaseList", async (original) => ({
    ...(await original<typeof import("@/hooks/useDatabaseList")>()),
    publishDatabaseList: mocks.publishDatabaseList,
}));
vi.mock("./forgetDeletedDatabase", () => ({
    forgetDeletedDatabase: mocks.forgetDeletedDatabase,
}));

import {
    comparisonDbAtom,
    explorerDatabaseFiltersAtom,
    forgetExplorerDatabaseAtom,
    localOptionsFamily,
    opponentImportsAtom,
    opponentLinksAtom,
    pinnedExplorerComparisonFamily,
    pinnedExplorerDatabaseFamily,
    referenceDbAtom,
    sessionsAtom,
    tabsAtom,
} from "@/state/atoms";
import type { PlayerEntry, PlayersComparison } from "@/state/explorerPlayers";
import type { TabExplorer } from "@/state/workspaceTypes";
import { defaultOpponentFilter, type OpponentLink } from "@/state/opponentLinks";
import {
    cancelOpponentImport,
    importOpponentGames,
    isOpponentImportRunning,
    opponentAccountFailure,
    removeOpponentGames,
    runOpponentImport,
    unlinkOpponent,
} from "./opponentImport";

const ID = "11111111-1111-4111-8111-111111111111";
const OLD = `opponent-${ID}-00000001.db3`;
const LEFTOVER = `opponent-${ID}-00000002.db3`;
const root = { id: { id: "root" }, kind: "databaseRoot" } as const;
const account = { provider: "lichess", username: "DrNykterstein" } as const;

function handle(id: string): DatabaseHandle {
    return { id: { id }, kind: "database" };
}

function listed(filename: string): DatabaseDescriptor {
    return { handle: handle(filename), filename, availability: "available", parent: null };
}

function payload(overrides: Partial<ErrorPayload>): ErrorPayload {
    return { tag: "backend-error", category: "network", message: "failed", ...overrides };
}

function imported(games: number, merged = true): OpponentImportOutcome {
    return { kind: "imported", database: handle("new"), accounts: [{ account, games }], merged };
}

function setup(link: Partial<OpponentLink> = {}) {
    const store = createStore();
    const mutateCache = vi.fn();
    store.set(opponentLinksAtom, [
        {
            id: ID,
            playerName: "Carlsen, Magnus",
            accounts: [account],
            filter: defaultOpponentFilter(),
            ...link,
        },
    ]);
    return { store, mutateCache, deps: { store, mutateCache } };
}

function currentLink(store: ReturnType<typeof createStore>) {
    return store.get(opponentLinksAtom).find((link) => link.id === ID);
}

beforeEach(() => {
    localStorage.clear();
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.withDownloadTicket.mockImplementation((run: (ticket: string) => Promise<unknown>) =>
        run("ticket-1"),
    );
    mocks.getDatabaseWorkspace.mockResolvedValue({ root, displayName: "Databases" });
    mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [], folders: [], unread: [] });
    mocks.deleteDatabase.mockResolvedValue(null);
    mocks.cancelDownload.mockResolvedValue(true);
    mocks.publishDatabaseList.mockResolvedValue(undefined);
});

describe("importOpponentGames", () => {
    const request: OpponentImportRequest = {
        root,
        filename: `opponent-${ID}-0a1b2c3d.db3`,
        target: { kind: "default", folder: "opponents" },
        title: "Carlsen, Magnus",
        accounts: [account],
        sinceUnixSeconds: 1_700_000_000,
        timeControls: ["blitz", "rapid"],
        lichessHandle: null,
    };

    test("announces the ticket before the import starts and passes the request with it", async () => {
        const outcome = imported(0);
        const order: string[] = [];
        mocks.importOpponentGames.mockImplementation(async () => {
            order.push("import");
            return outcome;
        });

        await expect(
            importOpponentGames(request, (ticket) => order.push(`ticket:${ticket}`)),
        ).resolves.toBe(outcome);

        expect(order).toEqual(["ticket:ticket-1", "import"]);
        expect(mocks.importOpponentGames).toHaveBeenCalledExactlyOnceWith(request, "ticket-1");
    });

    test("passes a failed import on unchanged", async () => {
        const failure = new Error("cancelled");
        mocks.importOpponentGames.mockRejectedValue(failure);

        await expect(importOpponentGames(request, () => {})).rejects.toBe(failure);
    });
});

describe("opponentAccountFailure", () => {
    test.each([
        [{ remoteHttpRejection: { status: 404, authorizationSent: false } }, "notFound"],
        [{ remoteHttpRejection: { status: 404, authorizationSent: true } }, "notFound"],
        [{ remoteHttpRejection: { status: 429, authorizationSent: true } }, "rateLimited"],
        [{ remoteHttpRejection: { status: 401, authorizationSent: true } }, "signIn"],
        [{ remoteHttpRejection: { status: 403, authorizationSent: true } }, "signIn"],
        [{ category: "authentication" as const }, "signIn"],
        [{ remoteHttpRejection: { status: 401, authorizationSent: false } }, "other"],
        [{ remoteHttpRejection: { status: 403, authorizationSent: false } }, "other"],
        [{ remoteHttpRejection: { status: 500, authorizationSent: true } }, "other"],
        [{ remoteHttpRejection: { status: 503, authorizationSent: true } }, "other"],
        [{ category: "resource-limit" as const }, "tooMany"],
        [{ category: "invalid-input" as const }, "other"],
        [{}, "other"],
    ])("%j reads as %s", (overrides, reason) => {
        expect(opponentAccountFailure(payload(overrides))).toBe(reason);
    });
});

describe("runOpponentImport", () => {
    test("switches the link to the new database before the previous one is deleted", async () => {
        const { store, deps, mutateCache } = setup({ database: OLD });
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [listed(OLD), listed(LEFTOVER), listed("games.db3")],
            unread: [],
        });
        const order: string[] = [];
        mocks.deleteDatabase.mockImplementation(async (database: DatabaseHandle) => {
            order.push(`delete:${database.id.id}:${currentLink(store)?.database}`);
            return null;
        });
        mocks.publishDatabaseList.mockImplementation(async () => {
            order.push(`publish:${currentLink(store)?.database}`);
        });
        mocks.importOpponentGames.mockImplementation(async () => {
            order.push("import");
            return {
                kind: "imported",
                database: handle("new"),
                accounts: [
                    { account, games: 40 },
                    { account: { provider: "chesscom", username: "magnus" }, games: 2 },
                ],
                merged: false,
            } satisfies OpponentImportOutcome;
        });

        const result = await runOpponentImport(deps, ID, "Carlsen, Magnus (online)");

        const request = mocks.importOpponentGames.mock.calls[0][0] as OpponentImportRequest;
        expect(result).toEqual({ kind: "imported", games: 42, merged: false, leftovers: 0 });
        expect(request.filename).toMatch(new RegExp(`^opponent-${ID}-[0-9a-f]{8}\\.db3$`));
        expect(request.filename).not.toBe(OLD);
        expect(request).toMatchObject({
            root,
            title: "Carlsen, Magnus (online)",
            accounts: [account],
            timeControls: ["blitz", "rapid", "classical", "correspondence"],
            lichessHandle: null,
        });
        // The listing is published with the new database in place before the link names it, and
        // once more after the previous database is gone.
        expect(order).toEqual([
            `delete:${LEFTOVER}:${OLD}`,
            "import",
            `publish:${OLD}`,
            `delete:${OLD}:${request.filename}`,
            `publish:${request.filename}`,
        ]);
        expect(currentLink(store)?.database).toBe(request.filename);
        expect(currentLink(store)?.downloadedAccounts).toEqual([account]);
        expect(mocks.forgetDeletedDatabase.mock.calls.map(([database]) => database.id.id)).toEqual([
            LEFTOVER,
            OLD,
        ]);
        // The previous database's tabs move to the new one instead of closing.
        expect(mocks.forgetDeletedDatabase.mock.calls[1][3]).toEqual({ replacedBy: handle("new") });
        expect(mocks.publishDatabaseList.mock.calls).toEqual([[mutateCache], [mutateCache]]);
    });

    test.each([
        ["no game matched", { ...imported(0), database: null }, { kind: "noGames", leftovers: 0 }],
        [
            "an account failed",
            {
                kind: "accountFailed",
                account,
                error: payload({ remoteHttpRejection: { status: 404, authorizationSent: false } }),
            },
            { kind: "accountFailed", account, reason: "notFound", leftovers: 0 },
        ],
    ] as const)(
        "keeps the previous database and the link when %s",
        async (_, outcome, expected) => {
            const { store, deps } = setup({ database: OLD });
            mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(OLD)], unread: [] });
            mocks.importOpponentGames.mockResolvedValue(outcome);

            await expect(runOpponentImport(deps, ID, "title")).resolves.toEqual(expected);

            expect(currentLink(store)?.database).toBe(OLD);
            expect(mocks.deleteDatabase).not.toHaveBeenCalled();
            // Only the refresh every ending gets; nothing waits for a listing here.
            expect(mocks.publishDatabaseList).toHaveBeenCalledExactlyOnceWith(deps.mutateCache);
        },
    );

    test("reports a failed and a cancelled import as such and keeps the previous database", async () => {
        const { store, deps } = setup({ database: OLD });
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(OLD)], unread: [] });
        const failure = payload({ category: "database", message: "disk I/O error" });
        mocks.importOpponentGames.mockRejectedValueOnce(failure);
        mocks.importOpponentGames.mockRejectedValueOnce(
            payload({ category: "cancellation", message: "Cancellation" }),
        );

        await expect(runOpponentImport(deps, ID, "title")).resolves.toEqual({
            kind: "failed",
            error: failure,
            leftovers: 0,
        });
        await expect(runOpponentImport(deps, ID, "title")).resolves.toEqual({
            kind: "cancelled",
            leftovers: 0,
        });

        expect(currentLink(store)?.database).toBe(OLD);
        expect(mocks.deleteDatabase).not.toHaveBeenCalled();
    });

    test("a leftover that cannot be deleted is counted and does not stop the run", async () => {
        const { deps } = setup();
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(LEFTOVER)], unread: [] });
        mocks.deleteDatabase.mockRejectedValue(payload({ category: "io", message: "busy" }));
        mocks.importOpponentGames.mockResolvedValue(imported(3));

        await expect(runOpponentImport(deps, ID, "title")).resolves.toEqual({
            kind: "imported",
            games: 3,
            merged: true,
            leftovers: 1,
        });
        expect(mocks.forgetDeletedDatabase).not.toHaveBeenCalled();
        // The cause goes to the log, sanitised; the user gets the count.
        expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
            "An opponent's online games could not be deleted: busy",
        );
    });

    test.each([
        [
            "no game matched",
            () => mocks.importOpponentGames.mockResolvedValue({ ...imported(0), database: null }),
            "noGames",
        ],
        [
            "an account failed",
            () =>
                mocks.importOpponentGames.mockResolvedValue({
                    kind: "accountFailed",
                    account,
                    error: payload({
                        remoteHttpRejection: { status: 429, authorizationSent: false },
                    }),
                }),
            "accountFailed",
        ],
        [
            "the import failed",
            () => mocks.importOpponentGames.mockRejectedValue(payload({ category: "database" })),
            "failed",
        ],
        [
            "the import was cancelled",
            () =>
                mocks.importOpponentGames.mockRejectedValue(
                    payload({ category: "cancellation", message: "Cancellation" }),
                ),
            "cancelled",
        ],
    ] as const)(
        "a leftover that cannot be deleted is still counted when %s",
        async (_, arrange, kind) => {
            const { deps } = setup();
            mocks.listWorkspaceDatabases.mockResolvedValue({
                entries: [listed(LEFTOVER)],
                unread: [],
            });
            mocks.deleteDatabase.mockRejectedValue(payload({ category: "io", message: "busy" }));
            arrange();

            const result = await runOpponentImport(deps, ID, "title");

            expect(result).toMatchObject({ kind, leftovers: 1 });
        },
    );

    test("previous games that cannot be deleted after an update are counted, and the link points at the new ones", async () => {
        const { store, deps } = setup({ database: OLD });
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(OLD)], unread: [] });
        mocks.deleteDatabase.mockRejectedValue(payload({ category: "io", message: "busy" }));
        mocks.importOpponentGames.mockResolvedValue(imported(5));

        const result = await runOpponentImport(deps, ID, "title");

        expect(result).toEqual({ kind: "imported", games: 5, merged: true, leftovers: 1 });
        expect(mocks.deleteDatabase.mock.calls.map(([database]) => database.id.id)).toEqual([OLD]);
        const request = mocks.importOpponentGames.mock.calls[0][0] as OpponentImportRequest;
        expect(currentLink(store)?.database).toBe(request.filename);
    });

    test("a deletion that reported its error only afterwards is no leftover", async () => {
        const { deps } = setup();
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(LEFTOVER)], unread: [] });
        mocks.deleteDatabase.mockRejectedValue(payload({ category: "durability" }));
        mocks.importOpponentGames.mockResolvedValue(imported(1));

        await expect(runOpponentImport(deps, ID, "title")).resolves.toMatchObject({ leftovers: 0 });
        expect(mocks.warn).not.toHaveBeenCalled();
    });

    test("the user's own Lichess login is passed on, the first one that has a handle", async () => {
        const { store, deps } = setup();
        const session = (username: string, handle?: string) => ({
            player: username,
            updatedAt: 1,
            lichess: {
                username,
                ...(handle ? { handle } : {}),
                account: { id: username, username, perfs: {} },
            },
        });
        // An account added without a login has no handle and is passed over.
        store.set(sessionsAtom, [
            session("public"),
            session("me", "lichess-handle-1"),
            session("other", "lichess-handle-2"),
        ] as never);
        mocks.importOpponentGames.mockResolvedValue(imported(1));

        await runOpponentImport(deps, ID, "title");

        expect(
            (mocks.importOpponentGames.mock.calls[0][0] as OpponentImportRequest).lichessHandle,
        ).toBe("lichess-handle-1");
    });

    test("a second start joins the running import, which is in flight under its ticket", async () => {
        const { store, deps } = setup();
        let finish: (outcome: OpponentImportOutcome) => void = () => {};
        mocks.importOpponentGames.mockReturnValue(
            new Promise<OpponentImportOutcome>((resolve) => {
                finish = resolve;
            }),
        );

        const first = runOpponentImport(deps, ID, "title");
        const second = runOpponentImport(deps, ID, "title");
        expect(second).toBe(first);
        expect(store.get(opponentImportsAtom).get(ID)).toBeNull();
        await vi.waitFor(() => expect(store.get(opponentImportsAtom).get(ID)).toBe("ticket-1"));

        await cancelOpponentImport(store, ID);
        expect(mocks.cancelDownload).toHaveBeenCalledExactlyOnceWith("ticket-1");

        finish(imported(1));
        await first;
        expect(mocks.importOpponentGames).toHaveBeenCalledTimes(1);
        expect(store.get(opponentImportsAtom).has(ID)).toBe(false);
    });

    test("the link names the new database only once the listing has been published", async () => {
        const { store, deps } = setup();
        mocks.importOpponentGames.mockResolvedValue(imported(2));
        let published: () => void = () => {};
        mocks.publishDatabaseList.mockReturnValueOnce(
            new Promise<void>((resolve) => {
                published = resolve;
            }),
        );
        let ended = false;
        const run = runOpponentImport(deps, ID, "title").then((result) => {
            ended = true;
            return result;
        });
        await vi.waitFor(() => expect(mocks.publishDatabaseList).toHaveBeenCalledOnce());
        await Promise.resolve();

        // The download is over: the run is still in flight, but its spent ticket is gone, so
        // nothing offers a cancel that could not work. The link waits for the listing.
        expect(currentLink(store)?.database).toBeUndefined();
        expect(store.get(opponentImportsAtom).get(ID)).toBeNull();
        await cancelOpponentImport(store, ID);
        expect(mocks.cancelDownload).not.toHaveBeenCalled();
        await expect(removeOpponentGames(deps, ID)).rejects.toThrow("opponent import is running");
        expect(ended).toBe(false);

        published();
        await expect(run).resolves.toMatchObject({ kind: "imported", games: 2 });
        const filename = (mocks.importOpponentGames.mock.calls[0][0] as OpponentImportRequest)
            .filename;
        expect(currentLink(store)?.database).toBe(filename);
        expect(store.get(opponentImportsAtom).has(ID)).toBe(false);
        // The run has left the registry: its games can be removed again.
        await expect(removeOpponentGames(deps, ID)).resolves.toBe(0);
    });

    test("a listing that cannot be read does not undo the download or hold the run", async () => {
        const { store, deps } = setup();
        mocks.importOpponentGames.mockResolvedValue(imported(2));
        mocks.publishDatabaseList.mockRejectedValue(new Error("listing failed"));

        await expect(runOpponentImport(deps, ID, "title")).resolves.toMatchObject({
            kind: "imported",
            games: 2,
        });

        const filename = (mocks.importOpponentGames.mock.calls[0][0] as OpponentImportRequest)
            .filename;
        expect(currentLink(store)?.database).toBe(filename);
        expect(store.get(opponentImportsAtom).has(ID)).toBe(false);
        // Both refreshes failed, the one before the link switched and the one at the end.
        await vi.waitFor(() => expect(mocks.warn).toHaveBeenCalledTimes(2));
        for (const [message] of mocks.warn.mock.calls) {
            expect(message).toBe(
                "The database list could not be refreshed after an opponent's online games changed: listing failed",
            );
        }
        await expect(removeOpponentGames(deps, ID)).resolves.toBe(0);
    });

    test("an unknown link fails without asking for anything", async () => {
        const { deps } = setup();

        const result = await runOpponentImport(deps, "22222222-2222-4222-8222-222222222222", "t");

        expect(result.kind).toBe("failed");
        expect(mocks.importOpponentGames).not.toHaveBeenCalled();
    });

    test.each([
        [
            "success",
            (resolve: (o: OpponentImportOutcome) => void) => resolve(imported(1)),
            "imported",
        ],
        [
            "cancel",
            (_: (o: OpponentImportOutcome) => void, reject: (e: unknown) => void) =>
                reject(payload({ category: "cancellation", message: "Cancellation" })),
            "cancelled",
        ],
        [
            "failure",
            (_: (o: OpponentImportOutcome) => void, reject: (e: unknown) => void) =>
                reject(payload({ category: "database", message: "disk I/O error" })),
            "failed",
        ],
    ] as const)(
        "isOpponentImportRunning is false before, true while running, and false after %s",
        async (_, settle, expectedKind) => {
            const { deps } = setup();
            let resolveImport: (outcome: OpponentImportOutcome) => void = () => {};
            let rejectImport: (error: unknown) => void = () => {};
            mocks.importOpponentGames.mockReturnValue(
                new Promise<OpponentImportOutcome>((resolve, reject) => {
                    resolveImport = resolve;
                    rejectImport = reject;
                }),
            );

            expect(isOpponentImportRunning(ID)).toBe(false);
            const run = runOpponentImport(deps, ID, "title");
            expect(isOpponentImportRunning(ID)).toBe(true);
            expect(isOpponentImportRunning("22222222-2222-4222-8222-222222222222")).toBe(false);
            await vi.waitFor(() => expect(mocks.importOpponentGames).toHaveBeenCalledOnce());
            expect(isOpponentImportRunning(ID)).toBe(true);

            settle(resolveImport, rejectImport);
            await expect(run).resolves.toMatchObject({ kind: expectedKind });
            expect(isOpponentImportRunning(ID)).toBe(false);
        },
    );
});

describe("where the opponent's games go", () => {
    const club = { id: { id: "club" }, kind: "databaseFolder" } as const;
    const unreadFolder = { filename: "Locked", error: "denied", kind: "folder", parent: null };

    test.each([
        [
            "a first download goes into the Opponents folder",
            undefined,
            [],
            { kind: "default", folder: "opponents" },
        ],
        [
            "a refresh stays in the previous file's folder",
            OLD,
            [{ ...listed(OLD), parent: club }],
            { kind: "folder", folder: club },
        ],
        ["a refresh of a file at the top stays at the top", OLD, [listed(OLD)], { kind: "root" }],
        [
            "a refresh whose folder is no longer listed goes into the Opponents folder",
            OLD,
            [{ ...listed(OLD), parent: { id: { id: "gone" }, kind: "databaseFolder" } }],
            { kind: "default", folder: "opponents" },
        ],
    ] as const)("%s", async (_label, database, entries, target) => {
        const { deps } = setup({ database });
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries,
            folders: [{ handle: club, name: "Club", parent: null }],
            unread: [],
        });
        mocks.importOpponentGames.mockResolvedValue(imported(3));

        await runOpponentImport(deps, ID, "Carlsen, Magnus (online)");

        expect(mocks.importOpponentGames.mock.calls[0][0]).toMatchObject({ target });
    });

    test.each([
        [
            "two files share the link's name",
            [listed(OLD), { ...listed(OLD), handle: handle("copy") }],
            [],
        ],
        [
            "the link's file cannot be read",
            [],
            [{ filename: OLD, error: "locked", kind: "database", parent: null }],
        ],
        ["a folder that could hold it cannot be read", [], [unreadFolder]],
    ] as const)(
        "nothing is downloaded or deleted, and the link is kept, when %s",
        async (_label, entries, unread) => {
            const { store, deps } = setup({ database: OLD });
            mocks.listWorkspaceDatabases.mockResolvedValue({ entries, folders: [], unread });

            const result = await runOpponentImport(deps, ID, "Carlsen, Magnus (online)");

            expect(result.kind).toBe("failed");
            await expect(removeOpponentGames(deps, ID)).rejects.toThrow("unavailable");
            await expect(unlinkOpponent(deps, ID)).rejects.toThrow("unavailable");
            expect(mocks.importOpponentGames).not.toHaveBeenCalled();
            expect(mocks.deleteDatabase).not.toHaveBeenCalled();
            expect(currentLink(store)?.database).toBe(OLD);
        },
    );
});

describe("removing online games and unlinking", () => {
    test("neither is possible while the link's import is running", async () => {
        const { store, deps } = setup({ database: OLD });
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(OLD)], unread: [] });
        let finish: (outcome: OpponentImportOutcome) => void = () => {};
        mocks.importOpponentGames.mockReturnValue(
            new Promise<OpponentImportOutcome>((resolve) => {
                finish = resolve;
            }),
        );
        const run = runOpponentImport(deps, ID, "title");
        await vi.waitFor(() => expect(mocks.importOpponentGames).toHaveBeenCalledOnce());

        await expect(removeOpponentGames(deps, ID)).rejects.toThrow("opponent import is running");
        await expect(unlinkOpponent(deps, ID)).rejects.toThrow("opponent import is running");

        expect(mocks.deleteDatabase).not.toHaveBeenCalled();
        expect(currentLink(store)?.database).toBe(OLD);
        finish({ kind: "imported", database: null, accounts: [], merged: true });
        await run;
    });

    test("removing the games deletes every file of the link and keeps its accounts", async () => {
        const { store, deps, mutateCache } = setup({ database: OLD });
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [listed(OLD), listed(LEFTOVER), listed("games.db3")],
            unread: [],
        });

        await expect(removeOpponentGames(deps, ID)).resolves.toBe(0);

        expect(mocks.deleteDatabase.mock.calls.map(([database]) => database.id.id)).toEqual([
            OLD,
            LEFTOVER,
        ]);
        expect(currentLink(store)).toEqual({
            id: ID,
            playerName: "Carlsen, Magnus",
            accounts: [account],
            filter: defaultOpponentFilter(),
        });
        expect(mocks.forgetDeletedDatabase).toHaveBeenCalledTimes(2);
        expect(mocks.publishDatabaseList).toHaveBeenCalledExactlyOnceWith(mutateCache);
    });

    test("a listing that cannot be read after a removal is logged and fails nothing", async () => {
        const { store, deps } = setup({ database: OLD });
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(OLD)], unread: [] });
        mocks.publishDatabaseList.mockRejectedValue(new Error("listing failed"));

        await expect(removeOpponentGames(deps, ID)).resolves.toBe(0);

        expect(currentLink(store)?.database).toBeUndefined();
        await vi.waitFor(() =>
            expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
                "The database list could not be refreshed after an opponent's online games changed: listing failed",
            ),
        );
    });

    test("a failed deletion keeps the link as it was, for removal and for unlinking", async () => {
        const { store, deps } = setup({ database: OLD });
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(OLD)], unread: [] });
        const failure = payload({ category: "io", message: "busy" });
        mocks.deleteDatabase.mockRejectedValue(failure);

        await expect(removeOpponentGames(deps, ID)).rejects.toBe(failure);
        await expect(unlinkOpponent(deps, ID)).rejects.toBe(failure);

        expect(currentLink(store)?.database).toBe(OLD);
    });

    test("a deletion that applied despite its error counts as deleted", async () => {
        const { store, deps } = setup({ database: OLD });
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(OLD)], unread: [] });
        mocks.deleteDatabase.mockRejectedValue(payload({ category: "partial-removal" }));

        await expect(unlinkOpponent(deps, ID)).resolves.toBe(0);

        expect(currentLink(store)).toBeUndefined();
        expect(mocks.forgetDeletedDatabase).toHaveBeenCalledTimes(1);
    });

    test("unlinking removes the link, and a leftover it cannot delete does not keep it", async () => {
        const { store, deps } = setup({ database: OLD });
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [listed(OLD), listed(LEFTOVER)],
            unread: [],
        });
        mocks.deleteDatabase.mockImplementation(async (database: DatabaseHandle) => {
            if (database.id.id === LEFTOVER) throw payload({ category: "io", message: "busy" });
            return null;
        });

        await expect(unlinkOpponent(deps, ID)).resolves.toBe(1);

        expect(currentLink(store)).toBeUndefined();
    });

    test("a link without downloaded games is unlinked without deleting anything", async () => {
        const { store, deps } = setup();

        await expect(unlinkOpponent(deps, ID)).resolves.toBe(0);

        expect(mocks.deleteDatabase).not.toHaveBeenCalled();
        expect(currentLink(store)).toBeUndefined();
    });
});

describe("the open boards of an updated opponent", () => {
    const OTB = handle("otb.db3");
    /** Players by file; the update numbers them anew. */
    let files: Record<string, Record<number, string>>;

    beforeEach(() => {
        files = {
            [OLD]: { 5: "DrNykterstein", 6: "Rival", 7: "Gone" },
            new: { 5: "Somebody", 9: "DrNykterstein", 11: "Rival" },
        };
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [listed(OLD)], unread: [] });
        mocks.importOpponentGames.mockResolvedValue(imported(3));
        mocks.deleteDatabase.mockImplementation(async (database: DatabaseHandle) => {
            delete files[database.id.id];
            return null;
        });
        mocks.getPlayer.mockImplementation(async (file: DatabaseHandle, id: number) => {
            const players = files[file.id.id];
            if (!players) throw payload({ category: "io", message: "no such file" });
            return players[id] ? { id, name: players[id] } : null;
        });
        mocks.getPlayers.mockImplementation(async (file: DatabaseHandle, query: PlayerQuery) => {
            if (query.nameMatch !== "exact") throw new Error("only an exact name is one player");
            const data = Object.entries(files[file.id.id] ?? {})
                .filter(([, name]) => name.toLowerCase() === query.name?.toLowerCase())
                .map(([id, name]) => ({ id: Number(id), name }));
            return { data, count: null };
        });
    });

    function withBoards(boards: TabExplorer[], link: Partial<OpponentLink> = {}) {
        const result = setup({ database: OLD, ...link });
        const ids = boards.map(() => crypto.randomUUID());
        result.store.set(
            tabsAtom,
            boards.map((explorer, index) => ({
                name: "Board",
                value: ids[index],
                type: "analysis" as const,
                gameOrigin: { kind: "none" as const },
                explorer,
            })),
        );
        const board = (index: number) => ({
            record: result.store.get(tabsAtom)[index]?.explorer,
            pinned: result.store.get(pinnedExplorerDatabaseFamily(ids[index])),
            options: result.store.get(localOptionsFamily(ids[index])),
            comparison: result.store.get(pinnedExplorerComparisonFamily(ids[index])),
        });
        return { ...result, ids, board };
    }

    const pinnedTo = (file: string, player: number): TabExplorer => ({
        pinned: handle(file),
        options: { player, player_database: file, color: "black", result: "any" },
    });
    const playerTab = (
        database: DatabaseHandle,
        player: number,
        color: PlayerEntry["color"] = "white",
    ): PlayerEntry => ({ database, player, color, result: "won" });
    const playerTabs = (entries: PlayerEntry[], selected = entries[0]): PlayersComparison => ({
        kind: "players",
        entries,
        selected: {
            database: selected.database.id.id,
            player: selected.player,
            color: selected.color,
        },
    });

    test("follow to the new file and the player's new id, written atoms or not", async () => {
        const { store, deps, ids, board } = withBoards([pinnedTo(OLD, 5), pinnedTo(OLD, 5)]);
        // The first board's atoms were written, so they no longer read the tab record.
        store.set(pinnedExplorerDatabaseFamily(ids[0]), handle(OLD));
        store.set(localOptionsFamily(ids[0]), (options) => ({ ...options, fen: "shown" }));

        await runOpponentImport(deps, ID, "title");

        for (const index of [0, 1]) {
            const { record, pinned, options } = board(index);
            expect(pinned).toEqual(handle("new"));
            expect(options).toMatchObject({ player: 9, player_database: "new", color: "black" });
            expect(record?.pinned).toEqual(handle("new"));
            expect(record?.options).toMatchObject({ player: 9, player_database: "new" });
        }
        expect(board(0).options.fen).toBe("shown");
    });

    test("follow for a rival and without a player filter", async () => {
        const { deps, board } = withBoards([pinnedTo(OLD, 6), { pinned: handle(OLD) }]);

        await runOpponentImport(deps, ID, "title");

        expect(board(0)).toMatchObject({ pinned: handle("new"), options: { player: 11 } });
        expect(board(1)).toMatchObject({ pinned: handle("new"), options: { player: null } });
    });

    test("follow the opponent when the merge gives him another of his usernames", async () => {
        files.new = { 4: "magnus" };
        const { deps, board } = withBoards([pinnedTo(OLD, 5)], {
            accounts: [account, { provider: "chesscom", username: "magnus" }],
            downloadedAccounts: [account],
        });

        await runOpponentImport(deps, ID, "title");

        expect(board(0)).toMatchObject({ pinned: handle("new"), options: { player: 4 } });
    });

    test("follow the opponent when the account they show was removed before the update", async () => {
        const magnus = { provider: "chesscom", username: "magnus" } as const;
        files.new = { 4: "magnus" };
        const { deps, board } = withBoards([pinnedTo(OLD, 5)], {
            accounts: [magnus],
            downloadedAccounts: [account, magnus],
        });

        await runOpponentImport(deps, ID, "title");

        expect(board(0)).toMatchObject({ pinned: handle("new"), options: { player: 4 } });
    });

    test("keep the username they show while his accounts stay separate players", async () => {
        const magnus = { provider: "chesscom", username: "magnus" } as const;
        files[OLD][8] = "magnus";
        files.new[12] = "magnus";
        const { deps, board } = withBoards([pinnedTo(OLD, 8)], { accounts: [account, magnus] });

        await runOpponentImport(deps, ID, "title");

        expect(board(0).options.player).toBe(12);
    });

    test("move the player tabs beside another database and keep the rest of them", async () => {
        const { store, deps, ids, board } = withBoards([
            {
                ...pinnedTo("otb.db3", 5),
                comparison: playerTabs(
                    [
                        playerTab(OTB, 5),
                        playerTab(handle(OLD), 5, "black"),
                        playerTab(handle(OLD), 7),
                    ],
                    playerTab(handle(OLD), 5, "black"),
                ),
            },
        ]);
        // Written atoms no longer read the tab record.
        store.set(pinnedExplorerComparisonFamily(ids[0]), (value) => value && { ...value });

        await runOpponentImport(deps, ID, "title");

        expect(board(0)).toMatchObject({
            pinned: OTB,
            options: { player: 5, player_database: "otb.db3" },
        });
        const expected = playerTabs(
            [playerTab(OTB, 5), playerTab(handle("new"), 9, "black"), playerTab(handle(OLD), 7)],
            playerTab(handle("new"), 9, "black"),
        );
        expect(board(0).comparison).toEqual(expected);
        expect(board(0).record?.comparison).toEqual(expected);
    });

    test("share one player tab when two usernames became one player", async () => {
        const magnus = { provider: "chesscom", username: "magnus" } as const;
        files[OLD][8] = "magnus";
        const { deps, board } = withBoards(
            [
                {
                    pinned: OTB,
                    comparison: playerTabs(
                        [playerTab(handle(OLD), 5), playerTab(handle(OLD), 8)],
                        playerTab(handle(OLD), 8),
                    ),
                },
            ],
            { accounts: [account, magnus] },
        );

        await runOpponentImport(deps, ID, "title");

        expect(board(0).comparison).toEqual(playerTabs([playerTab(handle("new"), 9)]));
    });

    test("stay as they are when their player is gone or cannot be looked up", async () => {
        const { deps, board } = withBoards([
            // Only the pin stays behind: the player tab beside it names somebody who was found.
            { ...pinnedTo(OLD, 7), comparison: playerTabs([playerTab(handle(OLD), 5)]) },
            pinnedTo(OLD, 6),
            pinnedTo(OLD, 5),
            // A number the previous file has no player for.
            pinnedTo(OLD, 99),
        ]);
        const getPlayer = mocks.getPlayer.getMockImplementation()!;
        mocks.getPlayer.mockImplementation(async (file: DatabaseHandle, id: number) => {
            if (id === 6) throw payload({ category: "database", message: "busy" });
            return getPlayer(file, id);
        });

        await expect(runOpponentImport(deps, ID, "title")).resolves.toMatchObject({
            kind: "imported",
        });

        expect(board(0)).toMatchObject({ pinned: handle(OLD), options: { player: 7 } });
        expect(board(0).comparison).toEqual(playerTabs([playerTab(handle("new"), 9)]));
        expect(board(1)).toMatchObject({ pinned: handle(OLD), options: { player: 6 } });
        expect(board(3)).toMatchObject({ pinned: handle(OLD), options: { player: 99 } });
        expect(board(2)).toMatchObject({ pinned: handle("new"), options: { player: 9 } });
        expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
            "A board's player could not be looked up for the updated online games: busy",
        );
    });

    test.each([
        ["failed", () => mocks.importOpponentGames.mockRejectedValue(payload({}))],
        [
            "empty",
            () => mocks.importOpponentGames.mockResolvedValue({ ...imported(0), database: null }),
        ],
    ])("are untouched by a %s update, as is a board of another database", async (_, arrange) => {
        const { store, deps } = withBoards([pinnedTo(OLD, 5), pinnedTo("otb.db3", 5)]);
        const before = store.get(tabsAtom);
        arrange();

        await runOpponentImport(deps, ID, "title");

        expect(store.get(tabsAtom)).toEqual(before);
        expect(mocks.getPlayer).not.toHaveBeenCalled();
    });

    describe("with the app-wide choices the deletion clears", () => {
        const filters = {
            player: 5,
            color: "black" as const,
            result: "any" as const,
            start_date: "2024.01.01",
        };

        test("the reference database, its filters and its comparison follow", async () => {
            const { store, deps } = withBoards([]);
            mocks.forgetDeletedDatabase.mockImplementation((deleted: DatabaseHandle) => {
                store.set(referenceDbAtom, null);
                store.set(forgetExplorerDatabaseAtom, deleted);
            });
            store.set(referenceDbAtom, handle(OLD));
            store.set(comparisonDbAtom, handle(OLD));
            store.set(explorerDatabaseFiltersAtom, [{ database: OLD, filters }]);

            await runOpponentImport(deps, ID, "title");

            expect(store.get(referenceDbAtom)).toEqual(handle("new"));
            expect(store.get(comparisonDbAtom)).toEqual(handle("new"));
            // As with every replaced database, the player filter and its colour do not follow.
            expect(store.get(explorerDatabaseFiltersAtom)).toEqual([
                { database: "new", filters: { ...filters, player: null, color: "white" } },
            ]);
        });

        test("they stay with a previous database that could not be deleted", async () => {
            const { store, deps } = withBoards([]);
            mocks.deleteDatabase.mockRejectedValue(payload({ category: "io", message: "busy" }));
            store.set(referenceDbAtom, handle(OLD));
            const entries = [{ database: OLD, filters }];
            store.set(explorerDatabaseFiltersAtom, entries);

            await runOpponentImport(deps, ID, "title");

            expect(store.get(referenceDbAtom)).toEqual(handle(OLD));
            expect(store.get(explorerDatabaseFiltersAtom)).toEqual(entries);
        });

        test("the player tabs follow with their players", async () => {
            const { store, deps } = withBoards([]);
            mocks.forgetDeletedDatabase.mockImplementation((deleted: DatabaseHandle) =>
                store.set(forgetExplorerDatabaseAtom, deleted),
            );
            store.set(comparisonDbAtom, playerTabs([playerTab(OTB, 5), playerTab(handle(OLD), 5)]));

            await runOpponentImport(deps, ID, "title");

            expect(store.get(comparisonDbAtom)).toEqual(
                playerTabs([playerTab(OTB, 5), playerTab(handle("new"), 9)]),
            );
        });
    });

    test("of another database stay on it after an update, and nothing is written", async () => {
        const { store, deps } = withBoards([
            { ...pinnedTo("otb.db3", 5), comparison: playerTabs([playerTab(OTB, 5)]) },
        ]);
        const before = store.get(tabsAtom);
        const appWide = playerTabs([playerTab(OTB, 5), playerTab(handle(OLD), 7)]);
        store.set(comparisonDbAtom, appWide);

        await runOpponentImport(deps, ID, "title");

        expect(store.get(tabsAtom)).toBe(before);
        // Its one tab of the previous games names somebody who is gone.
        expect(store.get(comparisonDbAtom)).toBe(appWide);
    });
});
