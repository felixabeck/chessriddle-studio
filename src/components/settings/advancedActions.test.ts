import { beforeAll, beforeEach, expect, test, vi } from "vitest";
import i18n from "i18next";
import enUSCatalogue from "@/translation/en-US.json";
import {
    clearSavedData,
    clearSavedDataAfterConfirmation,
    openAppLogs,
    reloadApp,
} from "./advancedActions";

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
vi.mock("@/state/practiceStorage", () => ({
    refreshPracticeInventory: mocks.refreshInventory,
    isFileDeckKey: (identity: object) => "deck" in identity,
    sameDeckIdentity: (
        left: { file: string; game?: number; deck?: string },
        right: { file: string; game?: number; deck?: string },
    ) => left.file === right.file && left.game === right.game && left.deck === right.deck,
}));
vi.mock("@/i18n", () => ({
    default: {
        t: (key: string, options?: Record<string, unknown>) =>
            typeof options?.decks === "string"
                ? `${key} ${options.decks}`
                : i18n.isInitialized
                  ? i18n.t(key, options)
                  : key,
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

function clearThroughProductionPath(clear: () => void | Promise<void>): Promise<void> {
    return clearSavedDataAfterConfirmation({
        blockedMessage: (decks) => `blocked: ${decks.join(", ")}`,
        clear,
    });
}

test("the production clear path refuses when the inventory failed", async () => {
    const clear = vi.fn();
    mocks.refreshInventory.mockResolvedValueOnce(null);
    await expect(clearThroughProductionPath(clear)).rejects.toThrow(
        `blocked: ${enUSCatalogue.translation["Board.Practice.Data"]}`,
    );
    expect(clear).not.toHaveBeenCalled();
});

test("the production clear path refuses when inventory reports a damaged deck", async () => {
    const clear = vi.fn();
    mocks.refreshInventory.mockResolvedValueOnce(DAMAGED);
    await expect(clearThroughProductionPath(clear)).rejects.toThrow("blocked: damaged (2)");
    expect(clear).not.toHaveBeenCalled();
});

test("the production clear path waits for path owners before its fresh inventory", async () => {
    const initialization = deferred<void>();
    const clear = vi.fn();
    mocks.initializePathOwners.mockReturnValueOnce(initialization.promise);

    const clearing = clearThroughProductionPath(clear);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.initializePathOwners).toHaveBeenCalledOnce();
    expect(mocks.refreshInventory).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();

    initialization.resolve();
    await clearing;
    expect(mocks.refreshInventory).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledOnce();
});

test.each([
    { name: "still refuses damage", inventory: DAMAGED, clears: false },
    { name: "clears a clean store", inventory: CLEAN, clears: true },
])("the production clear path $name when path owners reject", async ({ inventory, clears }) => {
    const clear = vi.fn();
    mocks.initializePathOwners.mockRejectedValueOnce(new Error("path owners failed"));
    mocks.refreshInventory.mockResolvedValueOnce(inventory);

    const outcome = await clearThroughProductionPath(clear).then(
        () => "cleared",
        (error: Error) => error.message,
    );

    expect(outcome).toBe(clears ? "cleared" : "blocked: damaged (2)");
    expect(clear).toHaveBeenCalledTimes(clears ? 1 : 0);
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

test("clearSavedData asks first and clears nothing when declined", async () => {
    const mirror = fakeMirror(async () => ({ finished: true }));
    mocks.ask.mockResolvedValueOnce(false);
    await clearSavedData({ mirror });
    expect(mocks.ask).toHaveBeenCalledOnce();
    expect(mocks.refreshInventory).not.toHaveBeenCalled();
    expect(mirror.pause).not.toHaveBeenCalled();
    expect(mocks.nativeClear).not.toHaveBeenCalled();
});

test("clearSavedData clears through the supplied unsaved-games mirror after confirmation", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    localStorage.setItem("keep", "no");
    sessionStorage.setItem("keep", "no");
    const mirror = fakeMirror(async () => ({ finished: true }));
    mocks.ask.mockResolvedValueOnce(true);
    try {
        await clearSavedData({ mirror });
        expect(mirror.pause).toHaveBeenCalledOnce();
        expect(mocks.sessionClear).toHaveBeenCalledOnce();
        expect(mocks.nativeClear).toHaveBeenCalledOnce();
        expect(localStorage.getItem("keep")).toBeNull();
        expect(sessionStorage.getItem("keep")).toBeNull();
        expect(reload).toHaveBeenCalledOnce();
    } finally {
        vi.unstubAllGlobals();
    }
});

test("clearSavedData shows the practice refusal and clears nothing", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    localStorage.setItem("keep", "yes");
    const mirror = fakeMirror(async () => ({ finished: true }));
    mocks.ask.mockResolvedValueOnce(true);
    mocks.refreshInventory.mockResolvedValueOnce(DAMAGED);
    try {
        await expect(clearSavedData({ mirror })).rejects.toThrow(/damaged \(2\)/);
        expect(mocks.nativeClear).not.toHaveBeenCalled();
        expect(localStorage.getItem("keep")).toBe("yes");
        expect(reload).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllGlobals();
    }
});

test("clearSavedData shows the unsaved-games refusal and clears nothing", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    localStorage.setItem("keep", "yes");
    const mirror = fakeMirror(async () => ({ finished: false }));
    mocks.ask.mockResolvedValueOnce(true);
    try {
        await expect(clearSavedData({ mirror })).rejects.toThrow(
            enUSCatalogue.translation["Menu.Help.ClearSavedData.UnsavedPending"],
        );
        expect(mirror.resume).toHaveBeenCalledOnce();
        expect(mocks.nativeClear).not.toHaveBeenCalled();
        expect(localStorage.getItem("keep")).toBe("yes");
        expect(reload).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllGlobals();
    }
});
