import { createStore } from "jotai";
import type { ScopedMutator } from "swr";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    publishDatabaseList: vi.fn(),
    linkedCollectionsSupported: vi.fn(),
    downloadDestinationIsKnown: vi.fn(),
    issueDownloadDestination: vi.fn(),
    prepareAccountCollection: vi.fn(),
    importAccountGames: vi.fn(),
    pendingAccountCompletions: vi.fn(),
    acknowledgeAccountCompletion: vi.fn(),
    warnSafely: vi.fn(),
    show: vi.fn(),
    completionChanged: vi.fn(),
    logPlayedGames: vi.fn(),
}));

vi.mock("@/platform/tauri", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/tauri")>()),
    tauri: {
        linkedCollectionsSupported: mocks.linkedCollectionsSupported,
        downloadDestinationIsKnown: mocks.downloadDestinationIsKnown,
        issueDownloadDestination: mocks.issueDownloadDestination,
        prepareAccountCollection: mocks.prepareAccountCollection,
        importAccountGames: mocks.importAccountGames,
        pendingAccountCompletions: mocks.pendingAccountCompletions,
        acknowledgeAccountCompletion: mocks.acknowledgeAccountCompletion,
    },
    tauriSubscriptions: {
        completionChanged: async (listener: () => void) => {
            mocks.completionChanged.mockImplementation(listener);
            return () => undefined;
        },
    },
}));
vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/errors")>()),
    warnSafely: mocks.warnSafely,
}));
vi.mock("./playedGamesLog", () => ({ logPlayedGames: mocks.logPlayedGames }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.show } }));
vi.mock("@/hooks/useDatabaseList", () => ({ publishDatabaseList: mocks.publishDatabaseList }));
vi.mock("@/utils/files", () => ({ ensureFileWorkspace: async () => ({ id: { id: "library" } }) }));

import { accountDownloadsInFlightAtom, downloadDestinationAtom, sessionsAtom } from "./atoms";
import {
    downloadAccountGames,
    downloadInAccountTurn,
    runForAccount,
    syncDownloadedAccounts,
} from "./accountDownload";

const mutate = vi.fn() as unknown as ScopedMutator;

const database = (provider: string, account: string, games = 3, status = "ready") => ({
    type: "success",
    file: { id: { id: `${account}-db` }, kind: "database" },
    filename: `${account}.db3`,
    game_count: games,
    collection: { account: { provider, account }, status },
});

/** The native side keeps a finished import until it is acknowledged. */
let retained: { id: string }[];
let store: ReturnType<typeof createStore>;

beforeEach(() => {
    vi.clearAllMocks();
    retained = [];
    store = createStore();
    store.set(sessionsAtom, [
        { lichess: { username: "Ann", account: {} as never, handle: "h" }, updatedAt: 1 },
        { chessCom: { username: "Ben", stats: {} as never }, updatedAt: 1 },
    ]);
    mocks.publishDatabaseList.mockResolvedValue({
        databases: [database("lichess", "ann"), database("chesscom", "ben")],
        collections: [],
        unread: [],
    });
    mocks.linkedCollectionsSupported.mockResolvedValue(true);
    mocks.prepareAccountCollection.mockImplementation(async (_workspace, { account }) => ({
        collection: { id: `${account}-collection`, status: "ready", fetchSinceMs: "1700000000000" },
        migrationRequired: false,
        destination: { id: "batches" },
        pendingBatch: null,
    }));
    mocks.pendingAccountCompletions.mockImplementation(async () => retained);
    mocks.acknowledgeAccountCompletion.mockImplementation(async (id: string) => {
        retained = retained.filter((entry) => entry.id !== id);
    });
    mocks.importAccountGames.mockImplementation(async (request) => {
        const completion = {
            id: `import-${request.account}`,
            request,
            progressId: "p",
            attempt: 1,
            outcome: { state: "succeeded", result: { collectionNotice: false } },
            publication: { durability: "Durable" },
            committedDatabase: null,
            deletionPending: false,
            importing: false,
        };
        retained = [...retained, completion];
        return completion;
    });
});

const importedAccounts = () =>
    mocks.importAccountGames.mock.calls.map(([request]) => request.account);

