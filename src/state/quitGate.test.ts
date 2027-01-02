import { afterEach, beforeEach, expect, test, vi } from "vitest";
import i18n from "@/i18n";
import capabilityText from "../../src-tauri/capabilities/main.json?raw";
import { getFileFreshness, removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import { tabStorage, TREE_STORAGE_VERSION } from "@/state/store/tabStorage";
import { closeTreeStore, createTreeStore, getCachedTreeStore } from "@/state/store/tree";
import type { Tab } from "@/state/workspaceTypes";
import type { SaveResult } from "@/utils/tabs";
import { defaultTree } from "@/utils/treeReducer";
import { serializeStorageValue } from "@/state/store/debouncedStorage";
import {
    cancelQuitGate,
    countUnsavedGames,
    createCloseRequestedHandler,
    isQuitGateInProgress,
    quitWithoutSaving,
    EXIT_DRAIN_MS,
    registerExitDrain,
    registerQuitCloseListener,
    resetQuitGateForTests,
    runQuitGate,
    saveAndQuit,
    scanBlockingTabs,
    scanQuitBlockingTabs,
    settleBeforeExit,
    type QuitGateHost,
    type TabInspection,
} from "./quitGate";

vi.mock("@/platform/native", () => ({
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
}));

const owned = new Set<string>();

test("ChessRiddle-source puzzle tabs inspect their normal tree and block if unreadable", () => {
    const inspect = vi.fn(() => {
        throw new Error("tree unreadable");
    });
    expect(
        scanBlockingTabs(
            [
                {
                    value: crypto.randomUUID(),
                    name: "Home.PuzzleTraining",
                    type: "puzzles",
                    puzzleSource: "chessriddle",
                    gameOrigin: { kind: "none" },
                },
            ],
            {
                getCachedTreeStore: inspect,
                inspectTree: inspect,
                getStatus: inspect,
                getFileFreshness: inspect,
            },
        ),
    ).toEqual([expect.objectContaining({ uninspectable: true })]);
    expect(inspect).toHaveBeenCalledOnce();
});

function uuid(): string {
    const id = crypto.randomUUID();
    owned.add(id);
    return id;
}

const fileMetadata = {
    type: "file" as const,
    handle: { id: { id: "games" }, kind: "fileWorkspace" as const },
    name: "games.pgn",
    numGames: 1,
    metadata: { type: "game" as const, tags: [] },
    lastModified: 1,
};

function tab(partial: Partial<Tab> & Pick<Tab, "value" | "type">): Tab {
    return {
        name: partial.name ?? partial.value,
        gameOrigin: partial.gameOrigin ?? { kind: "none" },
        ...partial,
    };
}

function fileOrigin(): Tab["gameOrigin"] {
    return { kind: "file", file: fileMetadata, gameNumber: 0 };
}

function databaseOrigin(): Tab["gameOrigin"] {
    return { kind: "database", database: { id: { id: "db" }, kind: "database" }, gameId: 1 };
}

function draftOrigin(): Tab["gameOrigin"] {
    return { kind: "databaseDraft", database: { id: { id: "db" }, kind: "database" } };
}

function seedStoredTree(id: string, dirty: boolean, legacy = false) {
    const tree = defaultTree();
    tree.dirty = dirty;
    const envelope = { version: legacy ? 0 : TREE_STORAGE_VERSION, state: tree };
    sessionStorage.setItem(id, legacy ? JSON.stringify(envelope) : serializeStorageValue(envelope));
}

function host(overrides: Partial<QuitGateHost> = {}) {
    return {
        getTabs: () => [] as readonly Tab[],
        openDialog: vi.fn(() => true),
        destroyWindow: vi.fn(async () => undefined),
        exitProcess: vi.fn((_code: number) => undefined),
        saveTab: vi.fn(async (_tab: Tab): Promise<SaveResult> => "cancelled"),
        notify: vi.fn((_error: unknown) => undefined),
        log: vi.fn(async (_message: string) => undefined),
        warn: vi.fn((_message: string) => undefined),
        ...overrides,
    };
}

beforeEach(() => {
    resetQuitGateForTests();
    sessionStorage.clear();
});

afterEach(() => {
    for (const id of owned) {
        closeTreeStore(id);
        removeFileFreshness(id);
    }
    owned.clear();
    sessionStorage.clear();
    resetQuitGateForTests();
});

test("dirty file, database, draft, and origin-none analysis tabs block", () => {
    const fileId = uuid();
    const dbId = uuid();
    const draftId = uuid();
    const analysisId = uuid();
    seedStoredTree(fileId, true);
    seedStoredTree(dbId, true);
    seedStoredTree(draftId, true);
    seedStoredTree(analysisId, true);
    expect(
        scanBlockingTabs([
            tab({ value: fileId, type: "analysis", gameOrigin: fileOrigin() }),
            tab({ value: dbId, type: "analysis", gameOrigin: databaseOrigin() }),
            tab({ value: draftId, type: "analysis", gameOrigin: draftOrigin() }),
            tab({ value: analysisId, type: "analysis", gameOrigin: { kind: "none" } }),
        ]).map((item) => item.value),
    ).toEqual([fileId, dbId, draftId, analysisId]);
});

test("a dirty file-origin play tab blocks", () => {
    const id = uuid();
    seedStoredTree(id, true);
    expect(scanBlockingTabs([tab({ value: id, type: "play", gameOrigin: fileOrigin() })])).toEqual([
        { value: id, name: id, uninspectable: false },
    ]);
});

test("dirty origin-none play and puzzle tabs do not block", () => {
    const playId = uuid();
    const puzzleId = uuid();
    seedStoredTree(playId, true);
    seedStoredTree(puzzleId, true);
    expect(
        scanBlockingTabs([
            tab({ value: playId, type: "play" }),
            tab({ value: puzzleId, type: "puzzles" }),
        ]),
    ).toEqual([]);
});

test.each(["endgames", "coordinates", "training"] as const)(
    "%s: the tab owns no tree and never blocks, even over unreadable storage",
    (type) => {
        const id = uuid();
        sessionStorage.setItem(id, "not a tree");
        expect(scanBlockingTabs([tab({ value: id, type })])).toEqual([]);
    },
);

test("an unreadable origin-none play tab blocks", () => {
    const id = uuid();
    sessionStorage.setItem(id, "not a tree");
    expect(scanBlockingTabs([tab({ value: id, type: "play" })])).toEqual([
        { value: id, name: id, uninspectable: true },
    ]);
});

test("clean covered tabs do not block", () => {
    const id = uuid();
    seedStoredTree(id, false);
    expect(
        scanBlockingTabs([tab({ value: id, type: "analysis", gameOrigin: fileOrigin() })]),
    ).toEqual([]);
});

test.each(["conflict", "unavailable"] as const)(
    "covered file tab in freshness %s blocks when dirty is false",
    (state) => {
        const id = uuid();
        seedStoredTree(id, false);
        setFileFreshness(id, state);
        expect(
            scanBlockingTabs([tab({ value: id, type: "analysis", gameOrigin: fileOrigin() })]),
        ).toEqual([{ value: id, name: id, uninspectable: false }]);
    },
);

test("a clean repertoire tree tab in conflict blocks like a file tab (f-20261212-08)", () => {
    const id = uuid();
    seedStoredTree(id, false);
    setFileFreshness(id, "conflict");
    expect(
        scanBlockingTabs([
            tab({
                value: id,
                type: "analysis",
                gameOrigin: { kind: "repertoireTree", file: fileMetadata },
            }),
        ]),
    ).toEqual([{ value: id, name: id, uninspectable: false }]);
});

test("counts unsaved and unchecked games, not a file that only changed on disk", () => {
    const dirtyId = uuid();
    const conflictId = uuid();
    const uncheckedId = uuid();
    seedStoredTree(dirtyId, true);
    seedStoredTree(conflictId, false);
    setFileFreshness(conflictId, "conflict");
    sessionStorage.setItem(uncheckedId, "{");
    const tabs = [dirtyId, conflictId, uncheckedId].map((value) =>
        tab({ value, type: "analysis", gameOrigin: fileOrigin() }),
    );
    expect(scanBlockingTabs(tabs)).toHaveLength(3);
    expect(countUnsavedGames(tabs)).toEqual({ unsaved: 1, unchecked: 1 });
});

test("cached unreadable storage blocks even when the store is clean", () => {
    const id = uuid();
    sessionStorage.setItem(id, "not a tree");
    const store = createTreeStore(id);
    expect(store.getState().dirty).toBe(false);
    expect(tabStorage.getStatus(id).kind).toBe("unreadable");
    expect(scanBlockingTabs([tab({ value: id, type: "analysis" })])).toEqual([
        { value: id, name: id, uninspectable: true },
    ]);
});

test("cached unavailable storage blocks even when the store is clean", () => {
    const id = uuid();
    const store = createTreeStore(id);
    expect(store.getState().dirty).toBe(false);
    const inspection: TabInspection = {
        getCachedTreeStore,
        inspectTree: (tabId, requireExisting) => tabStorage.inspectTree(tabId, requireExisting),
        getStatus: () => ({ kind: "unavailable", error: new Error("refused") }),
        getFileFreshness,
    };
    expect(scanBlockingTabs([tab({ value: id, type: "analysis" })], inspection)).toEqual([
        { value: id, name: id, uninspectable: true },
    ]);
});

test.each(["unreadable", "unavailable"] as const)("uncached %s storage blocks", (kind) => {
    const id = uuid();
    if (kind === "unreadable") sessionStorage.setItem(id, "not a tree");
    const inspection: TabInspection = {
        getCachedTreeStore,
        inspectTree: () =>
            kind === "unreadable"
                ? { kind: "unreadable", rawValue: "not a tree" }
                : { kind: "unavailable", error: new Error("refused") },
        getStatus: (tabId) => tabStorage.getStatus(tabId),
        getFileFreshness,
    };
    expect(scanBlockingTabs([tab({ value: id, type: "puzzles" })], inspection)).toEqual([
        { value: id, name: id, uninspectable: true },
    ]);
    expect(getCachedTreeStore(id)).toBeUndefined();
});

test("a never-mounted retargeted tab with a missing tree key is unavailable", () => {
    const value = uuid();
    const treeKey = uuid();
    const found = scanBlockingTabs([
        tab({ value, treeKey, type: "analysis", gameOrigin: fileOrigin() }),
    ]);
    expect(found).toEqual([{ value, name: value, uninspectable: true }]);
    expect(tabStorage.getStatus(treeKey).kind).toBe("not-read");
    expect(getCachedTreeStore(value)).toBeUndefined();
});

test("an inspection that throws blocks the tab as uninspectable", () => {
    const id = uuid();
    const inspection: TabInspection = {
        getCachedTreeStore: () => {
            throw new Error("inspect failed");
        },
        inspectTree: () => {
            throw new Error("inspect failed");
        },
        getStatus: () => ({ kind: "not-read" }),
        getFileFreshness,
    };
    expect(scanBlockingTabs([tab({ value: id, type: "play" })], inspection)).toEqual([
        { value: id, name: id, uninspectable: true },
    ]);
});

test("a per-tab inspection throw logs that tab's id", () => {
    const id = uuid();
    const warn = vi.fn();
    const inspection: TabInspection = {
        getCachedTreeStore: () => {
            throw new Error("inspect failed");
        },
        inspectTree: () => {
            throw new Error("inspect failed");
        },
        getStatus: () => ({ kind: "not-read" }),
        getFileFreshness,
        warn,
    };
    expect(scanBlockingTabs([tab({ value: id, type: "play" })], inspection)).toEqual([
        { value: id, name: id, uninspectable: true },
    ]);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).toBe(
        `Could not inspect tab ${id} for unsaved changes: inspect failed`,
    );
});

