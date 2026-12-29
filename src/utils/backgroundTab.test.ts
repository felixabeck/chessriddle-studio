import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { activeTabAtom, closingTabsAtom, focusLandingFamily, tabsAtom } from "@/state/atoms";
import { OPENED_IN_BACKGROUND_MARK_MS, openedInBackgroundAtom } from "@/state/openedInBackground";
import { findOrOpenTab, openFileInBackground, openTabInBackground } from "./backgroundTab";
import { fileOpenOrigin } from "./tabFiles";
import {
    commitNewTab,
    createTab,
    type GameOrigin,
    openedGameOrigin,
    type SetTabs,
    type Tab,
} from "./tabs";
import { currentTabTreeState } from "./tabTree";
import { defaultTree, findMainlinePath, getBoardState, type TreeState } from "./treeReducer";

const mocks = vi.hoisted(() => ({ resolveLinkedGame: vi.fn(), warnSafely: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: { resolveLinkedGame: mocks.resolveLinkedGame } }));
vi.mock("@/platform/errors", async (original) => ({
    ...(await original<typeof import("@/platform/errors")>()),
    warnSafely: mocks.warnSafely,
}));

const file = (type: "game" | "repertoire"): FileMetadata => ({
    type: "file",
    handle: { id: { id: "f1" }, kind: "fileWorkspace" },
    name: "Lines.pgn",
    numGames: 3,
    metadata: { type, tags: [] },
    lastModified: 1,
});
const chapter = (gameNumber: number): GameOrigin => ({
    kind: "file",
    file: file("repertoire"),
    gameNumber,
});
const shown: Tab = {
    value: "shown",
    name: "Shown",
    type: "analysis",
    gameOrigin: { kind: "none" },
};

function harness() {
    const store = createStore();
    store.set(tabsAtom, [shown], "shown");
    const setTabs: SetTabs = (...args) => store.set(tabsAtom, ...args);
    const create = (origin: GameOrigin) =>
        vi.fn(async () => {
            await Promise.resolve();
            return commitNewTab({
                tab: { name: "New", type: "analysis", gameOrigin: origin },
                setTabs,
                background: true,
            });
        });
    return { store, setTabs, create };
}

beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
});
afterEach(() => vi.useRealTimers());

test("adds the tab behind the shown one, with its landing, and lights it up for a moment", async () => {
    const { store, create } = harness();
    const landing = { path: [0], boardState: "after d4" };
    const opened = await openTabInBackground({
        store,
        origin: chapter(1),
        landing,
        open: create(chapter(1)),
    });
    expect(opened?.created).toBe(true);
    const tabId = opened!.tabId;
    expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["shown", tabId]);
    expect(store.get(activeTabAtom)).toBe("shown");
    expect(store.get(focusLandingFamily(tabId))).toEqual(landing);
    expect([...store.get(openedInBackgroundAtom)]).toEqual([tabId]);
    vi.advanceTimersByTime(OPENED_IN_BACKGROUND_MARK_MS);
    expect(store.get(openedInBackgroundAtom).size).toBe(0);
});

test("takes the tab that already holds the game, but not one that is closing", async () => {
    const { store, create } = harness();
    const open = create(chapter(1));
    const first = await openTabInBackground({ store, origin: chapter(1), open });
    vi.advanceTimersByTime(OPENED_IN_BACKGROUND_MARK_MS - 1);
    const again = await openTabInBackground({ store, origin: chapter(1), open });
    expect(again).toEqual({ tabId: first!.tabId, created: false });
    expect(open).toHaveBeenCalledOnce();
    expect(store.get(activeTabAtom)).toBe("shown");
    // The second click lights it up for the full time again.
    vi.advanceTimersByTime(OPENED_IN_BACKGROUND_MARK_MS - 1);
    expect(store.get(openedInBackgroundAtom).has(first!.tabId)).toBe(true);

    store.set(closingTabsAtom, new Set([first!.tabId]));
    const fresh = await openTabInBackground({ store, origin: chapter(1), open });
    expect(fresh).toMatchObject({ created: true });
    expect(open).toHaveBeenCalledTimes(2);
});

