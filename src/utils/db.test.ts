import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseFolderHandle, DatabaseHandle, PositionSearchQuery } from "@/bindings";
import type { tauri } from "@/platform/tauri";
import { databaseDisplayName } from "@/components/databases/databaseLookup";
import type { LocalOptions } from "@/components/panels/database/DatabasePanel";
import i18n from "i18next";
import { supportedLocales } from "@/i18n";
import { fetchDatabaseList } from "@/hooks/useDatabaseList";

const mocks = vi.hoisted(() => ({
    getDatabaseWorkspace: vi.fn(),
    listWorkspaceDatabases: vi.fn(),
    getDbInfo: vi.fn(),
    logError: vi.fn(),
    logWarn: vi.fn(),
    verifySignedBytes: vi.fn(),
    remoteGet: vi.fn(),
    searchPosition: vi.fn(),
    getPlayers: vi.fn(),
    getGames: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        getDatabaseWorkspace: mocks.getDatabaseWorkspace,
        listWorkspaceDatabases: mocks.listWorkspaceDatabases,
        getDbInfo: mocks.getDbInfo,
        verifySignedBytes: mocks.verifySignedBytes,
        searchPosition: mocks.searchPosition,
        getPlayers: mocks.getPlayers,
        getGames: mocks.getGames,
        linkedCollectionsSupported: vi.fn(async () => false),
        listLinkedCollections: vi.fn(async () => []),
    },
}));
vi.mock("@/platform/native", () => ({ error: mocks.logError, warn: mocks.logWarn }));
vi.mock("@/platform/http", () => ({ remoteHttp: { get: mocks.remoteGet } }));
import databaseCatalogDocument from "@/catalogs/databases.json?raw";
import databaseCatalogSignature from "@/catalogs/databases.json.minisig?raw";
import puzzleCatalogDocument from "@/catalogs/puzzles.json?raw";
import puzzleCatalogSignature from "@/catalogs/puzzles.json.minisig?raw";
import engineCatalogDocument from "@/catalogs/engines.json?raw";
import { CatalogVerificationError } from "@/utils/signedCatalog";
import {
    DATABASE_NOT_INITIALIZED,
    ELO_FILTER_MAX,
    databaseHandleFromKey,
    databaseHandleKey,
    getEffectiveLocalPlayer,
    getPlayerTournamentGames,
    defaultDatabaseProgressId,
    defaultPuzzleDatabaseProgressId,
    getDefaultDatabases,
    getDefaultPuzzleDatabases,
    getDatabases,
    catalogDatabaseFilename,
    catalogDatabaseFilenames,
    catalogEntryForInstalledDatabase,
    catalogLeafOccupied,
    catalogRootRow,
    combinedInstalledCredits,
    combinedUpdateNeeded,
    expectedCatalogSources,
    installedCatalogCopy,
    catalogBuildId,
    installedCatalogCredit,
    isCombinedCatalogEntry,
    outdatedCatalogInstall,
    publishedCatalogTitle,
    withoutDeletedDatabase,
    type CombinedDatabaseInfo,
    type DatabaseCatalogEntry,
    type DatabaseList,
    type DownloadableDatabaseInfo,
    downloadableDatabaseManifestSchema,
    manifestDatabaseInstallCard,
    manifestPuzzleDatabaseInstallCard,
    sameDatabaseHandle,
    searchPosition,
    query_players,
    query_games,
    nativeGameListQuery,
    type ManagedDatabaseInfo,
} from "./db";

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDatabaseWorkspace.mockResolvedValue({
        root: { id: { id: "root" }, kind: "databaseRoot" },
        displayName: "Databases",
    });
    mocks.logError.mockResolvedValue(undefined);
});

const handle = (id: string): DatabaseHandle => ({ id: { id }, kind: "database" });

it("sends camelCase game filters without snake_case keys", async () => {
    const response = { data: [], count: 0 };
    mocks.getGames.mockResolvedValue(response);
    const signal = new AbortController().signal;
    const query = {
        playerName: "Magnus Carlsen",
        tournamentId: 42,
        startDate: "2020.01.01",
        endDate: "2026.12.31",
        player1: 1,
        player2: 2,
        range1: [1000, 2000] as [number, number],
        range2: [1500, 2500] as [number, number],
        sides: "Any" as const,
        outcome: "1-0",
    };
    expect(await query_games(handle("owner"), query, { signal })).toBe(response);
    expect(mocks.getGames).toHaveBeenCalledExactlyOnceWith(
        handle("owner"),
        expect.objectContaining(query),
        { signal },
    );
    expect(Object.keys(mocks.getGames.mock.calls[0][1]).filter((key) => key.includes("_"))).toEqual(
        [],
    );
    for (const field of [
        "position",
        "wantedResult",
        "timeClasses",
        "includeUnknownResults",
        "sampleOrder",
    ]) {
        expect(mocks.getGames.mock.calls[0][1]).not.toHaveProperty(field);
    }
});

it("lists a player's games in one tournament across ids, without games between the ids", async () => {
    const game = (id: number, white_id: number, black_id: number, date: string, round: string) => ({
        id,
        white_id,
        black_id,
        date,
        round,
    });
    mocks.getGames.mockImplementation(
        async (_file: DatabaseHandle, query: { player1: number }) => ({
            data:
                query.player1 === 7
                    ? [game(3, 7, 9, "2025.03.02", "10"), game(5, 7, 8, "2025.03.02", "3")]
                    : [game(4, 9, 8, "2025.03.02", "2"), game(5, 7, 8, "2025.03.02", "3")],
            count: null,
        }),
    );
    const signal = new AbortController().signal;
    const games = await getPlayerTournamentGames(handle("owner"), 11, [7, 8], signal);
    // Game 5 is between the two ids; the rest is in round order (2 before 10).
    expect(games.map((entry) => entry.id)).toEqual([4, 3]);
    expect(mocks.getGames).toHaveBeenCalledWith(
        handle("owner"),
        expect.objectContaining({ tournamentId: 11, player1: 7, sides: "Any" }),
        { signal },
    );
});

it("orders a player's tournament games by padded date before round", async () => {
    mocks.getGames.mockResolvedValue({
        data: [
            { id: 1, white_id: 7, black_id: 9, date: "2025.03.10", round: "1" },
            { id: 2, white_id: 9, black_id: 7, date: "2025.3.2", round: "5" },
            { id: 3, white_id: 7, black_id: 9, date: null, round: "0" },
        ],
        count: null,
    });
    const games = await getPlayerTournamentGames(handle("owner"), 11, [7]);
    expect(games.map((entry) => entry.id)).toEqual([3, 2, 1]);
});

it("fails the whole tournament game list when one id's read fails", async () => {
    mocks.getGames.mockImplementation(async (_file: DatabaseHandle, query: { player1: number }) => {
        if (query.player1 === 8) throw new Error("database is locked");
        return { data: [], count: null };
    });
    await expect(getPlayerTournamentGames(handle("owner"), 11, [7, 8])).rejects.toThrow(
        "database is locked",
    );
});

it("preserves widened game query keys so native decoding can reject them", async () => {
    mocks.getGames.mockResolvedValue({ data: [], count: 0 });
    const query = {
        playerName: "Carlsen",
        player_name: "Legacy player",
        range1: [0, ELO_FILTER_MAX] as [number, number],
        options: {
            skipCount: false,
            sort: "date" as const,
            direction: "asc" as const,
            strayOption: true,
        },
    };
    await query_games(handle("owner"), query);
    expect(mocks.getGames).toHaveBeenCalledExactlyOnceWith(
        handle("owner"),
        expect.objectContaining({
            playerName: "Carlsen",
            player_name: "Legacy player",
            range1: undefined,
            options: query.options,
        }),
        undefined,
    );
});

it("preserves widened player query keys so native decoding can reject them", async () => {
    mocks.getPlayers.mockResolvedValue({ data: [], count: 0 });
    const query = {
        name: "Carlsen",
        unknownKey: "reject me",
        range: [0, ELO_FILTER_MAX] as [number, number],
        options: {
            skipCount: false,
            sort: "name" as const,
            direction: "asc" as const,
            strayOption: true,
        },
    };
    await query_players(handle("owner"), query);
    expect(mocks.getPlayers).toHaveBeenCalledExactlyOnceWith(
        handle("owner"),
        expect.objectContaining({
            name: "Carlsen",
            unknownKey: "reject me",
            range: undefined,
            options: query.options,
        }),
        undefined,
    );
});