test("new tabs never block", () => {
    const id = uuid();
    seedStoredTree(id, true);
    sessionStorage.setItem(id, "not a tree");
    setFileFreshness(id, "conflict");
    expect(scanBlockingTabs([tab({ value: id, type: "new", gameOrigin: fileOrigin() })])).toEqual(
        [],
    );
});

test("scan is read-only: cached store, bytes, status, and freshness stay put", () => {
    const cachedId = uuid();
    const legacyId = uuid();
    const unreadId = uuid();
    const ownerId = uuid();
    const treeKey = uuid();
    const store = createTreeStore(cachedId);
    store.setState({ dirty: true });
    const cachedObject = getCachedTreeStore(cachedId);
    seedStoredTree(legacyId, true, true);
    const legacyBytes = sessionStorage.getItem(legacyId);
    seedStoredTree(unreadId, true);
    expect(tabStorage.getStatus(unreadId).kind).toBe("not-read");
    seedStoredTree(treeKey, false);
    setFileFreshness(ownerId, "conflict");
    const freshness = getFileFreshness(ownerId);
    const unreadStatus = tabStorage.getStatus(unreadId);
    const cachedStatus = tabStorage.getStatus(cachedId);

    const found = scanBlockingTabs([
        tab({ value: cachedId, type: "analysis", gameOrigin: fileOrigin() }),
        tab({ value: legacyId, type: "analysis", gameOrigin: fileOrigin() }),
        tab({ value: unreadId, type: "analysis", gameOrigin: fileOrigin() }),
        tab({
            value: ownerId,
            treeKey,
            type: "analysis",
            gameOrigin: fileOrigin(),
        }),
    ]);

    expect(found.map((item) => item.value).sort()).toEqual(
        [cachedId, legacyId, unreadId, ownerId].sort(),
    );
    expect(getCachedTreeStore(cachedId)).toBe(cachedObject);
    expect(sessionStorage.getItem(legacyId)).toBe(legacyBytes);
    expect(tabStorage.getStatus(unreadId)).toEqual(unreadStatus);
    expect(tabStorage.getStatus(cachedId)).toEqual(cachedStatus);
    expect(getFileFreshness(ownerId)).toEqual(freshness);
    expect(getCachedTreeStore(ownerId)).toBeUndefined();
});

