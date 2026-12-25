import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { notationFocusFamily } from "@/state/atoms";
// Registers the focus cleanup on reload, as the app does when a notation shows a focus.
import "@/components/boards/useNotationFocus";
import type { DatabaseHandle, FileWorkspaceHandle } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { getFileFreshness, removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import { tabStorage } from "@/state/store/tabStorage";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import type { Tab } from "@/state/workspaceTypes";
import { createNode, defaultTree, type TreeState } from "@/utils/treeReducer";
import { boardStoredGame, busyGames, MAX_BUSY_GAMES, refreshCoachGameTabs } from "./coachGameTabs";

vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/errors")>()),
    warnSafely: vi.fn(),
}));

const database: DatabaseHandle = { id: { id: "games-db" }, kind: "database" };
const handle: FileWorkspaceHandle = { id: { id: "games-pgn" }, kind: "fileWorkspace" };
const file: FileMetadata = {
    type: "file",
    handle,
    name: "games.pgn",
    numGames: 3,
    metadata: { type: "game", tags: [] },
    lastModified: 1,
};
const oldStamp = "a".repeat(64);
const newStamp = "b".repeat(64);

const setTabs = vi.fn();

let nextId = 0;
const created: string[] = [];

function tabId(): string {
    nextId += 1;
    return `aaaaaaaa-aaaa-4aaa-8aaa-${String(nextId).padStart(12, "0")}`;
}

function databaseTab(gameId = 7): Tab {
    return {
        value: tabId(),
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "database", database, gameId },
    };
}

function fileTab(gameNumber = 1): Tab {
    return {
        value: tabId(),
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file, gameNumber },
    };
}

/** A game of 1. e4 e5 with the given stamp, comment on 1... e5 and cursor on it. */
function game(stamp: string | null, comment = "", dirty = false): TreeState {
    const tree = defaultTree();
    const e4 = createNode({
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        move: { from: 12, to: 28 },
        san: "e4",
        halfMoves: 1,
    });
    const e5 = createNode({
        fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
        move: { from: 52, to: 36 },
        san: "e5",
        halfMoves: 2,
    });
    e5.comment = comment;
    e4.children = [e5];
    tree.root.children = [e4];
    tree.position = [0, 0];
    tree.sourceStamp = stamp;
    tree.dirty = dirty;
    return tree;
}

function loaded(tab: Tab, tree: TreeState): TreeStore {
    created.push(tab.value);
    return createTreeStore(tab.value, tree);
}

function stored(tab: Tab, tree: TreeState): void {
    created.push(tab.value);
    tabStorage.seed(tab.value, tree);
}

function storedState(tab: Tab): TreeState {
    const read = tabStorage.readTree(tab.value);
    if (read.kind !== "available") throw new Error(`no stored tree for ${tab.value}`);
    return read.value.state as TreeState;
}

const event = (gameId = 7) => ({ database, gameId, file: null, gameNumber: null });

beforeEach(() => {
    sessionStorage.clear();
});

afterEach(() => {
    for (const id of created.splice(0)) {
        closeTreeStore(id);
        removeFileFreshness(id);
    }
});

