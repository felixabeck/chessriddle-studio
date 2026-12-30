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
import { computeAnalysisKeyFromRoot } from "@/utils/coach/reviewDocuments";
import {
    boardStoredGame,
    busyGames,
    MAX_BUSY_GAMES,
    refreshCoachGameTabs,
    refreshReplacedDatabaseTabs,
} from "./coachGameTabs";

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

    test("more busy games than one answer may name are not named at all", () => {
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
    const asked = (tab: Tab, tree: TreeStore) => ({
        tab: tab.value,
        tree,
        documentId: tree.getState().documentId,
    });

    test("is named with its main line while the tab shows it unchanged", async () => {
        const db = databaseTab(7);
        const dbStore = loaded(db, game(oldStamp));
        const board = asked(db, dbStore);
        const mainlineKey = await computeAnalysisKeyFromRoot(dbStore.getState().root);
        expect(await boardStoredGame([db], board)).toEqual({
            kind: "database",
            database,
            gameId: 7,
            mainlineKey,
        });
        dbStore.setState({ dirty: true });
        expect(await boardStoredGame([db], board)).toBeUndefined();
    });

    test("is not named once the same tab and store hold another game", async () => {
        const db = databaseTab(7);
        const dbStore = loaded(db, game(oldStamp));
        const board = asked(db, dbStore);
        dbStore.getState().setState(game(newStamp));
        expect(await boardStoredGame([databaseTab(8), db], board)).toBeUndefined();
        expect(await boardStoredGame([db], asked(db, dbStore))).toMatchObject({ gameId: 7 });
    });

    test("a file game only once its file was checked", async () => {
        const tab = fileTab(2);
        const store = loaded(tab, game(oldStamp));
        expect(await boardStoredGame([tab], asked(tab, store))).toBeUndefined();
        setFileFreshness(tab.value, "verified");
        expect(await boardStoredGame([tab], asked(tab, store))).toEqual({
            kind: "file",
            file: handle,
            gameNumber: 2,
            mainlineKey: await computeAnalysisKeyFromRoot(store.getState().root),
        });
    });

    test("a game in no store is not named", async () => {
        const tab: Tab = {
            value: tabId(),
            name: "New",
            type: "analysis",
            gameOrigin: { kind: "none" },
        };
        const store = loaded(tab, game(null));
        expect(await boardStoredGame([tab], asked(tab, store))).toBeUndefined();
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

describe("a Coach write to a game with unsaved changes", () => {
    const conflict = { state: "conflict", conflictReason: "changed" };

    test("shows the conflict of its loaded and its stored tab at once and keeps the edits", async () => {
        const open = databaseTab();
        const store = loaded(open, game(oldStamp, "Mine", true));
        const background = databaseTab();
        stored(background, game(oldStamp, "Mine", true));
        await refreshCoachGameTabs(
            {
                setTabs,
                getTabs: () => [open, background],
                readTree: async () => game(newStamp, "The Coach's"),
            },
            event(),
        );
        expect(getFileFreshness(open.value)).toMatchObject(conflict);
        expect(getFileFreshness(background.value)).toMatchObject(conflict);
        for (const state of [store.getState(), storedState(background)]) {
            expect(state).toMatchObject({ dirty: true, sourceStamp: oldStamp });
            expect(state.root.children[0].children[0].comment).toBe("Mine");
        }
    });

    test("shows it when the editing began while the game was read", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        await refreshCoachGameTabs(
            {
                setTabs,
                getTabs: () => [tab],
                readTree: async () => {
                    await Promise.resolve();
                    store.setState({ dirty: true });
                    return game(newStamp);
                },
            },
            event(),
        );
        expect(getFileFreshness(tab.value)).toMatchObject(conflict);
    });

    test("leaves a tab that was closed meanwhile, or that shows a problem already, as it is", async () => {
        const closed = databaseTab();
        loaded(closed, game(oldStamp, "", true));
        let tabs = [closed];
        const readTree = async () => {
            await Promise.resolve();
            tabs = [];
            return game(newStamp);
        };
        await refreshCoachGameTabs({ setTabs, getTabs: () => tabs, readTree }, event());
        expect(getFileFreshness(closed.value).state).toBe("unverified");

        for (const known of [
            { state: "unavailable", conflictReason: null },
            { state: "conflict", conflictReason: "save-refused" },
        ] as const) {
            const tab = databaseTab();
            loaded(tab, game(oldStamp, "", true));
            setFileFreshness(tab.value, known.state, known);
            await refreshCoachGameTabs(
                { setTabs, getTabs: () => [tab], readTree: async () => game(newStamp) },
                event(),
            );
            expect(getFileFreshness(tab.value)).toMatchObject(known);
        }
    });

    test.each([
        ["the stored game is the version it shows", oldStamp, oldStamp],
        ["its own save landed during the read", newStamp, "c".repeat(64)],
    ])("shows none when %s", async (_case, read, stampAfter) => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp, "", true));
        await refreshCoachGameTabs(
            {
                setTabs,
                getTabs: () => [tab],
                readTree: async () => {
                    await Promise.resolve();
                    store.setState({ sourceStamp: stampAfter });
                    return game(read);
                },
            },
            event(),
        );
        expect(getFileFreshness(tab.value).state).toBe("unverified");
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

/** A game of 1. d4 with the given stamp. */
function otherGame(stamp: string): TreeState {
    const tree = defaultTree();
    tree.root.children = [
        createNode({ fen: "d4-fen", move: { from: 11, to: 27 }, san: "d4", halfMoves: 1 }),
    ];
    tree.sourceStamp = stamp;
    return tree;
}

describe("overlapping reloads of one database", () => {
    test("two changes of one game end on the newer version", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        const answers = [game(newStamp, "First"), game("c".repeat(64), "Second")];
        const host = hostOf(tab, async () => answers.shift()!);
        await Promise.all([
            refreshCoachGameTabs(host, event()),
            refreshCoachGameTabs(host, event()),
        ]);
        expect(store.getState().sourceStamp).toBe("c".repeat(64));
        expect(store.getState().root.children[0].children[0].comment).toBe("Second");
    });

    test("a save by the player during the read still wins, and a failed reload blocks no later one", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        let finish!: (tree: TreeState) => void;
        const saved = "d".repeat(64);
        const first = refreshCoachGameTabs(
            hostOf(tab, () => new Promise((resolve) => (finish = resolve))),
            event(),
        );
        store.getState().save(saved);
        finish(game(newStamp, "Late"));
        await first;
        expect(store.getState().sourceStamp).toBe(saved);

        const throwing = { ...hostOf(tab, async () => null), getTabs: () => [] as Tab[] };
        throwing.getTabs = () => {
            throw new Error("no tabs");
        };
        const failed = refreshCoachGameTabs(throwing, event());
        const after = refreshCoachGameTabs(
            hostOf(tab, async () => game(newStamp, "After")),
            event(),
        );
        await expect(failed).rejects.toThrow("no tabs");
        await after;
        expect(store.getState().sourceStamp).toBe(newStamp);
    });

    test("a replaced database's refresh waits for a running reload of its tabs", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        let finish!: (tree: TreeState) => void;
        const written = refreshCoachGameTabs(
            hostOf(tab, () => new Promise((resolve) => (finish = resolve))),
            event(),
        );
        const syncedStamp = "c".repeat(64);
        const readSynced = vi.fn(async () => game(syncedStamp, "Synced"));
        const synced = refreshReplacedDatabaseTabs(hostOf(tab, readSynced), database);
        await new Promise((resolve) => setTimeout(resolve));
        expect(readSynced).not.toHaveBeenCalled();
        finish(game(newStamp));
        await Promise.all([written, synced]);
        expect(store.getState().sourceStamp).toBe(syncedStamp);
    });
});

describe("open boards after a sync download or a restored version", () => {
    /** The database now holds 1. d4 under number 7. */
    const replaced = (
        tab: Tab,
        findGame: () => Promise<{ gameId: number; tree: TreeState } | null>,
    ) => ({
        ...hostOf(tab, async () => otherGame(newStamp)),
        findGame: vi.fn(findGame),
    });

    test.each(["loaded", "stored"])("a %s tab follows its game to its new number", async (kind) => {
        const tab = databaseTab();
        const store = kind === "loaded" ? loaded(tab, game(oldStamp)) : undefined;
        if (!store) stored(tab, game(oldStamp));
        const documentId = store?.getState().documentId;
        const host = replaced(tab, async () => ({ gameId: 3, tree: game(newStamp, "Synced") }));
        await refreshReplacedDatabaseTabs(host, database);
        expect(host.getTabs()[0].gameOrigin).toMatchObject({ kind: "database", gameId: 3 });
        const state = store ? store.getState() : storedState(tab);
        expect(state.sourceStamp).toBe(newStamp);
        expect(state.root.children[0].children[0].comment).toBe("Synced");
        expect(store?.getState().documentId).toBe(documentId);
    });

    test.each(["not found", "failed"])(
        "a tab whose game is %s keeps it as an unsaved copy, never the other game",
        async (search) => {
            const tab = databaseTab();
            const store = loaded(tab, game(oldStamp));
            const host = replaced(tab, async () => {
                if (search === "failed") throw new Error("database busy");
                return null;
            });
            await refreshReplacedDatabaseTabs(host, database);
            expect(host.getTabs()[0].gameOrigin).toEqual({ kind: "none" });
            expect(store.getState()).toMatchObject({ dirty: true, sourceStamp: null });
            expect(store.getState().root.children[0].san).toBe("e4");
        },
    );

    test("a tab whose number still holds its game stays there with the new stamp", async () => {
        const tab = databaseTab();
        const store = loaded(tab, game(oldStamp));
        const host = {
            ...hostOf(tab, async () => game(newStamp)),
            findGame: vi.fn(async () => null),
        };
        await refreshReplacedDatabaseTabs(host, database);
        expect(host.getTabs()[0]).toBe(tab);
        expect(host.findGame).not.toHaveBeenCalled();
        expect(store.getState()).toMatchObject({ sourceStamp: newStamp, dirty: false });
    });

    test("a tab with unsaved changes and one of another database stay as they are", async () => {
        const dirty = databaseTab();
        const store = loaded(dirty, game(oldStamp, "", true));
        const dirtyHost = replaced(dirty, async () => null);
        await refreshReplacedDatabaseTabs(dirtyHost, database);
        expect(dirtyHost.getTabs()[0]).toBe(dirty);
        expect(store.getState().sourceStamp).toBe(oldStamp);

        const clean = databaseTab();
        loaded(clean, game(oldStamp));
        const cleanHost = replaced(clean, async () => null);
        await refreshReplacedDatabaseTabs(cleanHost, { id: { id: "other" }, kind: "database" });
        expect(cleanHost.getTabs()[0]).toBe(clean);
    });

    test("a tab whose number cannot be read, and a linked collection's tab, stay as they are", async () => {
        const unread = databaseTab();
        const store = loaded(unread, game(oldStamp));
        const findGame = vi.fn(async () => null);
        const failing = {
            ...hostOf(unread, async () => {
                throw new Error("database busy");
            }),
            findGame,
        };
        await refreshReplacedDatabaseTabs(failing, database);
        expect(failing.getTabs()[0]).toBe(unread);
        expect(findGame).not.toHaveBeenCalled();
        expect(store.getState()).toMatchObject({ dirty: false, sourceStamp: oldStamp });

        const linked: Tab = {
            ...databaseTab(),
            gameOrigin: {
                kind: "database",
                database,
                gameId: 7,
                linked: { file: handle, gameNumber: 1 } as never,
            },
        };
        loaded(linked, game(oldStamp));
        const linkedHost = replaced(linked, async () => null);
        await refreshReplacedDatabaseTabs(linkedHost, database);
        expect(linkedHost.getTabs()[0]).toBe(linked);
        expect(linkedHost.findGame).not.toHaveBeenCalled();
    });

    test("a tab that cannot be stored does not stop the ones after it", async () => {
        const full = databaseTab();
        stored(full, game(oldStamp));
        const next = databaseTab();
        const store = loaded(next, game(oldStamp));
        let tabs = [full, next];
        const seed = vi.spyOn(tabStorage, "seed").mockImplementationOnce(() => {
            throw new Error("quota");
        });
        try {
            await refreshReplacedDatabaseTabs(
                {
                    getTabs: () => tabs,
                    setTabs: (update) => {
                        tabs = update(tabs);
                    },
                    readTree: async () => game(newStamp),
                },
                database,
            );
        } finally {
            seed.mockRestore();
        }
        expect(storedState(full).sourceStamp).toBe(oldStamp);
        expect(store.getState().sourceStamp).toBe(newStamp);
    });

    test("a tab's list forgets its place, and is dropped when it filters by a player's number", async () => {
        const listOf = async (query: { player1?: number; playerName?: string }) => {
            const tab = databaseTab();
            loaded(tab, game(oldStamp));
            const host = {
                ...hostOf(
                    {
                        ...tab,
                        gameOrigin: {
                            kind: "database",
                            database,
                            gameId: 7,
                            list: { query, position: 2, count: 9 },
                        },
                    },
                    async () => game(newStamp),
                ),
            };
            await refreshReplacedDatabaseTabs(host, database);
            const origin = host.getTabs()[0].gameOrigin;
            return origin.kind === "database" ? origin.list : null;
        };
        expect(await listOf({ playerName: "Anna" })).toEqual({ query: { playerName: "Anna" } });
        expect(await listOf({ player1: 4 })).toBeUndefined();
    });
});