test("clean tabs destroy once with no dialog", async () => {
    const gate = host({ getTabs: () => [tab({ value: uuid(), type: "new" })] });
    await runQuitGate(gate);
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
    expect(gate.openDialog).not.toHaveBeenCalled();
    expect(gate.exitProcess).not.toHaveBeenCalled();
    expect(isQuitGateInProgress()).toBe(false);
});

test("Quit without saving destroys exactly once while destroy is pending", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
        release = resolve;
    });
    const id = uuid();
    seedStoredTree(id, true);
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        destroyWindow: vi.fn(() => pending),
    });
    await runQuitGate(gate);
    expect(isQuitGateInProgress()).toBe(true);
    const first = quitWithoutSaving();
    const second = quitWithoutSaving();
    await vi.waitFor(() => expect(gate.destroyWindow).toHaveBeenCalledOnce());
    expect(isQuitGateInProgress()).toBe(true);
    release();
    await Promise.all([first, second]);
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
    expect(isQuitGateInProgress()).toBe(false);
});

function markStoredTreeSaved(id: string) {
    seedStoredTree(id, false);
    return "saved" as const;
}

test("Save and quit saves every dirty tab in order, then destroys once", async () => {
    const first = uuid();
    const second = uuid();
    seedStoredTree(first, true);
    seedStoredTree(second, true);
    const tabs = [
        tab({ value: first, type: "analysis" }),
        tab({ value: uuid(), type: "new" }),
        tab({ value: second, type: "analysis", gameOrigin: draftOrigin() }),
    ];
    const saveTab = vi.fn(async (saved: Tab) => markStoredTreeSaved(saved.value));
    const gate = host({ getTabs: () => tabs, saveTab });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toEqual({ kind: "quit" });
    expect(saveTab.mock.calls.map(([saved]) => saved.value)).toEqual([first, second]);
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
    expect(gate.openDialog).toHaveBeenCalledOnce();
    expect(isQuitGateInProgress()).toBe(false);
});