it.each([undefined, "contains", "exact"] as const)(
    "forwards player nameMatch %s through the real wrapper",
    async (nameMatch) => {
        const response = { data: [{ id: 2, name: "a_b", elo: null }], count: 1 };
        mocks.getPlayers.mockResolvedValue(response);
        const signal = new AbortController().signal;
        const result = await query_players(
            handle("owner"),
            {
                name: "a_b",
                nameMatch,
                range: [1000, 2000],
                options: { sort: "id", direction: "asc", skipCount: false },
            },
            { signal },
        );
        expect(result).toBe(response);
        expect(mocks.getPlayers).toHaveBeenCalledExactlyOnceWith(
            handle("owner"),
            {
                name: "a_b",
                nameMatch,
                range: [1000, 2000],
                options: {
                    sort: "id",
                    direction: "asc",
                    skipCount: false,
                    page: undefined,
                    pageSize: undefined,
                },
            },
            { signal },
        );
    },
);

const database = (id: string, filename = `${id}.db3`): ManagedDatabaseInfo => ({
    type: "success",
    file: handle(id),
    filename,
    title: filename,
    description: "",
    player_count: 0,
    event_count: 0,
    game_count: 0,
    storage_size: "0",
    indexed: false,
});

describe("database capability UI mapping", () => {
    it.each(["upgrading", "busy"] as const)(
        "maps %s metadata to a transient row without logging",
        async (status) => {
            mocks.listWorkspaceDatabases.mockResolvedValue({
                entries: [
                    {
                        handle: handle("pending"),
                        filename: "pending.db3",
                        availability: "available",
                    },
                ],
                unread: [],
            });
            mocks.getDbInfo.mockResolvedValue({ status, filename: "pending.db3", title: null });
            expect((await getDatabases()).databases).toEqual([
                {
                    type: "error",
                    file: handle("pending"),
                    filename: "pending.db3",
                    indexed: false,
                    transient: status,
                    error:
                        status === "upgrading"
                            ? i18n.t("Databases.Upgrading.Description")
                            : i18n.t("Databases.Busy.Description"),
                },
            ]);
            expect(mocks.logError).not.toHaveBeenCalled();
        },
    );

    it("names an upgrading row by the title the backend read before the upgrade", async () => {
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [
                { handle: handle("883f7633"), filename: "883f7633.db3", availability: "available" },
            ],
            unread: [],
        });
        mocks.getDbInfo.mockResolvedValue({
            status: "upgrading",
            filename: "883f7633.db3",
            title: "Club games",
        });
        const [row] = (await getDatabases()).databases;
        expect(row).toMatchObject({ transient: "upgrading", title: "Club games" });
        expect(databaseDisplayName(row)).toBe("Club games");
        expect(databaseDisplayName({ title: "", filename: "883f7633.db3" })).toBe("883f7633.db3");
    });

    it("maps a databaseBusy command rejection through real normalization without logging", async () => {
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [{ handle: handle("busy"), filename: "busy.db3", availability: "available" }],
            unread: [],
        });
        mocks.getDbInfo.mockRejectedValueOnce({
            tag: "backend-error",
            category: "database",
            message: "database failure",
            databaseBusy: true,
        });
        expect((await getDatabases()).databases).toEqual([
            {
                type: "error",
                file: handle("busy"),
                filename: "busy.db3",
                indexed: false,
                transient: "busy",
                error: i18n.t("Databases.Busy.Description"),
            },
        ]);
        expect(mocks.logError).not.toHaveBeenCalled();
    });

    it.each(["other", "disk-full"] as const)(
        "maps %s upgrade failure metadata to a permanent upgrade error row",
        async (reason) => {
            mocks.listWorkspaceDatabases.mockResolvedValue({
                entries: [
                    { handle: handle("failed"), filename: "failed.db3", availability: "available" },
                ],
                unread: [],
            });
            mocks.getDbInfo.mockResolvedValue({
                status: "upgrade-failed",
                filename: "failed.db3",
                message: "Upgrade could not finish",
                reason,
            });
            expect((await getDatabases()).databases).toEqual([
                {
                    type: "error",
                    file: handle("failed"),
                    filename: "failed.db3",
                    indexed: false,
                    upgradeFailed: true,
                    error:
                        reason === "disk-full"
                            ? i18n.t("Databases.UpgradeFailed.DiskFull")
                            : "Upgrade could not finish",
                },
            ]);
            expect(mocks.logError).not.toHaveBeenCalled();
        },
    );

    it.each(supportedLocales)(
        "localizes transient and disk-full metadata in the shipped %s catalogue without fallback",
        async (locale) => {
            const { default: catalogue } = await import(`../translation/${locale}.json`);
            const translator = i18n.createInstance();
            await translator.init({
                lng: locale,
                fallbackLng: false,
                resources: { [locale]: catalogue },
            });
            const t = vi.spyOn(i18n, "t").mockImplementation(translator.t);
            try {
                mocks.listWorkspaceDatabases.mockResolvedValue({
                    entries: [
                        {
                            handle: handle("pending"),
                            filename: "pending.db3",
                            availability: "available",
                        },
                    ],
                    unread: [],
                });
                for (const [status, key] of [
                    ["upgrading", "Databases.Upgrading.Description"],
                    ["busy", "Databases.Busy.Description"],
                    ["upgrade-failed", "Databases.UpgradeFailed.DiskFull"],
                ] as const) {
                    mocks.getDbInfo.mockResolvedValue({
                        status,
                        filename: "pending.db3",
                        reason: "disk-full",
                        message: "database failure",
                    });
                    const [row] = (await getDatabases()).databases;
                    expect(row.type === "error" && row.error).toBe(catalogue.translation[key]);
                    expect(catalogue.translation[key]).toBeTruthy();
                    expect(catalogue.translation[key]).not.toBe(key);
                }
            } finally {
                t.mockRestore();
            }
        },
    );

    it("hides trashed non-account databases, retains account errors, and reconciles only the removed reference owner", async () => {
        const controller = new AbortController();
        const load = () =>
            fetchDatabaseList({
                run: (request) => request(controller.signal),
                supersede: async () => {},
            });
        const { tauri: native } = await import("@/platform/tauri");
        const { getDefaultStore } = await import("jotai");
        const { fileWorkspaceAtom, referenceDbAtom } = await import("@/state/atoms");
        const store = getDefaultStore();
        const previousWorkspace = store.get(fileWorkspaceAtom);
        const previousReference = store.get(referenceDbAtom);
        const workspace = { id: { id: "phase2-library" }, kind: "fileWorkspace" as const };
        const collection: import("@/bindings").CollectionDescriptor = {
            id: "44444444-4444-4444-8444-444444444444",
            name: "Trashed games",
            file: workspace,
            database: handle("trashed-index"),
            account: null,
            status: "ready",
            generation: "1",
            omitted: 0,
            retiredDatabase: null,
            fetchSinceMs: null,
        };
        try {
            store.set(fileWorkspaceAtom, workspace);
            store.set(referenceDbAtom, collection.database);
            vi.mocked(native.linkedCollectionsSupported).mockResolvedValue(true);
            mocks.listWorkspaceDatabases.mockResolvedValue({ entries: [], unread: [] });
            mocks.getDbInfo.mockResolvedValue(database("index"));
            vi.mocked(native.listLinkedCollections).mockResolvedValue([collection]);
            expect((await load()).databases).toHaveLength(1);
            collection.status = "trashed";
            expect((await load()).databases).toEqual([]);
            expect(store.get(referenceDbAtom)).toEqual(collection.database);
            collection.status = "ready";
            expect((await load()).databases).toHaveLength(1);
            expect(store.get(referenceDbAtom)).toEqual(collection.database);
            collection.status = "trashed";
            collection.account = { provider: "lichess", account: "player" };
            expect((await load()).databases).toMatchObject([
                { type: "error", collection: { status: "trashed" } },
            ]);
            let finishOlder!: (value: import("@/bindings").CollectionDescriptor[]) => void;
            const older = new Promise<import("@/bindings").CollectionDescriptor[]>((resolve) => {
                finishOlder = resolve;
            });
            const calls = vi.mocked(native.listLinkedCollections).mock.calls.length;
            vi.mocked(native.listLinkedCollections).mockReturnValueOnce(older);
            const olderListing = load();
            await vi.waitFor(() =>
                expect(native.listLinkedCollections).toHaveBeenCalledTimes(calls + 1),
            );
            await load();
            finishOlder([]);
            await olderListing;
            expect(store.get(referenceDbAtom)).toEqual(collection.database);
            vi.mocked(native.listLinkedCollections).mockResolvedValue([]);
            await getDatabases();
            expect(store.get(referenceDbAtom)).toEqual(collection.database);
            await load();
            expect(store.get(referenceDbAtom)).toBeNull();
            vi.mocked(native.listLinkedCollections).mockResolvedValue([collection]);
            store.set(referenceDbAtom, collection.database);
            await load();
            store.set(referenceDbAtom, handle("other-reference"));
            vi.mocked(native.listLinkedCollections).mockResolvedValue([]);
            await load();
            expect(store.get(referenceDbAtom)).toEqual(handle("other-reference"));
        } finally {
            store.set(fileWorkspaceAtom, previousWorkspace);
            store.set(referenceDbAtom, previousReference);
            vi.mocked(native.linkedCollectionsSupported).mockResolvedValue(false);
            vi.mocked(native.listLinkedCollections).mockResolvedValue([]);
        }
    });
    it("startup resolves the selected Library root and suppresses retired independent copies without duplicating linked caches", async () => {
        const { tauri: native } = await import("@/platform/tauri");
        const { getDefaultStore } = await import("jotai");
        const { fileWorkspaceAtom } = await import("@/state/atoms");
        const store = getDefaultStore();
        const previous = store.get(fileWorkspaceAtom);
        const workspace = { id: { id: "selected-library" }, kind: "fileWorkspace" as const };
        const collection = {
            id: "22222222-2222-4222-8222-222222222222",
            name: "Owned games",
            file: workspace,
            database: handle("derived"),
            account: null,
            status: "ready" as const,
            generation: "current",
            omitted: 0,
            retiredDatabase: handle("retired"),
            fetchSinceMs: null,
        };
        try {
            store.set(fileWorkspaceAtom, workspace);
            vi.mocked(native.linkedCollectionsSupported).mockResolvedValue(true);
            vi.mocked(native.listLinkedCollections).mockResolvedValue([collection]);
            mocks.listWorkspaceDatabases.mockResolvedValue({
                entries: [
                    { handle: handle("retired"), filename: "old.db3", availability: "available" },
                    {
                        handle: handle("reference"),
                        filename: "reference.db3",
                        availability: "available",
                    },
                ],
                unread: [],
            });
            mocks.getDbInfo.mockImplementation(async (file: DatabaseHandle) =>
                database(file.id.id),
            );
            const current = await getDatabases();
            expect(native.listLinkedCollections).toHaveBeenCalledWith(workspace, {});
            expect(current.databases.map((item) => item.file.id.id)).toEqual([
                "reference",
                "derived",
            ]);
            expect(current.databases[1].collection).toEqual(collection);
            expect(mocks.getDbInfo).not.toHaveBeenCalledWith(handle("retired"), expect.anything());
            // The retired copy is hidden from the rows but still occupies its workspace leaf.
            expect(current.workspaceFilenames).toEqual(["old.db3", "reference.db3"]);
            vi.mocked(native.listLinkedCollections).mockResolvedValue([
                { ...collection, status: "missing" },
            ]);
            expect((await getDatabases()).databases[1]).toMatchObject({
                type: "error",
                collection: { status: "missing" },
                indexed: false,
            });
        } finally {
            store.set(fileWorkspaceAtom, previous);
            vi.mocked(native.linkedCollectionsSupported).mockResolvedValue(false);
            vi.mocked(native.listLinkedCollections).mockResolvedValue([]);
        }
    });
    it("projects a handle to a stable widget key without treating it as a path", () => {
        expect(databaseHandleKey(handle("database-opaque-id"))).toBe("database-opaque-id");
    });

    it("restores a select key only from the current native database descriptors", () => {
        const databases = [database("first"), database("second")];
        expect(databaseHandleFromKey(databases, "second")).toEqual(handle("second"));
        expect(databaseHandleFromKey(databases, "revoked")).toBeNull();
    });

    it("compares separately deserialized handles by opaque identity", () => {
        expect(sameDatabaseHandle(handle("same"), handle("same"))).toBe(true);
        expect(sameDatabaseHandle(handle("first"), handle("second"))).toBe(false);
        expect(sameDatabaseHandle(handle("first"), null)).toBe(false);
    });
});

