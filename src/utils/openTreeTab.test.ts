import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import {
    activeTabAtom,
    addRecentFileAtom,
    closingTabsAtom,
    focusLandingFamily,
    tabFamily,
    tabsAtom,
} from "@/state/atoms";
import { getFileFreshness, removeFileFreshness } from "@/state/fileFreshness";
import { hasFileOpenInFlight } from "@/state/fileStructureChange";
import { defaultBoardArrangement } from "@/state/boardArrangement";
import { defaultTree } from "./treeReducer";
import type { Tab } from "./tabs";

const mocks = vi.hoisted(() => ({
    currentRepertoireDocument: vi.fn(),
    treeTabState: vi.fn(),
    createTab: vi.fn(),
}));
vi.mock("@/state/repertoireDocument", () => ({
    currentRepertoireDocument: mocks.currentRepertoireDocument,
}));
vi.mock("@/secondWindow/reveal", () => ({ revealInSecondWindow: () => false }));
vi.mock("./treeTabState", () => ({ treeTabState: mocks.treeTabState }));
vi.mock("./tabs", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./tabs")>()),
    createTab: mocks.createTab,
}));

const { dueTrainingTargetOf, openTreeTab, treeLandingOf } = await import("./openTreeTab");
const { buildDocument } = await vi.importActual<typeof import("@/state/repertoireDocument")>(
    "@/state/repertoireDocument",
);
const { createTreeStore } = await import("@/state/store/tree");
const { getBoardState, getNodeAtPath } = await import("./treeReducer");
const { fileWorkspaceKey } = await import("./pathCapabilities");

function repertoire(numGames: number): FileMetadata {
    return {
        type: "file",
        handle: { id: { id: "lines" }, kind: "fileWorkspace" },
        name: "Lines.pgn",
        numGames,
        // One file of each kind: a one-game file once tagged single-tree reads the same.
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
    };
}

function ready(games: number) {
    return {
        status: "ready" as const,
        revision: "r1",
        games: Array.from({ length: games }, () => ({})),
        complete: true,
        gameCount: games,
        tree: { root: {} },
    };
}

/** A store holding the workspace's tabs; `createTab` adds the new tab as the real one does. */
function workspace(options: { closing?: Set<string>; refuseActivation?: boolean } = {}) {
    let tabs: Tab[] = [];
    const set = vi.fn((atom: unknown, value?: unknown) => {
        if (atom === tabsAtom) tabs = value as Tab[];
        if (atom === activeTabAtom && options.refuseActivation) return false;
        return true;
    });
    const store = {
        get: vi.fn((atom: unknown) =>
            atom === tabsAtom
                ? tabs
                : atom === closingTabsAtom
                  ? (options.closing ?? new Set())
                  : // Every other read is a board layout, asked when Practice is selected.
                    { arrangement: defaultBoardArrangement(), tabsHidden: false },
        ),
        set,
    } as unknown as ReturnType<typeof getDefaultStore>;
    let next = 0;
    mocks.createTab.mockImplementation(
        async ({ gameOrigin, tab }: { gameOrigin: Tab["gameOrigin"]; tab: { name: string } }) => {
            const id = `tree-${++next}`;
            tabs = [...tabs, { value: id, type: "analysis", name: tab.name, gameOrigin }];
            return id;
        },
    );
    return {
        store,
        set,
        tabs: () => tabs,
        add: (tab: Tab) => {
            tabs = [...tabs, tab];
        },
    };
}

const opened: string[] = [];

beforeEach(() => {
    vi.clearAllMocks();
    mocks.treeTabState.mockResolvedValue(defaultTree());
});
afterEach(() => {
    opened.splice(0).forEach(removeFileFreshness);
});