test("two opens of one game at once make one tab; different games open side by side", async () => {
    const { store, create } = harness();
    const open = create(chapter(1));
    const other = create(chapter(2));
    const results = await Promise.all([
        openTabInBackground({ store, origin: chapter(1), open }),
        openTabInBackground({ store, origin: chapter(1), open }),
        openTabInBackground({ store, origin: chapter(1), open }),
        openTabInBackground({ store, origin: chapter(2), open: other }),
    ]);
    expect(open).toHaveBeenCalledOnce();
    expect(other).toHaveBeenCalledOnce();
    expect(results.map((result) => result?.created)).toEqual([true, false, false, true]);
    expect(store.get(tabsAtom)).toHaveLength(3);
});

test("a failed open is told, marks nothing and leaves the game free for the next click", async () => {
    const { store, create } = harness();
    const failure = new Error("unreadable");
    const failing = openTabInBackground({
        store,
        origin: chapter(1),
        open: () => Promise.reject(failure),
    });
    const waiting = openTabInBackground({ store, origin: chapter(1), open: create(chapter(1)) });
    await expect(failing).rejects.toBe(failure);
    await expect(waiting).resolves.toMatchObject({ created: true });

    const refused = await openTabInBackground({ store, origin: null, open: async () => null });
    expect(refused).toBeNull();
    expect(store.get(openedInBackgroundAtom).size).toBe(1);
});

test("a repertoire opens as its tree, a chosen game and any other file as that game", () => {
    expect(fileOpenOrigin(file("repertoire")).kind).toBe("repertoireTree");
    expect(fileOpenOrigin(file("repertoire"), 2)).toMatchObject({ kind: "file", gameNumber: 2 });
    expect(fileOpenOrigin(file("game"))).toMatchObject({ kind: "file", gameNumber: 0 });
});

test("a lone New Tab page stays when a tab opens behind it, and gives way otherwise", () => {
    const { store, setTabs } = harness();
    const page: Tab = { value: "page", name: "New", type: "new", gameOrigin: { kind: "none" } };
    const tab = { name: "Game", type: "analysis", gameOrigin: { kind: "none" } } as const;
    store.set(tabsAtom, [page], "page");
    const behind = commitNewTab({ tab, setTabs, background: true });
    expect(store.get(tabsAtom).map((entry) => entry.value)).toEqual(["page", behind]);
    expect(store.get(activeTabAtom)).toBe("page");

    store.set(tabsAtom, [page], "page");
    const instead = commitNewTab({ tab, setTabs });
    expect(store.get(tabsAtom).map((entry) => entry.value)).toEqual([instead]);
    expect(store.get(activeTabAtom)).toBe(instead);
});

const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

/** 1. e4 as the main line and again as a variation, each with its own node. */
function twiceE4(): TreeState {
    const tree = defaultTree();
    const e4 = () => ({ ...defaultTree(AFTER_E4).root, san: "e4", halfMoves: 1 });
    tree.root.children = [e4(), e4()];
    return tree;
}

test("a new tab is stored standing at the landing, on the occurrence that was meant", async () => {
    const { store, setTabs } = harness();
    const landing = { path: [1], boardState: getBoardState(AFTER_E4) };
    const id = await createTab({
        tab: { name: "New", type: "analysis" },
        setTabs,
        store,
        initialTree: twiceE4(),
        background: true,
        landing,
    });
    const stored = await import("@/state/store/tabStorage");
    expect(stored.tabStorage.read(id!)?.state).toMatchObject({ position: [1] });
});