describe("production database metadata pipeline", () => {
    it.each([
        ["permission", "Databases.LoadError.Permission"],
        ["missing-resource", "Databases.LoadError.Missing"],
        ["invalid-input", "Databases.LoadError.Title"],
        ["io", "Databases.LoadError.Title"],
    ])("maps an unread %s child to %s without metadata hydration", async (category, key) => {
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [],
            unread: [{ filename: "unread.db3", category }],
        });
        expect((await getDatabases()).unread).toEqual([
            { filename: "unread.db3", error: i18n.t(key) },
        ]);
        expect(mocks.getDbInfo).not.toHaveBeenCalled();
    });

    it("returns unread children and the original root without reading their database info", async () => {
        const root = { id: { id: "unread-root" }, kind: "databaseRoot" };
        mocks.getDatabaseWorkspace.mockResolvedValue({ root: root, displayName: "Databases" });
        const folder = { id: { id: "folder" }, kind: "databaseFolder" as const };
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [
                {
                    handle: handle("healthy"),
                    filename: "healthy.db3",
                    availability: "available",
                    parent: folder,
                },
            ],
            folders: [{ handle: folder, name: "Online games", parent: null }],
            unread: [
                { filename: "�.db3", category: "permission", kind: "database", parent: null },
                { filename: "�.db3", category: "permission", kind: "database", parent: folder },
                { filename: "Locked", category: "permission", kind: "folder", parent: null },
                { filename: "Deep", category: "resource-limit", kind: "folder", parent: folder },
            ],
        });
        mocks.getDbInfo.mockResolvedValue(database("healthy"));
        const result = await getDatabases();
        expect(result.root).toBe(root);
        expect(result.databases).toHaveLength(1);
        expect(result.databases[0].parent).toEqual(folder);
        expect(result.folders).toEqual([{ handle: folder, name: "Online games", parent: null }]);
        expect(result.unread).toEqual([
            {
                filename: "�.db3",
                error: i18n.t("Databases.LoadError.Permission"),
                kind: "database",
                parent: null,
            },
            {
                filename: "�.db3",
                error: i18n.t("Databases.LoadError.Permission"),
                kind: "database",
                parent: folder,
            },
            // A folder is not described as a database file.
            {
                filename: "Locked",
                error: i18n.t("Library.Folders.Unreadable"),
                kind: "folder",
                parent: null,
            },
            {
                filename: "Deep",
                error: i18n.t("Library.Folders.TooDeep"),
                kind: "folder",
                parent: folder,
            },
        ]);
        expect(mocks.getDbInfo).toHaveBeenCalledExactlyOnceWith(handle("healthy"));
        // A folder name is never a database leaf.
        expect(result.workspaceFilenames).toEqual(["healthy.db3", "�.db3", "�.db3"]);
        expect(
            result.unread.every(
                (item) => !("file" in item) && !("key" in item) && !("path" in item),
            ),
        ).toBe(true);
    });
    it("keeps exact native decimal metadata in the managed listing", async () => {
        const metadata: Awaited<ReturnType<typeof tauri.getDbInfo>> = {
            status: "ready",
            filename: "exact.db3",
            title: "Exact byte count",
            description: "",
            player_count: 1,
            event_count: 2,
            game_count: 3,
            storage_size: "9007199254740993",
            indexed: false,
        };
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [
                { handle: handle("exact"), filename: metadata.filename, availability: "available" },
            ],
            unread: [],
        });
        mocks.getDbInfo.mockResolvedValue(metadata);
        const [managed] = (await getDatabases()).databases;
        const { status: _status, ...readyInfo } = metadata;
        expect(managed).toEqual({ ...readyInfo, type: "success", file: handle("exact") });
        if (managed?.type !== "success") throw new Error("expected successful managed metadata");

        expect(managed.storage_size).toBe("9007199254740993");
    });

    it("shows the current catalog title for a copy still carrying a former catalog title", async () => {
        const filename = "Reference Database (Lumbra + Lichess).db3";
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [{ handle: handle("combined"), filename, availability: "available" }],
            unread: [],
        });
        mocks.getDbInfo.mockResolvedValue({
            status: "ready",
            filename,
            title: "Reference Database (Lumbra + Lichess)",
            description: "",
            player_count: 1,
            event_count: 1,
            game_count: 1,
            storage_size: "1",
            indexed: true,
        });
        const [row] = (await getDatabases()).databases;
        expect(row).toMatchObject({
            type: "success",
            filename,
            title: "Lumbra + Lichess",
        });
        mocks.getDbInfo.mockResolvedValue({
            status: "ready",
            filename,
            title: "My games",
            description: "",
            player_count: 1,
            event_count: 1,
            game_count: 1,
            storage_size: "1",
            indexed: true,
        });
        const [renamed] = (await getDatabases()).databases;
        expect(renamed).toMatchObject({ type: "success", filename, title: "My games" });
        // The name must not change when the upgrade ends.
        mocks.getDbInfo.mockResolvedValue({
            status: "upgrading",
            filename,
            title: "Reference Database (Lumbra + Lichess)",
        });
        const [upgrading] = (await getDatabases()).databases;
        expect(upgrading).toMatchObject({ transient: "upgrading", title: "Lumbra + Lichess" });
    });

    it("hydrates more than 128 entries sequentially as successful managed databases", async () => {
        const descriptors = Array.from({ length: 130 }, (_, index) => ({
            handle: handle(`db-${index}`),
            filename: `db-${index}.db3`,
            availability: "available" as const,
        }));
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: descriptors, unread: [] });
        let active = 0;
        let maximumActive = 0;
        mocks.getDbInfo.mockImplementation(async (file: DatabaseHandle) => {
            active += 1;
            maximumActive = Math.max(maximumActive, active);
            await Promise.resolve();
            active -= 1;
            const id = file.id.id;
            return {
                title: id,
                description: "",
                player_count: 0,
                event_count: 0,
                game_count: 0,
                storage_size: "0",
                indexed: false,
            };
        });

        const { databases: result } = await getDatabases();
        expect(result).toHaveLength(130);
        expect(result.every((item) => item.type === "success")).toBe(true);
        expect(result.map((item) => item.file.id.id)).toEqual(
            descriptors.map((item) => item.handle.id.id),
        );
        expect(maximumActive).toBe(1);
    });

    it("returns a renderer-safe error entry while retaining successful siblings", async () => {
        const descriptors = ["one", "failed", "three"].map((id) => ({
            handle: handle(id),
            filename: `${id}.db3`,
            availability: "available" as const,
        }));
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: descriptors, unread: [] });
        mocks.getDbInfo.mockImplementation(async (file: DatabaseHandle) => {
            if (file.id.id === "failed")
                throw new Error("metadata unavailable at /private/database.db3");
            return {
                title: file.id.id,
                description: "",
                player_count: 0,
                event_count: 0,
                game_count: 0,
                storage_size: "0",
                indexed: false,
            };
        });

        const { databases: result } = await getDatabases();
        expect(result.map((item) => item.file.id.id)).toEqual(["one", "failed", "three"]);
        expect(result.map((item) => item.type)).toEqual(["success", "error", "success"]);
        expect(result[1]).toEqual({
            type: "error",
            file: handle("failed"),
            filename: "failed.db3",
            indexed: false,
            error: i18n.t("Databases.LoadError.Title"),
        });
        expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
            "getDatabases metadata item 1 (failed.db3) failed: metadata unavailable at [path]",
        );
    });

    it.each(
        supportedLocales.flatMap((locale) =>
            [
                {
                    category: "conflict",
                    message: "Conflict: database is open through another name",
                    databaseAdmission: true,
                    key: "Databases.LoadError.Admission",
                },
                {
                    category: "conflict",
                    message: "Conflict: database is open through another name",
                    key: "Databases.LoadError.Title",
                },
                {
                    category: "invalid-input",
                    message:
                        "Invalid input: could not open SQLite database: unable to open database file",
                    key: "Databases.LoadError.Title",
                },
                {
                    category: "permission",
                    message: "Permission denied: cannot read /private/database.db3",
                    key: "Databases.LoadError.Permission",
                },
                {
                    category: "missing-resource",
                    message: "Missing resource: /private/database.db3 no longer exists",
                    key: "Databases.LoadError.Missing",
                },
            ].map((failure) => ({ locale, ...failure })),
        ),
    )(
        "uses fixed safe text for $category in the shipped $locale catalogue without fallback",
        async ({ locale, category, message, key, databaseAdmission }) => {
            const { default: catalogue } = await import(`../translation/${locale}.json`);
            const translator = i18n.createInstance();
            await translator.init({
                lng: locale,
                fallbackLng: false,
                resources: { [locale]: catalogue },
            });
            const t = vi.spyOn(i18n, "t").mockImplementation(translator.t);
            mocks.listWorkspaceDatabases.mockResolvedValue({
                entries: [
                    {
                        handle: handle("unreadable"),
                        filename: "unreadable.db3",
                        availability: "available",
                    },
                ],
                unread: [],
            });
            mocks.getDbInfo.mockRejectedValueOnce({
                tag: "backend-error",
                category,
                message,
                ...(databaseAdmission === true ? { databaseAdmission: true } : {}),
            });

            const { databases: result } = await getDatabases();
            expect(result).toEqual([
                {
                    type: "error",
                    file: handle("unreadable"),
                    filename: "unreadable.db3",
                    indexed: false,
                    error: catalogue.translation[key],
                    ...(databaseAdmission === true ? { databaseAdmission: true } : {}),
                },
            ]);
            expect(JSON.stringify(result)).not.toContain(message);
            expect(JSON.stringify(result)).not.toContain("/private/database.db3");
            expect(result[0].type === "error" && result[0].error).not.toBe(key);
            expect(catalogue.translation[key]).toBeTruthy();
            expect(mocks.logError).toHaveBeenCalledExactlyOnceWith(
                `getDatabases metadata item 0 (unreadable.db3) failed: ${message.replace("/private/database.db3", "[path]")}`,
            );
            t.mockRestore();
        },
    );

    it.each(supportedLocales)(
        "localizes an unfinished import in the shipped %s catalogue without fallback",
        async (locale) => {
            expect(DATABASE_NOT_INITIALIZED).toBe(
                "Invalid input: Database has not been initialized yet",
            );
            const { default: catalogue } = await import(`../translation/${locale}.json`);
            const translator = i18n.createInstance();
            await translator.init({
                lng: locale,
                fallbackLng: false,
                resources: { [locale]: catalogue },
            });
            const t = vi.spyOn(i18n, "t").mockImplementation(translator.t);
            mocks.listWorkspaceDatabases.mockResolvedValue({
                entries: [
                    {
                        handle: handle("unfinished"),
                        filename: "unfinished.db3",
                        availability: "available",
                    },
                ],
                unread: [],
            });
            mocks.getDbInfo.mockRejectedValueOnce({
                tag: "backend-error",
                category: "invalid-input",
                message: "Invalid input: Database has not been initialized yet",
            });
            const { databases: result } = await getDatabases();
            expect(result).toEqual([
                {
                    type: "error",
                    file: handle("unfinished"),
                    filename: "unfinished.db3",
                    indexed: false,
                    error: catalogue.translation["Databases.ImportUnfinished"],
                },
            ]);
            expect(result[0].type === "error" && result[0].error).not.toBe(
                "Databases.ImportUnfinished",
            );
            expect(catalogue.translation["Databases.ImportUnfinished"]).toBeTruthy();
            expect(JSON.stringify(result)).not.toContain(
                "Invalid input: Database has not been initialized yet",
            );
            t.mockRestore();
        },
    );

    it("propagates a metadata cancellation without returning an error card or logging", async () => {
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: ["one", "two"].map((id) => ({
                handle: handle(id),
                filename: `${id}.db3`,
                availability: "available",
            })),
            unread: [],
        });
        const cancellation = {
            tag: "backend-error",
            category: "cancellation",
            message: "Cancellation",
        };
        mocks.getDbInfo.mockRejectedValueOnce(cancellation);
        await expect(getDatabases()).rejects.toBe(cancellation);
        expect(mocks.getDbInfo).toHaveBeenCalledOnce();
        expect(mocks.logError).not.toHaveBeenCalled();
    });

    it("keeps an error entry when diagnostic logging rejects and sanitizes its fallback", async () => {
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [
                { handle: handle("broken"), filename: "broken.db3", availability: "available" },
            ],
            unread: [],
        });
        mocks.getDbInfo.mockRejectedValueOnce(new Error("unreadable /private/database.db3"));
        mocks.logError.mockRejectedValueOnce(new Error("logger failed /private/log.txt"));
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        expect((await getDatabases()).databases).toEqual([
            {
                type: "error",
                file: handle("broken"),
                filename: "broken.db3",
                indexed: false,
                error: i18n.t("Databases.LoadError.Title"),
            },
        ]);
        expect(consoleError).toHaveBeenCalledExactlyOnceWith("Database metadata logging failed", {
            operation: "getDatabases metadata",
            itemIndex: 0,
            filename: "broken.db3",
            primaryFailure: { category: "unexpected", message: "unreadable [path]" },
            loggerFailure: { category: "unexpected", message: "logger failed [path]" },
        });
        consoleError.mockRestore();
    });

    it("owner cancellation during rejected metadata propagates without diagnostics", async () => {
        const controller = new AbortController();
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [{ handle: handle("one"), filename: "one.db3", availability: "available" }],
            unread: [],
        });
        mocks.getDbInfo.mockImplementationOnce(async () => {
            controller.abort();
            throw new Error("metadata unavailable");
        });
        await expect(getDatabases({ signal: controller.signal })).rejects.toMatchObject({
            name: "AbortError",
        });
        expect(mocks.logError).not.toHaveBeenCalled();
    });

    it("owner cancellation between metadata entries rejects without partial publication", async () => {
        const controller = new AbortController();
        const descriptors = ["one", "two", "three"].map((id) => ({
            handle: handle(id),
            filename: `${id}.db3`,
            availability: "available" as const,
        }));
        mocks.listWorkspaceDatabases.mockResolvedValue({ entries: descriptors, unread: [] });
        let resolveFirst!: (value: object) => void;
        mocks.getDbInfo.mockReturnValueOnce(
            new Promise((resolve) => {
                resolveFirst = resolve;
            }),
        );
        const result = getDatabases({ signal: controller.signal });
        await vi.waitFor(() => expect(mocks.getDbInfo).toHaveBeenCalledOnce());
        resolveFirst({
            title: "one",
            description: "",
            player_count: 0,
            event_count: 0,
            game_count: 0,
            storage_size: "0",
            indexed: false,
        });
        controller.abort();
        await expect(result).rejects.toMatchObject({ name: "AbortError" });
        expect(mocks.getDbInfo).toHaveBeenCalledOnce();
        expect(mocks.logError).not.toHaveBeenCalled();
    });

    it("cancellation immediately after final metadata resolution rejects without diagnostics", async () => {
        const controller = new AbortController();
        mocks.listWorkspaceDatabases.mockResolvedValue({
            entries: [{ handle: handle("only"), filename: "only.db3", availability: "available" }],
            unread: [],
        });
        let resolveMetadata!: (value: object) => void;
        mocks.getDbInfo.mockReturnValue(
            new Promise((resolve) => {
                resolveMetadata = resolve;
            }),
        );
        const result = getDatabases({ signal: controller.signal });
        await vi.waitFor(() => expect(mocks.getDbInfo).toHaveBeenCalledOnce());
        resolveMetadata({
            title: "only",
            description: "",
            player_count: 0,
            event_count: 0,
            game_count: 0,
            storage_size: "0",
            indexed: false,
        });
        controller.abort();
        await expect(result).rejects.toMatchObject({ name: "AbortError" });
        expect(mocks.logError).not.toHaveBeenCalled();
    });
});

