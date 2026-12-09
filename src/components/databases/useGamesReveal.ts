import { useAtomValue, useStore as useJotaiStore } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import { errorUnlessCancelled, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { lastOpenedAtom, tabsAtom } from "@/state/atoms";
import { lastOpenedDatabaseGame, lastOpenedDatabaseGameEntry } from "@/state/lastOpened";
import {
    databaseTabReturnStore,
    type DatabaseTabReturn,
    type DatabaseViewStoreApi,
    finishGamesReveal as finishReveal,
    type GamesRevealIntent,
    gamesListIdentity,
    gamesRevealStore,
    openedFromList,
    pendingGamesReveal,
    requestGamesReveal,
} from "@/state/store/database";
import type { Tab } from "@/state/workspaceTypes";
import { nativeGameListQuery, sameDatabaseHandle } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import { ALL_RECORDS_MAX_ROWS, type DatabaseListQueryResult } from "./useDatabaseListQuery";

function lastOpenedStamp(record: Record<string, number>, database: string): string {
    const entry = lastOpenedDatabaseGameEntry(record, database);
    return entry ? `${entry.gameId}@${entry.at}` : "";
}

/**
 * The game database tab `tabId` returns to: the game its latest open origin board shows now (that
 * board follows next/previous steps), else the game the latest one showed when it closed, else
 * none.
 */
export function returnedDatabaseGame(
    tabId: string,
    file: DatabaseHandle,
    tabs: readonly Tab[],
    returns: Readonly<Record<string, DatabaseTabReturn>>,
): number | undefined {
    const entry = returns[tabId];
    if (!entry) return undefined;
    const latest = entry.originBoards[entry.originBoards.length - 1];
    if (latest !== undefined) {
        const origin = tabs.find((tab) => tab.value === latest)?.gameOrigin;
        return origin?.kind === "database" && sameDatabaseHandle(origin.database, file)
            ? origin.gameId
            : undefined;
    }
    return entry.returnedGame;
}

/**
 * The game database tab `tabId`'s list marks as last opened: the game the tab returns to when it
 * has one, else the database's last opened game.
 */
export function useLastOpenedMark(tabId: string, file: DatabaseHandle): number | undefined {
    const lastOpened = useAtomValue(lastOpenedAtom);
    const tabs = useAtomValue(tabsAtom);
    const returns = useStore(databaseTabReturnStore, (state) => state.returns);
    return (
        returnedDatabaseGame(tabId, file, tabs, returns) ??
        lastOpenedDatabaseGame(lastOpened, capabilityKey(file))
    );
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
    store: DatabaseViewStoreApi;
    list: DatabaseListQueryResult<NormalizedGame>;
    isActive: boolean;
    /** Scrolls the row of `record`, at `index` among the list's records, into view. */
    revealRow: (record: NormalizedGame, index: number) => void;
}) {
    const jotaiStore = useJotaiStore();
    const fileKey = capabilityKey(file);
    const tabId = useStore(store, (state) => state.id);
    const intent = useStore(gamesRevealStore, (state) => state.intents[tabId]);
    const ownIntent = intent?.database === fileKey ? intent : null;
    const [resolved, setResolved] = useState<{ intent: GamesRevealIntent; index: number } | null>(
        null,
    );
    /** The loaded row count when a reveal last asked for a chunk, with that reveal. */
    const chunkRequestedAt = useRef<{ intent: GamesRevealIntent; length: number } | null>(null);

    // The return reveal, once per mount of this tab's list; the unmount marks a list that
    // opened a game (its database's last opened game changed while it was shown).
    const isActiveAtMount = useRef(isActive);
    useEffect(() => {
        const shownStamp = lastOpenedStamp(jotaiStore.get(lastOpenedAtom), fileKey);
        const returnedFromGame = openedFromList.delete(tabId);
        const markOnLeave = () => {
            if (lastOpenedStamp(jotaiStore.get(lastOpenedAtom), fileKey) !== shownStamp) {
                openedFromList.add(tabId);
            }
        };
        if (!isActiveAtMount.current) return markOnLeave;
        if (pendingGamesReveal(tabId)?.database === fileKey) return markOnLeave;
        if (returnedFromGame) {
            const returned = returnedDatabaseGame(
                tabId,
                file,
                jotaiStore.get(tabsAtom),
                databaseTabReturnStore.getState().returns,
            );
            requestGamesReveal({
                tabId,
                database: fileKey,
                target:
                    returned === undefined
                        ? { kind: "lastOpened" }
                        : { kind: "game", id: returned },
                select: false,
            });
            return markOnLeave;
        }
        const selected = store.getState().games.selectedGameId;
        if (selected !== undefined) {
            requestGamesReveal({
                tabId,
                database: fileKey,
                target: { kind: "game", id: selected },
                select: true,
            });
        }
        return markOnLeave;
    }, [file, fileKey, jotaiStore, store, tabId]);

    // A user change of what the list shows ends the intent, a page turn included; the consumer's
    // own page turn does not.
    const ownPageTurn = useRef<number | null>(null);
    useEffect(() => {
        if (!ownIntent) return;
        const start = gamesListIdentity(store.getState().games);
        let page = store.getState().games.query.options?.page ?? 1;
        return store.subscribe((next) => {
            const database = next.database?.file;
            const nextPage = next.games.query.options?.page ?? 1;
            const pageTurnedByUser = nextPage !== page && nextPage !== ownPageTurn.current;
            page = nextPage;
            if (
                !database ||
                capabilityKey(database) !== ownIntent.database ||
                gamesListIdentity(next.games) !== start ||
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
        const games = store.getState().games;
        // A refresh after a write first drops the list's answer without fetching: wait it out.
        const awaitingRows = !list.hasData && list.error === undefined;
        if (
            awaitingRows ||
            list.isLoading ||
            list.isValidating ||
            list.recordsMode !== games.listMode
        ) {
            return;
        }
        if (games.listMode === "paged") {
            const options = games.query.options;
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
                    .setGamesQuery({ ...games.query, options: { ...options, page } });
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
