import { useHotkeyList } from "@/hooks/useHotkeys";
import { useEffect } from "react";
import { useStore } from "zustand";
import type { DatabaseHandle, GameListQuery, GameSelection } from "@/bindings";
import {
    clearGameSelection,
    type GameSelectionGames,
    type ListDisplayMode,
    gameSelectionStore,
    gamesListIdentity,
    setGameSelection,
    type StoredGameSelection,
} from "@/state/store/database";
import { nativeGameListQuery } from "@/utils/db";
import { isHotkeySuppressed } from "@/utils/keyboardOwnership";
import { capabilityKey } from "@/utils/pathCapabilities";

/** Toggles `id` in a selection, starting from `current` (the single selected row) when none. */
export function toggleGame(
    games: GameSelectionGames | null,
    id: number,
    current: number | undefined,
): GameSelectionGames {
    if (games?.kind === "all") {
        return games.except.includes(id)
            ? { kind: "all", except: games.except.filter((other) => other !== id) }
            : { kind: "all", except: [...games.except, id] };
    }
    const ids = games?.ids ?? (current === undefined ? [] : [current]);
    return ids.includes(id)
        ? { kind: "ids", ids: ids.filter((other) => other !== id), anchor: id }
        : { kind: "ids", ids: [...ids, id], anchor: id };
}

/**
 * The rows from `anchor` to `id` among the loaded `records`, both included; only `id` when the
 * anchor is not loaded. The anchor stays where it was.
 */
export function rangeGames(
    records: readonly { id: number }[],
    anchor: number | null | undefined,
    id: number,
): GameSelectionGames {
    const to = records.findIndex((record) => record.id === id);
    const from = anchor == null ? -1 : records.findIndex((record) => record.id === anchor);
    if (from < 0 || to < 0) return { kind: "ids", ids: [id], anchor: id };
    const [start, end] = from <= to ? [from, to] : [to, from];
    return {
        kind: "ids",
        ids: records.slice(start, end + 1).map((record) => record.id),
        anchor: anchor!,
    };
}

export function isGameSelected(games: GameSelectionGames | null, id: number): boolean {
    if (!games) return false;
    return games.kind === "all" ? !games.except.includes(id) : games.ids.includes(id);
}

/** How many games a selection holds, given the list's result count (unknown: null). */
export function selectedGameCount(
    games: GameSelectionGames | null,
    total: number | null | undefined,
): number | null {
    if (!games) return 0;
    if (games.kind === "ids") return games.ids.length;
    return total == null ? null : Math.max(total - games.except.length, 0);
}

/** The native form of a selection made in the list `query` shows. */
export function nativeGameSelection(
    query: GameListQuery,
    games: GameSelectionGames,
): GameSelection {
    return {
        query: nativeGameListQuery(query),
        games:
            games.kind === "all"
                ? { kind: "all", except: [...games.except] }
                : { kind: "only", ids: [...games.ids] },
    };
}

/**
 * The multi-selection of a database's game list: Ctrl/Cmd-click toggles a game, Shift-click selects
 * the loaded rows from the anchor, Ctrl/Cmd+A every result of the search (from two results on),
 * Escape clears. A plain click or an arrow key makes the single selected row the whole selection.
 * Bound to the database and the search it was made in; any other search or database clears it.
 */
export function useGameSelection({
    tabId,
    file,
    query,
    listMode,
    records,
    count,
    selectedGameId,
    setSelectedGameId,
    isActive,
}: {
    /** The database tab whose list this is; its selection is kept apart from other tabs'. */
    tabId: string;
    file: DatabaseHandle;
    query: GameListQuery;
    listMode: ListDisplayMode;
    records: readonly { id: number }[];
    count: number | null | undefined;
    selectedGameId: number | undefined;
    setSelectedGameId: (id: number | undefined) => unknown;
    isActive: boolean;
}) {
    const database = capabilityKey(file);
    const list = gamesListIdentity({ query, listMode });
    const stored = useStore(gameSelectionStore, (state) => state.selections[tabId] ?? null);
    const matches = (selection: StoredGameSelection | null) =>
        selection !== null && selection.database === database && selection.list === list;
    const games = matches(stored) ? stored!.games : null;

    // A selection made for another search or database is dropped, so it never comes back.
    useEffect(() => {
        const current = gameSelectionStore.getState().selections[tabId] ?? null;
        if (current !== null && !matches(current)) clearGameSelection(tabId);
    });

    const set = (next: GameSelectionGames | null) =>
        setGameSelection(tabId, next === null ? null : { database, list, games: next });

    const selectedCount = selectedGameCount(games, count);

    /** Handles a click with Ctrl/Cmd or Shift; returns false for a plain click. */
    const clickWithModifier = (
        id: number,
        event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
    ) => {
        if (event.shiftKey) {
            const anchor = games?.kind === "ids" ? games.anchor : selectedGameId;
            set(rangeGames(records, anchor, id));
            setSelectedGameId(id);
            return true;
        }
        if (event.ctrlKey || event.metaKey) {
            const next = toggleGame(games, id, selectedGameId);
            set(next);
            setSelectedGameId(isGameSelected(next, id) ? id : undefined);
            return true;
        }
        return false;
    };

    // useHotkeyList already leaves Ctrl/Cmd+A and Escape to text fields and editable content.
    const keyGuard = (event: KeyboardEvent) =>
        !isActive || event.defaultPrevented || isHotkeySuppressed(event, null);
    useHotkeyList([
        [
            "mod+a",
            (event) => {
                if (keyGuard(event) || count == null || count < 2) return;
                event.preventDefault();
                set({ kind: "all", except: [] });
            },
            { preventDefault: false },
        ],
        [
            "Escape",
            (event) => {
                if (keyGuard(event) || games === null) return;
                event.preventDefault();
                set(null);
            },
            { preventDefault: false },
        ],
    ]);

    return {
        games,
        /** Games selected; null while an "all" selection's result count is unknown. */
        selectedCount,
        /** Whether the selection bar is shown: two games or more, or every result. */
        multiple: selectedCount === null ? games?.kind === "all" : selectedCount >= 2,
        isSelected: (id: number) => isGameSelected(games, id),
        clickWithModifier,
        /** A plain click or an arrow key: the one row is the whole selection. */
        selectOnly: (id: number) => set({ kind: "ids", ids: [id], anchor: id }),
        clear: () => set(null),
        /** The selection in native form. */
        native: () => (games ? nativeGameSelection(query, games) : null),
        /** What a drag that starts on row `id` carries: the selection when it holds `id`. */
        dragged: (id: number): { selection: GameSelection; count: number | null } =>
            games && isGameSelected(games, id)
                ? { selection: nativeGameSelection(query, games), count: selectedCount }
                : {
                      selection: nativeGameSelection(query, { kind: "ids", ids: [id], anchor: id }),
                      count: 1,
                  },
    };
}