const puzzleManifestEntry = {
    title: "Lichess puzzles",
    description: "A curated puzzle database",
    puzzleCount: 1_000,
    storageSize: 2_048,
    downloadLink: "https://db.encroissant.org/puzzles/lichess.db3",
    sha256: "a".repeat(64),
    signature: "untrusted comment: test signature",
};

describe("manifest install-card identity", () => {
    const link = "https://db.encroissant.org/example.db3";
    const otherLink = "https://db.encroissant.org/other.db3";

    it("keys game-database progress by download URL, not array index or title", () => {
        const card = manifestDatabaseInstallCard(["Lichess.db3"], {
            downloadLink: link,
            title: "Lichess",
        });
        expect(card).toEqual({
            progressId: defaultDatabaseProgressId(link),
            initInstalled: true,
        });
        expect(card.progressId).not.toBe("db_0");
        expect(card.progressId).toBe(`db:${link}`);
    });

    it("treats a catalog database as installed by its workspace download leaf", () => {
        const lumbra = { downloadLink: link, title: "Lumbra's Gigabase" };
        expect(catalogDatabaseFilename(lumbra.title)).toBe("Lumbra's Gigabase.db3");
        // The leaf decides, whatever Info.Title the file reports ("LumbrasGigaBase" for Lumbra).
        expect(manifestDatabaseInstallCard([], lumbra).initInstalled).toBe(false);
        expect(
            manifestDatabaseInstallCard(["other.db3", "Lumbra's Gigabase.db3"], lumbra)
                .initInstalled,
        ).toBe(true);
        expect(
            manifestDatabaseInstallCard(["Lumbra's Gigabase.db3", "other.db3"], lumbra)
                .initInstalled,
        ).toBe(true);
        expect(
            manifestDatabaseInstallCard(["other.db3", "Lumbra's Gigabase.db3"], {
                downloadLink: otherLink,
                title: "Caissabase 2024",
            }).initInstalled,
        ).toBe(false);
        // A renamed leaf frees the name, so the download can succeed again.
        expect(manifestDatabaseInstallCard(["Lumbra's Gigabase"], lumbra).initInstalled).toBe(
            false,
        );
    });

    it("finds the catalog entry of an installed download by the same leaf", () => {
        const catalog = [{ title: "Lumbra's Gigabase" }, { title: "MillionBase" }];
        expect(
            catalogEntryForInstalledDatabase(catalog, { filename: "Lumbra's Gigabase.db3" }),
        ).toBe(catalog[0]);
        expect(catalogEntryForInstalledDatabase(catalog, { filename: "Lumbra's Gigabase" })).toBe(
            undefined,
        );
        expect(
            catalogEntryForInstalledDatabase(catalog, {
                filename: "Lumbra's Gigabase.db3",
                collection: {} as NonNullable<ManagedDatabaseInfo["collection"]>,
            }),
        ).toBe(undefined);
    });

    it("offers to replace only a root copy of an older catalog release", () => {
        const lumbra = { title: "Lumbra's Gigabase", credit: { release: "2026-12" } };
        const leaf = "Lumbra's Gigabase.db3";
        const installed = (fields: Partial<ManagedDatabaseInfo>) =>
            ({ ...database("lumbra", leaf), ...fields }) as ManagedDatabaseInfo;
        // The 2025-06 file carries no CatalogRelease row: older.
        const old = installed({});
        expect(outdatedCatalogInstall([database("other"), old], lumbra)).toBe(old);
        const different = installed({ catalog_release: "2026-11" });
        expect(outdatedCatalogInstall([different], lumbra)).toBe(different);
        expect(outdatedCatalogInstall([installed({ catalog_release: "2026-12" })], lumbra)).toBe(
            null,
        );
        // A catalog entry without a release never offers an update.
        expect(outdatedCatalogInstall([old], { title: lumbra.title })).toBe(null);
        expect(outdatedCatalogInstall([old], { title: lumbra.title, credit: {} })).toBe(null);
        // Not the catalog leaf, an unread copy, a linked collection or a copy in a folder: never.
        expect(outdatedCatalogInstall([database("lumbra", "Lumbra's Gigabase")], lumbra)).toBe(
            null,
        );
        expect(
            outdatedCatalogInstall(
                [
                    {
                        type: "error",
                        file: handle("lumbra"),
                        filename: leaf,
                        error: "unreadable",
                        indexed: false,
                    },
                ],
                lumbra,
            ),
        ).toBe(null);
        expect(
            outdatedCatalogInstall(
                [
                    installed({
                        collection: {} as NonNullable<ManagedDatabaseInfo["collection"]>,
                    }),
                ],
                lumbra,
            ),
        ).toBe(null);
        expect(
            outdatedCatalogInstall(
                [installed({ parent: { id: "folder" } as unknown as DatabaseFolderHandle })],
                lumbra,
            ),
        ).toBe(null);
    });

    it("compares installed copies by build id, so a re-issue of one release is an update", () => {
        expect(catalogBuildId({ release: "2026-12" })).toBe("2026-12");
        expect(catalogBuildId({ release: "2026-12", edition: 2 })).toBe("2026-12.2");
        expect(catalogBuildId({})).toBe(undefined);
        const reissue = {
            title: "Lumbra's Gigabase",
            credit: { release: "2026-12", edition: 2 },
        };
        const first = {
            ...database("lumbra", "Lumbra's Gigabase.db3"),
            catalog_release: "2026-12",
        } as ManagedDatabaseInfo;
        expect(outdatedCatalogInstall([first], reissue)).toBe(first);
        const current = { ...first, catalog_release: "2026-12.2" } as ManagedDatabaseInfo;
        expect(outdatedCatalogInstall([current], reissue)).toBe(null);
    });

    it("drops the cleaned note from the credit of another build of the same release", () => {
        const credit = {
            author: "Michael Jansen",
            website: "https://lumbrasgigabase.com",
            license: {
                name: "CC BY-NC 4.0",
                url: "https://creativecommons.org/licenses/by-nc/4.0/",
            },
            release: "2026-12",
            edition: 2,
            convertedBy: "ChessRiddle Studio",
            cleaned: true as const,
        };
        expect(installedCatalogCredit(credit, "2026-12.2")).toBe(credit);
        const {
            release: _release,
            edition: _edition,
            convertedBy: _convertedBy,
            cleaned: _cleaned,
            ...shared
        } = credit;
        expect(installedCatalogCredit(credit, "2026-12")).toEqual(shared);
    });

    it("credits an installed copy of another release without the catalog's release", () => {
        const credit = {
            author: "Michael Jansen",
            website: "https://lumbrasgigabase.com",
            license: {
                name: "CC BY-NC 4.0",
                url: "https://creativecommons.org/licenses/by-nc/4.0/",
            },
            release: "2026-12",
            convertedBy: "ChessRiddle Studio",
        };
        expect(installedCatalogCredit(credit, "2026-12")).toBe(credit);
        const { release: _release, convertedBy: _convertedBy, ...shared } = credit;
        expect(installedCatalogCredit(credit, undefined)).toEqual(shared);
        expect(installedCatalogCredit(credit, "2025-06")).toEqual(shared);
        expect(installedCatalogCredit(shared, undefined)).toBe(shared);
    });

    it("drops a deleted database's row and one occurrence of its leaf from the list", () => {
        const kept = database("kept", "Lumbra's Gigabase.db3");
        const deleted = database("lumbra", "Lumbra's Gigabase.db3");
        const listing = {
            databases: [deleted, kept],
            folders: [],
            unread: [],
            // A copy of the same name in a folder keeps its own leaf entry.
            workspaceFilenames: ["Lumbra's Gigabase.db3", "Lumbra's Gigabase.db3", "x.db3"],
            root: { id: { id: "root" }, kind: "databaseRoot" as const },
        } as DatabaseList;
        const after = withoutDeletedDatabase(listing, handle("lumbra"));
        expect(after?.databases).toEqual([kept]);
        expect(after?.workspaceFilenames).toEqual(["Lumbra's Gigabase.db3", "x.db3"]);
        expect(withoutDeletedDatabase(listing, handle("missing"))).toBe(listing);
        // A linked collection named like a leaf leaves the workspace leaves alone.
        const collection = {
            ...database("collection", "x.db3"),
            collection: {} as NonNullable<ManagedDatabaseInfo["collection"]>,
        } as ManagedDatabaseInfo;
        expect(
            withoutDeletedDatabase({ ...listing, databases: [collection] }, handle("collection"))
                ?.workspaceFilenames,
        ).toEqual(listing.workspaceFilenames);
        expect(withoutDeletedDatabase(undefined, handle("lumbra"))).toBe(undefined);
    });

    it("keys puzzle-database progress by download URL, not array index", () => {
        const card = manifestPuzzleDatabaseInstallCard([{ title: "Lichess.db3" }], {
            downloadLink: puzzleManifestEntry.downloadLink,
            title: "Lichess puzzles",
        });
        expect(card.progressId).toBe(
            defaultPuzzleDatabaseProgressId(puzzleManifestEntry.downloadLink),
        );
        expect(card.progressId).not.toBe("puzzle_db_0");
        expect(card.initInstalled).toBe(false);
        expect(
            manifestPuzzleDatabaseInstallCard([{ title: "Lichess puzzles.db3" }], {
                downloadLink: puzzleManifestEntry.downloadLink,
                title: "Lichess puzzles",
            }).initInstalled,
        ).toBe(true);
    });
});

