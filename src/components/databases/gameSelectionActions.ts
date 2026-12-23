import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import type { createStore } from "jotai";
import type { Cache, ScopedMutator } from "swr";
import type { DatabaseHandle, GameSelection, RenumberResult, TrackedGame } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
    lastOpenedAtom,
    recentFilesAtom,
    runDatabaseConversion,
    tabsAtom,
    updateRecentFilesAtom,
} from "@/state/atoms";
import { databaseGameOpenedKey, parseDatabaseGameOpenedKey } from "@/state/lastOpened";
import { getOrCreateTreeStore } from "@/state/store/tree";
import { getTabTreeKey, type Tab } from "@/state/workspaceTypes";
import { databaseHandleKey, type SuccessDatabaseInfo } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import { refreshAfterDatabaseWrite, refreshWrittenDatabases } from "./databaseMutation";
import { databaseTabGames, moveDatabaseTabGames } from "./databaseTabGames";

// Several games of a database at once (copy) and renumbering (feedback sheet rows 32 and 41).
// Kept apart from `databaseMutation.ts`, which the board route also loads.

type JotaiStore = ReturnType<typeof createStore>;

/**
 * Copies games selected in a database's list into `target` as a conversion, with its progress
 * entry and Cancel, then reloads the database list and `target`'s open lists. Reports the outcome
 * itself and never rejects, so a drop handler may start it without awaiting it.
 */
export async function copyGamesToDatabase(args: {
    source: DatabaseHandle;
    selection: GameSelection;
    target: Pick<SuccessDatabaseInfo, "file" | "title">;
    /** Reloads the database list after the copy. */
    refresh: () => Promise<unknown>;
    cache: Cache;
    mutate: ScopedMutator;
    setConversionState: Parameters<typeof runDatabaseConversion>[0];
    setRefreshFailed: (failed: boolean) => void;
    t: TFunction;
}): Promise<void> {
    const { t, target } = args;
    const failedTitle = t("Databases.Selection.CopyFailed", { database: target.title });
    try {
        const copied = await runDatabaseConversion(
            args.setConversionState,
            {
                targetDatabase: target.file,
                targetDatabaseTitle: target.title,
                sourceFileName: t("Databases.Selection.SelectedGames"),
            },
            (operation) =>
                refreshAfterDatabaseWrite(
                    () => {
                        operation.throwIfCancelled();
                        return tauri.copyGamesToDatabase(
                            operation.id,
                            args.source,
                            args.selection,
                            target.file,
                            operation.ticket,
                        );
                    },
                    () =>
                        refreshWrittenDatabases({
                            databases: [target.file],
                            refresh: args.refresh,
                            cache: args.cache,
                            mutate: args.mutate,
                            refreshFailedTitle: t("Databases.AddGames.RefreshFailed"),
                        }),
                    args.setRefreshFailed,
                    t("Common.Error"),
                ),
            { onCancelError: (cause) => notifyUnlessCancelled(failedTitle, cause, "database") },
        );
        notifications.show({
            color: "success",
            message: t("Databases.Selection.Copied", { count: copied, database: target.title }),
        });
    } catch (cause) {
        if (normalizeError(cause).category === "applied-despite-error") {
            notifications.show({
                color: "warning",
                message: t("Databases.Selection.ProbablyCopied", { database: target.title }),
            });
            return;
        }
        notifyUnlessCancelled(failedTitle, cause, "database");
    }
}

/**
 * Every game of `file` the renderer refers to by number, with the stamp an open tab holds for it:
 * open board tabs (their tree read under the tab's own tree key), recent games, last-opened marks
 * and what the database's own tabs select or return to. A linked collection's tabs and recent games use their locator, not the number.
 */
