import {
    capabilityKey,
    MAX_SHOWN_PLAYERS,
    MAX_STORED_PLAYERS,
    type PlayerEntry,
    type PlayerIdentity,
    playerIdentity,
    type PlayersComparison,
    samePlayerIdentity,
} from "@/utils/pathCapabilities";
import type { LocalOptions } from "@/utils/db";

export type { PlayerEntry, PlayerIdentity, PlayersComparison };

/** Whether a player tab's database can be searched now, is listed but cannot be opened, or is gone. */
export type PlayerDatabaseStatus = "readable" | "unreadable" | "unlisted";

/**
 * The tabs the explorer shows: the first `MAX_SHOWN_PLAYERS` entries, in stored order, whose
 * database is readable. A listed database that cannot be opened now keeps its entries hidden, and a
 * hidden database that becomes readable while the shown places are full stays hidden.
 */
export function shownPlayers(
    value: PlayersComparison,
    status: (entry: PlayerEntry) => PlayerDatabaseStatus,
): PlayerEntry[] {
    return value.entries
        .filter((entry) => status(entry) === "readable")
        .slice(0, MAX_SHOWN_PLAYERS);
}

/** The searched tab: the selected one if it is shown, else the first shown tab. */
export function selectedPlayer(
    shown: readonly PlayerEntry[],
    selected: PlayerIdentity,
): PlayerEntry | undefined {
    return shown.find((entry) => samePlayerIdentity(playerIdentity(entry), selected)) ?? shown[0];
}

/** Entries of databases that are gone are dropped on every write; unreadable ones are kept. */
function withoutUnlisted(
    entries: readonly PlayerEntry[],
    status: (entry: PlayerEntry) => PlayerDatabaseStatus,
): PlayerEntry[] {
    return entries.filter((entry) => status(entry) !== "unlisted");
}

function players(entries: PlayerEntry[], selected: PlayerIdentity): PlayersComparison | null {
    if (entries.length === 0) return null;
    return { kind: "players", entries, selected };
}

/**
 * Adds a player tab and selects it, or selects the tab it already has. A full stored list makes
 * room by dropping its oldest hidden entry; with no hidden entry to drop, nothing is added.
 */
export function withPlayerAdded(
    value: PlayersComparison | null,
    entry: PlayerEntry,
    status: (entry: PlayerEntry) => PlayerDatabaseStatus,
): PlayersComparison | null {
    const identity = playerIdentity(entry);
    const entries = withoutUnlisted(value?.entries ?? [], status);
    if (entries.some((existing) => samePlayerIdentity(playerIdentity(existing), identity))) {
        return players(entries, identity);
    }
    if (entries.length >= MAX_STORED_PLAYERS) {
        const hidden = entries.findIndex((existing) => status(existing) !== "readable");
        if (hidden < 0) return value;
        entries.splice(hidden, 1);
    }
    return players([...entries, entry], identity);
}

/** Selects a tab; tabs of databases that are gone are dropped. No tab left leaves none. */
export function withPlayerSelected(
    value: PlayersComparison,
    identity: PlayerIdentity,
    status: (entry: PlayerEntry) => PlayerDatabaseStatus,
): PlayersComparison | null {
    return players(withoutUnlisted(value.entries, status), identity);
}

/**
 * Changes the colour or result of the tab `from` names, as it is stored. A colour change moves
 * the selection with the entry; if the player already has a tab of that colour, that tab is
 * selected instead. A tab that is no longer stored changes nothing.
 */
export function withSelectedPlayerChanged(
    value: PlayersComparison,
    from: PlayerIdentity,
    change: Partial<Pick<PlayerEntry, "color" | "result">>,
    status: (entry: PlayerEntry) => PlayerDatabaseStatus,
): PlayersComparison | null {
    const entries = withoutUnlisted(value.entries, status);
    const target = entries.find((entry) => samePlayerIdentity(playerIdentity(entry), from));
    if (!target) return players(entries, value.selected);
    const next = { ...target, ...change };
    const to = playerIdentity(next);
    if (!samePlayerIdentity(from, to)) {
        if (entries.some((entry) => samePlayerIdentity(playerIdentity(entry), to))) {
            return players(entries, to);
        }
    }
    return players(
        entries.map((entry) => (samePlayerIdentity(playerIdentity(entry), from) ? next : entry)),
        to,
    );
}

/** Closes one tab; the selection moves to the first remaining tab. The last tab leaves none. */
export function withoutPlayer(
    value: PlayersComparison,
    identity: PlayerIdentity,
    status: (entry: PlayerEntry) => PlayerDatabaseStatus,
): PlayersComparison | null {
    const entries = withoutUnlisted(value.entries, status).filter(
        (entry) => !samePlayerIdentity(playerIdentity(entry), identity),
    );
    if (entries.length === 0) return null;
    const selected = samePlayerIdentity(value.selected, identity)
        ? playerIdentity(entries[0])
        : value.selected;
    return players(entries, selected);
}

/**
 * A database was replaced by its collection or removed: its tabs go, because player ids are
 * database-local. The selection falls back to the first remaining tab; no tab leaves none.
 */
export function withoutPlayerDatabase(
    value: PlayersComparison,
    databaseKey: string,
): PlayersComparison | null {
    const entries = value.entries.filter((entry) => capabilityKey(entry.database) !== databaseKey);
    if (entries.length === value.entries.length) return value;
    if (entries.length === 0) return null;
    const selected =
        value.selected.database === databaseKey ? playerIdentity(entries[0]) : value.selected;
    return players(entries, selected);
}

/** A tab's result from the player's side, as the position search's result filter. */
export function playerResultFilter(
    entry: Pick<PlayerEntry, "color" | "result">,
): LocalOptions["result"] {
    switch (entry.result) {
        case "any":
            return "any";
        case "draw":
            return "draw";
        case "won":
            return entry.color === "white" ? "whitewon" : "blackwon";
        case "lost":
            return entry.color === "white" ? "blackwon" : "whitewon";
    }
}

/** A players comparison of one tab, selected. */
export function playersComparisonOf(entry: PlayerEntry): PlayersComparison {
    return { kind: "players", entries: [entry], selected: playerIdentity(entry) };
}