describe("bundled default catalogs", () => {
    beforeEach(() => {
        mocks.verifySignedBytes.mockReset();
        mocks.remoteGet.mockReset();
        vi.stubGlobal("fetch", vi.fn());
    });
    afterEach(() => vi.unstubAllGlobals());

    it("verifies the exact bundled database catalog bytes without any HTTP request", async () => {
        mocks.verifySignedBytes.mockResolvedValue(null);

        const databases = await getDefaultDatabases();

        expect(mocks.verifySignedBytes).toHaveBeenCalledWith(
            databaseCatalogDocument,
            databaseCatalogSignature,
        );
        expect(databases.map((db) => db.title)).toContain("Lumbra's Gigabase");
        // Catalog databases come from this repository's data releases; a combined entry has no
        // download of its own.
        expect(
            databases.every(
                (db) =>
                    isCombinedCatalogEntry(db) ||
                    db.downloadLink.startsWith(
                        "https://github.com/felixabeck/chessriddle-studio/releases/download/data-",
                    ),
            ),
        ).toBe(true);
        expect(fetch).not.toHaveBeenCalled();
        expect(mocks.remoteGet).not.toHaveBeenCalled();
    });

    it("credits Lumbra's Gigabase as its CC BY-NC licence and the author's permission require", async () => {
        mocks.verifySignedBytes.mockResolvedValue(null);

        const lumbra = (await getDefaultDatabases()).find(
            (db): db is DownloadableDatabaseInfo =>
                !isCombinedCatalogEntry(db) && db.title === "Lumbra's Gigabase",
        );

        // Converted and hosted by ChessRiddle Studio with Michael Jansen's permission, on
        // condition that Studio names him and links lumbrasgigabase.com.
        expect(lumbra?.downloadLink).toBe(
            "https://github.com/felixabeck/chessriddle-studio/releases/download/data-lumbra-2026-12.2/LumbrasGigabase-2026-12.2.db3.zst",
        );
        expect(lumbra?.credit).toEqual({
            author: "Michael Jansen",
            website: "https://lumbrasgigabase.com",
            license: {
                name: "CC BY-NC 4.0",
                url: "https://creativecommons.org/licenses/by-nc/4.0/",
            },
            release: "2026-12",
            edition: 2,
            convertedBy: "ChessRiddle Studio",
            // The licence asks that changes be indicated.
            cleaned: true,
        });
    });

    it("offers the five catalog databases in the order Felix chose", async () => {
        mocks.verifySignedBytes.mockResolvedValue(null);

        // Felix, 2026-12-05 (D1 and the TCEC addendum).
        expect((await getDefaultDatabases()).map((db) => db.title)).toEqual([
            "Lumbra's Gigabase",
            "Lichess Broadcasts",
            "Lumbra + Lichess",
            "Ajedrez Data Correspondence",
            "TCEC Engine Games",
        ]);
    });

    it("builds the combined database from Lumbra and Lichess, with the opt-in sources apart", async () => {
        mocks.verifySignedBytes.mockResolvedValue(null);

        const combined = (await getDefaultDatabases()).find(isCombinedCatalogEntry);
        expect(combined).toMatchObject({
            title: "Lumbra + Lichess",
            formerTitles: ["Reference Database (Lumbra + Lichess)"],
            sources: ["Lumbra's Gigabase", "Lichess Broadcasts"],
            optionalSources: ["Ajedrez Data Correspondence", "TCEC Engine Games"],
        });
    });

    it("credits each hosted source as its licence or its author's permission requires", async () => {
        mocks.verifySignedBytes.mockResolvedValue(null);
        const databases = await getDefaultDatabases();
        const entry = (title: string) =>
            databases.find(
                (db): db is DownloadableDatabaseInfo =>
                    !isCombinedCatalogEntry(db) && db.title === title,
            );

        expect(entry("Lichess Broadcasts")?.credit).toEqual({
            author: "Lichess.org",
            website: "https://database.lichess.org",
            license: {
                name: "CC BY-SA 4.0",
                url: "https://creativecommons.org/licenses/by-sa/4.0/",
            },
            release: "2026-11",
            edition: 2,
            convertedBy: "ChessRiddle Studio",
            cleaned: true,
        });
        expect(entry("Lichess Broadcasts")?.downloadLink).toBe(
            "https://github.com/felixabeck/chessriddle-studio/releases/download/data-lichess-broadcast-2026-11.2/LichessBroadcasts-2026-11.2.db3.zst",
        );
        // Mario Lacunza named no licence yet (permission by email, 2026-12-05).
        expect(entry("Ajedrez Data Correspondence")?.credit).toEqual({
            author: "Mario Lacunza (Ajedrez Data)",
            website: "https://ajedrezdata.com",
            permission: true,
            release: "2024-08",
            edition: 2,
            convertedBy: "ChessRiddle Studio",
            cleaned: true,
        });
        expect(entry("Ajedrez Data Correspondence")?.downloadLink).toBe(
            "https://github.com/felixabeck/chessriddle-studio/releases/download/data-ajcorr-2024-08.2/AjedrezDataCorrespondence-2024-08.2.db3.zst",
        );
        expect(entry("TCEC Engine Games")?.credit).toMatchObject({
            author: "TCEC (Top Chess Engine Championship)",
            license: {
                name: "CC BY-SA 3.0",
                url: "https://creativecommons.org/licenses/by-sa/3.0/",
            },
        });
    });

    it("downloads no catalog artifact from the En Croissant server", () => {
        // Felix, 2026-12-02: catalog downloads come from our own data releases or the author's
        // official release, never from encroissant.org.
        const links = [databaseCatalogDocument, puzzleCatalogDocument, engineCatalogDocument]
            .flatMap(
                (document) => JSON.parse(document) as { downloadLink?: string; kind?: string }[],
            )
            // A combined entry downloads nothing itself; its sources are entries of their own.
            .filter((entry) => entry.kind !== "combined")
            .map((entry) => entry.downloadLink);
        expect(links.length).toBeGreaterThan(0);
        const refused = links.filter((link) => {
            const url = new URL(link ?? "");
            return (
                url.protocol !== "https:" ||
                url.hostname === "encroissant.org" ||
                url.hostname.endsWith(".encroissant.org")
            );
        });
        expect(refused).toEqual([]);
    });

    it("rejects a credit with a non-https link, a malformed release or an unknown field", () => {
        const entry = JSON.parse(databaseCatalogDocument)[0];
        const credit = entry.credit;
        const parse = (override: object) =>
            downloadableDatabaseManifestSchema.safeParse([
                { ...entry, credit: { ...credit, ...override } },
            ]).success;

        expect(parse({})).toBe(true);
        expect(parse({ website: "http://lumbrasgigabase.com" })).toBe(false);
        expect(parse({ website: "javascript:alert(1)" })).toBe(false);
        expect(parse({ license: { ...credit.license, url: "ftp://example.org" } })).toBe(false);
        expect(parse({ release: "2025-13" })).toBe(false);
        expect(parse({ release: "June 2025" })).toBe(false);
        expect(parse({ author: "" })).toBe(false);
        expect(parse({ note: "unexpected" })).toBe(false);
        const { credit: _credit, ...withoutCredit } = entry;
        expect(downloadableDatabaseManifestSchema.safeParse([withoutCredit]).success).toBe(true);
    });

    describe("combined catalog entries", () => {
        const download = (title: string, release: string, extra: object = {}) => ({
            title,
            description: "",
            player_count: 1,
            game_count: 10,
            storage_size: 100,
            downloadLink: `https://github.com/felixabeck/chessriddle-studio/releases/download/data-x/${title}.db3.zst`,
            sha256: "a".repeat(64),
            signature: "sig",
            credit: {
                author: `${title} author`,
                website: "https://example.org",
                license: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
                release,
                convertedBy: "ChessRiddle Studio",
            },
            ...extra,
        });
        const combined = {
            kind: "combined",
            title: "Reference",
            description: "Both",
            sources: ["Base", "Broadcasts"],
            optionalSources: ["Correspondence"],
        };
        const catalog = [
            download("Base", "2026-12"),
            download("Broadcasts", "2026-11"),
            combined,
            download("Correspondence", "2024-08"),
        ];
        const parse = (entries: unknown[]) => downloadableDatabaseManifestSchema.safeParse(entries);
        const parsed = (): DatabaseCatalogEntry[] =>
            downloadableDatabaseManifestSchema.parse(catalog);
        const reference = () => parsed()[2] as CombinedDatabaseInfo;

        it("parses download entries without a kind and a strict combined entry", () => {
            expect(parse(catalog).success).toBe(true);
            expect(parsed().map((entry) => isCombinedCatalogEntry(entry))).toEqual([
                false,
                false,
                true,
                false,
            ]);
        });

        it("fails closed on a combined entry that names an unknown source, carries a download or repeats a title", () => {
            expect(
                parse([...catalog.slice(0, 2), { ...combined, sources: ["Base", "Missing"] }])
                    .success,
            ).toBe(false);
            expect(
                parse([...catalog, { ...combined, title: "Other", sources: ["Reference"] }])
                    .success,
            ).toBe(false);
            expect(
                parse([
                    catalog[0],
                    catalog[1],
                    { ...combined, optionalSources: [], downloadLink: "https://x.org" },
                ]).success,
            ).toBe(false);
            expect(
                parse([catalog[0], catalog[1], { ...combined, optionalSources: [], sources: [] }])
                    .success,
            ).toBe(false);
            expect(
                parse([
                    catalog[0],
                    catalog[1],
                    { ...combined, optionalSources: [], sources: ["Base", "Base"] },
                ]).success,
            ).toBe(false);
            expect(parse([...catalog, download("Base", "2026-12")]).success).toBe(false);
            // A download entry cannot pass as another kind.
            expect(parse([download("Base", "2026-12", { kind: "combined" })]).success).toBe(false);
            expect(
                parse([
                    catalog[0],
                    catalog[1],
                    { ...combined, optionalSources: [], formerTitles: ["Base"] },
                ]).success,
            ).toBe(false);
            expect(
                parse([
                    catalog[0],
                    catalog[1],
                    { ...combined, optionalSources: [], formerTitles: ["Reference"] },
                ]).success,
            ).toBe(false);
        });

        it("treats a former catalog title's workspace leaf as this entry", () => {
            const entry = {
                title: "Lumbra + Lichess",
                formerTitles: ["Reference Database (Lumbra + Lichess)"],
            };
            const former = "Reference Database (Lumbra + Lichess).db3";
            const current = "Lumbra + Lichess.db3";
            expect(catalogDatabaseFilenames(entry)).toEqual([current, former]);
            expect(catalogLeafOccupied([former], entry)).toBe(true);
            expect(catalogLeafOccupied([current], entry)).toBe(true);
            expect(catalogLeafOccupied(["other.db3"], entry)).toBe(false);
            expect(catalogEntryForInstalledDatabase([entry], { filename: former })).toBe(entry);
            const formerCopy = database("old", former);
            const currentCopy = database("new", current);
            expect(catalogRootRow([formerCopy], entry)).toBe(formerCopy);
            expect(catalogRootRow([formerCopy, currentCopy], entry)).toBe(currentCopy);
            expect(installedCatalogCopy([formerCopy], entry)).toBe(formerCopy);
            expect(
                publishedCatalogTitle(
                    { filename: former, title: "Reference Database (Lumbra + Lichess)" },
                    [entry],
                ),
            ).toBe("Lumbra + Lichess");
            expect(publishedCatalogTitle({ filename: former, title: "My games" }, [entry])).toBe(
                "My games",
            );
            expect(
                publishedCatalogTitle({ filename: current, title: "Lumbra + Lichess" }, [entry]),
            ).toBe("Lumbra + Lichess");
            expect(
                publishedCatalogTitle(
                    { filename: "other.db3", title: "Reference Database (Lumbra + Lichess)" },
                    [entry],
                ),
            ).toBe("Reference Database (Lumbra + Lichess)");
            expect(
                publishedCatalogTitle(
                    {
                        filename: former,
                        title: "Reference Database (Lumbra + Lichess)",
                        collection: {} as NonNullable<ManagedDatabaseInfo["collection"]>,
                    },
                    [entry],
                ),
            ).toBe("Reference Database (Lumbra + Lichess)");
        });

        it("expects each selected source at its catalog release", () => {
            expect(expectedCatalogSources(parsed(), reference(), [])).toEqual({
                Base: "2026-12",
                Broadcasts: "2026-11",
            });
            expect(expectedCatalogSources(parsed(), reference(), ["Correspondence"])).toEqual({
                Base: "2026-12",
                Broadcasts: "2026-11",
                Correspondence: "2024-08",
            });
        });

        it("offers an update for a new source release, a changed selection or no recorded sources", () => {
            const expected = { Base: "2026-12", Broadcasts: "2026-11" };
            expect(combinedUpdateNeeded(null, expected)).toBe(false);
            expect(combinedUpdateNeeded({ catalog_sources: { ...expected } }, expected)).toBe(
                false,
            );
            expect(
                combinedUpdateNeeded(
                    { catalog_sources: { ...expected, Base: "2026-11" } },
                    expected,
                ),
            ).toBe(true);
            expect(
                combinedUpdateNeeded(
                    { catalog_sources: { ...expected, Correspondence: "2024-08" } },
                    expected,
                ),
            ).toBe(true);
            expect(combinedUpdateNeeded({ catalog_sources: { Base: "2026-12" } }, expected)).toBe(
                true,
            );
            expect(combinedUpdateNeeded({ catalog_sources: null }, expected)).toBe(true);
            expect(combinedUpdateNeeded({}, expected)).toBe(true);
        });

        it("credits the recorded sources, with release only where it is the catalog's", () => {
            const credits = (recorded: Record<string, string> | null) =>
                combinedInstalledCredits(parsed(), reference(), recorded).map(
                    ({ title, credit }) => [title, credit.release ?? null],
                );
            expect(credits({ Base: "2026-12", Broadcasts: "2026-10" })).toEqual([
                ["Base", "2026-12"],
                ["Broadcasts", null],
            ]);
            expect(
                credits({ Base: "2026-12", Broadcasts: "2026-11", Correspondence: "2024-08" }),
            ).toEqual([
                ["Base", "2026-12"],
                ["Broadcasts", "2026-11"],
                ["Correspondence", "2024-08"],
            ]);
            // Without a recorded map the default sources are credited, without release.
            expect(credits(null)).toEqual([
                ["Base", null],
                ["Broadcasts", null],
            ]);
        });
    });

    it("accepts a credit with either a licence or the author's permission, never both or neither", () => {
        const entry = JSON.parse(databaseCatalogDocument)[0];
        const { license, ...withoutLicense } = entry.credit;
        const parse = (credit: object) =>
            downloadableDatabaseManifestSchema.safeParse([{ ...entry, credit }]).success;

        expect(parse({ ...withoutLicense, permission: true })).toBe(true);
        expect(parse({ ...withoutLicense, license, permission: true })).toBe(false);
        expect(parse(withoutLicense)).toBe(false);
        expect(parse({ ...withoutLicense, permission: false })).toBe(false);
    });

    it("verifies the exact bundled puzzle catalog bytes without any HTTP request", async () => {
        mocks.verifySignedBytes.mockResolvedValue(null);

        const puzzles = await getDefaultPuzzleDatabases();

        expect(mocks.verifySignedBytes).toHaveBeenCalledWith(
            puzzleCatalogDocument,
            puzzleCatalogSignature,
        );
        expect(puzzles.map((db) => db.downloadLink)).toEqual([
            "https://github.com/felixabeck/chessriddle-studio/releases/download/data-puzzles-2026-12/LichessPuzzles-2026-12.db3.zst",
        ]);
        expect(fetch).not.toHaveBeenCalled();
        expect(mocks.remoteGet).not.toHaveBeenCalled();
    });

    it("rejects with CatalogVerificationError instead of an empty list when verification fails", async () => {
        mocks.verifySignedBytes.mockRejectedValue(new Error("bad signature"));

        await expect(getDefaultDatabases()).rejects.toBeInstanceOf(CatalogVerificationError);
        await expect(getDefaultPuzzleDatabases()).rejects.toBeInstanceOf(CatalogVerificationError);
        expect(fetch).not.toHaveBeenCalled();
        expect(mocks.remoteGet).not.toHaveBeenCalled();
    });
});