test("Save and quit stops at the first failed save, keeps earlier saves, and refreshes the list", async () => {
    const translate = vi
        .spyOn(i18n, "t")
        .mockImplementation(((key: string) => key) as typeof i18n.t);
    const first = uuid();
    const second = uuid();
    const third = uuid();
    for (const id of [first, second, third]) seedStoredTree(id, true);
    const tabs = [first, second, third].map((value) => tab({ value, type: "analysis" }));
    const saveTab = vi.fn(async (saved: Tab) =>
        saved.value === second
            ? {
                  status: "failed" as const,
                  error: {
                      category: "unexpected" as const,
                      backendCategory: "io" as const,
                      message: "I/O failure",
                  },
              }
            : markStoredTreeSaved(saved.value),
    );
    const gate = host({ getTabs: () => tabs, saveTab });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toEqual({
        kind: "blocked",
        tab: { value: second, name: second, uninspectable: false },
        reason: "failed",
        message: "Common.ConfirmationError.unexpected",
    });
    expect(saveTab).toHaveBeenCalledTimes(2);
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    expect(gate.openDialog).toHaveBeenLastCalledWith({
        failClosed: false,
        tabs: [second, third].map((value) => ({ value, name: value, uninspectable: false })),
    });
    expect(isQuitGateInProgress()).toBe(true);
    translate.mockRestore();
});

test.each([
    ["cancelled", { kind: "cancelled" }],
    ["conflict", { kind: "blocked", reason: "attention" }],
    ["superseded", { kind: "blocked", reason: "superseded" }],
] as const)("Save and quit does not quit after a %s save", async (result, outcome) => {
    const id = uuid();
    seedStoredTree(id, true);
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        saveTab: vi.fn(async () => result),
    });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toMatchObject(outcome);
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    expect(isQuitGateInProgress()).toBe(true);
});

test("Save and quit leaves a clean conflicted file tab blocking and never saves over it", async () => {
    const dirty = uuid();
    const conflicted = uuid();
    seedStoredTree(dirty, true);
    seedStoredTree(conflicted, false);
    setFileFreshness(conflicted, "conflict");
    const saveTab = vi.fn(async (saved: Tab) => markStoredTreeSaved(saved.value));
    const gate = host({
        getTabs: () => [
            tab({ value: dirty, type: "analysis" }),
            tab({ value: conflicted, type: "analysis", gameOrigin: fileOrigin() }),
        ],
        saveTab,
    });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toEqual({
        kind: "blocked",
        tab: { value: conflicted, name: conflicted, uninspectable: false },
        reason: "attention",
    });
    expect(saveTab.mock.calls.map(([saved]) => saved.value)).toEqual([dirty]);
    expect(gate.destroyWindow).not.toHaveBeenCalled();
});

test("a pending Save and quit ignores cancel, discard and a second submission", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    let finish!: (result: "saved") => void;
    const saveTab = vi.fn(
        () =>
            new Promise<"saved">((resolve) => {
                finish = resolve;
            }),
    );
    const gate = host({ getTabs: () => [tab({ value: id, type: "analysis" })], saveTab });
    await runQuitGate(gate);
    const pending = saveAndQuit();
    await expect(saveAndQuit()).resolves.toEqual({ kind: "cancelled" });
    cancelQuitGate();
    await quitWithoutSaving();
    expect(isQuitGateInProgress()).toBe(true);
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    finish(markStoredTreeSaved(id));
    await expect(pending).resolves.toEqual({ kind: "quit" });
    expect(saveTab).toHaveBeenCalledOnce();
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
});

test("a save that throws rejects, warns, refreshes the list and releases the save lock", async () => {
    const saved = uuid();
    const broken = uuid();
    seedStoredTree(saved, true);
    seedStoredTree(broken, true);
    const saveTab = vi.fn(async (tab: Tab) => {
        if (tab.value === broken) throw new Error("picker crashed");
        return markStoredTreeSaved(tab.value);
    });
    const gate = host({
        getTabs: () => [saved, broken].map((value) => tab({ value, type: "analysis" })),
        saveTab,
    });
    await runQuitGate(gate);
    await expect(saveAndQuit()).rejects.toThrow("picker crashed");
    expect(gate.warn).toHaveBeenCalledWith("Save and quit stopped: picker crashed");
    expect(gate.openDialog).toHaveBeenLastCalledWith({
        failClosed: false,
        tabs: [{ value: broken, name: broken, uninspectable: false }],
    });
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    // The lock is released: discard still works after the failure.
    await quitWithoutSaving();
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
});

test("a dialog refresh that throws after a blocked save is logged, not raised", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    const openDialog = vi
        .fn<QuitGateHost["openDialog"]>()
        .mockReturnValueOnce(true)
        .mockImplementation(() => {
            throw new Error("render failed");
        });
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        saveTab: vi.fn(async () => "conflict" as const),
        openDialog,
    });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toMatchObject({ kind: "blocked", reason: "attention" });
    expect(gate.warn).toHaveBeenCalledWith(
        "Quit dialog could not be refreshed after Save and quit: render failed",
    );
});

test("a tab still dirty after a reported save is attempted once and blocks the quit", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    const saveTab = vi.fn(async () => "saved" as const);
    const gate = host({ getTabs: () => [tab({ value: id, type: "analysis" })], saveTab });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toEqual({
        kind: "blocked",
        tab: { value: id, name: id, uninspectable: false },
        reason: "attention",
    });
    expect(saveTab).toHaveBeenCalledOnce();
    expect(gate.destroyWindow).not.toHaveBeenCalled();
});