test.each([1, 3])(
    "a %i-game repertoire opens one tree tab; a second open activates it",
    async (games) => {
        mocks.currentRepertoireDocument.mockResolvedValue(ready(games));
        const file = repertoire(games);
        const { store, set, tabs } = workspace();
        const landing = { path: [0], boardState: "after-e4" };

        const first = await openTreeTab(file, vi.fn(), { store, landing });
        expect(first).toBe("tree-1");
        opened.push("tree-1");
        expect(mocks.createTab).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                gameOrigin: { kind: "repertoireTree", file: { ...file, numGames: games } },
                tab: { name: "Lines", type: "analysis" },
            }),
        );
        expect(getFileFreshness("tree-1")).toMatchObject({
            state: "verified",
            verifiedRevision: "r1",
        });
        expect(set).toHaveBeenCalledWith(focusLandingFamily("tree-1"), landing);
        expect(set).toHaveBeenCalledWith(
            addRecentFileAtom,
            expect.objectContaining({ handle: file.handle }),
        );

        await expect(openTreeTab(file, vi.fn(), { store })).resolves.toBe("tree-1");
        expect(mocks.createTab).toHaveBeenCalledOnce();
        expect(set).toHaveBeenCalledWith(activeTabAtom, "tree-1");
        expect(tabs()).toHaveLength(1);
        expect(hasFileOpenInFlight(fileWorkspaceKey(file.handle))).toBe(false);
    },
);

test("two opens at once make one tab (CR-5)", async () => {
    let answer!: (value: ReturnType<typeof ready>) => void;
    mocks.currentRepertoireDocument.mockReturnValueOnce(
        new Promise((resolve) => {
            answer = resolve;
        }),
    );
    const file = repertoire(2);
    const { store, tabs } = workspace();
    const first = openTreeTab(file, vi.fn(), { store });
    const second = openTreeTab(file, vi.fn(), { store });
    await vi.waitFor(() => expect(mocks.currentRepertoireDocument).toHaveBeenCalledOnce());
    answer(ready(2));
    await expect(Promise.all([first, second])).resolves.toEqual(["tree-1", "tree-1"]);
    opened.push("tree-1");
    expect(mocks.createTab).toHaveBeenCalledOnce();
    expect(mocks.currentRepertoireDocument).toHaveBeenCalledOnce();
    expect(tabs()).toHaveLength(1);
});

test("opens waiting on a failed open still make one tab", async () => {
    mocks.currentRepertoireDocument
        .mockRejectedValueOnce(new Error("unreadable"))
        .mockResolvedValue(ready(2));
    const file = repertoire(2);
    const { store, tabs } = workspace();
    const results = await Promise.allSettled([
        openTreeTab(file, vi.fn(), { store }),
        openTreeTab(file, vi.fn(), { store }),
        openTreeTab(file, vi.fn(), { store }),
    ]);
    opened.push("tree-1");
    expect(results[0]).toMatchObject({ status: "rejected" });
    expect(results.slice(1)).toEqual([
        { status: "fulfilled", value: "tree-1" },
        { status: "fulfilled", value: "tree-1" },
    ]);
    expect(mocks.createTab).toHaveBeenCalledOnce();
    expect(tabs()).toHaveLength(1);
});

test("a file whose games give no tree opens unverified, for the gate to explain", async () => {
    mocks.currentRepertoireDocument.mockResolvedValue({ ...ready(1), tree: null });
    const { store } = workspace();
    await expect(openTreeTab(repertoire(1), vi.fn(), { store })).resolves.toBe("tree-1");
    opened.push("tree-1");
    expect(getFileFreshness("tree-1")).toMatchObject({ state: "unverified" });
});

test("a cancelled open makes no tab", async () => {
    const controller = new AbortController();
    mocks.currentRepertoireDocument.mockImplementation(async () => {
        controller.abort();
        return ready(1);
    });
    const { store } = workspace();
    await expect(
        openTreeTab(repertoire(1), vi.fn(), { store, signal: controller.signal }),
    ).rejects.toThrow(/Cancel/i);
    expect(mocks.createTab).not.toHaveBeenCalled();
});

test("an open whose signal is already aborted reads nothing", async () => {
    const { store } = workspace();
    const controller = new AbortController();
    controller.abort();
    await expect(
        openTreeTab(repertoire(1), vi.fn(), { store, signal: controller.signal }),
    ).rejects.toThrow(/Cancel/i);
    expect(mocks.currentRepertoireDocument).not.toHaveBeenCalled();
});