describe("busy games", () => {
    test("names loaded and stored tabs with unsaved changes, a linked game with its stamp", () => {
        const dirtyDb = databaseTab(7);
        loaded(dirtyDb, game(oldStamp, "", true));
        const storedDirtyFile = fileTab(2);
        stored(storedDirtyFile, game(oldStamp, "", true));
        const clean = databaseTab(8);
        loaded(clean, game(oldStamp));
        expect(busyGames([dirtyDb, storedDirtyFile, clean])).toEqual([
            { kind: "database", database, gameId: 7 },
            { kind: "file", file: handle, gameNumber: 2, stamp: oldStamp },
        ]);
    });

    test("a tree tab with unsaved changes makes its whole file busy, however large", () => {
        const tree: Tab = {
            value: tabId(),
            name: "Repertoire",
            type: "analysis",
            gameOrigin: { kind: "repertoireTree", file: { ...file, numGames: MAX_BUSY_GAMES * 3 } },
        };
        loaded(tree, game(oldStamp, "", true));
        expect(busyGames([tree])).toEqual([{ kind: "wholeFile", file: handle }]);
    });

    test("a Coach write to one game sends the file's verified tree tab to be checked", async () => {
        const tree: Tab = {
            value: tabId(),
            name: "Repertoire",
            type: "analysis",
            gameOrigin: { kind: "repertoireTree", file },
        };
        loaded(tree, game(oldStamp));
        setFileFreshness(tree.value, "verified");
        await refreshCoachGameTabs(
            { setTabs, getTabs: () => [tree] },
            { database: null, gameId: null, file: handle, gameNumber: 2 },
        );
        expect(getFileFreshness(tree.value).state).toBe("unverified");
    });

    test("a linked collection's game is found by its file, though the event names the index", async () => {
        const tab = fileTab(1);
        loaded(tab, game(oldStamp));
        setFileFreshness(tab.value, "verified");
        await refreshCoachGameTabs(
            { setTabs, getTabs: () => [tab] },
            { database, gameId: null, file: handle, gameNumber: 1 },
        );
        expect(getFileFreshness(tab.value).state).toBe("unverified");
    });

    test("a clean file tab in conflict is busy", () => {
        const tab = fileTab(1);
        loaded(tab, game(oldStamp));
        setFileFreshness(tab.value, "conflict");
        expect(busyGames([tab])).toEqual([
            { kind: "file", file: handle, gameNumber: 1, stamp: oldStamp },
        ]);
    });

    test("more busy games than a turn may name write no comments at all", () => {
        const tabs = Array.from({ length: MAX_BUSY_GAMES + 1 }, (_, index) => {
            const tab = databaseTab(index + 1);
            stored(tab, game(oldStamp, "", true));
            return tab;
        });
        expect(busyGames(tabs)).toBeNull();
        expect(busyGames(tabs.slice(1))).toHaveLength(MAX_BUSY_GAMES);
    });
});

describe("the board's stored game", () => {
    test("is named while the tab shows it unchanged", () => {
        const db = databaseTab(7);
        const dbStore = loaded(db, game(oldStamp));
        expect(boardStoredGame([db], db.value, dbStore)).toEqual({
            kind: "database",
            database,
            gameId: 7,
        });
        dbStore.setState({ dirty: true });
        expect(boardStoredGame([db], db.value, dbStore)).toBeUndefined();
    });

    test("a file game only once its file was checked", () => {
        const tab = fileTab(2);
        const store = loaded(tab, game(oldStamp));
        expect(boardStoredGame([tab], tab.value, store)).toBeUndefined();
        setFileFreshness(tab.value, "verified");
        expect(boardStoredGame([tab], tab.value, store)).toEqual({
            kind: "file",
            file: handle,
            gameNumber: 2,
        });
    });

    test("a game in no store is not named", () => {
        const tab: Tab = {
            value: tabId(),
            name: "New",
            type: "analysis",
            gameOrigin: { kind: "none" },
        };
        const store = loaded(tab, game(null));
        expect(boardStoredGame([tab], tab.value, store)).toBeUndefined();
    });
});

/** The host of one tab whose changes the test reads back. */
function hostOf(tab: Tab, readTree: () => Promise<TreeState | null>) {
    let tabs = [tab];
    return {
        getTabs: () => tabs,
        setTabs: (update: (tabs: Tab[]) => Tab[]) => {
            tabs = update(tabs);
        },
        readTree,
    };
}