test("each save receives the tab as the live workspace holds it after earlier saves", async () => {
    const first = uuid();
    const second = uuid();
    seedStoredTree(first, true);
    seedStoredTree(second, true);
    let tabs = [first, second].map((value) => tab({ value, type: "analysis" }));
    const saveTab = vi.fn(async (saved: Tab) => {
        // Saving the first tab rebinds the second, as appending to a shared file does.
        if (saved.value === first)
            tabs = [tabs[0]!, { ...tabs[1]!, name: "rebound", gameOrigin: fileOrigin() }];
        return markStoredTreeSaved(saved.value);
    });
    const gate = host({ getTabs: () => tabs, saveTab });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toEqual({ kind: "quit" });
    expect(saveTab.mock.calls[1]?.[0]).toMatchObject({ name: "rebound", gameOrigin: fileOrigin() });
});

test("blocking tabs request a dialog and do not destroy", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
    });
    await runQuitGate(gate);
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    expect(gate.openDialog).toHaveBeenCalledExactlyOnceWith({
        failClosed: false,
        tabs: [{ value: id, name: id, uninspectable: false }],
    });
    expect(isQuitGateInProgress()).toBe(true);
    cancelQuitGate();
    expect(isQuitGateInProgress()).toBe(false);
});

test("an outer scan throw logs without another tab's id", async () => {
    const otherId = uuid();
    const warn = vi.fn((_message: string) => undefined);
    const gate = host({
        getTabs: () => {
            throw new Error("scan exploded");
        },
        warn,
    });
    await runQuitGate(gate);
    expect(gate.openDialog).toHaveBeenCalledExactlyOnceWith({ failClosed: true, tabs: [] });
    const messages = warn.mock.calls.map((call) => String(call[0]));
    expect(messages.some((message) => message.includes("scan exploded"))).toBe(true);
    expect(messages.join("\n")).not.toContain(otherId);
});

test("a scan throw opens a fail-closed dialog, holds the latch, and ignores File → Exit", async () => {
    const gate = host({
        getTabs: () => {
            throw new Error("scan exploded");
        },
    });
    await runQuitGate(gate);
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    expect(gate.openDialog).toHaveBeenCalledExactlyOnceWith({ failClosed: true, tabs: [] });
    expect(gate.warn).toHaveBeenCalled();
    expect(isQuitGateInProgress()).toBe(true);
    await runQuitGate(gate);
    expect(gate.openDialog).toHaveBeenCalledOnce();
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    expect(gate.exitProcess).not.toHaveBeenCalled();
    cancelQuitGate();
    expect(isQuitGateInProgress()).toBe(false);
});

test("a non-scan exception opens a fail-closed dialog and holds the latch", async () => {
    const gate = host({
        getTabs: () => {
            throw new Error("tabs exploded");
        },
    });
    await runQuitGate(gate);
    expect(gate.openDialog).toHaveBeenCalledExactlyOnceWith({ failClosed: true, tabs: [] });
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    expect(isQuitGateInProgress()).toBe(true);
    await quitWithoutSaving();
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
    expect(isQuitGateInProgress()).toBe(false);
});

test("a fail-closed dialog that cannot open logs and releases the latch", async () => {
    const gate = host({
        getTabs: () => {
            throw new Error("tabs exploded");
        },
        openDialog: vi.fn(() => false),
    });
    await runQuitGate(gate);
    expect(gate.warn).toHaveBeenCalled();
    expect(isQuitGateInProgress()).toBe(false);
    const retry = host({ getTabs: () => [tab({ value: uuid(), type: "new" })] });
    await runQuitGate(retry);
    expect(retry.destroyWindow).toHaveBeenCalledOnce();
});

test("destroy rejection notifies, awaits the log, then exits", async () => {
    const order: string[] = [];
    const gate = host({
        getTabs: () => [tab({ value: uuid(), type: "new" })],
        destroyWindow: vi.fn(async () => {
            throw new Error("destroy refused");
        }),
        log: vi.fn(async () => {
            await Promise.resolve();
            order.push("log");
        }),
        exitProcess: vi.fn(() => {
            order.push("exit");
        }),
    });
    await runQuitGate(gate);
    expect(gate.notify).toHaveBeenCalledOnce();
    expect(gate.log).toHaveBeenCalledOnce();
    expect(gate.exitProcess).toHaveBeenCalledExactlyOnceWith(0);
    expect(order).toEqual(["log", "exit"]);
    expect(isQuitGateInProgress()).toBe(false);
});

test("notify throwing on destroy rejection still logs and exits", async () => {
    const gate = host({
        getTabs: () => [tab({ value: uuid(), type: "new" })],
        destroyWindow: vi.fn(async () => {
            throw new Error("destroy refused");
        }),
        notify: vi.fn(() => {
            throw new Error("notify refused");
        }),
    });
    await runQuitGate(gate);
    expect(gate.notify).toHaveBeenCalledOnce();
    expect(gate.log).toHaveBeenCalledOnce();
    expect(gate.exitProcess).toHaveBeenCalledExactlyOnceWith(0);
    expect(isQuitGateInProgress()).toBe(false);
});