const treeTabOf = (value: string, file: FileMetadata): Tab => ({
    value,
    name: "Lines",
    type: "analysis",
    gameOrigin: { kind: "repertoireTree", file },
});

test("the tab opens for its owner on Practice, and keeps the file's whole game count past a bound", async () => {
    mocks.currentRepertoireDocument.mockResolvedValue({
        ...ready(0),
        complete: false,
        gameCount: 2001,
        tree: null,
    });
    const { store, set } = workspace();
    const file = repertoire(1990);
    await expect(
        openTreeTab(file, vi.fn(), { store, ownerId: "home", panel: "practice" }),
    ).resolves.toBe("tree-1");
    opened.push("tree-1");
    expect(mocks.createTab).toHaveBeenCalledWith(
        expect.objectContaining({
            ownerId: "home",
            gameOrigin: { kind: "repertoireTree", file: { ...file, numGames: 2001 } },
        }),
    );
    expect(set).toHaveBeenCalledWith(tabFamily("tree-1"), "practice");
});

test("an activation the workspace refuses opens nothing; a closing tab is not the file's tab", async () => {
    mocks.currentRepertoireDocument.mockResolvedValue(ready(1));
    const file = repertoire(1);
    const refusing = workspace({ refuseActivation: true });
    refusing.add(treeTabOf("open", file));
    await expect(openTreeTab(file, vi.fn(), { store: refusing.store })).resolves.toBeNull();
    expect(mocks.createTab).not.toHaveBeenCalled();
    expect(refusing.set).not.toHaveBeenCalledWith(addRecentFileAtom, expect.anything());

    const closing = workspace({ closing: new Set(["closing"]) });
    closing.add(treeTabOf("closing", file));
    await expect(openTreeTab(file, vi.fn(), { store: closing.store })).resolves.toBe("tree-1");
    opened.push("tree-1");
    expect(closing.set).not.toHaveBeenCalledWith(activeTabAtom, "closing");
});

test("a tree tab another path opened during the read is activated, not doubled", async () => {
    const file = repertoire(1);
    const { store, add, tabs } = workspace();
    mocks.currentRepertoireDocument.mockImplementation(async () => {
        add(treeTabOf("restored", file));
        return ready(1);
    });
    await expect(openTreeTab(file, vi.fn(), { store })).resolves.toBe("restored");
    expect(mocks.createTab).not.toHaveBeenCalled();
    expect(tabs()).toHaveLength(1);
});

test("a tab the workspace does not admit opens nothing and marks nothing", async () => {
    mocks.currentRepertoireDocument.mockResolvedValue(ready(1));
    const { store, set } = workspace();
    mocks.createTab.mockResolvedValueOnce(null);
    await expect(openTreeTab(repertoire(1), vi.fn(), { store })).resolves.toBeNull();
    expect(set).not.toHaveBeenCalledWith(addRecentFileAtom, expect.anything());
});

test("Home's due row trains in the tree, in the first due card's game, or in the tree when the file cannot be read whole", async () => {
    const game = (moves: string[], orientation: "white" | "black") => {
        const tree = createTreeStore();
        expect(tree.getState().makeMoves({ payload: moves }).success).toBe(true);
        const state = tree.getState();
        return { ...state, headers: { ...state.headers, orientation } };
    };
    const white = game(["e4", "e5", "Nf3"], "white");
    const whiteToo = game(["d4", "d5"], "white");
    const black = game(["c4", "e5"], "black");
    const document = buildDocument(
        "r1",
        [white, whiteToo, black].map((tree, index) => ({
            index,
            stamp: `s${index}`,
            parsed: { tree, losses: [] },
        })),
        null,
    );
    mocks.currentRepertoireDocument.mockResolvedValue(document);
    const { buildFromTree } = await import("@/components/files/opening");
    const due = (positions: ReturnType<typeof buildFromTree>) =>
        positions.map((position) => ({
            ...position,
            card: { ...position.card, reps: 1, due: new Date(Date.now() - 60_000) },
        }));
    const blackCards = due(buildFromTree(black.root, "black", []));
    await expect(dueTrainingTargetOf(repertoire(3), blackCards)).resolves.toBe(2);
    const treeCards = due(buildFromTree(white.root, "white", []));
    await expect(dueTrainingTargetOf(repertoire(3), treeCards)).resolves.toBe("tree");
    // Nothing due with a game: the tree. A document stopped by a bound: the tree, whose gate explains.
    await expect(dueTrainingTargetOf(repertoire(3), [])).resolves.toBe("tree");
    mocks.currentRepertoireDocument.mockResolvedValue({ ...document, complete: false });
    await expect(dueTrainingTargetOf(repertoire(3), blackCards)).resolves.toBe("tree");
});

