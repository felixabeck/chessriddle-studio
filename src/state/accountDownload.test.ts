import i18n from "i18next";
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
    logFailureSafely: vi.fn(),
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
    logFailureSafely: mocks.logFailureSafely,
}));
vi.mock("./playedGamesLog", () => ({ logPlayedGames: mocks.logPlayedGames }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.show } }));
vi.mock("@/hooks/useDatabaseList", () => ({ publishDatabaseList: mocks.publishDatabaseList }));
vi.mock("@/utils/files", () => ({ ensureFileWorkspace: async () => ({ id: { id: "library" } }) }));

import { TauriCommandError } from "@/platform/tauri";
import { observeAccountCompletions } from "./accountCompletions";
import { accountFetchStatesAtom, clearAccountFetchProblem } from "./accountFetchProblems";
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

const problemOf = (key: string) => store.get(accountFetchStatesAtom).get(key)?.problem;

const ann = { provider: "lichess", username: "Ann", title: "Ann", database: null } as const;

/** What the native side answers and keeps for a failed import. */
const failedImport = (request: unknown, result: object, overrides: object = {}) => ({
    id: "failed",
    request,
    progressId: "p",
    attempt: 1,
    outcome: { state: "failed", result: { tag: "backend-error", ...result } },
    publication: null,
    stored: false,
    committedDatabase: null,
    deletionPending: false,
    importing: false,
    ...overrides,
});

const failNextImport = (result: object, overrides: object = {}) =>
    mocks.importAccountGames.mockImplementationOnce(async (request) => {
        const completion = failedImport(request, result, overrides);
        retained = [...retained, completion];
        return completion;
    });

const offline = { category: "network", message: "offline" };
const refused = (status: number, authorizationSent = true) => ({
    category: "network",
    message: `HTTP ${status}`,
    remoteHttpRejection: { status, authorizationSent },
});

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
            expect(mocks.warnSafely.mock.calls.map(([message]) => message)).toEqual(
                imports > 0
                    ? []
                    : [
                          "Fetching new games of lichess_ann did not run: skipped",
                          "Fetching new games of chesscom_ben did not run: skipped",
                      ],
            );
            expect(problemOf("lichess_ann") ?? null).toBeNull();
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
    expect(await downloadInAccountTurn(store, account, { mutate, quiet: true })).toEqual({
        status: "skipped",
    });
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
    expect(await downloadAccountGames(store, account, { mutate })).toEqual({ status: "skipped" });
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

describe("the result of a download whose card is gone", () => {
    const card = () => ({ refresh: vi.fn(async () => undefined), collectionNotice: vi.fn() });

    test("is taken by the download itself, so the next automatic fetch asks the site again", async () => {
        const closeCard = observeAccountCompletions(store, "lichess_ann", card());
        const importing = Promise.withResolvers<void>();
        const answer = mocks.importAccountGames.getMockImplementation()!;
        mocks.importAccountGames.mockImplementationOnce(async (request) => {
            await importing.promise;
            return answer(request);
        });
        const download = downloadAccountGames(store, ann, { mutate });
        await vi.waitFor(() => expect(mocks.importAccountGames).toHaveBeenCalledOnce());
        closeCard();
        importing.resolve();
        await download;

        expect(retained).toEqual([]);
        expect(mocks.publishDatabaseList).toHaveBeenCalledExactlyOnceWith(mutate);
    });

    test("goes to a card that came back meanwhile", async () => {
        const closeCard = observeAccountCompletions(store, "lichess_ann", card());
        const importing = Promise.withResolvers<void>();
        const answer = mocks.importAccountGames.getMockImplementation()!;
        mocks.importAccountGames.mockImplementationOnce(async (request) => {
            await importing.promise;
            return answer(request);
        });
        const download = downloadAccountGames(store, ann, { mutate });
        await vi.waitFor(() => expect(mocks.importAccountGames).toHaveBeenCalledOnce());
        closeCard();
        const returned = card();
        const closeReturned = observeAccountCompletions(store, "lichess_ann", returned);
        importing.resolve();
        await download;
        closeReturned();

        expect(returned.refresh).toHaveBeenCalledOnce();
        expect(returned.collectionNotice).toHaveBeenCalledExactlyOnceWith(false);
        expect(mocks.publishDatabaseList).not.toHaveBeenCalled();
    });

    test("shows a failure once and not again when the card comes back", async () => {
        failNextImport({ category: "database", message: "import failed" });
        await expect(downloadAccountGames(store, ann, { mutate })).rejects.toThrow("import failed");
        const close = observeAccountCompletions(store, "lichess_ann", card());
        await vi.waitFor(() => expect(mocks.pendingAccountCompletions).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        close();

        expect(mocks.show).toHaveBeenCalledOnce();
        expect(retained).toEqual([]);
    });

    test("is taken although the list cannot be read after a failed import", async () => {
        failNextImport({ category: "database", message: "import failed" }, { stored: true });
        mocks.publishDatabaseList.mockRejectedValueOnce(new Error("listing broke"));
        await expect(downloadAccountGames(store, ann, { mutate })).rejects.toThrow("import failed");

        expect(retained).toEqual([]);
        expect(mocks.show).toHaveBeenCalledOnce();
        expect(mocks.logFailureSafely).toHaveBeenCalledWith(
            "Account import database refresh failed for lichess_ann: listing broke",
            expect.anything(),
            expect.any(String),
        );
    });

    test.each([
        ["with stored games reads the list", true, 1],
        ["without any reads nothing", false, 0],
    ])("a failed import %s", async (_name, stored, reads) => {
        failNextImport(offline, { stored });
        await expect(downloadAccountGames(store, ann, { mutate })).rejects.toThrow("offline");
        expect(mocks.publishDatabaseList).toHaveBeenCalledTimes(reads);
    });
});

describe("a result kept from before a reload", () => {
    /** The native side answers with the kept result until it is acknowledged. */
    const keepOldResult = () => {
        const old = failedImport({ provider: "lichess", account: "Ann" }, offline, { id: "old" });
        retained = [old];
        const answer = mocks.importAccountGames.getMockImplementation()!;
        mocks.importAccountGames.mockImplementation(async (request) =>
            retained.includes(old) ? old : answer(request),
        );
    };

    test("does not stand in for the next download", async () => {
        keepOldResult();
        // The snapshot answers late, so the import would overtake it if nothing waited.
        mocks.pendingAccountCompletions.mockImplementation(async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return retained;
        });
        expect(await downloadAccountGames(store, ann, { mutate, quiet: true })).toEqual({
            status: "finished",
        });
        expect(retained).toEqual([]);
    });

    test("a snapshot that cannot be read does not stop the download", async () => {
        mocks.pendingAccountCompletions.mockRejectedValueOnce(new Error("no snapshot"));
        expect(await downloadAccountGames(store, ann, { mutate, quiet: true })).toEqual({
            status: "finished",
        });
        expect(mocks.importAccountGames).toHaveBeenCalledOnce();
    });
});