test("cancel while destroy is pending is a no-op; later rejection still exits once", async () => {
    let rejectDestroy!: (error: Error) => void;
    const pending = new Promise<void>((_, reject) => {
        rejectDestroy = reject;
    });
    const id = uuid();
    seedStoredTree(id, true);
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        destroyWindow: vi.fn(() => pending),
    });
    await runQuitGate(gate);
    expect(gate.openDialog).toHaveBeenCalledOnce();
    const quitting = quitWithoutSaving();
    expect(isQuitGateInProgress()).toBe(true);
    cancelQuitGate();
    expect(isQuitGateInProgress()).toBe(true);
    await runQuitGate(gate);
    expect(gate.openDialog).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(gate.destroyWindow).toHaveBeenCalledOnce());
    rejectDestroy(new Error("destroy refused"));
    await quitting;
    expect(gate.exitProcess).toHaveBeenCalledExactlyOnceWith(0);
    expect(isQuitGateInProgress()).toBe(false);
});

test("a second entry while running or open is a total no-op", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
        release = resolve;
    });
    const gate = host({
        getTabs: () => [tab({ value: uuid(), type: "new" })],
        destroyWindow: vi.fn(() => pending),
    });
    const first = runQuitGate(gate);
    await Promise.resolve();
    expect(isQuitGateInProgress()).toBe(true);
    await runQuitGate(gate);
    expect(gate.openDialog).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(gate.destroyWindow).toHaveBeenCalledOnce());
    release();
    await first;
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
    expect(gate.exitProcess).not.toHaveBeenCalled();

    const id = uuid();
    seedStoredTree(id, true);
    const dialog = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
    });
    await runQuitGate(dialog);
    expect(dialog.openDialog).toHaveBeenCalledOnce();
    await runQuitGate(dialog);
    expect(dialog.openDialog).toHaveBeenCalledOnce();
    expect(dialog.destroyWindow).not.toHaveBeenCalled();
    expect(dialog.exitProcess).not.toHaveBeenCalled();
});

test("the close-request handler calls preventDefault before its first await", async () => {
    const order: string[] = [];
    const runGate = vi.fn(async () => {
        order.push("gate");
        await Promise.resolve();
    });
    const handler = createCloseRequestedHandler(runGate);
    await handler({
        preventDefault: () => {
            order.push("prevent");
        },
    });
    expect(order).toEqual(["prevent", "gate"]);
});

test("every close-request delivery prevents default, including while open, on scan throw, and on gate exception", async () => {
    const prevent = vi.fn();
    const handler = createCloseRequestedHandler(() =>
        runQuitGate(
            host({
                getTabs: () => {
                    throw new Error("scan exploded");
                },
            }),
        ),
    );
    await handler({ preventDefault: prevent });
    expect(prevent).toHaveBeenCalledOnce();
    expect(isQuitGateInProgress()).toBe(true);
    await handler({ preventDefault: prevent });
    expect(prevent).toHaveBeenCalledTimes(2);

    resetQuitGateForTests();
    const throwing = createCloseRequestedHandler(async () => {
        throw new Error("gate exploded");
    });
    await throwing({ preventDefault: prevent });
    expect(prevent).toHaveBeenCalledTimes(3);
});

test("registers exactly one listener, unlistens on unmount, and unlistens if unmounted before settle", async () => {
    const unlisten = vi.fn();
    let resolve!: (value: () => void) => void;
    const pending = new Promise<() => void>((done) => {
        resolve = done;
    });
    const subscribe = vi.fn(() => pending);
    const stop = registerQuitCloseListener({
        subscribe,
        onCloseRequested: () => undefined,
        notify: vi.fn(),
        warn: vi.fn(),
        failureMessage: "listener failed",
    });
    expect(subscribe).toHaveBeenCalledOnce();
    stop();
    resolve(unlisten);
    await pending;
    await Promise.resolve();
    expect(unlisten).toHaveBeenCalledOnce();

    const settled = vi.fn();
    const stopSettled = registerQuitCloseListener({
        subscribe: async () => settled,
        onCloseRequested: () => undefined,
        notify: vi.fn(),
        warn: vi.fn(),
        failureMessage: "listener failed",
    });
    await Promise.resolve();
    stopSettled();
    expect(settled).toHaveBeenCalledOnce();
});

test("listener registration failure notifies once with the specific message", async () => {
    const notify = vi.fn();
    const warn = vi.fn();
    registerQuitCloseListener({
        subscribe: async () => {
            throw new Error("native refused");
        },
        onCloseRequested: () => undefined,
        notify,
        warn,
        failureMessage: "Closing the window will not ask",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
    expect((notify.mock.calls[0]![0] as Error).message).toBe("Closing the window will not ask");
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]![0])).toContain("Closing the window will not ask");
});

test("main capability grants window destroy", () => {
    const capability = JSON.parse(capabilityText) as { permissions: string[] };
    expect(capability.permissions).toContain("core:window:allow-destroy");
});

function recovery(confirmed: readonly string[], drain = vi.fn(async () => ({ finished: true }))) {
    return { drain, isConfirmed: (tabId: string) => confirmed.includes(tabId) };
}

test("a dirty tab with a confirmed recovery copy quits without a dialog", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    const tabs = [tab({ value: id, type: "analysis" })];
    const copies = recovery([id]);
    const gate = host({ getTabs: () => tabs, recovery: copies });
    await runQuitGate(gate);
    // Once before the scan, once for what the page writes as it closes.
    expect(copies.drain).toHaveBeenCalledTimes(2);
    expect(gate.openDialog).not.toHaveBeenCalled();
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
});

