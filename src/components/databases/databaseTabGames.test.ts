import { createStore, getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
    databaseTabReturnStore,
    databaseTabStore,
    gameSelectionStore,
    gamesRevealStore,
    recordGameOpenedFrom,
    releaseOriginBoard,
    requestGamesReveal,
    setGameSelection,
} from "@/state/store/database";
import type { NormalizedGame } from "@/bindings";
import { openTabOf } from "@/components/coach/openReviewedGame";
import { tabsAtom } from "@/state/atoms";
import { closeTreeStore, createTreeStore } from "@/state/store/tree";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { resetDatabaseTabs } from "@/tests/databaseTabs";
import type { SuccessDatabaseInfo } from "@/utils/db";
import {
    forgetDeletedGame,
    moveDatabaseTabGames,
    refreshReplacedDatabases,
} from "./databaseTabGames";
import { applyGameRenumbering, trackedDatabaseGames } from "./gameSelectionActions";
import { createDatabaseTab } from "./openDatabaseTab";

vi.mock("@/platform/native", () => ({
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
}));

const native = vi.hoisted(() => ({
    getDbGame: vi.fn(),
    getGames: vi.fn(),
    lexPgn: vi.fn(),
    inferGameOrientation: vi.fn(async () => null),
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
    const original = await importOriginal<typeof import("@/platform/tauri")>();
    return { ...original, tauri: { ...original.tauri, ...native } };
});

const listed = (id: string) =>
    ({
        type: "success",
        file: { id: { id }, kind: "database" },
        title: id,
    }) as SuccessDatabaseInfo;
const club = listed("club");
const other = listed("other");

/** A tab of `database` with row `selected`, games `ids` selected and a return to `returned`. */
function openTab(
    database: SuccessDatabaseInfo,
    { selected, ids, returned }: { selected: number; ids: number[]; returned: number },
) {
    const id = createDatabaseTab({ database })!;
    databaseTabStore(id)!.getState().setGamesSelectedGameId(selected);
    setGameSelection(id, {
        database: database.file.id.id,
        list: "list",
        games: { kind: "ids", ids, anchor: ids[0]! },
    });
    recordGameOpenedFrom(id, `board of ${id}`);
    releaseOriginBoard(`board of ${id}`, returned);
    return id;
}
const selectedRow = (id: string) => databaseTabStore(id)!.getState().games.selectedGameId;
const selection = (id: string) => gameSelectionStore.getState().selections[id]?.games;
const returnedGame = (id: string) => databaseTabReturnStore.getState().returns[id]?.returnedGame;

beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    resetDatabaseTabs();
});
afterEach(() => resetDatabaseTabs());

test("a renumber moves the row and the returned game of every tab of the database and clears its selections", () => {
    const first = openTab(club, { selected: 12, ids: [12, 13], returned: 57 });
    const second = openTab(club, { selected: 20, ids: [20, 21, 22], returned: 99 });
    const foreign = openTab(other, { selected: 12, ids: [12, 57], returned: 57 });
    requestGamesReveal({
        tabId: second,
        database: "club",
        target: { kind: "game", id: 20 },
        select: true,
    });
    const store = createStore();

    const tracked = trackedDatabaseGames(store, club.file);
    expect(tracked.map((game) => game.id).sort((a, b) => a - b)).toEqual([12, 20, 57, 99]);
    // Game 99 no longer exists.
    applyGameRenumbering(store, club.file, tracked, {
        games: 60,
        renumbered: [
            { old: 12, new: 1, stamp: null },
            { old: 20, new: 2, stamp: null },
            { old: 57, new: 3, stamp: null },
        ],
    });

    expect([selectedRow(first), returnedGame(first), selection(first)]).toEqual([1, 3, undefined]);
    expect([selectedRow(second), returnedGame(second), selection(second)]).toEqual([
        2,
        undefined,
        undefined,
    ]);
    expect(gamesRevealStore.getState().intents[second]).toBeUndefined();
    expect([selectedRow(foreign), returnedGame(foreign)]).toEqual([12, 57]);
    expect(selection(foreign)).toMatchObject({ ids: [12, 57] });
});

test("a deleted game is no longer selected in any tab of its database", () => {
    const listedGames = openTab(club, { selected: 5, ids: [5, 6, 7], returned: 5 });
    const all = openTab(club, { selected: 6, ids: [], returned: 5 });
    setGameSelection(all, {
        database: "club",
        list: "list",
        games: { kind: "all", except: [5, 6] },
    });
    const foreign = openTab(other, { selected: 5, ids: [5, 6], returned: 5 });

    forgetDeletedGame(club.file, 5);

    expect(selection(listedGames)).toEqual({ kind: "ids", ids: [6, 7], anchor: null });
    expect(selection(all)).toEqual({ kind: "all", except: [6] });
    expect(selection(foreign)).toEqual({ kind: "ids", ids: [5, 6], anchor: 5 });
    expect([listedGames, all, foreign].map(selectedRow)).toEqual([undefined, 6, 5]);
});