describe("the problem of the automatic fetch", () => {
    const sync = () => syncDownloadedAccounts(store, mutate, new AbortController().signal);

    beforeEach(() => {
        store.set(sessionsAtom, [
            { lichess: { username: "Ann", account: {} as never, handle: "h" }, updatedAt: 1 },
        ]);
    });

    test.each([
        ["an ended sign-in", refused(401), "signIn"],
        ["a sign-in the keyring lost", { category: "authentication", message: "x" }, "signIn"],
        ["an anonymous refusal", refused(401, false), "other"],
        ["a token without the right", refused(403), "signIn"],
        ["an unknown account", refused(404), "notFound"],
        ["too many requests", refused(429), "rateLimited"],
        ["a failing site", refused(503), "other"],
        ["a local failure", { category: "database", message: "x" }, "other"],
    ])("%s shows at once, without a notification", async (_name, result, problem) => {
        failNextImport(result);
        await sync();
        expect(problemOf("lichess_ann")).toBe(problem);
        expect(mocks.show).not.toHaveBeenCalled();
    });

    test("a lost connection shows from the third time in a row, until games arrive", async () => {
        for (const problem of [null, null, "noConnection"]) {
            failNextImport(offline);
            await sync();
            expect(problemOf("lichess_ann")).toBe(problem);
        }
        await sync();
        expect(problemOf("lichess_ann")).toBeNull();
        failNextImport(offline);
        await sync();
        expect(problemOf("lichess_ann")).toBeNull();
    });

    test("a lost connection leaves an earlier problem in place", async () => {
        failNextImport(refused(401));
        await sync();
        failNextImport(offline);
        await sync();
        expect(problemOf("lichess_ann")).toBe("signIn");
    });

    test("a cancelled fetch changes nothing", async () => {
        failNextImport(refused(401));
        await sync();
        failNextImport({ category: "cancellation", message: "Cancellation" });
        await sync();
        expect(problemOf("lichess_ann")).toBe("signIn");
    });

    test("an open link question shows and is logged; a download by hand clears it", async () => {
        mocks.prepareAccountCollection.mockResolvedValueOnce({
            migrationRequired: true,
            collection: null,
        });
        await sync();
        expect(problemOf("lichess_ann")).toBe("linkNeeded");
        expect(mocks.warnSafely).toHaveBeenCalledWith(
            "Fetching new games of lichess_ann did not run: migration-required",
        );
        await downloadAccountGames(store, ann, { mutate });
        expect(problemOf("lichess_ann")).toBeNull();
    });

    test("a download names the deleted file of the account, not its search index", async () => {
        const translate = vi.spyOn(i18n, "t").mockImplementation(((key: string) => key) as never);
        for (const [status, message] of [
            ["missing", "Collections.AccountFileMissing"],
            ["unavailable", "Collections.Unavailable"],
        ]) {
            mocks.prepareAccountCollection.mockResolvedValueOnce({
                migrationRequired: false,
                collection: { status },
            });
            await expect(
                downloadInAccountTurn(store, ann, { mutate, quiet: true }),
            ).rejects.toThrow(message);
        }
        translate.mockRestore();
    });

    test("a fetch that began before a new sign-in says nothing about it", async () => {
        mocks.importAccountGames.mockImplementationOnce(async () => {
            clearAccountFetchProblem(store, "lichess_ann");
            throw new TauriCommandError({ tag: "backend-error", ...refused(401) } as never);
        });
        await sync();
        expect(problemOf("lichess_ann")).toBeNull();
    });

    test("a failed download by hand leaves the line to the automatic fetch", async () => {
        failNextImport(refused(401));
        await expect(downloadAccountGames(store, ann, { mutate })).rejects.toThrow("HTTP 401");
        expect(problemOf("lichess_ann")).toBeUndefined();
    });
});
