import { getDefaultStore } from "jotai";
import type { DatabaseHandle } from "@/bindings";
import i18n from "@/i18n";
import { warnSafely } from "@/platform/errors";
import { tabsAtom } from "@/state/atoms/tabs";
import {
    clearGameSelection,
    databaseTabReturnStore,
    databaseTabStore,
    finishGamesReveal,
    gameSelectionStore,
    pendingGamesReveal,
    setGameSelection,
} from "@/state/store/database";
import type { Tab } from "@/state/workspaceTypes";
import { refreshWrittenDatabases } from "./databaseMutation";
import { tabIdsOfDatabase } from "./openDatabaseTab";

// What the open tabs of a database refer to by number, and what a write does to it.

/**
 * The games every open tab of `database` holds by number: its selected row and the game its list
 * returns to.
 */
export function databaseTabGames(database: DatabaseHandle): number[] {
    return tabIdsOfDatabase(database)
        .flatMap((id) => [
            databaseTabStore(id)?.getState().games.selectedGameId,
            databaseTabReturnStore.getState().returns[id]?.returnedGame,
        ])
        .filter((game) => game !== undefined);
}

/**
 * The games of `database` were numbered anew. In every open tab of it the selected row and the
 * game its list returns to move to the number `newNumber` gives (`undefined` drops them); the
 * multi-selection and a pending reveal of a game are dropped.
 */
export function moveDatabaseTabGames(
    database: DatabaseHandle,
    newNumber: (game: number) => number | undefined,
) {
    for (const id of tabIdsOfDatabase(database)) {
        clearGameSelection(id);
        const reveal = pendingGamesReveal(id);
        if (reveal?.target.kind === "game") finishGamesReveal(reveal);
        const view = databaseTabStore(id)?.getState();
        const selected = view?.games.selectedGameId;
        if (selected !== undefined) view?.setGamesSelectedGameId(newNumber(selected), "failOpen");
        databaseTabReturnStore.setState((state) => {
            const entry = state.returns[id];
            if (entry?.returnedGame === undefined) return state;
            const returnedGame = newNumber(entry.returnedGame);
            return { returns: { ...state.returns, [id]: { ...entry, returnedGame } } };
        });
    }
}

/** Game `game` of `database` was deleted: no tab's selected row or multi-selection names it. */
export function forgetDeletedGame(database: DatabaseHandle, game: number) {
    for (const id of tabIdsOfDatabase(database)) {
        const view = databaseTabStore(id)?.getState();
        if (view?.games.selectedGameId === game) view.setGamesSelectedGameId(undefined, "failOpen");
        const selection = gameSelectionStore.getState().selections[id];
        if (!selection) continue;
        const { games } = selection;
        const others = (ids: readonly number[]) => ids.filter((other) => other !== game);
        setGameSelection(id, {
            ...selection,
            games:
                games.kind === "all"
                    ? { kind: "all", except: others(games.except) }
                    : {
                          kind: "ids",
                          ids: others(games.ids),
                          anchor: games.anchor === game ? null : games.anchor,
                      },
        });
    }
}

/** Brings the open boards of `databases` to their replaced content; a failure is only logged. */
async function refreshReplacedBoards(databases: readonly DatabaseHandle[]): Promise<void> {
    try {
        // Loaded on the first replacement, so the database view does not carry it.
        const { refreshReplacedDatabaseTabs } = await import("@/state/coachGameTabs");
        const store = getDefaultStore();
        const host = {
            getTabs: () => store.get(tabsAtom),
            setTabs: (update: (tabs: Tab[]) => Tab[]) => store.set(tabsAtom, update),
        };
        await Promise.all(databases.map((file) => refreshReplacedDatabaseTabs(host, file)));
    } catch (cause) {
        warnSafely(`Database refresh: open boards were not refreshed (${String(cause)})`);
    }
}

/**
 * Refreshes what shows `databases` after their whole content was replaced (a Library sync
 * download, a restored version). That numbers their games, players and tournaments anew, so their
 * open tabs first forget the ones they name and open boards follow their games to the new numbers;
 * `refreshWrittenDatabases` reloads the lists.
 */
export async function refreshReplacedDatabases(
    args: Omit<Parameters<typeof refreshWrittenDatabases>[0], "refreshFailedTitle">,
): Promise<void> {
    for (const database of args.databases)
        for (const id of tabIdsOfDatabase(database))
            databaseTabStore(id)?.getState().forgetDatabaseIds();
    const boards = refreshReplacedBoards(args.databases);
    await refreshWrittenDatabases({
        ...args,
        refreshFailedTitle: i18n.t("Databases.LoadError.Title"),
    });
    await boards;
}
