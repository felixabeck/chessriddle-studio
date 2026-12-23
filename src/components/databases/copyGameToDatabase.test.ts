import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TFunction } from "i18next";
import type { StampedGame } from "@/bindings";
import type { DatabaseDropTarget } from "@/components/library/dropTargets";
import { databaseConversionRefreshFailedAtom } from "@/state/atoms";
import { copyGameToDatabase, databaseGameCopiesAtom } from "./copyGameToDatabase";

const mocks = vi.hoisted(() => ({
    readFileGame: vi.fn(),
    parsePGN: vi.fn(),
    insertDbGame: vi.fn(),
    publishDatabaseList: vi.fn(),
    notify: vi.fn(),
    log: vi.fn(),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/platform/native", () => ({ error: mocks.log, warn: vi.fn() }));
vi.mock("@/utils/files", () => ({ readFileGame: mocks.readFileGame }));
vi.mock("@/utils/chess", () => ({ parsePGN: mocks.parsePGN }));
vi.mock("@/hooks/useDatabaseList", () => ({ publishDatabaseList: mocks.publishDatabaseList }));
vi.mock("@/platform/tauri", async (original) => {
    const actual = await original<typeof import("@/platform/tauri")>();
    return { ...actual, tauri: { ...actual.tauri, insertDbGame: mocks.insertDbGame } };
});

const t = ((key: string, options?: { database?: string }) =>
    options?.database ? `${key} ${options.database}` : key) as TFunction;
const loaded: StampedGame = {
    pgn: '[Event "A"]\n\n1. e4 *',
    stamp: "stamp",
    revision: "revision",
    present: true,
};
const file = { id: { id: "pgn" }, kind: "fileWorkspace" as const };
const target = (id: string): DatabaseDropTarget => ({
    key: id,
    database: { id: { id }, kind: "database" },
    title: `Title ${id}`,
    eligible: true,
});

let store: ReturnType<typeof createStore>;
let reloadGames: ReturnType<typeof vi.fn<() => void>>;
const mutate = vi.fn();

function copy(database = target("db"), gameNumber = 3) {
    return copyGameToDatabase({
        store,
        cache: new Map(),
        mutate,
        t,
        game: { file, gameNumber, stamp: "stamp", revision: "revision" },
        target: database,
        reloadGames,
    });
}

const messages = () => mocks.notify.mock.calls.map(([notification]) => notification.message);
const titles = () => mocks.notify.mock.calls.map(([notification]) => notification.title);
const failedTitle = "Library.DragDrop.CopyFailed Title db";

beforeEach(() => {
    vi.clearAllMocks();
    mutate.mockReset().mockResolvedValue([]);
    store = createStore();
    reloadGames = vi.fn<() => void>();
    mocks.readFileGame.mockResolvedValue(loaded);
    mocks.parsePGN.mockResolvedValue({ root: { children: [{}] } });
    mocks.insertDbGame.mockResolvedValue({ id: 1, stamp: "db" });
    mocks.publishDatabaseList.mockResolvedValue(undefined);
    mocks.log.mockResolvedValue(undefined);
});

test("copies the read game, refreshes the list and names the database", async () => {
    await copy();
    expect(mocks.readFileGame).toHaveBeenCalledExactlyOnceWith(file, 3);
    expect(mocks.insertDbGame).toHaveBeenCalledExactlyOnceWith(target("db").database, loaded.pgn);
    expect(mocks.publishDatabaseList).toHaveBeenCalledExactlyOnceWith(mutate);
    expect(messages()).toEqual(["Library.DragDrop.GameCopied Title db"]);
    expect(reloadGames).not.toHaveBeenCalled();
    expect(store.get(databaseGameCopiesAtom)).toEqual([]);
});

test("the copied game's database has its open lists read again, no other database", async () => {
    const lists = [target("db"), target("other")].map(({ database }) => ["games", database, {}]);
    mutate.mockImplementation(async (key: unknown) => {
        if (typeof key === "function") lists.filter((list) => key(list));
        return [];
    });
    await copy();
    expect(mutate.mock.calls.map(([key]) => key).filter(Array.isArray)).toEqual([
        lists[0],
        lists[0],
    ]);
});

test.each([
    ["another stamp", { stamp: "other" }],
    ["another revision", { revision: "other" }],
    ["a game that is gone", { present: false }],
    ["an oversized game", { omission: "tooLarge" }],
] as const)("refuses %s, says the file changed and reloads the list", async (_label, change) => {
    mocks.readFileGame.mockResolvedValue({ ...loaded, ...change });
    await copy();
    expect(mocks.insertDbGame).not.toHaveBeenCalled();
    expect(messages()).toEqual(["Library.DragDrop.FileChanged"]);
    expect(titles()).toEqual([failedTitle]);
    expect(reloadGames).toHaveBeenCalledOnce();
    expect(store.get(databaseGameCopiesAtom)).toEqual([]);
});

test("refuses a game without moves before the insert", async () => {
    mocks.parsePGN.mockResolvedValue({ root: { children: [] } });
    await copy();
    expect(mocks.parsePGN).toHaveBeenCalledWith(loaded.pgn);
    expect(mocks.insertDbGame).not.toHaveBeenCalled();
    expect(messages()).toEqual(["Library.DragDrop.GameWithoutMoves"]);
    expect(titles()).toEqual([failedTitle]);
    expect(reloadGames).not.toHaveBeenCalled();
});

test.each(["read", "parse", "insert"])("reports a failed %s once", async (step) => {
    const failure = new Error(`${step} broke`);
    if (step === "read") mocks.readFileGame.mockRejectedValue(failure);
    else if (step === "parse") mocks.parsePGN.mockRejectedValue(failure);
    else mocks.insertDbGame.mockRejectedValue(failure);
    await copy();
    expect(messages()).toEqual([`${step} broke`]);
    expect(titles()).toEqual([failedTitle]);
    expect(mocks.insertDbGame).toHaveBeenCalledTimes(step === "insert" ? 1 : 0);
    expect(store.get(databaseGameCopiesAtom)).toEqual([]);
});

test("a failed refresh after the insert sets the refresh-failed state, not a copy failure", async () => {
    mocks.publishDatabaseList.mockRejectedValue(new Error("listing broke"));
    await copy();
    expect(store.get(databaseConversionRefreshFailedAtom)).toBe(true);
    expect(messages()).toEqual(["listing broke", "Library.DragDrop.GameCopied Title db"]);
    // The game is in the database, so nothing says the copy failed.
    expect(titles()).toEqual(["Common.Error", undefined]);
    expect(mocks.log).toHaveBeenCalledExactlyOnceWith(
        "Game copy database refresh failed: listing broke",
    );
});

test("a failure the copy itself did not foresee is reported with the database", async () => {
    mocks.notify.mockImplementationOnce(() => {
        throw new Error("notification broke");
    });
    mocks.parsePGN.mockResolvedValue({ root: { children: [] } });
    await copy();
    expect(messages()).toEqual(["Library.DragDrop.GameWithoutMoves", "notification broke"]);
    expect(titles()).toEqual([failedTitle, failedTitle]);
});

test("the log's fallback context names the database", async () => {
    mocks.publishDatabaseList.mockRejectedValue(new Error("listing broke"));
    mocks.log.mockRejectedValue(new Error("logger broke"));
    const fallback = vi.spyOn(console, "error").mockImplementation(() => {});
    await copy();
    expect(fallback).toHaveBeenCalledExactlyOnceWith(
        "Game copy refresh logging failed",
        expect.objectContaining({ operation: "game copy database refresh", item: "db" }),
    );
    fallback.mockRestore();
});

test("an applied-despite-error insert says the game was probably copied", async () => {
    mocks.insertDbGame.mockRejectedValue(
        new Error("committed but durability uncertain: fsync failed"),
    );
    await copy();
    expect(messages()).toEqual(["Library.DragDrop.ProbablyCopied Title db"]);
    expect(mocks.publishDatabaseList).toHaveBeenCalledOnce();
});

describe("queue", () => {
    test("a copy whose report itself throws does not stop the next one", async () => {
        mocks.notify.mockImplementationOnce(() => {
            throw new Error("notification broke");
        });
        mocks.insertDbGame.mockRejectedValueOnce(new Error("insert broke"));
        await Promise.all([copy(target("one")), copy(target("two"))]);
        expect(mocks.insertDbGame).toHaveBeenCalledTimes(2);
        expect(store.get(databaseGameCopiesAtom)).toEqual([]);
    });

    test("copies run one at a time in drop order, past a failed one", async () => {
        let fail!: (cause: unknown) => void;
        mocks.insertDbGame.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
        const first = copy(target("one"), 0);
        const second = copy(target("two"), 1);
        expect(store.get(databaseGameCopiesAtom)).toEqual(["one", "two"]);
        await vi.waitFor(() => expect(mocks.insertDbGame).toHaveBeenCalledOnce());
        expect(mocks.readFileGame).toHaveBeenCalledOnce();
        fail(new Error("first broke"));
        await Promise.all([first, second]);
        expect(mocks.insertDbGame.mock.calls.map(([database]) => database.id.id)).toEqual([
            "one",
            "two",
        ]);
        expect(messages()).toEqual(["first broke", "Library.DragDrop.GameCopied Title two"]);
        expect(store.get(databaseGameCopiesAtom)).toEqual([]);
    });
});
