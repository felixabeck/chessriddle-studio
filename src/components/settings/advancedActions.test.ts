import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import i18n from "i18next";
import enUSCatalogue from "@/translation/en-US.json";
import { tabStorage, TREE_STORAGE_VERSION } from "@/state/store/tabStorage";
import { serializeStorageValue } from "@/state/store/debouncedStorage";
import type { Tab } from "@/state/workspaceTypes";
import { defaultTree } from "@/utils/treeReducer";
import { clearSavedData, openAppLogs, reloadApp } from "./advancedActions";

const mocks = vi.hoisted(() => ({
    initializePathOwners: vi.fn(),
    refreshInventory: vi.fn(),
    ask: vi.fn(),
    openAppLog: vi.fn(),
    nativeClear: vi.fn(),
    sessionClear: vi.fn(),
}));

vi.mock("@/state/pathOwners", () => ({
    initializePathOwners: mocks.initializePathOwners,
}));
vi.mock("@/state/practiceStorage", async (original) => ({
    ...(await original<typeof import("@/state/practiceStorage")>()),
    refreshPracticeInventory: mocks.refreshInventory,
}));
vi.mock("@/i18n", () => ({
    default: {
        t: (key: string, options?: Record<string, unknown>) =>
            i18n.isInitialized ? i18n.t(key, options) : key,
    },
}));
vi.mock("@/platform/native", () => ({
    ask: mocks.ask,
}));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        openAppLog: mocks.openAppLog,
    },
}));
vi.mock("@/state/unsavedGames", async (original) => {
    const actual = await original<typeof import("@/state/unsavedGames")>();
    return {
        ...actual,
        nativeUnsavedGames: {
            list: vi.fn(),
            remove: vi.fn(),
            clear: mocks.nativeClear,
        },
    };
});
vi.mock("@/state/workspaceSession", async (original) => {
    const actual = await original<typeof import("@/state/workspaceSession")>();
    return {
        ...actual,
        nativeWorkspaceSession: {
            ...actual.nativeWorkspaceSession,
            clear: mocks.sessionClear,
        },
    };
});

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

const CLEAN = { decks: [], fileDecks: [], anomalies: [] };
const DAMAGED = {
    ...CLEAN,
    anomalies: [{ kind: "OrphanShard", leaf: "orphan", fileId: "damaged", game: 2 }],
};

beforeAll(async () => {
    if (!i18n.isInitialized) {
        await i18n.init({
            lng: "en-US",
            resources: { "en-US": { translation: enUSCatalogue.translation } },
        });
        return;
    }
    i18n.addResourceBundle("en-US", "translation", enUSCatalogue.translation, true, true);
    await i18n.changeLanguage("en-US");
});

beforeEach(() => {
    mocks.initializePathOwners.mockReset().mockResolvedValue(undefined);
    mocks.refreshInventory.mockReset().mockResolvedValue(CLEAN);
    mocks.ask.mockReset();
    mocks.openAppLog.mockReset().mockResolvedValue(undefined);
    mocks.nativeClear.mockReset().mockResolvedValue([]);
    mocks.sessionClear.mockReset().mockResolvedValue([]);
    localStorage.clear();
    sessionStorage.clear();
});

test("reloadApp reloads the window", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    try {
        reloadApp();
        expect(reload).toHaveBeenCalledOnce();
    } finally {
        vi.unstubAllGlobals();
    }
});

test("openAppLogs opens the application log", async () => {
    await openAppLogs();
    expect(mocks.openAppLog).toHaveBeenCalledOnce();
});

test("openAppLogs rejects when the log cannot be opened", async () => {
    mocks.openAppLog.mockRejectedValueOnce(new Error("log missing"));
    await expect(openAppLogs()).rejects.toThrow("log missing");
});

function fakeMirror(drain: () => Promise<{ finished: boolean }>) {
    return {
        pause: vi.fn(),
        resume: vi.fn(),
        drain,
    };
}

async function withReload(run: (reload: () => void) => Promise<void>): Promise<void> {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    try {
        await run(reload);
    } finally {
        vi.unstubAllGlobals();
    }
}

/** An analysis tab whose stored tree is dirty, clean or unreadable. */
function openTab(tree: "dirty" | "clean" | "unreadable"): Tab {
    const value = crypto.randomUUID();
    sessionStorage.setItem(
        value,
        tree === "unreadable"
            ? "{"
            : serializeStorageValue({
                  version: TREE_STORAGE_VERSION,
                  state: { ...defaultTree(), dirty: tree === "dirty" },
              }),
    );
    return { value, name: value, type: "analysis", gameOrigin: { kind: "none" } };
}

const text = enUSCatalogue.translation;
const CONFIRM = text["Menu.Help.ClearSavedData.Confirm"];
const UNCHECKED = text["Menu.Help.ClearSavedData.UnsavedUnknown"];