test("a tab that was open before moves to the position the list shows, a new one is there", async () => {
    const { store, setTabs } = harness();
    const open = vi.fn(() =>
        createTab({
            tab: { name: "New", type: "analysis" },
            setTabs,
            store,
            initialTree: twiceE4(),
            gameOrigin: chapter(1),
            background: true,
        }),
    );
    const locate = vi.fn((root: TreeState["root"]) => findMainlinePath(root, [AFTER_E4]));
    const first = await openTabInBackground({ store, origin: chapter(1), locate, open });
    expect(locate).not.toHaveBeenCalled();
    expect(store.get(focusLandingFamily(first!.tabId))).toBeNull();
    expect(currentTabTreeState(store.get(tabsAtom)[1])?.root).toBeDefined();

    await openTabInBackground({ store, origin: chapter(1), locate, open });
    expect(open).toHaveBeenCalledOnce();
    expect(store.get(focusLandingFamily(first!.tabId))).toEqual({
        path: [0],
        boardState: getBoardState(AFTER_E4),
    });
});

test("a wheel click while a click on the same game still opens it takes the click's tab", async () => {
    const { store, create } = harness();
    const click = findOrOpenTab(store, chapter(1), create(chapter(1)));
    const second = create(chapter(1));
    const wheel = openTabInBackground({ store, origin: chapter(1), open: second });
    expect((await wheel)?.tabId).toBe((await click)?.tabId);
    expect(second).not.toHaveBeenCalled();
});

test("a file's open tab moves to the position its list is filtered by", async () => {
    const { store, setTabs } = harness();
    const open = () =>
        createTab({
            tab: { name: "New", type: "analysis" },
            setTabs,
            store,
            initialTree: twiceE4(),
            gameOrigin: chapter(1),
            background: true,
        });
    const held = await openTabInBackground({ store, origin: chapter(1), open });
    const cursorAt = getBoardState(AFTER_E4);
    const options = { store, gameNumber: 1, cursorAt };
    const found = await openFileInBackground(file("repertoire"), setTabs, options);
    expect(found).toEqual({ tabId: held!.tabId, created: false });
    expect(store.get(focusLandingFamily(held!.tabId))).toEqual({ path: [0], boardState: cursorAt });
});

describe("openedGameOrigin", () => {
    const database = { id: { id: "db" }, kind: "database" } as DatabaseHandle;
    const game = { id: 7 } as NormalizedGame;
    const lookUp = (signal?: AbortSignal) => openedGameOrigin(database, game, signal);
    beforeEach(() => vi.clearAllMocks());

    test("is the database game, or the game of the linked file it stands for", async () => {
        mocks.resolveLinkedGame.mockResolvedValueOnce(null);
        expect(await lookUp()).toMatchObject({ kind: "database", gameId: 7 });
        const linked = { ordinal: 4, file: file("game").handle, name: "Own", numGames: 5 };
        mocks.resolveLinkedGame.mockResolvedValueOnce({ ...linked, purpose: "game" });
        expect(await lookUp()).toMatchObject({ kind: "file", gameNumber: 4 });
    });

    test.each([
        new DOMException("stopped", "AbortError"),
        { tag: "backend-error", category: "cancellation", message: "Cancellation" },
    ])("a cancelled lookup is thrown: %o", async (cancelled) => {
        mocks.resolveLinkedGame.mockRejectedValueOnce(cancelled);
        await expect(lookUp()).rejects.toBe(cancelled);
        expect(mocks.warnSafely).not.toHaveBeenCalled();
    });

    test("a failure is logged and names no origin, also when its text speaks of an abort", async () => {
        mocks.resolveLinkedGame.mockRejectedValueOnce(new Error("transaction aborted"));
        expect(await lookUp()).toBeNull();
        expect(mocks.warnSafely).toHaveBeenCalledWith(expect.stringContaining("game 7"));
        // The caller's own abort counts whatever the error says.
        mocks.resolveLinkedGame.mockRejectedValueOnce(new Error("read failed"));
        await expect(lookUp(AbortSignal.abort())).rejects.toThrow("read failed");
        expect(mocks.warnSafely).toHaveBeenCalledOnce();
    });
});