test("an unconfirmed recovery copy still shows the dialog", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        recovery: recovery([]),
    });
    await runQuitGate(gate);
    expect(gate.openDialog).toHaveBeenCalledWith({
        failClosed: false,
        tabs: [{ value: id, name: id, uninspectable: false }],
    });
    expect(gate.destroyWindow).not.toHaveBeenCalled();
});

test("a thrown recovery drain fails closed", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        recovery: recovery(
            [id],
            vi.fn(async () => Promise.reject(new Error("drain failed"))),
        ),
    });
    await runQuitGate(gate);
    expect(gate.openDialog).toHaveBeenCalledWith({ failClosed: true, tabs: [] });
    expect(gate.destroyWindow).not.toHaveBeenCalled();
});

test("a confirmed file tab in conflict or unavailable does not block quitting, while file guards and unconfirmed tabs still block", () => {
    const conflictId = uuid();
    seedStoredTree(conflictId, true);
    setFileFreshness(conflictId, "conflict");
    const conflictTabs = [tab({ value: conflictId, type: "analysis", gameOrigin: fileOrigin() })];
    expect(scanQuitBlockingTabs(conflictTabs, recovery([conflictId]))).toEqual([]);
    expect(scanQuitBlockingTabs(conflictTabs, recovery([])).map((item) => item.value)).toEqual([
        conflictId,
    ]);
    // Line-section edits, reorders and the updater depend on the unchanged meaning.
    expect(scanBlockingTabs(conflictTabs).map((item) => item.value)).toEqual([conflictId]);

    const unavailableId = uuid();
    seedStoredTree(unavailableId, false);
    setFileFreshness(unavailableId, "unavailable");
    const unavailableTabs = [
        tab({ value: unavailableId, type: "analysis", gameOrigin: fileOrigin() }),
    ];
    expect(scanQuitBlockingTabs(unavailableTabs, recovery([unavailableId]))).toEqual([]);
    expect(scanQuitBlockingTabs(unavailableTabs, recovery([])).map((item) => item.value)).toEqual([
        unavailableId,
    ]);

    const clean = uuid();
    seedStoredTree(clean, true);
    const plain = [tab({ value: clean, type: "analysis" })];
    expect(scanQuitBlockingTabs(plain, recovery([clean]))).toEqual([]);
    expect(scanBlockingTabs(plain).map((item) => item.value)).toEqual([clean]);
});

test("Save and quit drains the recovery copies after saving, before it quits", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    const order: string[] = [];
    const drain = vi.fn(async () => {
        order.push("drain");
        return { finished: true };
    });
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        recovery: recovery([], drain),
        saveTab: vi.fn(async (saved: Tab) => {
            order.push("save");
            return markStoredTreeSaved(saved.value);
        }),
        destroyWindow: vi.fn(async () => {
            order.push("destroy");
        }),
    });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toEqual({ kind: "quit" });
    expect(order).toEqual(["drain", "save", "drain", "drain", "destroy"]);
});

test.each([
    ["an incomplete", async () => ({ finished: false })],
    [
        "a thrown",
        async (): Promise<{ finished: boolean }> => {
            throw new Error("drain failed");
        },
    ],
])("Save and quit still quits after %s post-save drain", async (_, secondDrain) => {
    const id = uuid();
    seedStoredTree(id, true);
    const drain = vi
        .fn<() => Promise<{ finished: boolean }>>()
        .mockResolvedValueOnce({ finished: true })
        .mockImplementationOnce(secondDrain);
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        recovery: recovery([], drain),
        saveTab: vi.fn(async (saved: Tab) => markStoredTreeSaved(saved.value)),
    });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toEqual({ kind: "quit" });
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
    expect(gate.warn).toHaveBeenCalled();
});

test("an unfinished drain before the scan is logged and the unconfirmed tab still asks", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        recovery: recovery(
            [],
            vi.fn(async () => ({ finished: false })),
        ),
    });
    await runQuitGate(gate);
    expect(gate.warn).toHaveBeenCalledWith(
        "Quit gate: recovery copies were still being updated when it scanned.",
    );
    expect(gate.openDialog).toHaveBeenCalledWith({
        failClosed: false,
        tabs: [{ value: id, name: id, uninspectable: false }],
    });
    expect(gate.destroyWindow).not.toHaveBeenCalled();
});

test("the quit waits for the registered work before it destroys the window", async () => {
    const order: string[] = [];
    let finish!: () => void;
    registerExitDrain(
        () =>
            new Promise<void>((resolve) => {
                finish = () => {
                    order.push("saved");
                    resolve();
                };
            }),
    );
    const gate = host({
        destroyWindow: vi.fn(async () => {
            order.push("destroyed");
        }),
    });
    const quitting = runQuitGate(gate);
    await Promise.resolve();
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    finish();
    await quitting;
    expect(order).toEqual(["saved", "destroyed"]);
});

test("a registered wait that fails is logged and the window still closes", async () => {
    registerExitDrain(async () => {
        throw new Error("store gone");
    });
    const gate = host();
    await runQuitGate(gate);
    expect(gate.warn).toHaveBeenCalledWith(
        "Before exit: saving what was pending failed: store gone",
    );
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
});