describe("a game that is gone after the undo of its creation", () => {
    test("leaves its loaded and its stored clean tab as an unsaved copy", async () => {
        const open = databaseTab();
        const store = loaded(open, game(oldStamp, "Kept"));
        const openHost = hostOf(open, async () => null);
        await refreshCoachGameTabs(openHost, event());
        expect(openHost.getTabs()[0].gameOrigin).toEqual({ kind: "none" });
        expect(store.getState()).toMatchObject({ dirty: true, sourceStamp: null });
        expect(store.getState().root.children[0].children[0].comment).toBe("Kept");

        const background = databaseTab();
        stored(background, game(oldStamp, "Kept"));
        const backgroundHost = hostOf(background, async () => null);
        await refreshCoachGameTabs(backgroundHost, event());
        expect(backgroundHost.getTabs()[0].gameOrigin).toEqual({ kind: "none" });
        expect(storedState(background)).toMatchObject({ dirty: true, sourceStamp: null });
    });

    test("leaves a tab with unsaved changes, and every tab when the read fails", async () => {
        const dirty = databaseTab();
        loaded(dirty, game(oldStamp, "", true));
        const dirtyHost = hostOf(dirty, async () => null);
        await refreshCoachGameTabs(dirtyHost, event());
        expect(dirtyHost.getTabs()[0]).toBe(dirty);

        const clean = databaseTab();
        const store = loaded(clean, game(oldStamp));
        const failing = hostOf(clean, async () => {
            throw new Error("database busy");
        });
        await refreshCoachGameTabs(failing, event());
        expect(failing.getTabs()[0]).toBe(clean);
        expect(store.getState()).toMatchObject({ dirty: false, sourceStamp: oldStamp });

        const storedDirty = databaseTab();
        stored(storedDirty, game(oldStamp, "", true));
        const storedDirtyHost = hostOf(storedDirty, async () => null);
        await refreshCoachGameTabs(storedDirtyHost, event());
        expect(storedDirtyHost.getTabs()[0]).toBe(storedDirty);
        expect(storedState(storedDirty)).toMatchObject({ dirty: true, sourceStamp: oldStamp });

        const background = databaseTab();
        stored(background, game(oldStamp));
        const failingBackground = hostOf(background, async () => {
            throw new Error("database busy");
        });
        await refreshCoachGameTabs(failingBackground, event());
        expect(failingBackground.getTabs()[0]).toBe(background);
        expect(storedState(background)).toMatchObject({ dirty: false, sourceStamp: oldStamp });
    });
});

