import { useStore as useJotaiStore } from "jotai";
import { useEffect } from "react";
import type { DatabaseHandle } from "@/bindings";
import { errorUnlessCancelled, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { lastOpenedAtom } from "@/state/atoms";
import { lastOpenedDatabaseGame } from "@/state/lastOpened";
import { gamesLandingStore, type activeDatabaseViewStore } from "@/state/store/database";
import { sameDatabaseHandle } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";

type ViewStore = typeof activeDatabaseViewStore;

/**
 * Consumes an explicit open's landing intent for `file` and moves the paged game list to the page
 * holding the database's last opened game. Page 1 shows until the answer arrives. A user sort,
 * filter, page or database change while the position is in flight cancels the request; a missing
 * game, an error or a cancellation leaves the list on page 1.
 */
export function useGamesLanding(file: DatabaseHandle, store: ViewStore) {
    const jotaiStore = useJotaiStore();
    const fileKey = capabilityKey(file);
    useEffect(() => {
        let controller: AbortController | null = null;
        let unsubscribeView: (() => void) | null = null;
        const stop = () => {
            controller?.abort();
            controller = null;
            unsubscribeView?.();
            unsubscribeView = null;
        };
        const run = () => {
            const intent = gamesLandingStore.getState().intent;
            if (!intent || intent.database !== fileKey) return;
            gamesLandingStore.setState({ intent: null });
            stop();
            const view = store.getState();
            const startQuery = view.games.query;
            const gameId = lastOpenedDatabaseGame(jotaiStore.get(lastOpenedAtom), fileKey);
            if (
                gameId === undefined ||
                view.games.listMode !== "paged" ||
                !sameDatabaseHandle(view.database?.file, file)
            ) {
                return;
            }
            const request = new AbortController();
            controller = request;
            unsubscribeView = store.subscribe((next) => {
                if (
                    next.games.query !== startQuery ||
                    !sameDatabaseHandle(next.database?.file, file)
                ) {
                    stop();
                }
            });
            tauri
                .getGamePosition(file, gameId, { signal: request.signal })
                .then((position) => {
                    if (request.signal.aborted) return;
                    stop();
                    const current = store.getState();
                    const pageSize = startQuery.options?.pageSize;
                    if (
                        position === null ||
                        !pageSize ||
                        !startQuery.options ||
                        current.games.query !== startQuery ||
                        current.games.listMode !== "paged"
                    ) {
                        return;
                    }
                    const page = Math.ceil(position / pageSize);
                    if (page > 1) {
                        current.setGamesQuery({
                            ...startQuery,
                            options: { ...startQuery.options, page },
                        });
                    }
                })
                .catch((error: unknown) => {
                    if (request.signal.aborted) return;
                    stop();
                    const failure = errorUnlessCancelled(error);
                    if (failure) {
                        warnSafely(
                            `Game list landing failed for database ${fileKey}, game ${gameId}: ${failure.category}: ${failure.message}`,
                        );
                    }
                });
        };
        run();
        const unsubscribeIntent = gamesLandingStore.subscribe(run);
        return () => {
            unsubscribeIntent();
            stop();
        };
    }, [file, fileKey, jotaiStore, store]);
}