describe("searchPosition query mapping", () => {
    it("sends only supported camelCase filters at the native boundary", async () => {
        const query = await sentQuery(
            localOptions({
                start_date: "2020.01.01",
                end_date: "2026.12.31",
                result: "draw",
                time_classes: ["rapid", "classical"],
                include_unknown_results: true,
                sample_order: "date",
            }),
        );
        expect(query).toMatchObject({
            startDate: "2020.01.01",
            endDate: "2026.12.31",
            wantedResult: "draw",
            timeClasses: ["rapid", "classical"],
            includeUnknownResults: true,
            sampleOrder: "date",
        });
        expect(Object.keys(query).filter((key) => key.includes("_"))).toEqual([]);
        expect(query).not.toHaveProperty("options");
        expect(query).not.toHaveProperty("playerName");
    });
    it.each(["white", "black"] as const)(
        "%s player filters require matching ownership, including equivalent handles",
        async (color) => {
            const owner = databaseHandleKey(handle("local"));
            for (const [playerDatabase, expected] of [
                [owner, 42],
                [databaseHandleKey(handle("other")), null],
                [undefined, null],
            ] as const) {
                mocks.searchPosition.mockClear();
                const options = localOptions({
                    player: 42,
                    player_database: playerDatabase,
                    color,
                });
                expect(getEffectiveLocalPlayer(options, handle("local"))).toBe(expected);
                expect(getEffectiveLocalPlayer(options, null)).toBeNull();
                const query = await sentQuery(options);
                expect(query.player1 ?? null).toBe(color === "white" ? expected : null);
                expect(query.player2 ?? null).toBe(color === "black" ? expected : null);
            }
        },
    );
    it("forwards optional result and sample options without changing defaults", async () => {
        const defaults = await sentQuery(localOptions());
        expect(defaults).not.toHaveProperty("includeUnknownResults");
        expect(defaults).not.toHaveProperty("sampleOrder");
        mocks.searchPosition.mockClear();
        expect(
            await sentQuery(localOptions({ include_unknown_results: true, sample_order: "date" })),
        ).toMatchObject({ includeUnknownResults: true, sampleOrder: "date" });
        mocks.searchPosition.mockClear();
        expect(
            await sentQuery(localOptions({ include_unknown_results: false, sample_order: "elo" })),
        ).toMatchObject({ includeUnknownResults: false, sampleOrder: "elo" });
    });
    it("sends the time-control allow-list only when one is set", async () => {
        expect(await sentQuery(localOptions())).not.toHaveProperty("siteTimeControls");
        mocks.searchPosition.mockClear();
        // Empty lists are a filter that matches no game, not the absence of one.
        for (const lichess of [["300+0", ""], []]) {
            const site_time_controls = { lichess, chessCom: [], other: [] };
            expect(await sentQuery(localOptions({ site_time_controls }))).toMatchObject({
                siteTimeControls: site_time_controls,
            });
            mocks.searchPosition.mockClear();
        }
    });
    const localOptions = (overrides: Partial<LocalOptions> = {}): LocalOptions => ({
        path: handle("local"),
        fen: "8/8/8/8/8/8/8/8 w - - 0 1",
        type: "exact",
        player: null,
        color: "white",
        result: "any",
        ...overrides,
    });
    const sentQuery = async (options: LocalOptions): Promise<PositionSearchQuery> => {
        mocks.searchPosition.mockResolvedValue([[], []]);
        await searchPosition(options, "tab-1");
        return mocks.searchPosition.mock.calls[0][1] as PositionSearchQuery;
    };

    it("sends the Elo band as both range1 and range2", async () => {
        const query = await sentQuery(localOptions({ elo: [1850, 2350] }));

        expect(query.range1).toEqual([1850, 2350]);
        expect(query.range2).toEqual([1850, 2350]);
    });

    it("omits both ranges when the slider is untouched or at [0, ELO_FILTER_MAX]", async () => {
        for (const elo of [undefined, [0, ELO_FILTER_MAX] as [number, number]]) {
            mocks.searchPosition.mockClear();
            const query = await sentQuery(localOptions({ elo }));

            expect(query).not.toHaveProperty("range1");
            expect(query).not.toHaveProperty("range2");
        }
    });

    it("keeps a width-3000 Elo band that does not start at zero", async () => {
        const query = await sentQuery(localOptions({ elo: [1, 3001] }));

        expect(query.range1).toEqual([1, 3001]);
        expect(query.range2).toEqual([1, 3001]);
    });

    it("omits wantedResult when the explorer result is any", async () => {
        const query = await sentQuery(localOptions({ result: "any" }));
        expect(query).not.toHaveProperty("wantedResult");
    });

    it("omits the time classes when every game counts and sends them when chosen", async () => {
        mocks.searchPosition.mockClear();
        expect(await sentQuery(localOptions({ time_classes: undefined }))).not.toHaveProperty(
            "timeClasses",
        );

        mocks.searchPosition.mockClear();
        const query = await sentQuery(localOptions({ time_classes: ["blitz"] }));
        expect(query.timeClasses).toEqual(["blitz"]);
    });
});

it("a game list query goes native without the full Elo band and with its sort set", () => {
    expect(
        nativeGameListQuery({
            range1: [0, ELO_FILTER_MAX],
            range2: [1800, 2400],
            sides: "WhiteBlack",
            options: { skipCount: true, page: 3, pageSize: 25, sort: "date", direction: "asc" },
        }),
    ).toEqual({
        range1: undefined,
        range2: [1800, 2400],
        sides: "WhiteBlack",
        options: { skipCount: true, page: 3, pageSize: 25, sort: "date", direction: "asc" },
    });
    expect(nativeGameListQuery({}).options).toEqual({
        skipCount: false,
        sort: "id",
        direction: "desc",
    });
});
