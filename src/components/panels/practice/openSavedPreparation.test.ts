import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { preparationColorRequestAtom } from "@/state/atoms";
import type { PreparationOwner } from "@/state/savedPreparations";
import { databaseHandleKey } from "@/utils/db";

const mocks = vi.hoisted(() => ({
    resolveOpponent: vi.fn(),
    openDatabaseTab: vi.fn(),
    notify: vi.fn(),
}));
vi.mock("@/utils/opponentSource", () => ({ resolveOpponent: mocks.resolveOpponent }));
vi.mock("@/components/databases/openDatabaseTab", () => ({
    openDatabaseTab: mocks.openDatabaseTab,
    databaseTabTarget: vi.fn(),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));

const { openSavedPreparation } = await import("./openSavedPreparation");

const file: DatabaseHandle = { id: { id: "mega" }, kind: "database" };
const database = { type: "success", filename: "mega.db3", file };
const owner: PreparationOwner = {
    playerName: "Pressler, Paul",
    database: "mega.db3",
    opponentColor: "black",
};
let store: ReturnType<typeof createStore>;
const open = (signal = new AbortController().signal) =>
    openSavedPreparation({
        store,
        navigate: vi.fn(),
        owner,
        signal,
        t: ((key: string) => key) as never,
    });

beforeEach(() => {
    vi.resetAllMocks();
    store = createStore();
    mocks.openDatabaseTab.mockReturnValue(true);
    mocks.resolveOpponent.mockResolvedValue({
        kind: "found",
        database,
        player: { id: 7, name: "Pressler, Paul" },
    });
});

test("opens the player's Preparation card on the saved colour", async () => {
    await open();
    const { database: opened, prepare } = mocks.openDatabaseTab.mock.calls[0][0];
    expect(opened).toBe(database);
    const view = {
        setActiveTab: vi.fn(() => true),
        setPlayersQuery: vi.fn(() => true),
        setPlayersSelectedPlayer: vi.fn(() => true),
        setPlayersActiveTab: vi.fn(() => true),
    };
    expect(prepare({ getState: () => view })).toBe(true);
    expect(view.setPlayersSelectedPlayer).toHaveBeenCalledWith(7, "Pressler, Paul");
    expect(view.setPlayersActiveTab).toHaveBeenCalledWith("preparation");
    expect(store.get(preparationColorRequestAtom)).toEqual({
        cardDatabaseKey: databaseHandleKey(file),
        playerId: 7,
        opponentColor: "black",
    });
});

test("a refused tab leaves no colour behind", async () => {
    mocks.openDatabaseTab.mockReturnValue(false);
    await open();
    expect(store.get(preparationColorRequestAtom)).toBeNull();
});

test("says why nothing opens, unless it was stopped", async () => {
    mocks.resolveOpponent.mockResolvedValue({ kind: "player-missing" });
    await open();
    expect(mocks.notify.mock.calls[0][0].message).toBe("Home.Prepare.PlayerMissing");
    expect(mocks.openDatabaseTab).not.toHaveBeenCalled();

    const controller = new AbortController();
    mocks.resolveOpponent.mockImplementation(async () => {
        controller.abort();
        controller.signal.throwIfAborted();
    });
    await expect(open(controller.signal)).resolves.toBeUndefined();
    expect(mocks.notify).toHaveBeenCalledTimes(1);
});