describe("syncDownloadedAccounts", () => {
    test("fetches since the last download for each account and takes every result", async () => {
        await syncDownloadedAccounts(store, mutate, new AbortController().signal);

        expect(mocks.importAccountGames).toHaveBeenCalledTimes(2);
        expect(mocks.importAccountGames.mock.calls[0][0]).toMatchObject({
            provider: "lichess",
            account: "Ann",
            accountHandle: "h",
            sinceMs: 1700000000000n,
            target: { kind: "linked", collection: "Ann-collection" },
        });
        // An import nobody takes would answer every later download of the account.
        expect(retained).toEqual([]);
        expect(store.get(accountDownloadsInFlightAtom).size).toBe(0);
        expect(mocks.show).not.toHaveBeenCalled();
    });

    test("logs a failed import, shows nothing and goes on with the next account", async () => {
        mocks.importAccountGames.mockImplementationOnce(async (request) => {
            const completion = {
                id: "failed",
                request,
                progressId: "p",
                attempt: 1,
                outcome: {
                    state: "failed",
                    result: { tag: "backend-error", category: "network", message: "offline" },
                },
                publication: null,
                committedDatabase: null,
                deletionPending: false,
                importing: false,
            };
            retained = [completion];
            // The native side announces the result too, so it is also applied from the snapshot.
            mocks.completionChanged();
            await new Promise((resolve) => setTimeout(resolve, 0));
            return completion;
        });

        await syncDownloadedAccounts(store, mutate, new AbortController().signal);

        expect(importedAccounts()).toEqual(["Ann", "Ben"]);
        expect(retained).toEqual([]);
        expect(mocks.show).not.toHaveBeenCalled();
        expect(mocks.warnSafely).toHaveBeenCalledWith(
            expect.stringContaining("Fetching new games of lichess_ann failed"),
        );
        const background = mocks.warnSafely.mock.calls.filter(([message]) =>
            message.startsWith("Background download of lichess_ann failed"),
        );
        expect(background).toHaveLength(1);
    });

    test.each([
        ["never downloaded", []],
        ["empty", [database("lichess", "ann", 0)]],
        ["unavailable", [database("lichess", "ann", 3, "missing")]],
    ])("leaves an account alone whose database is %s", async (_name, databases) => {
        mocks.publishDatabaseList.mockResolvedValue({ databases, collections: [], unread: [] });
        await syncDownloadedAccounts(store, mutate, new AbortController().signal);
        expect(mocks.prepareAccountCollection).not.toHaveBeenCalled();
    });

    test.each([
        ["known", { id: "downloads" }, true, 2],
        ["gone", { id: "downloads" }, false, 0],
        ["unset", null, true, 0],
    ])(
        "uses plain databases with a saved folder that is %s and never opens the folder picker",
        async (_name, saved, known, imports) => {
            mocks.linkedCollectionsSupported.mockResolvedValue(false);
            mocks.downloadDestinationIsKnown.mockResolvedValue(known);
            store.set(downloadDestinationAtom, saved);
            mocks.publishDatabaseList.mockResolvedValue({
                databases: [
                    { ...database("lichess", "ann_lichess"), collection: undefined },
                    { ...database("chesscom", "ben_chesscom"), collection: undefined },
                ],
                collections: [],
                unread: [],
            });

            await syncDownloadedAccounts(store, mutate, new AbortController().signal);

            expect(mocks.importAccountGames).toHaveBeenCalledTimes(imports);
            expect(mocks.issueDownloadDestination).not.toHaveBeenCalled();
            expect(store.get(downloadDestinationAtom)).toEqual(saved);
            expect(mocks.warnSafely).not.toHaveBeenCalled();
        },
    );

    test("reads nothing without a connected account", async () => {
        store.set(sessionsAtom, []);
        await syncDownloadedAccounts(store, mutate, new AbortController().signal);
        expect(mocks.publishDatabaseList).not.toHaveBeenCalled();
    });

    test("starts no further account once the window closes", async () => {
        const controller = new AbortController();
        mocks.prepareAccountCollection.mockImplementation(async () => {
            controller.abort();
            return { migrationRequired: true, collection: null };
        });
        await syncDownloadedAccounts(store, mutate, controller.signal);
        expect(mocks.prepareAccountCollection).toHaveBeenCalledOnce();
    });
});

test("a background download without a saved folder says that it was skipped", async () => {
    mocks.linkedCollectionsSupported.mockResolvedValue(false);
    const plain = { ...database("lichess", "ann_lichess"), collection: undefined };
    const account = {
        provider: "lichess",
        username: "Ann",
        title: "Ann",
        database: plain as never,
    } as const;
    expect(await downloadInAccountTurn(store, account, { mutate })).toEqual({ status: "skipped" });
    expect(mocks.logPlayedGames).not.toHaveBeenCalled();
});

test("a finished download writes the games into the training log; its failure stays its own", async () => {
    mocks.logPlayedGames.mockRejectedValue(new Error("busy"));
    const account = { provider: "lichess", username: "Ann", title: "Ann", database: null } as const;
    expect(await downloadAccountGames(store, account, { mutate })).toEqual({ status: "finished" });
    await vi.waitFor(() => expect(mocks.logPlayedGames).toHaveBeenCalledExactlyOnceWith(store));
});

test("a download waiting for its turn stays marked while another one of the account ends", async () => {
    const account = { provider: "lichess", username: "Ann", title: "Ann", database: null } as const;
    let waiting!: Promise<unknown>;
    await runForAccount("lichess_ann", async () => {
        waiting = downloadAccountGames(store, account, { mutate });
        await downloadInAccountTurn(store, account, { mutate });
        expect(store.get(accountDownloadsInFlightAtom).has("lichess_ann")).toBe(true);
    });
    expect(await waiting).toEqual({ status: "finished" });
    expect(store.get(accountDownloadsInFlightAtom).size).toBe(0);
});

test("a second download of an account is skipped while the first runs", async () => {
    const account = { provider: "lichess", username: "Ann", title: "Ann", database: null } as const;
    let finish!: () => void;
    mocks.linkedCollectionsSupported.mockReturnValueOnce(
        new Promise((resolve) => (finish = () => resolve(true))),
    );
    const first = downloadAccountGames(store, account, { mutate });
    expect(await downloadAccountGames(store, account)).toEqual({ status: "skipped" });
    finish();
    expect(await first).toEqual({ status: "finished" });
});

test("work of one account runs in turn, also after a failure, and accounts do not wait for each other", async () => {
    const order: string[] = [];
    let fail!: () => void;
    const first = runForAccount(
        "a",
        () => new Promise<void>((_resolve, reject) => (fail = () => reject(new Error("no")))),
    );
    const second = runForAccount("a", async () => void order.push("a2"));
    await runForAccount("b", async () => void order.push("b"));
    expect(order).toEqual(["b"]);
    fail();
    await expect(first).rejects.toThrow("no");
    await second;
    expect(order).toEqual(["b", "a2"]);
});