describe("refreshing tabs after a Coach write or restore", () => {
    test("a loaded clean tab gets the new version and keeps its own state", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        const report = { ...store.getState().report };
        store.setState({ report });
        await refreshCoachGameTabs(
            {
                setTabs,
                getTabs: () => [tab],
                readTree: async () => game(newStamp, "The Coach's view"),
            },
            event(),
        );
        const state = store.getState();
        expect(state.sourceStamp).toBe(newStamp);
        expect(state.root.children[0].children[0].comment).toBe("The Coach's view");
        expect(state.report).toBe(report);
        expect(state.position).toEqual([0, 0]);
        expect(state.dirty).toBe(false);
    });

    test("the same game stays the same document and the cursor follows its moves", async () => {
        // Variations after 1. e4: 1... c5 (index 1) and 1... e6 (index 2); the cursor on 1... e6.
        const withLines = (stamp: string, lines: string[]) => {
            const tree = game(stamp);
            const e4 = tree.root.children[0];
            for (const san of lines) {
                e4.children.push(
                    createNode({
                        fen: `${san}-fen`,
                        move: { from: 50, to: 34 },
                        san,
                        halfMoves: 2,
                    }),
                );
            }
            return tree;
        };
        const tab = databaseTab();
        const before = withLines(oldStamp, ["c5", "e6"]);
        before.position = [0, 2];
        const store = loaded(tab, before);
        const documentId = store.getState().documentId;
        // The Coach's variation 1... c5 is undone: 1... e6 moves to index 1.
        await refreshCoachGameTabs(
            { setTabs, getTabs: () => [tab], readTree: async () => withLines(newStamp, ["e6"]) },
            event(),
        );
        expect(store.getState().position).toEqual([0, 1]);
        expect(store.getState().root.children[0].children[1].san).toBe("e6");
        expect(store.getState().documentId).toBe(documentId);
    });

    test("a reload of the same game clears the repertoire view's focus", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        const focus = notationFocusFamily(tab.value);
        getDefaultStore().set(focus, {
            documentId: store.getState().documentId,
            tokens: ["e4"],
        });
        await refreshCoachGameTabs(
            { setTabs, getTabs: () => [tab], readTree: async () => game(newStamp, "Noted") },
            event(),
        );
        expect(getDefaultStore().get(focus)).toBeNull();
        notationFocusFamily.remove(tab.value);
    });

    test.each(["loaded", "stored"])(
        "a %s tab keeps the side the board shows when the stored game names none",
        async (kind) => {
            const shownAs = async (
                shown: "black" | undefined,
                next: { orientation?: "white" | "black"; white?: string },
            ) => {
                const tab = databaseTab();
                const before = game(oldStamp);
                before.headers = { ...before.headers, white: "A", black: "B", orientation: shown };
                const store = kind === "loaded" ? loaded(tab, before) : undefined;
                if (!store) stored(tab, before);
                const after = game(newStamp, "Noted");
                after.headers = { ...after.headers, white: "A", black: "B", ...next };
                await refreshCoachGameTabs(
                    { setTabs, getTabs: () => [tab], readTree: async () => after },
                    event(),
                );
                const state = store ? store.getState() : storedState(tab);
                expect(state.sourceStamp).toBe(newStamp);
                return state.headers.orientation;
            };
            expect(await shownAs("black", {})).toBe("black");
            // A side stored with the game wins, and another player's game keeps nothing.
            expect(await shownAs("black", { orientation: "white" })).toBe("white");
            expect(await shownAs("black", { white: "Other" })).toBeUndefined();
            expect(await shownAs(undefined, {})).toBeUndefined();
        },
    );

    test("another main line replaces the game as a new document", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        const documentId = store.getState().documentId;
        const report = { ...store.getState().report };
        store.setState({ report });
        const other = game(newStamp);
        other.root.children[0].san = "d4";
        other.root.children[0].move = { from: 11, to: 27 };
        await refreshCoachGameTabs(
            { setTabs, getTabs: () => [tab], readTree: async () => other },
            event(),
        );
        expect(store.getState().root.children[0].san).toBe("d4");
        expect(store.getState().documentId).not.toBe(documentId);
        expect(store.getState().report).not.toBe(report);
    });

    test("a tab only in tab storage keeps its cursor only along moves the new version holds", async () => {
        const tab = databaseTab();
        const before = game(oldStamp);
        before.root.children[0].children.push(
            createNode({ fen: "c5-fen", move: { from: 50, to: 34 }, san: "c5", halfMoves: 2 }),
        );
        before.position = [0, 1];
        stored(tab, before);
        await refreshCoachGameTabs(
            { setTabs, getTabs: () => [tab], readTree: async () => game(newStamp, "Noted") },
            event(),
        );
        expect(storedState(tab).position).toEqual([0]);
    });

    test("a tab only in tab storage gets the new game and stamp there", async () => {
        const tab = databaseTab();
        stored(tab, game(oldStamp));
        await refreshCoachGameTabs(
            { setTabs, getTabs: () => [tab], readTree: async () => game(newStamp, "Noted") },
            event(),
        );
        const state = storedState(tab);
        expect(state.sourceStamp).toBe(newStamp);
        expect(state.root.children[0].children[0].comment).toBe("Noted");
        expect(state.position).toEqual([0, 0]);
    });

    test.each([true, undefined])(
        "a tab only in tab storage drops the summary of a review that was only shown (%s)",
        async (shownOnly) => {
            const tab = databaseTab();
            const before = game(oldStamp);
            before.report.summary = {
                engine: "Stockfish 17",
                goMode: { t: "Time", c: 500 },
                createdAt: 1,
                missingEvaluations: 0,
                novelty: "notRequested",
                fingerprint: "same moves",
                ...(shownOnly ? { shownOnly } : {}),
            };
            before.engineScores = {
                [before.root.fen]: { value: { type: "cp", value: 30 }, wdl: null },
            };
            stored(tab, before);
            expect(storedState(tab).engineScores).toEqual(before.engineScores);
            await refreshCoachGameTabs(
                { setTabs, getTabs: () => [tab], readTree: async () => game(newStamp, "Noted") },
                event(),
            );
            expect(storedState(tab).sourceStamp).toBe(newStamp);
            expect(storedState(tab).engineScores).toBeUndefined();
            // Without it the board looks the review up and shows it again.
            expect(Boolean(storedState(tab).report.summary)).toBe(!shownOnly);
        },
    );

    test("a dirty tab, a tab that became dirty during the read and a tab of another game stay as they were", async () => {
        const dirty = databaseTab();
        const dirtyStore = loaded(dirty, game(oldStamp, "", true));
        const racing = databaseTab();
        const racingStore = loaded(racing, game(oldStamp));
        const other = databaseTab(8);
        const otherStore = loaded(other, game(oldStamp));
        let finish!: (tree: TreeState) => void;
        const refresh = refreshCoachGameTabs(
            {
                setTabs,
                getTabs: () => [dirty, racing, other],
                readTree: () => new Promise((resolve) => (finish = resolve)),
            },
            event(),
        );
        racingStore.setState({ dirty: true });
        finish(game(newStamp, "Late"));
        await refresh;
        for (const store of [dirtyStore, racingStore, otherStore]) {
            expect(store.getState().sourceStamp).toBe(oldStamp);
        }
    });

    test("a loaded tab that shows a stored review during the read still gets the new version", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        let finish!: (tree: TreeState) => void;
        const refresh = refreshCoachGameTabs(
            {
                setTabs,
                getTabs: () => [tab],
                readTree: () => new Promise((resolve) => (finish = resolve)),
            },
            event(),
        );
        // A new root without unsaved changes, as showing a stored review on the board writes it.
        store.setState((state) => ({ root: { ...state.root } }));
        finish(game(newStamp, "The Coach's view"));
        await refresh;
        expect(store.getState().sourceStamp).toBe(newStamp);
        expect(store.getState().root.children[0].children[0].comment).toBe("The Coach's view");
        expect(store.getState().dirty).toBe(false);
    });

    test("a stored tab that became dirty during the read is not overwritten", async () => {
        const tab = databaseTab();
        stored(tab, game(oldStamp));
        let finish!: (tree: TreeState) => void;
        const refresh = refreshCoachGameTabs(
            {
                setTabs,
                getTabs: () => [tab],
                readTree: () => new Promise((resolve) => (finish = resolve)),
            },
            event(),
        );
        tabStorage.seed(tab.value, game(oldStamp, "", true));
        finish(game(newStamp, "Late"));
        await refresh;
        expect(storedState(tab)).toMatchObject({ sourceStamp: oldStamp, dirty: true });
    });

    test("a failed read leaves every tab as it was", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        await refreshCoachGameTabs(
            {
                setTabs,
                getTabs: () => [tab],
                readTree: async () => {
                    throw new Error("database busy");
                },
            },
            event(),
        );
        expect(store.getState().sourceStamp).toBe(oldStamp);
    });

    test("a tab that moved to another game during the read is left alone", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        let current = tab;
        let finish!: (tree: TreeState) => void;
        const refresh = refreshCoachGameTabs(
            {
                setTabs,
                getTabs: () => [current],
                readTree: () => new Promise((resolve) => (finish = resolve)),
            },
            event(),
        );
        current = { ...tab, gameOrigin: { kind: "database", database, gameId: 9 } };
        finish(game(newStamp, "Late"));
        await refresh;
        expect(store.getState().sourceStamp).toBe(oldStamp);
    });

    test("a linked game's verified file tab is asked to check its file; others are not", async () => {
        const showing = fileTab(1);
        const elsewhere = fileTab(2);
        for (const tab of [showing, elsewhere]) setFileFreshness(tab.value, "verified");
        created.push(showing.value, elsewhere.value);
        await refreshCoachGameTabs(
            { setTabs, getTabs: () => [showing, elsewhere] },
            { database: null, gameId: null, file: handle, gameNumber: 1 },
        );
        expect(getFileFreshness(showing.value).state).toBe("unverified");
        expect(getFileFreshness(elsewhere.value).state).toBe("verified");
    });
});