test("one wait that fails or hangs holds up neither the others nor the end", async () => {
    vi.useFakeTimers();
    try {
        const finished = vi.fn();
        registerExitDrain(async () => {
            throw new Error("store gone");
        });
        registerExitDrain(() => new Promise(() => {}));
        registerExitDrain(async () => finished());
        const gate = host();
        const quitting = runQuitGate(gate);
        await vi.advanceTimersByTimeAsync(EXIT_DRAIN_MS);
        await quitting;
        expect(finished).toHaveBeenCalledOnce();
        expect(gate.warn).toHaveBeenCalledWith(
            "Before exit: saving what was pending failed: still running",
        );
        expect(gate.destroyWindow).toHaveBeenCalledOnce();
    } finally {
        vi.useRealTimers();
    }
});

test("an unregistered wait is no longer run at quit", async () => {
    const work = vi.fn(async () => undefined);
    const unregister = registerExitDrain(work);
    unregister();
    const gate = host();
    await runQuitGate(gate);
    expect(work).not.toHaveBeenCalled();
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
});

test.each([
    ["a quit without questions", false, async (gate: QuitGateHost) => runQuitGate(gate)],
    [
        "quit without saving",
        true,
        async (gate: QuitGateHost) => {
            await runQuitGate(gate);
            await quitWithoutSaving();
        },
    ],
])(
    "%s stores what the page writes as it closes before the window goes",
    async (_name, asks, quit) => {
        const id = uuid();
        seedStoredTree(id, true);
        const page = { stored: "old", running: "new" };
        let mirror = "";
        let atDestroy = "";
        const save = () => {
            page.stored = page.running;
        };
        window.addEventListener("beforeunload", save);
        const gate = host({
            getTabs: () => (asks ? [tab({ value: id, type: "analysis" })] : []),
            recovery: recovery(
                [],
                vi.fn(async () => {
                    await Promise.resolve();
                    mirror = page.stored;
                    return { finished: true };
                }),
            ),
            destroyWindow: vi.fn(async () => {
                atDestroy = mirror;
            }),
        });
        try {
            await quit(gate);
        } finally {
            window.removeEventListener("beforeunload", save);
        }
        expect(gate.destroyWindow).toHaveBeenCalledOnce();
        expect(atDestroy).toBe("new");
    },
);

test("storing the page's last changes keeps its native listeners alive", async () => {
    const dispose = vi.fn();
    window.addEventListener("pagehide", dispose);
    await settleBeforeExit(async () => ({ finished: true }), vi.fn());
    window.removeEventListener("pagehide", dispose);
    expect(dispose).not.toHaveBeenCalled();
});

test.each([
    [
        "an unfinished",
        async () => ({ finished: false }),
        "Before exit: the recovery copies were not confirmed as stored.",
    ],
    [
        "a failed",
        async (): Promise<{ finished: boolean }> => {
            throw new Error("disk gone");
        },
        "Before exit: the recovery copies could not be stored: disk gone",
    ],
])("%s last drain is logged and the window still closes", async (_, lastDrain, message) => {
    const drain = vi
        .fn<() => Promise<{ finished: boolean }>>()
        .mockResolvedValueOnce({ finished: true })
        .mockImplementationOnce(lastDrain);
    const gate = host({ recovery: recovery([], drain) });
    await runQuitGate(gate);
    expect(gate.warn).toHaveBeenCalledExactlyOnceWith(message);
    expect(gate.destroyWindow).toHaveBeenCalledOnce();
});

test("Save and quit leaves the tabs the dialog did not name alone", async () => {
    const stored = uuid();
    const named = uuid();
    seedStoredTree(stored, true);
    seedStoredTree(named, true);
    const saveTab = vi.fn(async (saved: Tab) =>
        saved.value === stored ? ("cancelled" as const) : markStoredTreeSaved(saved.value),
    );
    const gate = host({
        getTabs: () => [
            tab({ value: stored, type: "analysis" }),
            tab({ value: named, type: "analysis" }),
        ],
        recovery: recovery([stored]),
        saveTab,
    });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toEqual({ kind: "quit" });
    expect(saveTab.mock.calls.map(([saved]) => saved.value)).toEqual([named]);
});

test("a second Save and quit saves what the refreshed dialog names", async () => {
    const named = uuid();
    const later = uuid();
    seedStoredTree(named, true);
    seedStoredTree(later, true);
    const confirmed = [later];
    const saveTab = vi.fn(async (saved: Tab) => {
        confirmed.length = 0;
        return markStoredTreeSaved(saved.value);
    });
    const gate = host({
        getTabs: () => [
            tab({ value: named, type: "analysis" }),
            tab({ value: later, type: "analysis" }),
        ],
        recovery: recovery(confirmed),
        saveTab,
    });
    await runQuitGate(gate);
    await expect(saveAndQuit()).resolves.toMatchObject({ kind: "blocked", tab: { value: later } });
    expect(gate.destroyWindow).not.toHaveBeenCalled();
    await expect(saveAndQuit()).resolves.toEqual({ kind: "quit" });
    expect(saveTab.mock.calls.map(([saved]) => saved.value)).toEqual([named, later]);
});

test("a named tab stored while the dialog is open is still saved", async () => {
    const id = uuid();
    seedStoredTree(id, true);
    const confirmed: string[] = [];
    const saveTab = vi.fn(async (saved: Tab) => markStoredTreeSaved(saved.value));
    const gate = host({
        getTabs: () => [tab({ value: id, type: "analysis" })],
        recovery: recovery(confirmed),
        saveTab,
    });
    await runQuitGate(gate);
    confirmed.push(id);
    await expect(saveAndQuit()).resolves.toEqual({ kind: "quit" });
    expect(saveTab).toHaveBeenCalledOnce();
});
