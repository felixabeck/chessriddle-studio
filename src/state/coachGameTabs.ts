import type {
    BoardStoredGameInput,
    BusyGameInput,
    CoachGameChanged,
    DatabaseHandle,
} from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { changedDuringCheck, getFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import type { PersonalBoardSend } from "@/state/personalCoachBoard";
import { scanBlockingTabs } from "@/state/quitGate";
import { tabStorage } from "@/state/store/tabStorage";
import {
    getCachedTreeStore,
    headersAfterReload,
    reportAfterReload,
    sameMainLine,
} from "@/state/store/tree";
import { type DatabaseGameList, getTabTreeKey, type Tab } from "@/state/workspaceTypes";
import { playersIdentity } from "@/utils/coach/gameIdentity";
import { computeAnalysisKeyFromRoot, computeReviewDateKey } from "@/utils/coach/reviewDocuments";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { databaseHandleKey } from "@/utils/db";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { isTabOfFileGame, isTreeTab } from "@/utils/tabs";
import { currentTabTreeState } from "@/utils/tabTree";
import { pathAcrossTrees, type TreeState } from "@/utils/treeReducer";

/** The most busy games one answer names (`MAX_BUSY_GAMES` in `coach/game_comments.rs`). */
export const MAX_BUSY_GAMES = 64;

/** A tree's stamp as its tab holds it now: the loaded store's, or the stored tree's. */
function tabSourceStamp(tab: Tab): string | null {
    return currentTabTreeState(tab)?.sourceStamp ?? null;
}

/**
 * The stored games the Coach must not write: every tab holding one with unsaved changes, in
 * conflict or unreadable, as the quit gate judges them, loaded or only stored. Native code asks for
 * them right before each write. `null` when there are more than one answer names; the Coach then
 * writes none.
 */
export function busyGames(tabs: readonly Tab[]): BusyGameInput[] | null {
    const busy: BusyGameInput[] = [];
    for (const { value } of scanBlockingTabs(tabs)) {
        const tab = tabs.find((candidate) => candidate.value === value);
        const origin = tab?.gameOrigin;
        if (!tab || !origin) continue;
        if (origin.kind === "database") {
            busy.push({ kind: "database", database: origin.database, gameId: origin.gameId });
        } else if (origin.kind === "file") {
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

/**
 * The stored game behind the board a question was asked from: while the tab still holds that game
 * (`documentId`) without unsaved changes. Its main line goes along, so the write is refused when
 * the database holds another game under the number. Tab and tree are read before any wait.
 */
export async function boardStoredGame(
    tabs: readonly Tab[],
    board: Pick<PersonalBoardSend, "tab" | "tree" | "documentId">,
): Promise<BoardStoredGameInput | undefined> {
    const origin = tabs.find((tab) => tab.value === board.tab)?.gameOrigin;
    const { dirty, documentId, root } = board.tree.getState();
    if (!origin || dirty || documentId !== board.documentId) return undefined;
    if (origin.kind !== "database" && origin.kind !== "file") return undefined;
    if (origin.kind === "file" && getFileFreshness(board.tab).state !== "verified") {
        return undefined;
    }
    let mainlineKey: string;
    try {
        mainlineKey = await computeAnalysisKeyFromRoot(root);
    } catch (cause) {
        warnSafely(`Personal Coach: the key of the board's stored game failed (${String(cause)})`);
        return undefined;
    }
    return origin.kind === "database"
        ? { kind: "database", database: origin.database, gameId: origin.gameId, mainlineKey }
        : { kind: "file", file: origin.file.handle, gameNumber: origin.gameNumber, mainlineKey };
}

/** What the reload of a plain-database tab needs from the app. */
export type CoachGameTabsHost = {
    getTabs: () => readonly Tab[];
    setTabs: (update: (tabs: Tab[]) => Tab[]) => void;
    /** Reads the database's game; `null` when it is gone. */
    readTree?: (game: { database: DatabaseHandle; gameId: number }) => Promise<TreeState | null>;
    /** Finds the game a tab shows in its database; `null` when it is not found for certain. */
    findGame?: (database: DatabaseHandle, shown: ShownGame) => Promise<MovedGame | null>;
};

type ShownGame = Pick<TreeState, "root" | "headers">;
type MovedGame = { gameId: number; tree: TreeState };

async function readDatabaseTree({
    database,
    gameId,
}: {
    database: DatabaseHandle;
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

/**
 * What a tab's game came to: its stored version, with the number it moved to if it has a new one,
 * or `null` when it is gone. A read that failed says nothing about the game, so the tab stays as
 * it is.
 */
type GameRead = { tree: TreeState; movedTo?: number } | null | "failed";

function setGameOrigin(host: CoachGameTabsHost, tab: Tab, gameOrigin: Tab["gameOrigin"]): void {
    host.setTabs((tabs) =>
        tabs.map((candidate) =>
            candidate.value === tab.value ? { ...candidate, gameOrigin } : candidate,
        ),
    );
}

/** A tab whose stored game is gone keeps its moves as an unsaved copy. */
function keepAsUnsavedCopy(host: CoachGameTabsHost, tab: Tab): void {
    setGameOrigin(host, tab, { kind: "none" });
}

function followMovedGame(host: CoachGameTabsHost, tab: Tab, movedTo: number | undefined): void {
    if (movedTo === undefined || tab.gameOrigin.kind !== "database") return;
    setGameOrigin(host, tab, { ...tab.gameOrigin, gameId: movedTo });
}

/** Reads one stored game; a failure is logged and answered as `"failed"`. */
async function readGame(
    host: CoachGameTabsHost,
    database: DatabaseHandle,
    gameId: number,
): Promise<TreeState | null | "failed"> {
    try {
        return await (host.readTree ?? readDatabaseTree)({ database, gameId });
    } catch (cause) {
        warnSafely(`Coach game refresh: the game could not be read (${String(cause)})`);
        return "failed";
    }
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
    read: (shown: ShownGame) => Promise<GameRead>,
): Promise<void> {
    const freshness = getFileFreshness(tab.value).state;
    if (freshness === "conflict" || freshness === "unavailable") return;
    const key = getTabTreeKey(tab);
    const requireExisting = key !== tab.value;
    const cached = getCachedTreeStore(tab.value);
    let capturedStamp: string | null;
    let shown: ShownGame;
    if (cached) {
        const state = cached.getState();
        if (state.dirty) return;
        capturedStamp = state.sourceStamp ?? null;
        shown = state;
    } else {
        const stored = tabStorage.inspectTree(key, requireExisting);
        if (stored.kind !== "available") return;
        const state = stored.value.state as ShownGame & { dirty?: unknown; sourceStamp?: unknown };
        if (state.dirty === true) return;
        capturedStamp = typeof state.sourceStamp === "string" ? state.sourceStamp : null;
        shown = state;
    }
    const game = await read(shown);
    if (game === "failed" || !sameTab(host, tab)) return;
    const next = game?.tree ?? null;
    const movedTo = game?.movedTo;
    if (next && movedTo === undefined && next.sourceStamp === capturedStamp) return;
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
            followMovedGame(host, tab, movedTo);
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
    followMovedGame(host, tab, movedTo);
}

/**
 * Shows a tab's conflict at once when its stored game became another version under unsaved
 * changes, not only at its next save. `stampBefore` is the tab's stamp before the game was read: a
 * save that landed since makes the read an older one.
 */
function showConflictOfEditedTab(
    host: CoachGameTabsHost,
    tab: Tab,
    stampBefore: string | null,
    stored: TreeState,
): void {
    if (!sameTab(host, tab)) return;
    const current = currentTabTreeState(tab);
    if (!current?.dirty || !stampBefore || current.sourceStamp !== stampBefore) return;
    if (stored.sourceStamp === stampBefore) return;
    const { state } = getFileFreshness(tab.value);
    if (state === "conflict" || state === "unavailable") return;
    setFileFreshness(tab.value, "conflict", { conflictReason: "changed" });
}

/** The running reloads of each database's tabs, by its handle; an entry leaves with its last one. */
const databaseReloads = new Map<string, Promise<void>>();

/**
 * Runs one reload of a database's tabs at a time: of two overlapping ones, the later would take
 * the version the earlier installs for a save by the player and drop the newer one.
 */
async function afterRunningReloads(
    database: DatabaseHandle,
    reload: () => Promise<void>,
): Promise<void> {
    const key = databaseHandleKey(database);
    const running = databaseReloads.get(key);
    const next = running ? running.then(reload, reload) : reload();
    databaseReloads.set(key, next);
    try {
        await next;
    } finally {
        if (databaseReloads.get(key) === next) databaseReloads.delete(key);
    }
}

type DatabaseTab = Tab & { gameOrigin: Extract<Tab["gameOrigin"], { kind: "database" }> };

/** The open board tabs that hold a game of `database` by its number. */
function tabsOfDatabase(host: CoachGameTabsHost, database: DatabaseHandle): DatabaseTab[] {
    const key = databaseHandleKey(database);
    return host
        .getTabs()
        .filter(
            (tab): tab is DatabaseTab =>
                tab.gameOrigin.kind === "database" &&
                databaseHandleKey(tab.gameOrigin.database) === key,
        );
}

/**
 * Brings open tabs to a game the Coach just wrote or restored. Clean plain-database tabs showing
 * it are reloaded (`reloadDatabaseTab`); one with unsaved changes shows the conflict. A linked
 * game's tabs are file tabs: a verified one is asked to check its file again, so the file check
 * (`FileBackedGate`) is the one path that installs the new version, whether the poll or this
 * event reaches the tab first.
 */
export async function refreshCoachGameTabs(
    host: CoachGameTabsHost,
    event: CoachGameChanged,
): Promise<void> {
    const { database, gameId } = event;
    if (database && gameId !== null) {
        await afterRunningReloads(database, async () => {
            const showing = tabsOfDatabase(host, database).filter(
                ({ gameOrigin }) => gameOrigin.gameId === gameId,
            );
            if (showing.length === 0) return;
            const stampsBefore = showing.map(tabSourceStamp);
            // One read serves every tab showing the game.
            const tree = readGame(host, database, gameId);
            const read = async (): Promise<GameRead> => {
                const next = await tree;
                return next === null || next === "failed" ? next : { tree: next };
            };
            await Promise.all(
                showing.map(async (tab, index) => {
                    await reloadDatabaseTab(host, tab, read);
                    const stored = await tree;
                    if (stored && stored !== "failed") {
                        showConflictOfEditedTab(host, tab, stampsBefore[index], stored);
                    }
                }),
            );
        });
        return;
    }
    if (event.file && event.gameNumber !== null) {
        const key = fileWorkspaceKey(event.file);
        for (const tab of host.getTabs()) {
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

/** Looks a game up by its players, date and main line, as a game link of the Coach does. */
async function findShownGame(
    database: DatabaseHandle,
    { root, headers }: ShownGame,
): Promise<MovedGame | null> {
    const { findReviewedGame, playerNameWithinQueryBounds } =
        await import("@/components/coach/openReviewedGame");
    const found = await findReviewedGame(
        {
            sourceId: "",
            contentId: "",
            rowNumberHint: 0,
            narrowToPlayer: [headers.white, headers.black].find(playerNameWithinQueryBounds),
            identity: playersIdentity({
                white: headers.white,
                black: headers.black,
                dateKey: computeReviewDateKey(headers.date),
                analysisKey: await computeAnalysisKeyFromRoot(root),
            }),
        },
        { resolveDatabase: async () => ({ database }), requestReviewerPass: () => {} },
    );
    if (found.status === "failed") throw found.error;
    if (found.status !== "found") return null;
    return { gameId: found.game.id, tree: await databaseGameToTree(found.game, database) };
}

/** The game `tab` shows, in the replaced content of its database. */
async function gameAfterReplacement(
    host: CoachGameTabsHost,
    { gameOrigin: { database, gameId } }: DatabaseTab,
    shown: ShownGame,
): Promise<GameRead> {
    const row = await readGame(host, database, gameId);
    if (row === "failed") return row;
    if (row && sameMainLine(shown.root, row.root)) return { tree: row };
    // The number is another game's now, so a tab whose game is not found must not keep it.
    try {
        const moved = await (host.findGame ?? findShownGame)(database, shown);
        return moved && { tree: moved.tree, movedTo: moved.gameId };
    } catch (cause) {
        warnSafely(`Database refresh: an open game could not be looked up (${String(cause)})`);
        return null;
    }
}

/**
 * The list a board tab steps through once its database was replaced: the game's place in it is no
 * longer known, and one filtered by a player's or tournament's number may mean another one now.
 */
function listAfterReplacement({ query }: DatabaseGameList): DatabaseGameList | undefined {
    const numbers = [query.player1, query.player2, query.tournamentId];
    return numbers.some((number) => number != null) ? undefined : { query };
}

/**
 * Brings the open board tabs of `database` to its replaced content (a Library sync download, a
 * restored version), which numbers its games anew. A clean tab stays with its game: under the same
 * number, or under the one the game is found at. A tab whose game is not found keeps it as an
 * unsaved copy. A tab with unsaved changes keeps its number; its save is refused by the stamp.
 */
export function refreshReplacedDatabaseTabs(
    host: CoachGameTabsHost,
    database: DatabaseHandle,
): Promise<void> {
    return afterRunningReloads(database, async () => {
        const key = databaseHandleKey(database);
        host.setTabs((tabs) =>
            tabs.map((tab) =>
                tab.gameOrigin.kind === "database" &&
                tab.gameOrigin.list &&
                databaseHandleKey(tab.gameOrigin.database) === key
                    ? {
                          ...tab,
                          gameOrigin: {
                              ...tab.gameOrigin,
                              list: listAfterReplacement(tab.gameOrigin.list),
                          },
                      }
                    : tab,
            ),
        );
        // One after the other: each may read through the database's list.
        for (const tab of tabsOfDatabase(host, database)) {
            // A linked collection's tab holds its file's game, which the file check follows.
            if (tab.gameOrigin.linked) continue;
            // A tab whose tree cannot be stored (a full quota) must not stop the ones after it.
            try {
                await reloadDatabaseTab(host, tab, (shown) =>
                    gameAfterReplacement(host, tab, shown),
                );
            } catch (cause) {
                warnSafely(
                    `Database refresh: tab ${tab.value} was not refreshed (${String(cause)})`,
                );
            }
        }
    });
}
