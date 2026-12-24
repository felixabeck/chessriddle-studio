import type { BoardStoredGameInput, BusyGameInput, CoachGameChanged } from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { changedDuringCheck, getFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import { scanBlockingTabs } from "@/state/quitGate";
import { tabStorage } from "@/state/store/tabStorage";
import {
    getCachedTreeStore,
    headersAfterReload,
    reportAfterReload,
    sameMainLine,
    type TreeStore,
} from "@/state/store/tree";
import { getTabTreeKey, type Tab } from "@/state/workspaceTypes";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { databaseHandleKey } from "@/utils/db";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { isTabOfFileGame, isTreeTab } from "@/utils/tabs";
import { currentTabTreeState } from "@/utils/tabTree";
import { pathAcrossTrees, type TreeState } from "@/utils/treeReducer";

/** The most busy games a turn may name (`MAX_BUSY_GAMES` in `coach/game_comments.rs`). */
export const MAX_BUSY_GAMES = 64;

/** A tree's stamp as its tab holds it now: the loaded store's, or the stored tree's. */
function tabSourceStamp(tab: Tab): string | null {
    return currentTabTreeState(tab)?.sourceStamp ?? null;
}

/**
 * The stored games the Coach must not write: every tab holding one with unsaved changes, in
 * conflict or unreadable, as the quit gate judges them, loaded or only stored. `null` when there
 * are more than a turn may name; the turn then offers no comment writing at all.
 */
export function busyGames(tabs: readonly Tab[]): BusyGameInput[] | null {
    const busy: BusyGameInput[] = [];
    for (const { value } of scanBlockingTabs(tabs)) {
        const tab = tabs.find((candidate) => candidate.value === value);
        const origin = tab?.gameOrigin;
        if (!tab || !origin) continue;
        if (origin.kind === "database") {
            busy.push({ kind: "database", database: origin.database, gameId: origin.gameId });
        } else if (origin.kind === "file" || origin.kind === "temp_file") {
            const stamp = tabSourceStamp(tab);
            busy.push({
                kind: "file",
                file: origin.file.handle,
                gameNumber: origin.gameNumber,
                ...(stamp ? { stamp } : {}),
            });
        } else if (origin.kind === "repertoireTree") {
            // A tree tab with unsaved work holds every game of its file, and a chapter added to it
            // (f-20261212-08, O7): one entry, whatever the file's size.
            busy.push({ kind: "wholeFile", file: origin.file.handle });
        }
    }
    return busy.length > MAX_BUSY_GAMES ? null : busy;
}

/** The stored game behind a board tab, when the tab shows it without unsaved changes. */
export function boardStoredGame(
    tabs: readonly Tab[],
    tabId: string,
    store: TreeStore,
): BoardStoredGameInput | undefined {
    const origin = tabs.find((tab) => tab.value === tabId)?.gameOrigin;
    if (!origin || store.getState().dirty) return undefined;
    if (origin.kind === "database") {
        return { kind: "database", database: origin.database, gameId: origin.gameId };
    }
    if (origin.kind === "file" || origin.kind === "temp_file") {
        if (getFileFreshness(tabId).state !== "verified") return undefined;
        return { kind: "file", file: origin.file.handle, gameNumber: origin.gameNumber };
    }
    return undefined;
}

/** What the reload of a plain-database tab needs from the app. */
export type CoachGameTabsHost = {
    getTabs: () => readonly Tab[];
    setTabs: (update: (tabs: Tab[]) => Tab[]) => void;
    /** Reads the database's game; `null` when it is gone. */
    readTree?: (event: {
        database: NonNullable<CoachGameChanged["database"]>;
        gameId: number;
    }) => Promise<TreeState | null>;
};

async function readDatabaseTree({
    database,
    gameId,
}: {
    database: NonNullable<CoachGameChanged["database"]>;
    gameId: number;
}): Promise<TreeState | null> {
    const result = await tauri.getDbGame(database, gameId, null);
    if (result.kind === "missing") return null;
    return databaseGameToTree(result.game, database);
}

function sameTab(host: CoachGameTabsHost, captured: Tab): boolean {
    const current = host.getTabs().find((tab) => tab.value === captured.value);
    return (
        !!current &&
        getTabTreeKey(current) === getTabTreeKey(captured) &&
        current.gameOrigin === captured.gameOrigin
    );
}

/** A read that failed says nothing about the game, so its tabs stay as they are. */
type GameRead = TreeState | null | "failed";

/** A tab whose stored game is gone keeps its moves as an unsaved copy. */
function keepAsUnsavedCopy(host: CoachGameTabsHost, tab: Tab): void {
    host.setTabs((tabs) =>
        tabs.map((candidate) =>
            candidate.value === tab.value
                ? { ...candidate, gameOrigin: { kind: "none" } }
                : candidate,
        ),
    );
}

/**
 * Brings a clean plain-database tab to its game's new version: a loaded tab keeps its own state
 * (cursor, report, sessions) when the main line is the same; a tab only in tab storage gets the new
 * game and stamp there. Every check repeats after the read, so a tab that became dirty, moved to
 * another game or was loaded meanwhile is left alone; its next save meets the stamp check. When
 * the game is gone (the undo of a game the Coach created), the tab becomes an unsaved copy of it.
 */
async function reloadDatabaseTab(
    host: CoachGameTabsHost,
    tab: Tab,
    tree: Promise<GameRead>,
): Promise<void> {
    const freshness = getFileFreshness(tab.value).state;
    if (freshness === "conflict" || freshness === "unavailable") return;
    const key = getTabTreeKey(tab);
    const requireExisting = key !== tab.value;
    const cached = getCachedTreeStore(tab.value);
    let capturedStamp: string | null;
    if (cached) {
        const state = cached.getState();
        if (state.dirty) return;
        capturedStamp = state.sourceStamp ?? null;
    } else {
        const stored = tabStorage.inspectTree(key, requireExisting);
        if (stored.kind !== "available") return;
        const state = stored.value.state as { dirty?: unknown; sourceStamp?: unknown };
        if (state.dirty === true) return;
        capturedStamp = typeof state.sourceStamp === "string" ? state.sourceStamp : null;
    }
    const next = await tree;
    if (next === "failed" || !sameTab(host, tab)) return;
    if (next && next.sourceStamp === capturedStamp) return;
    const store = getCachedTreeStore(tab.value);
    if (store) {
        const state = store.getState();
        // The board stays mounted through the read, and showing a stored review replaces the root.
        if (store !== cached || changedDuringCheck(state, capturedStamp)) return;
        if (next === null) {
            store.setState({ dirty: true, sourceStamp: null });
            keepAsUnsavedCopy(host, tab);
        } else {
            state.installStoredGame(next);
        }
        return;
    }
    if (cached) return;
    // Read again right before the write, with no wait in between.
    const stored = tabStorage.readTree(key, requireExisting);
    if (stored.kind !== "available") return;
    const state = stored.value.state as TreeState & { dirty?: unknown };
    if (state.dirty === true || (state.sourceStamp ?? null) !== capturedStamp) return;
    if (next === null) {
        tabStorage.seed(key, { ...state, dirty: true, sourceStamp: null });
        keepAsUnsavedCopy(host, tab);
        return;
    }
    // Only the same game with other annotations is written into a tab that is not loaded.
    if (!sameMainLine(state.root, next.root)) return;
    tabStorage.seed(key, {
        ...state,
        root: next.root,
        headers: headersAfterReload(state.headers, next.headers),
        report: reportAfterReload(state.report),
        engineScores: undefined,
        sourceStamp: next.sourceStamp,
        position: pathAcrossTrees(state.root, state.position, next.root),
    });
}

/**
 * Brings open tabs to a game the Coach just wrote or restored. Clean plain-database tabs showing
 * it are reloaded (`reloadDatabaseTab`). A linked game's tabs are file tabs: a verified one is
 * asked to check its file again, so the file check (`FileBackedGate`) is the one path that
 * installs the new version, whether the poll or this event reaches the tab first.
 */
export async function refreshCoachGameTabs(
    host: CoachGameTabsHost,
    event: CoachGameChanged,
): Promise<void> {
    const tabs = host.getTabs();
    if (event.database && event.gameId !== null) {
        const databaseKey = databaseHandleKey(event.database);
        const showing = tabs.filter(
            (tab) =>
                tab.gameOrigin.kind === "database" &&
                tab.gameOrigin.gameId === event.gameId &&
                databaseHandleKey(tab.gameOrigin.database) === databaseKey,
        );
        if (showing.length === 0) return;
        // One read serves every tab showing the game; a failed read leaves them as they were.
        const tree: Promise<GameRead> = (host.readTree ?? readDatabaseTree)({
            database: event.database,
            gameId: event.gameId,
        }).catch((cause: unknown) => {
            warnSafely(`Coach game refresh: the game could not be read (${String(cause)})`);
            return "failed" as const;
        });
        await Promise.all(showing.map((tab) => reloadDatabaseTab(host, tab, tree)));
        return;
    }
    if (event.file && event.gameNumber !== null) {
        const key = fileWorkspaceKey(event.file);
        for (const tab of tabs) {
            // A tree shows every game of its file, a chapter the Coach added or took back too.
            const treeOfFile =
                isTreeTab(tab) && fileWorkspaceKey(tab.gameOrigin.file.handle) === key;
            if (!treeOfFile && !isTabOfFileGame(tab, event.file, event.gameNumber)) continue;
            if (getFileFreshness(tab.value).state === "verified") {
                setFileFreshness(tab.value, "unverified");
            }
        }
    }
}
