import type { createStore } from "jotai";
import type { DatabaseHandle } from "@/bindings";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
    comparisonDbAtom,
    isPlayersComparisonSource,
    localOptionsFamily,
    pinnedExplorerComparisonFamily,
    pinnedExplorerDatabaseFamily,
    tabsAtom,
} from "@/state/atoms";
import {
    accountsOfDownload,
    normalizeOpponentName,
    type OpponentLink,
} from "@/state/opponentLinks";
import { databaseHandleKey, getEffectiveLocalPlayer, sameDatabaseHandle } from "@/utils/db";
import {
    type PlayerEntry,
    playerIdentity,
    type PlayersComparison,
    samePlayerIdentity,
} from "@/utils/pathCapabilities";
import { exactPlayer, opponentPlayers } from "./opponentLookup";

type Store = ReturnType<typeof createStore>;

/** The updated games that take the previous ones' place, with the new id of each player found. */
type Replacement = {
    previous: DatabaseHandle;
    next: DatabaseHandle;
    players: ReadonlyMap<number, number>;
};

/** The players of `database` that boards name, as their player filter or in player tabs. */
function boardPlayers(store: Store, database: DatabaseHandle): Set<number> {
    const players = new Set<number>();
    const addPlayerTabs = (comparison: PlayersComparison | null) => {
        for (const entry of comparison?.entries ?? []) {
            if (sameDatabaseHandle(entry.database, database)) players.add(entry.player);
        }
    };
    const appWide = store.get(comparisonDbAtom);
    if (isPlayersComparisonSource(appWide)) addPlayerTabs(appWide);
    for (const { value: tab } of store.get(tabsAtom)) {
        if (sameDatabaseHandle(store.get(pinnedExplorerDatabaseFamily(tab)), database)) {
            const player = getEffectiveLocalPlayer(store.get(localOptionsFamily(tab)), database);
            if (player !== null) players.add(player);
        }
        addPlayerTabs(store.get(pinnedExplorerComparisonFamily(tab)));
    }
    return players;
}

/**
 * The player tabs of the previous games' players on the updated ones; each keeps its place, colour
 * and result. A tab whose player was not found stays as it is, and two players who became one
 * share one tab. When no tab moves, the value itself is returned.
 */
function movedPlayerTabs(
    comparison: PlayersComparison,
    { previous, next, players }: Replacement,
): PlayersComparison {
    const moved = (entry: PlayerEntry): PlayerEntry => {
        const player = sameDatabaseHandle(entry.database, previous)
            ? players.get(entry.player)
            : undefined;
        return player === undefined ? entry : { ...entry, database: next, player };
    };
    if (comparison.entries.every((entry) => moved(entry) === entry)) return comparison;
    const selected = comparison.entries.find((entry) =>
        samePlayerIdentity(playerIdentity(entry), comparison.selected),
    );
    const entries: PlayerEntry[] = [];
    for (const entry of comparison.entries.map(moved)) {
        const identity = playerIdentity(entry);
        if (!entries.some((other) => samePlayerIdentity(playerIdentity(other), identity))) {
            entries.push(entry);
        }
    }
    return {
        kind: "players",
        entries,
        selected: selected ? playerIdentity(moved(selected)) : comparison.selected,
    };
}

/** Pins the board to the updated games, unless its filtered player was not found in them. */
function movePin(store: Store, tab: string, { previous, next, players }: Replacement): void {
    if (!sameDatabaseHandle(store.get(pinnedExplorerDatabaseFamily(tab)), previous)) return;
    const filtered = getEffectiveLocalPlayer(store.get(localOptionsFamily(tab)), previous);
    if (filtered !== null) {
        const player = players.get(filtered);
        // Without its player the board would show everybody's games as his.
        if (player === undefined) return;
        store.set(localOptionsFamily(tab), (options) => ({
            ...options,
            player,
            player_database: databaseHandleKey(next),
        }));
    }
    store.set(pinnedExplorerDatabaseFamily(tab), next);
}

/** Points the pinned boards and all player tabs, the app-wide ones too, at the updated games. */
function moveBoards(store: Store, replacement: Replacement): void {
    const appWide = store.get(comparisonDbAtom);
    if (isPlayersComparisonSource(appWide)) {
        const moved = movedPlayerTabs(appWide, replacement);
        if (moved !== appWide) store.set(comparisonDbAtom, moved);
    }
    for (const { value: tab } of store.get(tabsAtom)) {
        movePin(store, tab, replacement);
        const comparison = store.get(pinnedExplorerComparisonFamily(tab));
        if (!comparison) continue;
        const moved = movedPlayerTabs(comparison, replacement);
        if (moved !== comparison) store.set(pinnedExplorerComparisonFamily(tab), moved);
    }
}

/**
 * The player of the updated games who is `player` of the previous ones. The opponent is found
 * through the accounts just downloaded, because their merge may have given him another of his
 * usernames; anybody else keeps his name.
 */
async function samePlayerIn(
    previous: DatabaseHandle,
    next: DatabaseHandle,
    player: number,
    link: OpponentLink,
): Promise<number | undefined> {
    const name = (await tauri.getPlayer(previous, player))?.name;
    if (!name) return undefined;
    const hasSameName = (other: string | null) =>
        other !== null && normalizeOpponentName(other) === normalizeOpponentName(name);
    if (accountsOfDownload(link).some((account) => hasSameName(account.username))) {
        const players = await opponentPlayers(next, link.accounts);
        return (players.find((found) => hasSameName(found.name)) ?? players[0])?.id;
    }
    return (await exactPlayer(next, name))?.id;
}

/**
 * Pinned boards and player tabs, the app-wide ones too, that show an opponent's previous online
 * games show the updated ones, for the same players. Both files must exist; `link` is the link as
 * it was before the update. A pin or player tab whose player is not found is left alone here; the
 * deletion of the previous file then drops an app-wide one. A failed lookup is logged and never
 * fails the update.
 */
export async function moveOpponentBoards(
    store: Store,
    previous: DatabaseHandle,
    next: DatabaseHandle,
    link: OpponentLink,
): Promise<void> {
    const players = new Map<number, number>();
    for (const player of boardPlayers(store, previous)) {
        try {
            const found = await samePlayerIn(previous, next, player, link);
            if (found !== undefined) players.set(player, found);
        } catch (cause) {
            warnSafely(
                `A board's player could not be looked up for the updated online games: ${safeFailureContext(cause).message}`,
            );
        }
    }
    moveBoards(store, { previous, next, players });
}