test("a position the tree reaches twice lands where the tree goes on from it", async () => {
    // 1. d4 d5 2. c4 e6 3. Nc3 Nf6 ends; 1. c4 e6 2. Nc3 d5 3. d4 Nf6 4. Bg5 goes on.
    const tree = createTreeStore();
    expect(
        tree.getState().makeMoves({ payload: ["d4", "d5", "c4", "e6", "Nc3", "Nf6"] }).success,
    ).toBe(true);
    tree.getState().goToStart();
    expect(
        tree.getState().makeMoves({ payload: ["c4", "e6", "Nc3", "d5", "d4", "Nf6", "Bg5"] })
            .success,
    ).toBe(true);
    const state = tree.getState();
    const shared = getBoardState(getNodeAtPath(state.root, [0, 0, 0, 0, 0, 0]).fen);
    mocks.currentRepertoireDocument.mockResolvedValue({ ...ready(2), color: "white", tree: state });
    await expect(treeLandingOf(repertoire(2), shared, "white")).resolves.toEqual({
        path: [1, 0, 0, 0, 0, 0],
        boardState: shared,
    });
});

test("a document that cannot be read is the open's error", async () => {
    const error = new Error("unreadable");
    mocks.currentRepertoireDocument.mockResolvedValue({ status: "unavailable", error });
    const { store } = workspace();
    await expect(openTreeTab(repertoire(1), vi.fn(), { store })).rejects.toBe(error);
    expect(mocks.createTab).not.toHaveBeenCalled();
});

test("the tree tab shows a position its merged tree holds for the repertoire's colour", async () => {
    const store = createTreeStore();
    expect(store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
    const tree = store.getState();
    const afterE5 = getBoardState(getNodeAtPath(tree.root, [0, 0]).fen);
    mocks.currentRepertoireDocument.mockResolvedValue({ ...ready(1), color: "white", tree });
    await expect(treeLandingOf(repertoire(1), afterE5, "white")).resolves.toEqual({
        path: [0, 0],
        boardState: afterE5,
    });
    // The other side, a position the tree lacks, no tree or an unreadable file: the game.
    await expect(treeLandingOf(repertoire(1), afterE5, "black")).resolves.toBeNull();
    await expect(treeLandingOf(repertoire(1), "absent", "white")).resolves.toBeNull();
    mocks.currentRepertoireDocument.mockResolvedValue({ ...ready(1), color: "white", tree: null });
    await expect(treeLandingOf(repertoire(1), afterE5, "white")).resolves.toBeNull();
    mocks.currentRepertoireDocument.mockRejectedValue(new Error("unreadable"));
    await expect(treeLandingOf(repertoire(1), afterE5, "white")).resolves.toBeNull();
});

test("a background open finds or makes the tree tab without activating it", async () => {
    mocks.currentRepertoireDocument.mockResolvedValue(ready(2));
    const file = repertoire(2);
    const { store, set } = workspace();
    const landing = { path: [0], boardState: "after-e4" };
    const options = { store, background: true, landing };
    await expect(openTreeTab(file, vi.fn(), options)).resolves.toBe("tree-1");
    opened.push("tree-1");
    expect(mocks.createTab).toHaveBeenCalledWith(
        expect.objectContaining({ background: true, landing }),
    );
    await expect(openTreeTab(file, vi.fn(), options)).resolves.toBe("tree-1");
    expect(mocks.createTab).toHaveBeenCalledOnce();
    expect(set).not.toHaveBeenCalledWith(activeTabAtom, expect.anything());
});
