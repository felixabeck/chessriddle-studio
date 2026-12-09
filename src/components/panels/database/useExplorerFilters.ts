import { useAtom, useAtomValue, useSetAtom } from "jotai";
import type { DatabaseHandle } from "@/bindings";
import {
    explorerDatabaseFiltersAtom,
    localOptionsFamily,
    pinnedExplorerDatabaseFamily,
    setExplorerFiltersAtom,
} from "@/state/atoms";
import { type ExplorerFilters, explorerFiltersFor } from "@/state/explorerFilters";
import { useTabAtom } from "@/state/tabScope";
import { databaseHandleKey, getEffectiveLocalPlayer, type LocalOptions } from "@/utils/db";

/** The filter fields of a tab's own options, with the player only if `database` owns it. */
function tabFilters(options: LocalOptions, database: DatabaseHandle | null): ExplorerFilters {
    return {
        player: getEffectiveLocalPlayer(options, database),
        color: options.color,
        start_date: options.start_date,
        end_date: options.end_date,
        result: options.result,
        elo: options.elo,
        time_classes: options.time_classes,
    };
}

/**
 * The options one local source is searched with. A pinned tab searches its own source with the
 * tab's options; an unpinned tab — and the reference source on a pinned tab — combines the
 * database's saved filters with the tab's position and match mode.
 */
function localSourceOptions(
    tabOptions: LocalOptions,
    database: DatabaseHandle | null,
    saved: ExplorerFilters | null,
): LocalOptions {
    if (saved === null) {
        return {
            ...tabOptions,
            path: database,
            player: getEffectiveLocalPlayer(tabOptions, database),
        };
    }
    return {
        ...saved,
        player_database: database ? databaseHandleKey(database) : undefined,
        path: database,
        fen: tabOptions.fen,
        type: tabOptions.type,
    };
}

/**
 * A player tab's own filters: whose games, as which colour, and the search's result filter
 * (`playerResultFilter`, from White's side), not the tab's won or lost.
 */
export type PlayerTabFilters = Pick<ExplorerFilters, "color" | "result"> & { player: number };

/**
 * Binds a local source's filters to where they live: the database's saved filters, or the tab's
 * own options while the tab is pinned to a database.
 *
 * `playerTabFilters` belong to the selected tab of the players column, which searches `database`
 * for its own player, colour and result; only the tab itself changes them. The dates, Elo and
 * time classes are the tab's own options on a pinned tab and the database's saved filters
 * otherwise, and an edit here writes only those.
 *
 * `saved` forces the database's saved filters even on a pinned tab (the reference source on a
 * preparation board), editing only those saved filters and never the tab's own options.
 */
export function useExplorerFilters(
    database: DatabaseHandle | null,
    playerTabFilters: PlayerTabFilters | null = null,
    { saved = false }: { saved?: boolean } = {},
): {
    filters: ExplorerFilters;
    setFilters: (update: (current: ExplorerFilters) => ExplorerFilters) => void;
    /** The options to search `database` with in this tab. */
    options: LocalOptions;
} {
    const pinned = useAtomValue(useTabAtom(pinnedExplorerDatabaseFamily)) !== null;
    const [tabOptions, setTabOptions] = useAtom(useTabAtom(localOptionsFamily));
    const entries = useAtomValue(explorerDatabaseFiltersAtom);
    const saveFilters = useSetAtom(setExplorerFiltersAtom);
    const key = database ? databaseHandleKey(database) : null;

    if (!saved && playerTabFilters !== null) {
        const own = (shared: ExplorerFilters): ExplorerFilters => ({
            ...shared,
            ...playerTabFilters,
        });
        const sharedOnly = (update: ExplorerFilters) => {
            const { player: _player, color: _color, result: _result, ...shared } = update;
            return shared;
        };
        const savedFilters = explorerFiltersFor(entries, key);
        const base = pinned ? tabFilters(tabOptions, database) : savedFilters;
        return {
            filters: own(base),
            setFilters: (update) => {
                if (pinned) {
                    setTabOptions((current) => ({
                        ...current,
                        ...sharedOnly(update(own(tabFilters(current, database)))),
                    }));
                } else if (database) {
                    saveFilters({
                        database,
                        update: (current) => ({ ...current, ...sharedOnly(update(own(current))) }),
                    });
                }
            },
            options: {
                ...(pinned ? tabOptions : localSourceOptions(tabOptions, database, savedFilters)),
                path: database,
                player: playerTabFilters.player,
                player_database: key ?? undefined,
                color: playerTabFilters.color,
                result: playerTabFilters.result,
            },
        };
    }
    if (!saved && pinned) {
        return {
            filters: tabFilters(tabOptions, database),
            setFilters: (update) =>
                setTabOptions((current) => {
                    const before = tabFilters(current, database);
                    const { player, ...rest } = update(before);
                    return {
                        ...current,
                        ...rest,
                        // A player another database owns stays stored until this database's player changes.
                        ...(player === before.player
                            ? {}
                            : {
                                  player,
                                  player_database: player !== null && key ? key : undefined,
                              }),
                    };
                }),
            options: localSourceOptions(tabOptions, database, null),
        };
    }
    const filters = explorerFiltersFor(entries, key);
    return {
        filters,
        setFilters: (update) => {
            if (database) saveFilters({ database, update });
        },
        options: localSourceOptions(tabOptions, database, filters),
    };
}
