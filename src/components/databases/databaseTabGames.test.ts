import { createStore } from "jotai";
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
