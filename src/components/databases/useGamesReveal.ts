import { useStore as useJotaiStore } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import { errorUnlessCancelled, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { lastOpenedAtom } from "@/state/atoms";
import { lastOpenedDatabaseGame, lastOpenedDatabaseGameEntry } from "@/state/lastOpened";
import {
    type activeDatabaseViewStore,
    type GamesRevealIntent,
    gamesRevealStore,
    requestGamesReveal,
} from "@/state/store/database";
import { nativeGameListQuery } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import { ALL_RECORDS_MAX_ROWS, type DatabaseListQueryResult } from "./useDatabaseListQuery";

type ViewStore = typeof activeDatabaseViewStore;

/**
 * Databases whose game list was left right after it opened a game: the database's last opened
 * game changed while the list was shown. The next mount of the list consumes the mark and brings
 * the last opened game into view (the game the user comes back from, also after stepping to
 * another game in the tab); a mount without one keeps the selection in view. In memory only: a
 * reload is not a return from a game.
 */
const openedFromList = new Set<string>();

function lastOpenedStamp(record: Record<string, number>, database: string): string {
    const entry = lastOpenedDatabaseGameEntry(record, database);
    return entry ? `${entry.gameId}@${entry.at}` : "";
}

/** Ends `intent` if it is still the store's intent. */
function finishReveal(intent: GamesRevealIntent) {
    if (gamesRevealStore.getState().intent === intent) gamesRevealStore.setState({ intent: null });
}

function queryWithoutPage(view: ReturnType<ViewStore["getState"]>) {
    const { options, ...filters } = view.games.query;
    if (!options) return { filters, listMode: view.games.listMode };
    const { page: _page, ...rest } = options;
    return { filters, options: rest, listMode: view.games.listMode };
}

/**
 * Brings the game list row a reveal intent names into view for `file`: resolves a game to its
 * place in the shown list (`get_game_position` with the list's own query), turns to its page or
 * loads the rows down to it, scrolls it into view and selects it when the intent says so. Runs
 * only while the Games tab is shown; a hidden tab leaves the intent pending. A user sort, filter,
 * list-mode or database change ends the intent; a rebuilt list (new generation) does not.
 *
 * Also issues the return reveal when the list mounts with no intent pending: the last opened game
 * after a game was opened from this list, else the selected game.
 */
export function useGamesReveal({
    file,
    store,
    list,
    isActive,
    revealRow,
}: {
    file: DatabaseHandle;
    store: ViewStore;
    list: DatabaseListQueryResult<NormalizedGame>;
    isActive: boolean;
    /** Scrolls the row of `record`, at `index` among the list's records, into view. */
    revealRow: (record: NormalizedGame, index: number) => void;
}) {
    const jotaiStore = useJotaiStore();
    const fileKey = capabilityKey(file);
    const intent = useStore(gamesRevealStore, (state) => state.intent);
    const ownIntent = intent?.database === fileKey ? intent : null;
    const [resolved, setResolved] = useState<{ intent: GamesRevealIntent; index: number } | null>(
        null,
    );
    /** The loaded row count when a reveal last asked for a chunk, with that reveal. */
    const chunkRequestedAt = useRef<{ intent: GamesRevealIntent; length: number } | null>(null);

    // The return reveal, once per mount of this database's list; the unmount marks a list that
    // opened a game (its last opened game changed while it was shown).
    const isActiveAtMount = useRef(isActive);
    useEffect(() => {
        const shownStamp = lastOpenedStamp(jotaiStore.get(lastOpenedAtom), fileKey);
        const returnedFromGame = openedFromList.delete(fileKey);
        const markOnLeave = () => {
            if (lastOpenedStamp(jotaiStore.get(lastOpenedAtom), fileKey) !== shownStamp) {
                openedFromList.add(fileKey);
            }
        };
        if (!isActiveAtMount.current) return markOnLeave;
        if (gamesRevealStore.getState().intent?.database === fileKey) return markOnLeave;
        if (returnedFromGame) {
            requestGamesReveal({
                database: fileKey,
                target: { kind: "lastOpened" },
                select: false,
            });
            return markOnLeave;
        }
        const selected = store.getState().games.selectedGameId;
        if (selected !== undefined) {
            requestGamesReveal({
                database: fileKey,
                target: { kind: "game", id: selected },
                select: true,
            });
        }
        return markOnLeave;
    }, [fileKey, jotaiStore, store]);

    // A user change of what the list shows ends the intent, a page turn included; the consumer's
    // own page turn does not.
    const ownPageTurn = useRef<number | null>(null);
    useEffect(() => {
        if (!ownIntent) return;
        const start = JSON.stringify(queryWithoutPage(store.getState()));
        let page = store.getState().games.query.options?.page ?? 1;
        return store.subscribe((next) => {
            const database = next.database?.file;
            const nextPage = next.games.query.options?.page ?? 1;
            const pageTurnedByUser = nextPage !== page && nextPage !== ownPageTurn.current;
            page = nextPage;
            if (
                !database ||
                capabilityKey(database) !== ownIntent.database ||
                JSON.stringify(queryWithoutPage(next)) !== start ||
                pageTurnedByUser
            ) {
                finishReveal(ownIntent);
            }
        });
    }, [ownIntent, store]);

    // Resolve the target to a 0-based place in the shown list.
    useEffect(() => {
        if (!ownIntent || !isActive) return;
        if (resolved?.intent === ownIntent) return;
        const { target } = ownIntent;
        if (target.kind === "index") {
            setResolved({ intent: ownIntent, index: target.index });
            return;
        }
        const gameId =
            target.kind === "game"
                ? target.id
                : lastOpenedDatabaseGame(jotaiStore.get(lastOpenedAtom), fileKey);
        if (gameId === undefined) {
            finishReveal(ownIntent);
            return;
        }
        const controller = new AbortController();
        const query = nativeGameListQuery(store.getState().games.query);
        tauri
            .getGamePosition(file, gameId, query, { signal: controller.signal })
            .then((position) => {
                if (controller.signal.aborted) return;
                if (position === null) {
                    finishReveal(ownIntent);
                    return;
                }
                setResolved({ intent: ownIntent, index: position - 1 });
            })
            .catch((error: unknown) => {
                if (controller.signal.aborted) return;
                const failure = errorUnlessCancelled(error);
                if (failure) {
                    warnSafely(
                        `Game list reveal failed for database ${fileKey}, game ${gameId}: ${failure.category}: ${failure.message}`,
                    );
                }
                finishReveal(ownIntent);
            });
        return () => controller.abort();
    }, [ownIntent, isActive, resolved, file, fileKey, jotaiStore, store]);

    // Bring the resolved place into view once its rows are loaded for the list's current query.
    useEffect(() => {
        if (!resolved) return;
        if (resolved.intent !== ownIntent) {
            setResolved(null);
            return;
        }
        if (!isActive) return;
        const { intent: current, index } = resolved;
        const finish = () => {
            finishReveal(current);
            setResolved(null);
        };
        const reveal = (record: NormalizedGame, recordIndex: number) => {
            revealRow(record, recordIndex);
            if (current.select) store.getState().setGamesSelectedGameId(record.id);
            finish();
        };
        const view = store.getState().games;
        // A refresh after a write first drops the list's answer without fetching: wait it out.
        const awaitingRows = !list.hasData && list.error === undefined;
        if (
            awaitingRows ||
            list.isLoading ||
            list.isValidating ||
            list.recordsMode !== view.listMode
        ) {
            return;
        }
        if (view.listMode === "paged") {
            const options = view.query.options;
            const pageSize = options?.pageSize;
            if (!options || !pageSize) {
                finish();
                return;
            }
            const page = Math.floor(index / pageSize) + 1;
            if ((options.page ?? 1) !== page) {
                ownPageTurn.current = page;
                const turned = store
                    .getState()
                    .setGamesQuery({ ...view.query, options: { ...options, page } });
                ownPageTurn.current = null;
                // A page the session store refused to keep is not retried.
                if (!turned) finish();
                return;
            }
            const row = index - (page - 1) * pageSize;
            const record = list.records[row];
            if (record) reveal(record, row);
            else finish();
            return;
        }
        if (index >= ALL_RECORDS_MAX_ROWS) {
            finish();
            return;
        }
        const record = list.records[index];
        if (record) {
            reveal(record, index);
            return;
        }
        if (list.error !== undefined) {
            finish();
            return;
        }
        if (list.isLoadingMore) return;
        // A chunk request that ended without rows (a cancelled read) is not repeated.
        const lastRequest = chunkRequestedAt.current;
        if (
            !list.hasMore ||
            (lastRequest?.intent === current && lastRequest.length === list.records.length)
        ) {
            finish();
            return;
        }
        chunkRequestedAt.current = { intent: current, length: list.records.length };
        list.loadMore();
    }, [resolved, ownIntent, isActive, list, revealRow, store]);
}