test("a replaced database's tabs forget its ids but keep their view; another database's keep theirs", async () => {
    const id = openTab(club, { selected: 5, ids: [5, 6], returned: 5 });
    const foreign = openTab(other, { selected: 5, ids: [5, 6], returned: 5 });
    for (const tab of [id, foreign]) {
        const view = databaseTabStore(tab)!.getState();
        view.setGamesQuery({
            ...view.games.query,
            player1: 4,
            tournamentId: 9,
            playerName: "Carlsen",
            options: { ...view.games.query.options!, sort: "date" },
        });
        view.setGamesSelectedGameId(5);
        view.setPlayersSelectedPlayer(4, "Carlsen, Magnus");
        view.setTournamentsSelectedTournament(9, "Club Open");
    }
    const kept = databaseTabStore(foreign)!.getState();

    await refreshReplacedDatabases({
        databases: [club.file],
        refresh: async () => {},
        cache: new Map(),
        mutate: vi.fn().mockResolvedValue([]),
    });

    const view = databaseTabStore(id)!.getState();
    expect(view.database).toEqual(club);
    expect(view.games.selectedGameId).toBeUndefined();
    expect(view.games.query).toMatchObject({
        player1: undefined,
        tournamentId: undefined,
        playerName: "Carlsen",
        options: { sort: "date" },
    });
    expect([view.players.selectedPlayer, view.players.selectedPlayerName]).toEqual([
        undefined,
        undefined,
    ]);
    expect([view.tournaments.selectedTournament, view.tournaments.selectedTournamentName]).toEqual([
        undefined,
        undefined,
    ]);
    expect(selection(id)).toBeUndefined();
    expect(returnedGame(id)).toBeUndefined();
    expect(returnedGame(foreign)).toBe(5);
    expect(databaseTabStore(foreign)!.getState()).toBe(kept);
    expect(selection(foreign)).toBeDefined();
});

test("a selected number that stopped being valid is dropped or moved even when storage refuses the write", () => {
    const id = openTab(club, { selected: 5, ids: [5], returned: 5 });
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
    });
    try {
        moveDatabaseTabGames(club.file, () => 8);
        expect(selectedRow(id)).toBe(8);
        forgetDeletedGame(club.file, 8);
        expect(selectedRow(id)).toBeUndefined();
    } finally {
        write.mockRestore();
    }
});

test("an open board follows its game through a replaced database, and a link to the game now under its old number does not bring it up", async () => {
    const stored = (id: number, white: string, moves: string, stamp: string) =>
        ({
            id,
            white,
            black: "X",
            date: "2026.12.01",
            event: "Club",
            site: "",
            result: "*",
            fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            moves,
            stamp,
        }) as NormalizedGame;
    native.lexPgn.mockImplementation(async (moves: string) =>
        moves.split(" ").map((value) => ({ type: "San", value })),
    );
    const anna = stored(7, "Anna", "e4 e5", "a".repeat(64));
    const boris = stored(7, "Boris", "d4 d5", "b".repeat(64));
    const rematch = stored(2, "Anna", "e4 c5", "c".repeat(64));
    native.getDbGame.mockResolvedValue({ kind: "found", game: boris });
    native.getGames.mockResolvedValue({
        data: [boris, rematch, stored(3, "Anna", "e4 e5", "d".repeat(64))],
        count: null,
    });

    const jotai = getDefaultStore();
    const value = "eeeeeeee-eeee-4eee-8eee-000000000001";
    const origin = (gameId: number) => ({ kind: "database" as const, database: club.file, gameId });
    const tree = createTreeStore(value, await databaseGameToTree(anna));
    const before = jotai.get(tabsAtom);
    jotai.set(tabsAtom, [{ value, name: "Anna", type: "analysis", gameOrigin: origin(7) }]);
    try {
        await refreshReplacedDatabases({
            databases: [club.file],
            refresh: async () => {},
            cache: new Map(),
            mutate: vi.fn().mockResolvedValue([]),
        });
        expect(openTabOf(jotai, origin(7))).toBeNull();
        expect(openTabOf(jotai, origin(3))?.value).toBe(value);
        expect(tree.getState()).toMatchObject({ sourceStamp: "d".repeat(64), dirty: false });
        expect(tree.getState().headers.white).toBe("Anna");
    } finally {
        jotai.set(tabsAtom, before);
        closeTreeStore(value);
    }
});