test.each([
    { name: "no tab", trees: [], question: CONFIRM },
    { name: "a clean tab", trees: ["clean"], question: CONFIRM },
    {
        name: "one unsaved game",
        trees: ["dirty", "clean"],
        question: `1 game has unsaved changes and will be lost.\n\n${CONFIRM}`,
    },
    {
        name: "two unsaved games",
        trees: ["dirty", "dirty"],
        question: `2 games have unsaved changes and will be lost.\n\n${CONFIRM}`,
    },
    {
        name: "a tab that cannot be inspected",
        trees: ["unreadable"],
        question: `${UNCHECKED}\n\n${CONFIRM}`,
    },
    {
        name: "an unsaved game beside a tab that cannot be inspected",
        trees: ["unreadable", "dirty"],
        question: `1 game has unsaved changes and will be lost.\n\n${UNCHECKED}\n\n${CONFIRM}`,
    },
] as const)("the question names what is lost with $name", async ({ trees, question }) => {
    mocks.ask.mockResolvedValueOnce(false);
    await clearSavedData({
        tabs: trees.map(openTab),
        mirror: fakeMirror(async () => ({ finished: true })),
    });
    expect(mocks.ask).toHaveBeenCalledExactlyOnceWith(question, {
        title: text["Menu.Help.ClearSavedData.Title"],
        kind: "warning",
    });
});

test("clearSavedData clears nothing when declined", async () => {
    const mirror = fakeMirror(async () => ({ finished: true }));
    localStorage.setItem("keep", "yes");
    mocks.ask.mockResolvedValueOnce(false);
    await clearSavedData({ tabs: [], mirror });
    expect(mocks.ask).toHaveBeenCalledOnce();
    expect(mirror.pause).not.toHaveBeenCalled();
    expect(mocks.sessionClear).not.toHaveBeenCalled();
    expect(mocks.nativeClear).not.toHaveBeenCalled();
    expect(localStorage.getItem("keep")).toBe("yes");
});

test("clearSavedData clears through the supplied unsaved-games mirror after confirmation", () =>
    withReload(async (reload) => {
        localStorage.setItem("keep", "no");
        sessionStorage.setItem("keep", "no");
        const mirror = fakeMirror(async () => ({ finished: true }));
        mocks.ask.mockResolvedValueOnce(true);
        await clearSavedData({ tabs: [], mirror });
        expect(mirror.pause).toHaveBeenCalledOnce();
        expect(mocks.sessionClear).toHaveBeenCalledOnce();
        expect(mocks.nativeClear).toHaveBeenCalledOnce();
        expect(localStorage.getItem("keep")).toBeNull();
        expect(sessionStorage.getItem("keep")).toBeNull();
        expect(reload).toHaveBeenCalledOnce();
    }));

test.each([
    { name: "a damaged practice deck", inventory: DAMAGED },
    { name: "a failed practice inventory", inventory: null },
])("$name does not stop the wipe", ({ inventory }) =>
    withReload(async (reload) => {
        mocks.refreshInventory.mockResolvedValue(inventory);
        mocks.ask.mockResolvedValueOnce(true);
        await clearSavedData({
            tabs: [],
            mirror: fakeMirror(async () => ({ finished: true })),
        });
        expect(mocks.refreshInventory).not.toHaveBeenCalled();
        expect(mocks.nativeClear).toHaveBeenCalledOnce();
        expect(reload).toHaveBeenCalledOnce();
    }),
);

test("a tree still waiting to be stored does not come back when the page unloads", () =>
    withReload(async (reload) => {
        const id = crypto.randomUUID();
        tabStorage.write(id, { version: TREE_STORAGE_VERSION, state: defaultTree() });
        expect(tabStorage.pendingCount()).toBe(1);
        mocks.ask.mockResolvedValueOnce(true);
        await clearSavedData({
            tabs: [],
            mirror: fakeMirror(async () => ({ finished: true })),
        });
        expect(reload).toHaveBeenCalledOnce();
        window.dispatchEvent(new Event("beforeunload"));
        expect(sessionStorage).toHaveLength(0);
    }));

test("clearSavedData waits for path owners before it clears", () =>
    withReload(async (reload) => {
        const initialization = deferred<void>();
        const mirror = fakeMirror(async () => ({ finished: true }));
        mocks.initializePathOwners.mockReturnValueOnce(initialization.promise);
        mocks.ask.mockResolvedValueOnce(true);

        const clearing = clearSavedData({ tabs: [], mirror });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(mocks.initializePathOwners).toHaveBeenCalledOnce();
        expect(mirror.pause).not.toHaveBeenCalled();

        initialization.resolve();
        await clearing;
        expect(reload).toHaveBeenCalledOnce();
    }));

test("clearSavedData still clears when path owners reject", () =>
    withReload(async (reload) => {
        mocks.initializePathOwners.mockRejectedValueOnce(new Error("path owners failed"));
        mocks.ask.mockResolvedValueOnce(true);
        await clearSavedData({
            tabs: [],
            mirror: fakeMirror(async () => ({ finished: true })),
        });
        expect(reload).toHaveBeenCalledOnce();
    }));

test("clearSavedData shows the unsaved-games refusal and clears nothing", () =>
    withReload(async (reload) => {
        localStorage.setItem("keep", "yes");
        const mirror = fakeMirror(async () => ({ finished: false }));
        mocks.ask.mockResolvedValueOnce(true);
        await expect(clearSavedData({ tabs: [], mirror })).rejects.toThrow(
            text["Menu.Help.ClearSavedData.UnsavedPending"],
        );
        expect(mirror.resume).toHaveBeenCalledOnce();
        expect(mocks.nativeClear).not.toHaveBeenCalled();
        expect(localStorage.getItem("keep")).toBe("yes");
        expect(reload).not.toHaveBeenCalled();
    }));