export function trackedDatabaseGames(store: JotaiStore, file: DatabaseHandle): TrackedGame[] {
    const key = databaseHandleKey(file);
    const tracked = new Map<number, string | null>();
    // Two open tabs of one game holding different stamps: neither stamp is renewed.
    const trackTab = (id: number, stamp: string | null) =>
        tracked.set(id, tracked.has(id) && tracked.get(id) !== stamp ? null : stamp);
    // Recent games, marks and database tabs hold no stamp: they only add the number.
    const track = (id: number) => {
        if (!tracked.has(id)) tracked.set(id, null);
    };
    for (const tab of store.get(tabsAtom)) {
        const origin = tab.gameOrigin;
        if (
            origin.kind !== "database" ||
            origin.linked ||
            databaseHandleKey(origin.database) !== key
        )
            continue;
        const tree = getOrCreateTreeStore(tab.value, undefined, getTabTreeKey(tab));
        trackTab(origin.gameId, tree.getState().sourceStamp ?? null);
    }
    for (const recent of store.get(recentFilesAtom))
        if ("kind" in recent && !recent.linked && databaseHandleKey(recent.database) === key)
            track(recent.gameId);
    const capability = capabilityKey(file);
    for (const opened of Object.keys(store.get(lastOpenedAtom))) {
        const parsed = parseDatabaseGameOpenedKey(opened);
        if (parsed?.database === capability) track(parsed.gameId);
    }
    for (const game of databaseTabGames(file)) track(game);
    return [...tracked]
        .slice(0, MAX_TRACKED_GAMES)
        .map(([id, stamp]) => (stamp === null ? { id } : { id, stamp }));
}

/** The most games a renumber reports new numbers for (the native bound). */
const MAX_TRACKED_GAMES = 10_000;

/**
 * Moves every reference `trackedDatabaseGames` collected to the games' new numbers: open board tabs
 * (and their stamps, renewed only after the tabs were saved and only where the tab still holds the
 * stamp it was tracked with), recent games, last-opened marks and the database's own tabs, whose
 * multi-selections are cleared; a reference to a game that no longer exists is dropped.
 */
export function applyGameRenumbering(
    store: JotaiStore,
    file: DatabaseHandle,
    tracked: readonly TrackedGame[],
    result: RenumberResult,
) {
    const key = databaseHandleKey(file);
    const renumbered = new Map(result.renumbered.map((game) => [game.old, game]));
    const trackedIds = new Set(tracked.map((game) => game.id));
    const trackedStamps = new Map(tracked.map((game) => [game.id, game.stamp ?? null]));
    const moved: { tab: Tab; old: number }[] = [];
    const saved = store.set(tabsAtom, (tabs) =>
        tabs.map((tab) => {
            const origin = tab.gameOrigin;
            if (
                origin.kind !== "database" ||
                origin.linked ||
                databaseHandleKey(origin.database) !== key
            )
                return tab;
            const game = renumbered.get(origin.gameId);
            if (!game) return tab;
            // A place in a list sorted by number no longer holds after a renumber; stepping then
            // continues by number. Other sorts keep their place (a changed tie is caught natively).
            const list =
                origin.list && (origin.list.query.options?.sort ?? "id") === "id"
                    ? { query: origin.list.query }
                    : origin.list;
            const next = { ...tab, gameOrigin: { ...origin, gameId: game.new, list } };
            moved.push({ tab: next, old: origin.gameId });
            return next;
        }),
    );
    if (saved) {
        for (const { tab, old } of moved) {
            const stamp = renumbered.get(old)?.stamp;
            const tree = getOrCreateTreeStore(tab.value, undefined, getTabTreeKey(tab));
            if (stamp && tree.getState().sourceStamp === trackedStamps.get(old))
                tree.getState().setSourceStamp(stamp);
        }
    }
    store.set(updateRecentFilesAtom, (files) =>
        files.flatMap((recent) => {
            if (!("kind" in recent) || recent.linked || databaseHandleKey(recent.database) !== key)
                return [recent];
            const game = renumbered.get(recent.gameId);
            if (game) return [{ ...recent, gameId: game.new }];
            return trackedIds.has(recent.gameId) ? [] : [recent];
        }),
    );
    const capability = capabilityKey(file);
    store.set(lastOpenedAtom, (record) => {
        const next: Record<string, number> = {};
        for (const [opened, time] of Object.entries(record)) {
            const parsed = parseDatabaseGameOpenedKey(opened);
            if (parsed?.database !== capability) {
                next[opened] = time;
                continue;
            }
            const game = renumbered.get(parsed.gameId);
            if (game) {
                const moved = databaseGameOpenedKey(file, game.new);
                next[moved] = Math.max(next[moved] ?? 0, time);
            } else if (!trackedIds.has(parsed.gameId)) next[opened] = time;
        }
        return next;
    });
    moveDatabaseTabGames(file, (game) => renumbered.get(game)?.new);
}
