import { notifications } from "@mantine/notifications";
import { errorCategoryOf } from "@/platform/errors";
import { createStore as createJotaiStore } from "jotai";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import i18n from "@/i18n";
import enUSCatalogue from "@/translation/en-US.json";
import { createStore } from "zustand/vanilla";
import type {
    WorkspaceSessionFixedLeaves,
    WorkspaceSessionLeafState,
    WorkspaceSessionNames,
    WorkspaceSessionQuarantineResult,
    WorkspaceSessionReadEntry,
} from "@/bindings";
import { tabsAtom } from "@/state/atoms";
import { PAGE_TABS_STORAGE_KEY, pageTabsAtom } from "@/state/pageTabs";
import { collectOriginalPathOwners } from "@/state/pathOwners";
import { settleBeforeExit } from "@/state/quitGate";
import { readRestoreOpenTabsPreference, RESTORE_OPEN_TABS_KEY } from "@/state/restoreOpenTabs";
import { serializeStorageValue } from "@/state/store/debouncedStorage";
import {
    decodeLegacyOrCompressed,
    tabStorage,
    TREE_STORAGE_VERSION,
} from "@/state/store/tabStorage";
import { closeTreeStore, getOrCreateTreeStore, type TreeStore } from "@/state/store/tree";
import {
    MAX_WORKSPACE_TABS,
    parseStoredWorkspaceStrict,
    WORKSPACE_STORAGE_KEY,
    type Workspace,
} from "@/state/workspace";
import type { Tab } from "@/state/workspaceTypes";
import { defaultTree } from "@/utils/treeReducer";
import { clearWorkspaceAndUnsavedBeforeWipe } from "@/components/settings/advancedActions";
import {
    drainWorkspaceSession,
    flushWorkspaceSessionNotices,
    getWorkspaceSessionMirror,
    markWorkspaceSessionRestoreFailed,
    PAGE_TABS_LEAF_KEY,
    resetWorkspaceSessionForTests,
    restoreWorkspaceSessionAtStart,
    WORKSPACE_LEAF_KEY,
    WORKSPACE_SESSION_READ_MAX_KEYS,
    WORKSPACE_SESSION_WRITE_DELAY_MS,
    WorkspaceSessionMirror,
    type WorkspaceSessionNative,
} from "./workspaceSession";
import { WORKSPACE_SESSION_UNAVAILABLE_KEY } from "./workspaceSessionAvailability";

vi.mock("@/platform/native", () => ({
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
}));

type Deferred = { resolve: () => void; reject: (error: unknown) => void };

function fakeSessionNative() {
    const leaves = new Map<string, string>();
    const skipped = new Map<string, string>();
    const quarantined: Array<{ keys: string[] | null }> = [];
    const calls: string[] = [];
    const heldByKey = new Map<string, Deferred[]>();
    const heldRemovesByKey = new Map<string, Deferred[]>();
    const failWriteKeys = new Set<string>();
    const holdRemoveKeys = new Set<string>();
    let failRemoveCount = 0;
    let failWriteError: unknown;
    let failReadFixed: unknown;
    let failQuarantine: unknown;
    let quarantineFailedKeys: string[] = [];
    let holdKeys = new Set<string>();
    let holdAllWrites = false;

    const stateOf = (key: string): WorkspaceSessionLeafState => {
        if (skipped.has(key)) return { kind: "skipped", reason: skipped.get(key)! };
        if (leaves.has(key)) return { kind: "record", content: leaves.get(key)! };
        return { kind: "absent" };
    };

    const native: WorkspaceSessionNative = {
        writeLeaf: async (key, content) => {
            calls.push(`write:${key}`);
            if (failWriteKeys.has(key)) throw failWriteError ?? new Error(`write failed: ${key}`);
            if (holdAllWrites || holdKeys.has(key)) {
                await new Promise<void>((resolve, reject) => {
                    const list = heldByKey.get(key) ?? [];
                    list.push({ resolve, reject });
                    heldByKey.set(key, list);
                });
            }
            leaves.set(key, content);
        },
        readFixed: async (): Promise<WorkspaceSessionFixedLeaves> => {
            calls.push("readFixed");
            if (failReadFixed) throw failReadFixed;
            return {
                workspace: stateOf(WORKSPACE_LEAF_KEY),
                pageTabs: stateOf(PAGE_TABS_LEAF_KEY),
            };
        },
        readLeaves: async (keys): Promise<WorkspaceSessionReadEntry[]> => {
            calls.push(`readLeaves:${keys.join(",")}`);
            return keys.map((key) => ({ key, state: stateOf(key) }));
        },
        listNames: async (): Promise<WorkspaceSessionNames> => {
            calls.push("listNames");
            const names = [...new Set([...leaves.keys(), ...skipped.keys()])]
                .filter((k) => k !== WORKSPACE_LEAF_KEY && k !== PAGE_TABS_LEAF_KEY)
                .sort();
            return { names, omitted: 0 };
        },
        removeLeaf: async (key) => {
            calls.push(`remove:${key}`);
            if (holdRemoveKeys.has(key)) {
                await new Promise<void>((resolve, reject) => {
                    const list = heldRemovesByKey.get(key) ?? [];
                    list.push({ resolve, reject });
                    heldRemovesByKey.set(key, list);
                });
            }
            if (failRemoveCount > 0) {
                failRemoveCount -= 1;
                throw new Error("remove refused");
            }
            leaves.delete(key);
            skipped.delete(key);
        },
        quarantine: async (keys): Promise<WorkspaceSessionQuarantineResult> => {
            calls.push(`quarantine:${keys === null ? "all" : keys.join(",")}`);
            quarantined.push({ keys });
            if (failQuarantine) throw failQuarantine;
            const targets =
                keys === null ? [...new Set([...leaves.keys(), ...skipped.keys()])] : keys;
            const moved: string[] = [];
            const failed: Array<{ key: string; reason: string }> = [];
            for (const key of targets) {
                if (quarantineFailedKeys.includes(key)) {
                    failed.push({ key, reason: "rename failed" });
                } else if (leaves.has(key) || skipped.has(key)) {
                    leaves.delete(key);
                    skipped.delete(key);
                    moved.push(key);
                }
            }
            return {
                bucket: moved.length > 0 || failed.length > 0 ? "quarantine-test" : null,
                moved,
                failed,
            };
        },
        clear: async () => {
            calls.push("clear");
            leaves.clear();
            skipped.clear();
            return [];
        },
    };

    return {
        native,
        leaves,
        skipped,
        quarantined,
        calls,
        failWriteKeys,
        setFailWriteError: (err: unknown) => {
            failWriteError = err;
        },
        setFailRemoveCount: (n: number) => {
            failRemoveCount = n;
        },
        setFailReadFixed: (err: unknown) => {
            failReadFixed = err;
        },
        setFailQuarantine: (err: unknown) => {
            failQuarantine = err;
        },
        setQuarantineFailedKeys: (keys: string[]) => {
            quarantineFailedKeys = keys;
        },
        holdKey: (key: string) => holdKeys.add(key),
        holdRemoveKey: (key: string) => holdRemoveKeys.add(key),
        rejectRemoveKey: (key: string, error: Error) => {
            holdRemoveKeys.delete(key);
            for (const d of heldRemovesByKey.get(key)?.splice(0) ?? []) d.reject(error);
        },
        holdAll: () => {
            holdAllWrites = true;
        },
        releaseKey: (key: string) => {
            holdKeys.delete(key);
            for (const d of heldByKey.get(key)?.splice(0) ?? []) d.resolve();
        },
        releaseAll: () => {
            holdAllWrites = false;
            holdKeys.clear();
            for (const list of heldByKey.values()) {
                for (const d of list.splice(0)) d.resolve();
            }
        },
    };
}

function encodedTree(opts: { dirty?: boolean; appendAttempted?: boolean; comment?: string } = {}) {
    const tree = defaultTree();
    tree.dirty = opts.dirty ?? false;
    tree.appendAttempted = opts.appendAttempted ?? false;
    if (opts.comment) tree.root.comment = opts.comment;
    return serializeStorageValue({ version: TREE_STORAGE_VERSION, state: tree });
}

function analysisTab(id = crypto.randomUUID(), name = "Game"): Tab {
    return { value: id, name, type: "analysis", gameOrigin: { kind: "none" } };
}

function newTab(id = crypto.randomUUID()): Tab {
    return { value: id, name: "Tab.NewTab", type: "new", gameOrigin: { kind: "none" } };
}

function workspacePayload(tabs: Tab[], activeTab: string | null = tabs[0]?.value ?? null): string {
    const ws: Workspace = { version: 1, tabs, activeTab };
    return serializeStorageValue(ws);
}

function treeStore(dirty = false): TreeStore {
    return createStore(() => ({ ...defaultTree(), dirty })) as unknown as TreeStore;
}

beforeAll(async () => {
    await i18n.init({
        lng: "en-US",
        resources: { "en-US": { translation: enUSCatalogue.translation } },
    });
});

beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    sessionStorage.clear();
    resetWorkspaceSessionForTests();
});

afterEach(() => {
    resetWorkspaceSessionForTests();
    vi.useRealTimers();
});

// ---------------------------------------------------------------------------------------------
// O2: Session mirror crash-point ordering & confirmation

test("mirror lists a new tab in durable workspace only after its tree leaf is durable, and failed first tree write does not block other tabs", async () => {
    const fake = fakeSessionNative();
    const jotai = createJotaiStore();
    const notify = vi.fn();
    const idOk = crypto.randomUUID();
    const idFail = crypto.randomUUID();
    const tabOk = analysisTab(idOk, "Good");
    const tabFail = analysisTab(idFail, "Bad");

    fake.failWriteKeys.add(idFail);
    sessionStorage.setItem(idOk, encodedTree({ dirty: true }));
    sessionStorage.setItem(idFail, encodedTree({ dirty: true }));
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tabOk, tabFail], idOk));
    jotai.set(tabsAtom, [tabOk, tabFail]);

    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify,
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await vi.advanceTimersByTimeAsync(WORKSPACE_SESSION_WRITE_DELAY_MS);
    await mirror.drain();

    expect(fake.leaves.has(idOk)).toBe(true);
    expect(fake.leaves.has(idFail)).toBe(false);
    expect(mirror.isConfirmed(idOk)).toBe(true);
    expect(mirror.isConfirmed(idFail)).toBe(false);
    expect(notify).toHaveBeenCalledTimes(1);

    // Durable workspace lists tabOk and omits tabFail.
    const durableWs = parseStoredWorkspaceStrict(fake.leaves.get(WORKSPACE_LEAF_KEY)!)!;
    expect(durableWs.tabs.map((t) => t.value)).toEqual([idOk]);
    mirror.stop();
});

test("already-durable tab stays listed in durable workspace while a newer tree write is pending or failed (R20)", async () => {
    const fake = fakeSessionNative();
    const jotai = createJotaiStore();
    const id = crypto.randomUUID();
    const tab = analysisTab(id, "Durable");
    const v1 = encodedTree({ dirty: true, comment: "v1" });
    sessionStorage.setItem(id, v1);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab], id));
    jotai.set(tabsAtom, [tab]);

    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await mirror.drain();
    expect(mirror.isConfirmed(id)).toBe(true);
    expect(fake.leaves.get(id)).toBe(v1);

    // Subsequent edit fails to write: tab becomes unconfirmed, but stays listed in durable workspace!
    fake.failWriteKeys.add(id);
    const v2 = encodedTree({ dirty: true, comment: "v2" });
    sessionStorage.setItem(id, v2);
    const tab2 = newTab();
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab, tab2], id));
    jotai.set(tabsAtom, [tab, tab2]);

    await mirror.drain();
    expect(mirror.isConfirmed(id)).toBe(false);
    expect(fake.leaves.get(id)).toBe(v1);
    const durableWs = parseStoredWorkspaceStrict(fake.leaves.get(WORKSPACE_LEAF_KEY)!)!;
    expect(durableWs.tabs.map((t) => t.value)).toEqual([id, tab2.value]);
    mirror.stop();
});

function startedMirror(fake: ReturnType<typeof fakeSessionNative>, tabs: Tab[]) {
    for (const tab of tabs) sessionStorage.setItem(tab.value, encodedTree({ dirty: true }));
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload(tabs));
    const jotai = createJotaiStore();
    jotai.set(tabsAtom, tabs);
    const notify = vi.fn();
    const warn = vi.fn();
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify,
        warn,
        treeStoreFor: () => null,
    });
    mirror.start();
    return { mirror, notify, warn, jotai };
}

const writesOf = (fake: ReturnType<typeof fakeSessionNative>, key: string) =>
    fake.calls.filter((call) => call === `write:${key}`).length;

test("a failed tree write is repeated without an edit, and the tab then enters the stored list", async () => {
    const fake = fakeSessionNative();
    const tab = analysisTab();
    fake.failWriteKeys.add(tab.value);
    const { mirror, notify } = startedMirror(fake, [tab]);
    await vi.advanceTimersByTimeAsync(10);
    expect(writesOf(fake, tab.value)).toBe(1);
    expect(mirror.isConfirmed(tab.value)).toBe(false);

    fake.failWriteKeys.clear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.leaves.has(tab.value)).toBe(true);
    expect(mirror.isConfirmed(tab.value)).toBe(true);
    const stored = parseStoredWorkspaceStrict(fake.leaves.get(WORKSPACE_LEAF_KEY)!)!;
    expect(stored.tabs).toEqual([tab]);
    expect(notify).toHaveBeenCalledOnce();
    mirror.stop();
    expect(vi.getTimerCount()).toBe(0);
});

test("a lasting write failure backs off, tells the player once for all files, and gives a drain one attempt each", async () => {
    const fake = fakeSessionNative();
    const tabs = [analysisTab(), analysisTab()];
    const keys = [WORKSPACE_LEAF_KEY, PAGE_TABS_LEAF_KEY, ...tabs.map((tab) => tab.value)];
    for (const key of keys) fake.failWriteKeys.add(key);
    sessionStorage.setItem(PAGE_TABS_STORAGE_KEY, serializeStorageValue(["settings"]));
    const { mirror, notify, warn } = startedMirror(fake, tabs);
    await vi.advanceTimersByTimeAsync(10);
    const key = tabs[0]!.value;
    expect(writesOf(fake, key)).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(writesOf(fake, key)).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(writesOf(fake, key)).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(writesOf(fake, key)).toBe(3);
    // Then after 4, 8 and 16 s, and from there every 30 s: 3 + 3 + 19 writes.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(writesOf(fake, key)).toBe(25);
    expect(notify).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledTimes(keys.length);

    const before = keys.map((k) => writesOf(fake, k));
    expect(await mirror.drain()).toEqual({ finished: true });
    expect(keys.map((k) => writesOf(fake, k))).toEqual(before.map((count) => count + 1));

    // Once everything is stored again, a later failure is news.
    fake.failWriteKeys.clear();
    await mirror.drain();
    fake.failWriteKeys.add(key);
    sessionStorage.setItem(key, encodedTree({ dirty: true, comment: "later" }));
    await mirror.drain();
    expect(notify).toHaveBeenCalledTimes(2);
    mirror.stop();
    // jsdom sends its storage event from a timer of its own.
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
});

test("closing the tab or pausing ends the retries of its failed write", async () => {
    const fake = fakeSessionNative();
    const tab = analysisTab();
    fake.failWriteKeys.add(tab.value);
    const { mirror, jotai } = startedMirror(fake, [tab]);
    await vi.advanceTimersByTimeAsync(10);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([]));
    jotai.set(tabsAtom, []);
    await vi.advanceTimersByTimeAsync(10);
    expect(vi.getTimerCount()).toBe(0);
    expect(writesOf(fake, tab.value)).toBe(1);
    mirror.stop();

    sessionStorage.clear();
    const paused = fakeSessionNative();
    paused.failWriteKeys.add(tab.value);
    const second = startedMirror(paused, [tab]);
    await vi.advanceTimersByTimeAsync(10);
    second.mirror.pause();
    expect(vi.getTimerCount()).toBe(0);
    second.mirror.stop();
});

test("a failed write that returns to its stored value no longer hides a later failure", async () => {
    const fake = fakeSessionNative();
    const tabs = [analysisTab(), analysisTab()];
    const { mirror, notify } = startedMirror(fake, tabs);
    await mirror.drain();
    const [first, second] = tabs.map((tab) => tab.value) as [string, string];
    const stored = sessionStorage.getItem(first)!;

    fake.failWriteKeys.add(first).add(second);
    sessionStorage.setItem(first, encodedTree({ dirty: true, comment: "undone" }));
    await mirror.drain();
    expect(notify).toHaveBeenCalledTimes(1);
    sessionStorage.setItem(first, stored);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mirror.isConfirmed(first)).toBe(true);

    sessionStorage.setItem(second, encodedTree({ dirty: true, comment: "later" }));
    await mirror.drain();
    expect(notify).toHaveBeenCalledTimes(2);
    mirror.stop();
});

test("a tree that is too large for the store is not written again unchanged", async () => {
    const fake = fakeSessionNative();
    const tab = analysisTab();
    fake.failWriteKeys.add(tab.value);
    fake.setFailWriteError({
        tag: "backend-error",
        category: "resource-limit",
        message: "workspace session leaf exceeds its size limit",
    });
    const { mirror } = startedMirror(fake, [tab]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(writesOf(fake, tab.value)).toBe(1);
    mirror.stop();
});

test("changes in quick succession do not postpone a tree's disk copy, and a change never delays a retry", async () => {
    const fake = fakeSessionNative();
    const tab = analysisTab();
    const { mirror } = startedMirror(fake, [tab]);
    await mirror.drain();
    const edit = (comment: string) =>
        tabStorage.seed(tab.value, { ...defaultTree(), root: { ...defaultTree().root, comment } });
    const before = writesOf(fake, tab.value);
    for (let index = 0; index < 20; index++) {
        edit(String(index));
        await vi.advanceTimersByTimeAsync(500);
    }
    // One write a second, each with the newest tree.
    expect(writesOf(fake, tab.value) - before).toBe(10);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mirror.isConfirmed(tab.value)).toBe(true);

    // The retry is due one second after the failure; changes meanwhile leave it there.
    fake.failWriteKeys.add(tab.value);
    edit("refused");
    await vi.advanceTimersByTimeAsync(1000);
    const failed = writesOf(fake, tab.value);
    await vi.advanceTimersByTimeAsync(600);
    edit("later");
    await vi.advanceTimersByTimeAsync(390);
    expect(writesOf(fake, tab.value)).toBe(failed);
    await vi.advanceTimersByTimeAsync(20);
    expect(writesOf(fake, tab.value)).toBe(failed + 1);
    mirror.stop();
});

test("a further change brings a later retry or a waiting write forward", async () => {
    const fake = fakeSessionNative();
    const tabs = [analysisTab(), analysisTab()];
    const [first, second] = tabs as [Tab, Tab];
    const { mirror, jotai } = startedMirror(fake, tabs);
    await mirror.drain();

    // The third failure waits four seconds; a change is stored after the usual one.
    fake.failWriteKeys.add(first.value);
    sessionStorage.setItem(first.value, encodedTree({ dirty: true, comment: "refused" }));
    await mirror.drain();
    await vi.advanceTimersByTimeAsync(3000);
    fake.failWriteKeys.clear();
    const edited = { ...defaultTree(), dirty: true };
    tabStorage.seed(first.value, { ...edited, root: { ...edited.root, comment: "edited" } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mirror.isConfirmed(first.value)).toBe(true);

    // A renamed tab waits for the delay; closing a tab stores the list at once.
    const publish = (next: Tab[]) => {
        sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload(next));
        jotai.set(tabsAtom, next);
    };
    const renamed = { ...first, name: "Renamed" };
    const before = writesOf(fake, WORKSPACE_LEAF_KEY);
    publish([renamed, second]);
    await vi.advanceTimersByTimeAsync(10);
    expect(writesOf(fake, WORKSPACE_LEAF_KEY)).toBe(before);
    publish([renamed]);
    await vi.advanceTimersByTimeAsync(10);
    expect(writesOf(fake, WORKSPACE_LEAF_KEY)).toBe(before + 1);
    mirror.stop();
});

test("quick steps in a restored tab store nothing until a pause", async () => {
    const id = crypto.randomUUID();
    const tree = defaultTree();
    let node = tree.root;
    for (let ply = 1; ply <= 20; ply++) {
        const child = { ...defaultTree().root, halfMoves: ply, san: `m${ply}`, children: [] };
        node.children = [child];
        node = child;
    }
    sessionStorage.setItem(
        id,
        serializeStorageValue({ version: TREE_STORAGE_VERSION, state: tree }),
    );
    const store = getOrCreateTreeStore(id);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    try {
        for (let step = 1; step <= 20; step++) {
            store.getState().goToMove(Array<number>(step).fill(0));
            await vi.advanceTimersByTimeAsync(150);
        }
        expect(store.getState().position).toHaveLength(20);
        expect(setItem).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(300);
        expect(setItem).toHaveBeenCalledOnce();
    } finally {
        setItem.mockRestore();
        closeTreeStore(id);
    }
});

test("the first edit keeps its immediate disk copy when an older tree is stored before it", async () => {
    const fake = fakeSessionNative();
    const tab = analysisTab();
    sessionStorage.setItem(tab.value, encodedTree());
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab]));
    const jotai = createJotaiStore();
    jotai.set(tabsAtom, [tab]);
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
    });
    mirror.start();
    try {
        await mirror.drain();
        const store = getOrCreateTreeStore(tab.value);
        // The edit's flush waits behind the compression of an older tree, which is stored first.
        const flushSoon = vi.spyOn(tabStorage, "flushSoon").mockImplementation(() => undefined);
        store.getState().setComment("first edit");
        await Promise.resolve();
        expect(flushSoon).toHaveBeenCalledOnce();
        flushSoon.mockRestore();
        const older = encodedTree({ comment: "older" });
        sessionStorage.setItem(tab.value, older);
        const storage = tabStorage as unknown as { notifyCommittedWrite: (key: string) => void };
        storage.notifyCommittedWrite(tab.value);
        await vi.advanceTimersByTimeAsync(50);
        expect(fake.leaves.get(tab.value)).toBe(older);

        tabStorage.flush();
        await vi.advanceTimersByTimeAsync(50);
        expect(decodeLegacyOrCompressed(fake.leaves.get(tab.value)!)?.state.root.comment).toBe(
            "first edit",
        );
    } finally {
        mirror.stop();
        closeTreeStore(tab.value);
    }
});

test("tree leaf is removed only after durable workspace drops it, and failed removes retry with backoff", async () => {
    const fake = fakeSessionNative();
    const jotai = createJotaiStore();
    const id = crypto.randomUUID();
    const tab = analysisTab(id);
    sessionStorage.setItem(id, encodedTree({ dirty: false }));
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab], id));
    jotai.set(tabsAtom, [tab]);

    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await mirror.drain();
    expect(fake.leaves.has(id)).toBe(true);

    // Hold workspace write and fail remove once.
    fake.holdKey(WORKSPACE_LEAF_KEY);
    fake.setFailRemoveCount(1);
    sessionStorage.removeItem(id);
    const replacement = newTab();
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([replacement]));
    jotai.set(tabsAtom, [replacement]);
    await vi.advanceTimersByTimeAsync(0);

    // While workspace write is still in flight, tree leaf MUST NOT be removed yet.
    expect(fake.calls.some((c) => c === `remove:${id}`)).toBe(false);
    expect(fake.leaves.has(id)).toBe(true);

    // Release workspace write -> first remove attempt runs and fails, leaf stays until backoff retry.
    fake.releaseKey(WORKSPACE_LEAF_KEY);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls.filter((c) => c === `remove:${id}`)).toHaveLength(1);
    expect(fake.leaves.has(id)).toBe(true);

    // Retry after 1000ms succeeds.
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.leaves.has(id)).toBe(false);
    mirror.stop();
});

test("undecodable tree bytes are preserved byte-for-byte in the durable store", async () => {
    const fake = fakeSessionNative();
    const jotai = createJotaiStore();
    const id = crypto.randomUUID();
    const tab = analysisTab(id);
    const rawCorrupt = "<<<corrupt-undecodable-bytes>>>";
    sessionStorage.setItem(id, rawCorrupt);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab], id));
    jotai.set(tabsAtom, [tab]);

    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await mirror.drain();

    expect(fake.leaves.get(id)).toBe(rawCorrupt);
    expect(mirror.isConfirmed(id)).toBe(true);
    mirror.stop();
});

test("isConfirmed is false when tabStorage has a pending or failed write (R5)", async () => {
    const fake = fakeSessionNative();
    const jotai = createJotaiStore();
    const id = crypto.randomUUID();
    const tab = analysisTab(id);
    const store = treeStore(false);
    sessionStorage.setItem(id, encodedTree({ dirty: false }));
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab], id));
    jotai.set(tabsAtom, [tab]);

    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => store,
    });
    mirror.start();
    await mirror.drain();
    expect(mirror.isConfirmed(id)).toBe(true);

    // Queue a pending write in tabStorage and fail flush via sessionStorage.setItem throwing.
    tabStorage.write(id, {
        version: TREE_STORAGE_VERSION,
        state: { ...defaultTree(), dirty: true },
    });
    expect(tabStorage.hasPendingOrFailedWrite(id)).toBe(true);
    expect(mirror.isConfirmed(id)).toBe(false);

    const setSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("QuotaExceededError");
    });
    try {
        const drainResult = await mirror.drain();
        expect(drainResult.finished).toBe(false);
        expect(tabStorage.hasPendingOrFailedWrite(id)).toBe(true);
        expect(mirror.isConfirmed(id)).toBe(false);
    } finally {
        setSpy.mockRestore();
        tabStorage.remove(id);
        mirror.stop();
    }
});

// ---------------------------------------------------------------------------------------------
// O3: Startup restore

test("reload skips restore; empty store is a silent no-op", async () => {
    const fake = fakeSessionNative();
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([newTab()]));

    const reload = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        sampleFresh: () => ({ fresh: false, unreadable: false }),
    });
    expect(reload).toEqual({ kind: "skipped", reason: "reload" });
    expect(fake.calls).toEqual([]);

    sessionStorage.clear();
    const empty = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    expect(empty).toEqual({ kind: "empty" });
    const notices: string[] = [];
    flushWorkspaceSessionNotices((msg) => notices.push(msg));
    expect(notices).toEqual([]);
});

test("missing or invalid workspace leaf with other leaves present quarantines all and notifies", async () => {
    const fake = fakeSessionNative();
    const orphanId = crypto.randomUUID();
    fake.leaves.set(orphanId, encodedTree({ dirty: true }));
    fake.leaves.set(WORKSPACE_LEAF_KEY, "not-valid-workspace");

    const result = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    expect(result).toEqual({ kind: "quarantined", storeUnavailable: false });
    expect(fake.quarantined).toEqual([{ keys: null }]);
    expect(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();

    const notices: string[] = [];
    flushWorkspaceSessionNotices((msg) => notices.push(msg));
    expect(notices).toEqual([enUSCatalogue.translation["WorkspaceSession.Quarantined"]]);
});

test("skipped tree leaf is omitted, quarantined and counted; absent tree leaf keeps absent-tree behaviour", async () => {
    const fake = fakeSessionNative();
    const idOk = crypto.randomUUID();
    const idSkipped = crypto.randomUUID();
    const idNew = crypto.randomUUID();
    const ws = workspacePayload(
        [analysisTab(idOk), analysisTab(idSkipped), newTab(idNew)],
        idSkipped,
    );

    fake.leaves.set(WORKSPACE_LEAF_KEY, ws);
    fake.leaves.set(idOk, encodedTree({ dirty: true, comment: "ok" }));
    fake.skipped.set(idSkipped, "not UTF-8");
    // idNew intentionally absent.

    const result = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    expect(result).toEqual({ kind: "restored", tabCount: 2, skippedCount: 1 });
    expect(fake.quarantined).toEqual([{ keys: [idSkipped] }]);
    expect(sessionStorage.getItem(idOk)).not.toBeNull();
    expect(sessionStorage.getItem(idSkipped)).toBeNull();
    expect(sessionStorage.getItem(idNew)).toBeNull();
    const seededWs = parseStoredWorkspaceStrict(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)!)!;
    expect(seededWs.tabs.map((t) => t.value)).toEqual([idOk, idNew]);

    const notices: string[] = [];
    flushWorkspaceSessionNotices((msg) => notices.push(msg));
    expect(notices).toEqual([
        enUSCatalogue.translation["WorkspaceSession.SkippedTabs_one"].replace("{{count}}", "1"),
    ]);
});

const freshStart = (native: WorkspaceSessionNative) =>
    restoreWorkspaceSessionAtStart({
        native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });

/** A tab as a later version may store it: this version knows neither its type nor its origin. */
const unknownTab = (id: string) => ({
    value: id,
    name: "Later",
    type: "laterKind",
    gameOrigin: { kind: "laterOrigin" },
});

function payloadWithUnknownTab(known: Tab, unknown: unknown, activeTab: string): string {
    return serializeStorageValue({ version: 1, tabs: [known, unknown], activeTab });
}

test("a tab of an unknown kind is put aside alone, and the mirror never removes its game", async () => {
    const fake = fakeSessionNative();
    const idKnown = crypto.randomUUID();
    const idUnknown = crypto.randomUUID();
    const idOrphan = crypto.randomUUID();
    const known = analysisTab(idKnown);
    fake.leaves.set(
        WORKSPACE_LEAF_KEY,
        payloadWithUnknownTab(known, unknownTab(idUnknown), idUnknown),
    );
    fake.leaves.set(idKnown, encodedTree({ dirty: true, comment: "known" }));
    fake.leaves.set(idUnknown, encodedTree({ dirty: true, comment: "unknown" }));
    fake.leaves.set(idOrphan, encodedTree());

    expect(await freshStart(fake.native)).toEqual({
        kind: "restored",
        tabCount: 1,
        skippedCount: 1,
    });
    expect(fake.quarantined).toEqual([{ keys: [idUnknown] }]);
    expect(sessionStorage.getItem(idKnown)).not.toBeNull();
    expect(sessionStorage.getItem(idUnknown)).toBeNull();
    const seeded = parseStoredWorkspaceStrict(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)!)!;
    expect(seeded.tabs).toEqual([known]);
    expect(seeded.activeTab).toBe(idKnown);
    const notices: string[] = [];
    flushWorkspaceSessionNotices((msg) => notices.push(msg));
    expect(notices).toEqual([
        enUSCatalogue.translation["WorkspaceSession.SkippedTabs_one"].replace("{{count}}", "1"),
    ]);

    const jotai = createJotaiStore();
    jotai.set(tabsAtom, [known]);
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await mirror.drain();
    mirror.stop();
    expect(fake.calls).toContain(`remove:${idOrphan}`);
    expect(fake.calls).not.toContain(`remove:${idUnknown}`);
    const stored = parseStoredWorkspaceStrict(fake.leaves.get(WORKSPACE_LEAF_KEY)!)!;
    expect(stored.tabs).toEqual([known]);
});

test("the game of an unknown tab is found under its tree key, and a shared one stays with the known tab", async () => {
    const idKnown = crypto.randomUUID();
    const idTree = crypto.randomUUID();
    const unknown = { ...unknownTab(crypto.randomUUID()), treeKey: idTree };

    const own = fakeSessionNative();
    own.leaves.set(
        WORKSPACE_LEAF_KEY,
        payloadWithUnknownTab(analysisTab(idKnown), unknown, idKnown),
    );
    own.leaves.set(idKnown, encodedTree());
    own.leaves.set(idTree, encodedTree({ dirty: true }));
    expect((await freshStart(own.native)).kind).toBe("restored");
    expect(own.quarantined).toEqual([{ keys: [idTree] }]);

    sessionStorage.clear();
    const shared = fakeSessionNative();
    shared.leaves.set(
        WORKSPACE_LEAF_KEY,
        payloadWithUnknownTab(analysisTab(idKnown), { ...unknown, treeKey: idKnown }, idKnown),
    );
    shared.leaves.set(idKnown, encodedTree());
    expect(await freshStart(shared.native)).toEqual({
        kind: "restored",
        tabCount: 1,
        skippedCount: 0,
    });
    expect(shared.quarantined).toEqual([]);
    expect(sessionStorage.getItem(idKnown)).not.toBeNull();
});

test("an unknown tab without a stored game is dropped without a notice", async () => {
    const fake = fakeSessionNative();
    const known = analysisTab();
    fake.leaves.set(
        WORKSPACE_LEAF_KEY,
        payloadWithUnknownTab(known, unknownTab(crypto.randomUUID()), known.value),
    );
    fake.leaves.set(known.value, encodedTree());

    expect(await freshStart(fake.native)).toEqual({
        kind: "restored",
        tabCount: 1,
        skippedCount: 0,
    });
    expect(fake.quarantined).toEqual([]);
    expect(
        parseStoredWorkspaceStrict(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)!)!.tabs,
    ).toEqual([known]);
    const notices: string[] = [];
    flushWorkspaceSessionNotices((msg) => notices.push(msg));
    expect(notices).toEqual([]);
});

test.each([
    ["an entry that names no tab id", (known: Tab) => ({ version: 1, tabs: [known, null] })],
    ["another version", (known: Tab) => ({ version: 2, tabs: [known] })],
    ["doubled tab ids", (known: Tab) => ({ version: 1, tabs: [known, known] })],
])("%s still puts the whole session aside", async (_name, build) => {
    const fake = fakeSessionNative();
    const known = analysisTab();
    fake.leaves.set(
        WORKSPACE_LEAF_KEY,
        serializeStorageValue({ ...build(known), activeTab: known.value }),
    );
    fake.leaves.set(known.value, encodedTree({ dirty: true }));

    expect((await freshStart(fake.native)).kind).toBe("quarantined");
    expect(fake.quarantined).toEqual([{ keys: null }]);
});

const RESTORED_FAMILIES = ["sessionWorkspace", "databaseView"] as const;

function trustedRestoredFamilies(): string[] {
    const { trustedFamilies } = collectOriginalPathOwners();
    return RESTORED_FAMILIES.filter((family) => trustedFamilies.includes(family));
}

test("a session that could not be read stays on disk, keeps its path owners and returns at the next start", async () => {
    const fake = fakeSessionNative();
    const tabs = [analysisTab(), analysisTab()];
    fake.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload(tabs));
    for (const tab of tabs) fake.leaves.set(tab.value, encodedTree({ dirty: true }));
    fake.setFailReadFixed(new Error("held by another program"));

    expect((await freshStart(fake.native)).kind).toBe("unavailable");
    expect(fake.quarantined).toEqual([]);
    expect(trustedRestoredFamilies()).toEqual([]);

    // The next process starts with an empty session storage.
    sessionStorage.clear();
    fake.setFailReadFixed(undefined);
    expect(await freshStart(fake.native)).toEqual({
        kind: "restored",
        tabCount: 2,
        skippedCount: 0,
    });
    for (const tab of tabs) expect(sessionStorage.getItem(tab.value)).not.toBeNull();
    expect(trustedRestoredFamilies()).toEqual([...RESTORED_FAMILIES]);
});

test("path owners stay untrusted when full storage refuses the session and the marker", async () => {
    const fake = fakeSessionNative();
    const tab = analysisTab();
    fake.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload([tab]));
    fake.leaves.set(tab.value, encodedTree());
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
    });
    try {
        expect(await freshStart(fake.native)).toEqual({ kind: "quota-failed" });
    } finally {
        setItem.mockRestore();
    }
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBeNull();
    expect(trustedRestoredFamilies()).toEqual([]);
});

test("clearing the store completely ends the unavailable state of this document", async () => {
    const fake = fakeSessionNative();
    fake.setFailReadFixed(new Error("io"));
    await freshStart(fake.native);
    const { mirror } = startedMirror(fake, [analysisTab()]);
    mirror.pause();
    mirror.resume({ clearedCompletely: true });
    await mirror.drain();
    mirror.stop();
    expect(trustedRestoredFamilies()).toEqual([...RESTORED_FAMILIES]);
});

test("path owners are trusted after an empty store, and untrusted after a reload that carries the marker", async () => {
    const fake = fakeSessionNative();
    expect(await freshStart(fake.native)).toEqual({ kind: "empty" });
    expect(trustedRestoredFamilies()).toEqual([...RESTORED_FAMILIES]);

    sessionStorage.setItem(WORKSPACE_SESSION_UNAVAILABLE_KEY, "1");
    expect(trustedRestoredFamilies()).toEqual([]);
});

test("read failure puts mirror in store-unavailable mode so earlier session is never overwritten", async () => {
    const fake = fakeSessionNative();
    fake.setFailReadFixed(new Error("permission denied"));

    const result = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    expect(result.kind).toBe("unavailable");

    const jotai = createJotaiStore();
    const id = crypto.randomUUID();
    const tab = analysisTab(id);
    sessionStorage.setItem(id, encodedTree({ dirty: true }));
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab]));
    jotai.set(tabsAtom, [tab]);

    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await mirror.drain();
    expect(mirror.isConfirmed(id)).toBe(false);
    expect(fake.calls.some((c) => c.startsWith("write:"))).toBe(false);
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBe("1");
    mirror.stop();

    // F7: A webview reload with the session marker still keeps the mirror in store-unavailable mode.
    const reloadResult = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: false, unreadable: false }),
    });
    expect(reloadResult).toEqual({ kind: "skipped", reason: "reload" });
    const reloadedMirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    reloadedMirror.start();
    await reloadedMirror.drain();
    expect(reloadedMirror.isConfirmed(id)).toBe(false);
    expect(fake.calls.some((c) => c.startsWith("write:"))).toBe(false);
    reloadedMirror.stop();
});

test("seeding quota failure rolls back seeded keys, does not quarantine healthy store, and enters store-unavailable mode", async () => {
    const fake = fakeSessionNative();
    const id1 = crypto.randomUUID();
    const id2 = crypto.randomUUID();
    fake.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload([analysisTab(id1), analysisTab(id2)]));
    fake.leaves.set(id1, encodedTree({ dirty: true }));
    fake.leaves.set(id2, encodedTree({ dirty: true }));

    const origSetItem = Storage.prototype.setItem;
    const setSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
    ) {
        if (key === id2) throw new DOMException("QuotaExceededError", "QuotaExceededError");
        origSetItem.call(this, key, value);
    });

    try {
        const result = await restoreWorkspaceSessionAtStart({
            native: fake.native,
            warn: () => undefined,
            sampleFresh: () => ({ fresh: true, unreadable: false }),
        });
        expect(result).toEqual({ kind: "quota-failed" });
        expect(sessionStorage.getItem(id1)).toBeNull();
        expect(sessionStorage.getItem(id2)).toBeNull();
        expect(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();
        expect(fake.quarantined).toEqual([]);
        expect(fake.leaves.has(id1)).toBe(true);
        const notices: string[] = [];
        flushWorkspaceSessionNotices((msg) => notices.push(msg));
        expect(notices).toEqual([enUSCatalogue.translation["WorkspaceSession.SeedQuotaFailed"]]);
    } finally {
        setSpy.mockRestore();
    }
});

test("setting off keeps dirty, undecodable and append-outstanding protected tabs, drops clean tabs and pageTabs, and hands them over as removal targets", async () => {
    const fake = fakeSessionNative();
    const idDirty = crypto.randomUUID();
    const idUndecodable = crypto.randomUUID();
    const idAppend = crypto.randomUUID();
    const idClean = crypto.randomUUID();

    localStorage.setItem(RESTORE_OPEN_TABS_KEY, "false");
    expect(readRestoreOpenTabsPreference()).toBe(false);

    const tabs = [
        analysisTab(idDirty, "Dirty"),
        analysisTab(idUndecodable, "Undecodable"),
        analysisTab(idAppend, "Append"),
        analysisTab(idClean, "Clean"),
    ];
    fake.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload(tabs, idClean));
    fake.leaves.set(PAGE_TABS_LEAF_KEY, serializeStorageValue(["settings"]));
    fake.leaves.set(idDirty, encodedTree({ dirty: true }));
    fake.leaves.set(idUndecodable, "corrupt-bytes");
    fake.leaves.set(idAppend, encodedTree({ dirty: false, appendAttempted: true }));
    fake.leaves.set(idClean, encodedTree({ dirty: false }));

    const result = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    expect(result).toEqual({ kind: "restored", tabCount: 3, skippedCount: 0 });
    expect(sessionStorage.getItem(idDirty)).not.toBeNull();
    expect(sessionStorage.getItem(idUndecodable)).toBe("corrupt-bytes");
    expect(sessionStorage.getItem(idAppend)).not.toBeNull();
    expect(sessionStorage.getItem(idClean)).toBeNull();
    expect(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY)).toBeNull();

    // Starting the mirror writes the new workspace leaf and then removes idClean and page-tabs,
    // never removing the workspace leaf itself (R21).
    const jotai = createJotaiStore();
    jotai.set(tabsAtom, [tabs[0]!, tabs[1]!, tabs[2]!]);
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await mirror.drain();
    expect(fake.leaves.has(idClean)).toBe(false);
    expect(fake.leaves.has(PAGE_TABS_LEAF_KEY)).toBe(false);
    expect(fake.leaves.has(WORKSPACE_LEAF_KEY)).toBe(true);
    expect(fake.calls.includes(`remove:${WORKSPACE_LEAF_KEY}`)).toBe(false);
    mirror.stop();
});

test("setting off with only clean tabs seeds nothing (default workspace)", async () => {
    const fake = fakeSessionNative();
    const idClean = crypto.randomUUID();
    localStorage.setItem(RESTORE_OPEN_TABS_KEY, "false");
    fake.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload([analysisTab(idClean)]));
    fake.leaves.set(idClean, encodedTree({ dirty: false }));

    const result = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    expect(result).toEqual({ kind: "restored", tabCount: 0, skippedCount: 0 });
    expect(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();
    expect(sessionStorage.getItem(idClean)).toBeNull();
});

// ---------------------------------------------------------------------------------------------
// O4: Unified Clear saved data helper

test("clearWorkspaceAndUnsavedBeforeWipe clears both stores on success and resumes appropriately on each failure branch", async () => {
    const wipe = vi.fn();
    const mirror = {
        pause: vi.fn(),
        resume: vi.fn(),
        drain: vi.fn().mockResolvedValue({ finished: true }),
    };
    const sessionNative = { clear: vi.fn().mockResolvedValue([]) };
    const legacyNative = { clear: vi.fn().mockResolvedValue([]) };

    await clearWorkspaceAndUnsavedBeforeWipe({ mirror, sessionNative, legacyNative, wipe });
    expect(mirror.pause).toHaveBeenCalledOnce();
    expect(sessionNative.clear).toHaveBeenCalledOnce();
    expect(legacyNative.clear).toHaveBeenCalledOnce();
    expect(wipe).toHaveBeenCalledOnce();
    expect(mirror.resume).not.toHaveBeenCalled();

    // Drain rejecting -> keeps session, resumes with clearedCompletely: false (F8f).
    wipe.mockClear();
    mirror.resume.mockClear();
    mirror.drain.mockRejectedValueOnce(new Error("drain boom"));
    await expect(
        clearWorkspaceAndUnsavedBeforeWipe({ mirror, sessionNative, legacyNative, wipe }),
    ).rejects.toThrow(/could not be removed/);
    expect(mirror.resume).toHaveBeenCalledWith({ clearedCompletely: false });
    expect(wipe).not.toHaveBeenCalled();

    // Session clear fails -> clearedCompletely: false (keeps store-unavailable if set).
    mirror.resume.mockClear();
    sessionNative.clear.mockRejectedValueOnce(new Error("io"));
    await expect(
        clearWorkspaceAndUnsavedBeforeWipe({ mirror, sessionNative, legacyNative, wipe }),
    ).rejects.toThrow(/could not be removed/);
    expect(mirror.resume).toHaveBeenCalledWith({ clearedCompletely: false });
    expect(wipe).not.toHaveBeenCalled();

    // Session clear returns leftovers -> keeps session, clearedCompletely: false (F8f).
    mirror.resume.mockClear();
    sessionNative.clear.mockResolvedValueOnce(["leftover-session"]);
    await expect(
        clearWorkspaceAndUnsavedBeforeWipe({ mirror, sessionNative, legacyNative, wipe }),
    ).rejects.toThrow(/could not be removed/);
    expect(mirror.resume).toHaveBeenCalledWith({ clearedCompletely: false });
    expect(wipe).not.toHaveBeenCalled();

    // Session clear succeeds, legacy clear rejects -> clearedCompletely: true (F8f).
    mirror.resume.mockClear();
    legacyNative.clear.mockRejectedValueOnce(new Error("legacy io"));
    await expect(
        clearWorkspaceAndUnsavedBeforeWipe({ mirror, sessionNative, legacyNative, wipe }),
    ).rejects.toThrow(/could not be removed/);
    expect(mirror.resume).toHaveBeenCalledWith({ clearedCompletely: true });
    expect(wipe).not.toHaveBeenCalled();

    // Session clear succeeds, legacy clear has leftovers -> clearedCompletely: true (R26).
    mirror.resume.mockClear();
    legacyNative.clear.mockResolvedValueOnce(["leftover-id"]);
    await expect(
        clearWorkspaceAndUnsavedBeforeWipe({ mirror, sessionNative, legacyNative, wipe }),
    ).rejects.toThrow(/could not be removed/);
    expect(mirror.resume).toHaveBeenCalledWith({ clearedCompletely: true });
    expect(wipe).not.toHaveBeenCalled();

    // Both stores cleared, wipe throws -> the session goes on, the mirror resumes rewriting all.
    mirror.resume.mockClear();
    wipe.mockImplementationOnce(() => {
        throw new DOMException("refused", "SecurityError");
    });
    await expect(
        clearWorkspaceAndUnsavedBeforeWipe({ mirror, sessionNative, legacyNative, wipe }),
    ).rejects.toThrow(/refused/);
    expect(mirror.resume).toHaveBeenCalledWith({ clearedCompletely: true });
});

// ---------------------------------------------------------------------------------------------
// F8: Additional regression tests (b, c, d, e, F2, F3, F5, F6, F10)

test("sampleFreshProcess -> workspaceStartedFresh handoff preserves fresh start across seeding and fails closed on unreadable storage (F8b)", async () => {
    vi.resetModules();
    const tabsMod = await import("@/state/atoms");
    expect(tabsMod.sampleFreshProcess(sessionStorage)).toEqual({ fresh: true, unreadable: false });
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([newTab()]));
    tabsMod.initializeWorkspace();
    expect(tabsMod.workspaceStartedFresh()).toBe(true);

    vi.resetModules();
    const tabsUnreadable = await import("@/state/atoms");
    const unreadableStorage = {
        getItem: () => {
            throw new DOMException("blocked", "SecurityError");
        },
    };
    expect(tabsUnreadable.sampleFreshProcess(unreadableStorage)).toEqual({
        fresh: false,
        unreadable: true,
    });
    expect(tabsUnreadable.workspaceStartedFresh()).toBe(false);
});

test("WorkspaceSessionMirror.resume keeps store-unavailable unless clearedCompletely and rewrites all mirrored keys (F8c)", async () => {
    const fake = fakeSessionNative();
    const jotai = createJotaiStore();
    const idDirty = crypto.randomUUID();
    const idClean = crypto.randomUUID();
    const tabDirty = analysisTab(idDirty, "Dirty");
    const tabClean = analysisTab(idClean, "Clean");
    sessionStorage.setItem(idDirty, encodedTree({ dirty: true }));
    sessionStorage.setItem(idClean, encodedTree({ dirty: false }));
    sessionStorage.setItem(PAGE_TABS_STORAGE_KEY, serializeStorageValue(["settings"]));
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tabDirty, tabClean], idDirty));
    sessionStorage.setItem(WORKSPACE_SESSION_UNAVAILABLE_KEY, "1");
    jotai.set(tabsAtom, [tabDirty, tabClean]);

    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
        storeUnavailable: true,
    });
    mirror.start();
    mirror.pause();
    mirror.resume({ clearedCompletely: false });
    await mirror.drain();
    expect(fake.calls.some((c) => c.startsWith("write:"))).toBe(false);
    expect(mirror.isConfirmed(idDirty)).toBe(false);
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBe("1");

    mirror.pause();
    mirror.resume({ clearedCompletely: true });
    await mirror.drain();
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBeNull();
    expect(fake.leaves.get(idDirty)).toBe(sessionStorage.getItem(idDirty));
    expect(fake.leaves.get(idClean)).toBe(sessionStorage.getItem(idClean));
    expect(fake.leaves.get(PAGE_TABS_LEAF_KEY)).toBe(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY));
    expect(fake.leaves.has(WORKSPACE_LEAF_KEY)).toBe(true);
    expect(mirror.isConfirmed(idDirty)).toBe(true);
    expect(mirror.isConfirmed(idClean)).toBe(true);
    mirror.stop();
});

test("quarantine throwing, partial quarantine failure, and skipped page-tabs quarantine failure enter store-unavailable mode with notice (F5, F8d)", async () => {
    // 1. Quarantine throws on invalid workspace.
    const fakeThrow = fakeSessionNative();
    fakeThrow.leaves.set(WORKSPACE_LEAF_KEY, "corrupt");
    fakeThrow.setFailQuarantine(new Error("quarantine io"));
    const resThrow = await restoreWorkspaceSessionAtStart({
        native: fakeThrow.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    expect(resThrow).toEqual({ kind: "quarantined", storeUnavailable: true });
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBe("1");

    // 2. Quarantine returns partial failed keys.
    sessionStorage.clear();
    resetWorkspaceSessionForTests();
    const fakePartial = fakeSessionNative();
    const idBad = crypto.randomUUID();
    fakePartial.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload([analysisTab(idBad)]));
    fakePartial.skipped.set(idBad, "not UTF-8");
    fakePartial.setQuarantineFailedKeys([idBad]);
    await restoreWorkspaceSessionAtStart({
        native: fakePartial.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBe("1");

    // 3. F5: Skipped page-tabs leaf with failed quarantine queues a notice even with 0 skipped tree keys.
    sessionStorage.clear();
    resetWorkspaceSessionForTests();
    const fakePageTabs = fakeSessionNative();
    const idGood = crypto.randomUUID();
    fakePageTabs.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload([analysisTab(idGood)]));
    fakePageTabs.leaves.set(idGood, encodedTree({ dirty: false }));
    fakePageTabs.skipped.set(PAGE_TABS_LEAF_KEY, "not UTF-8");
    fakePageTabs.setFailQuarantine(new Error("rename denied"));
    await restoreWorkspaceSessionAtStart({
        native: fakePageTabs.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    const notices: string[] = [];
    flushWorkspaceSessionNotices((msg) => notices.push(msg));
    expect(notices).toHaveLength(1);
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBe("1");
});

test("first dirty transition on a real persisted TreeStore created after start flushes and writes the new dirty state immediately (G1, F2, F3)", async () => {
    const fake = fakeSessionNative();
    const idRestored = crypto.randomUUID();
    const idLeftover = crypto.randomUUID();
    const tabRestored = analysisTab(idRestored, "Restored");
    const restoredTree = encodedTree({ dirty: false, comment: "before-edit" });
    fake.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload([tabRestored], idRestored));
    fake.leaves.set(idRestored, restoredTree);
    fake.leaves.set(idLeftover, encodedTree({ dirty: false }));

    await restoreWorkspaceSessionAtStart({
        native: fake.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });

    const jotai = createJotaiStore();
    jotai.set(tabsAtom, [tabRestored]);
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
    });
    mirror.start();

    try {
        // F3: Leftover UUID is removed on start without waiting for a workspace write.
        await vi.advanceTimersByTimeAsync(0);
        expect(fake.leaves.has(idLeftover)).toBe(false);

        // G1 + F2: Real persisted TreeStore created AFTER mirror.start() writes the NEW dirty
        // state immediately (zero-delay tasks, strictly below WORKSPACE_SESSION_WRITE_DELAY_MS):
        // the flush runs in the task after the edit (f-20261201-06), its committed write goes to
        // the durable store at once.
        const realStore = getOrCreateTreeStore(idRestored);
        realStore.getState().setComment("dirty-edit");
        // Nothing is flushed in the edit's own task, its microtasks included.
        await Promise.resolve();
        await Promise.resolve();
        expect(decodeLegacyOrCompressed(sessionStorage.getItem(idRestored)!)?.state.dirty).toBe(
            false,
        );
        // A few zero-delay tasks, far below the 1,000 ms of a delayed write.
        await vi.advanceTimersByTimeAsync(50);
        expect(WORKSPACE_SESSION_WRITE_DELAY_MS).toBeGreaterThan(50);

        const durableRaw = fake.leaves.get(idRestored);
        expect(durableRaw).toBeDefined();
        const decoded = decodeLegacyOrCompressed(durableRaw!);
        expect(decoded?.state.dirty).toBe(true);
        expect(decoded?.state.root.comment).toBe("dirty-edit");

        // Only the transition writes at once: a further edit of the dirty tab takes the delay.
        realStore.getState().setComment("second-edit");
        await vi.advanceTimersByTimeAsync(400);
        expect(decodeLegacyOrCompressed(fake.leaves.get(idRestored)!)?.state.root.comment).toBe(
            "dirty-edit",
        );
        await vi.advanceTimersByTimeAsync(WORKSPACE_SESSION_WRITE_DELAY_MS);
        expect(decodeLegacyOrCompressed(fake.leaves.get(idRestored)!)?.state.root.comment).toBe(
            "second-edit",
        );
    } finally {
        mirror.stop();
        closeTreeStore(idRestored);
    }
});

test("dirty + close in one synchronous turn still removes the leaf after the durable workspace drops it, and a failing flush on first dirty edit still notifies (H1, H2)", async () => {
    // H1: dirty + close in the same synchronous turn must not cancel removal.
    const fake = fakeSessionNative();
    const id = crypto.randomUUID();
    const tab = analysisTab(id, "DirtyThenClosed");
    const initialTree = encodedTree({ dirty: false });
    sessionStorage.setItem(id, initialTree);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab], id));

    const jotai = createJotaiStore();
    jotai.set(tabsAtom, [tab]);
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
    });
    mirror.start();
    const store = getOrCreateTreeStore(id);
    await mirror.drain();
    expect(fake.leaves.has(id)).toBe(true);

    const replacement = newTab();
    try {
        // Turn dirty and close synchronously in one turn.
        store.getState().setComment("dirty-before-close");
        sessionStorage.removeItem(id);
        sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([replacement]));
        jotai.set(tabsAtom, [replacement]);

        await vi.advanceTimersByTimeAsync(0);
        await mirror.drain();
        expect(fake.leaves.has(id)).toBe(false);
    } finally {
        mirror.stop();
        closeTreeStore(id);
    }

    // H2: A failing flush on the first dirty edit still reports through notifications.show.
    const idQuota = crypto.randomUUID();
    const tabQuota = analysisTab(idQuota, "QuotaTab");
    sessionStorage.setItem(idQuota, encodedTree({ dirty: false }));
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tabQuota], idQuota));
    jotai.set(tabsAtom, [tabQuota]);
    const mirrorQuota = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
    });
    mirrorQuota.start();
    const quotaStore = getOrCreateTreeStore(idQuota);
    const showSpy = vi.spyOn(notifications, "show").mockImplementation(() => "");
    const setSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("QuotaExceededError", "QuotaExceededError");
    });
    try {
        quotaStore.getState().setComment("trigger-quota-error");
        await vi.advanceTimersByTimeAsync(0);
        expect(showSpy).toHaveBeenCalled();
    } finally {
        setSpy.mockRestore();
        showSpy.mockRestore();
        mirrorQuota.stop();
        tabStorage.remove(idQuota);
        closeTreeStore(idQuota);
    }
});

test("generation guard ignores a late first tree write after close, and stop schedules no retry timer on an in-flight remove rejection (G4, H3b)", async () => {
    const fake = fakeSessionNative();
    const jotai = createJotaiStore();
    const idClosing = crypto.randomUUID();
    const tabClosing = analysisTab(idClosing, "Closing");
    const firstTree = encodedTree({ dirty: true, comment: "first-write-in-flight" });
    sessionStorage.setItem(idClosing, firstTree);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tabClosing], idClosing));
    jotai.set(tabsAtom, [tabClosing]);

    // H3(b): Hold the tab's VERY FIRST tree write in flight before it is ever durable.
    fake.holdKey(idClosing);
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toContain(`write:${idClosing}`);
    expect(mirror.isConfirmed(idClosing)).toBe(false);

    // Close the tab while its first tree write is still in flight.
    const replacement = newTab();
    sessionStorage.removeItem(idClosing);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([replacement]));
    jotai.set(tabsAtom, [replacement]);
    await vi.advanceTimersByTimeAsync(0);

    // Watch confirmed-change notifications while releasing the stale in-flight write:
    // the generation guard must prevent marking it durable or triggering another workspace write.
    const confirmedEvents = vi.fn();
    const unsub = mirror.onConfirmedChange(confirmedEvents);
    fake.releaseKey(idClosing);
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
    expect(confirmedEvents).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    unsub();

    await mirror.drain();
    const durableWs = parseStoredWorkspaceStrict(fake.leaves.get(WORKSPACE_LEAF_KEY)!)!;
    expect(durableWs.tabs.map((t) => t.value)).toEqual([replacement.value]);
    expect(fake.leaves.has(idClosing)).toBe(false);
    expect(mirror.isConfirmed(idClosing)).toBe(false);

    // G4(b): Make removeLeaf genuinely in flight, call stop(), reject it, assert 0 retry timers.
    const idStop = crypto.randomUUID();
    const tabStop = analysisTab(idStop, "StopTab");
    sessionStorage.setItem(idStop, encodedTree({ dirty: false }));
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tabStop]));
    jotai.set(tabsAtom, [tabStop]);
    await mirror.drain();

    fake.holdRemoveKey(idStop);
    sessionStorage.removeItem(idStop);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([replacement]));
    jotai.set(tabsAtom, [replacement]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.calls).toContain(`remove:${idStop}`);

    mirror.stop();
    fake.rejectRemoveKey(idStop, new Error("remove failed after stop"));
    await Promise.resolve();
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
});

test("markWorkspaceSessionRestoreFailed sets storeUnavailable, persists marker, queues notice, and survives a throwing sessionStorage getter (G2, H3c)", async () => {
    const fake = fakeSessionNative();
    markWorkspaceSessionRestoreFailed(new Error("boom"), sessionStorage);
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBe("1");
    const notices: string[] = [];
    flushWorkspaceSessionNotices((msg) => notices.push(msg));
    expect(notices).toHaveLength(1);

    const jotai = createJotaiStore();
    const id = crypto.randomUUID();
    const tab = analysisTab(id);
    sessionStorage.setItem(id, encodedTree({ dirty: true }));
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab]));
    jotai.set(tabsAtom, [tab]);
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await mirror.drain();
    expect(mirror.isConfirmed(id)).toBe(false);
    expect(fake.calls.some((c) => c.startsWith("write:"))).toBe(false);
    mirror.stop();

    // H3(c): Clear WORKSPACE_SESSION_UNAVAILABLE_KEY before the throwing-getter subtest so the
    // assertion depends solely on the in-memory flag set by the function itself.
    sessionStorage.removeItem(WORKSPACE_SESSION_UNAVAILABLE_KEY);
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBeNull();
    resetWorkspaceSessionForTests();
    const origDesc = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")!;
    Object.defineProperty(globalThis, "sessionStorage", {
        get() {
            throw new DOMException("blocked", "SecurityError");
        },
        configurable: true,
    });
    try {
        expect(() => markWorkspaceSessionRestoreFailed(new Error("boom2"))).not.toThrow();
    } finally {
        Object.defineProperty(globalThis, "sessionStorage", origDesc);
    }
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBeNull();
    const notices2: string[] = [];
    flushWorkspaceSessionNotices((msg) => notices2.push(msg));
    expect(notices2).toEqual([
        enUSCatalogue.translation["WorkspaceSession.RestoreFailed"].replace(
            "{{category}}",
            errorCategoryOf(new Error("boom2")),
        ),
    ]);
    expect(notices2[0]).not.toContain("{{");
    const mirror2 = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror2.start();
    await mirror2.drain();
    expect(mirror2.isConfirmed(id)).toBe(false);
    expect(fake.calls.some((c) => c.startsWith("write:"))).toBe(false);
    mirror2.stop();
});

test("on reload start, closing a tab does not remove its tree leaf even when drain triggers startEligibleRemovals while the first workspace write is held (G3, H3a)", async () => {
    const fake = fakeSessionNative();
    const id = crypto.randomUUID();
    const tab = analysisTab(id, "Reloaded");
    const tree = encodedTree({ dirty: false });
    sessionStorage.setItem(id, tree);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab], id));
    fake.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload([tab], id));
    fake.leaves.set(id, tree);

    const res = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: false, unreadable: false }),
    });
    expect(res).toEqual({ kind: "skipped", reason: "reload" });

    const jotai = createJotaiStore();
    jotai.set(tabsAtom, [tab]);
    fake.holdKey(WORKSPACE_LEAF_KEY);
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();

    // Close the tab while the session's first workspace write is held, then call drain(50) which
    // explicitly invokes startEligibleRemovals(true): with durableWorkspaceSynced=false, removeLeaf
    // must NOT run until the workspace write finishes.
    const replacement = newTab();
    sessionStorage.removeItem(id);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([replacement]));
    jotai.set(tabsAtom, [replacement]);
    const drainPromise = mirror.drain(50);
    await vi.advanceTimersByTimeAsync(50);
    await drainPromise;
    expect(fake.calls.includes(`remove:${id}`)).toBe(false);
    expect(fake.leaves.has(id)).toBe(true);

    // Once the workspace write commits durably, removal runs.
    fake.releaseKey(WORKSPACE_LEAF_KEY);
    await mirror.drain();
    expect(fake.leaves.has(id)).toBe(false);
    mirror.stop();
});

test("MAX_WORKSPACE_TABS fits within WORKSPACE_SESSION_READ_MAX_KEYS so restore reads in one request (G5)", () => {
    expect(MAX_WORKSPACE_TABS).toBeLessThanOrEqual(WORKSPACE_SESSION_READ_MAX_KEYS);
});

test("seeded file and database tabs are retained by collectOriginalPathOwners and pageTabs mirror", async () => {
    const fake = fakeSessionNative();
    const fileTabId = crypto.randomUUID();
    const dbTabId = crypto.randomUUID();
    const fileTab: Tab = {
        value: fileTabId,
        name: "repertoire.pgn",
        type: "analysis",
        gameOrigin: {
            kind: "file",
            file: {
                type: "file",
                handle: { id: { id: "file-handle-1" }, kind: "fileWorkspace" },
                name: "repertoire.pgn",
                numGames: 1,
                metadata: { type: "game", tags: [] },
                lastModified: 1,
            },
            gameNumber: 0,
        },
    };
    const dbTab: Tab = {
        value: dbTabId,
        name: "master.db3",
        type: "analysis",
        gameOrigin: {
            kind: "database",
            database: { id: { id: "db-handle-1" }, kind: "database" },
            gameId: 42,
        },
    };

    localStorage.setItem(RESTORE_OPEN_TABS_KEY, "true");
    fake.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload([fileTab, dbTab], fileTabId));
    fake.leaves.set(fileTabId, encodedTree({ dirty: true }));
    fake.leaves.set(dbTabId, encodedTree({ dirty: false }));

    const result = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
    });
    expect(result).toEqual({ kind: "restored", tabCount: 2, skippedCount: 0 });

    const owners = collectOriginalPathOwners(localStorage, sessionStorage);
    const retainedIds = owners.retainedIds.map((entry) => entry.id);
    expect(retainedIds).toContain("file-handle-1");
    expect(retainedIds).toContain("db-handle-1");
    expect(owners.trustedFamilies).toContain("sessionWorkspace");

    const jotai = createJotaiStore();
    jotai.set(tabsAtom, [fileTab, dbTab]);
    const mirror = new WorkspaceSessionMirror({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    jotai.set(pageTabsAtom, () => ["settings"]);
    await mirror.drain();
    expect(fake.leaves.get(PAGE_TABS_LEAF_KEY)).toBe(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY));
    mirror.stop();
});

test("unknown baseline learns present disk leaves before first workspace write on reload and after failed clear, and enters store-unavailable on listNames failure (C1)", async () => {
    // 1. Reload start: 3 tabs whose leaves exist on disk and whose re-writes are held.
    const fakeReload = fakeSessionNative();
    const reloadIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const reloadTabs = reloadIds.map((id, i) => analysisTab(id, `Game ${i + 1}`));
    for (const id of reloadIds) {
        const tree = encodedTree({ dirty: true, comment: `saved-${id}` });
        fakeReload.leaves.set(id, tree);
        sessionStorage.setItem(id, encodedTree({ dirty: true, comment: `live-${id}` }));
        fakeReload.holdKey(id);
    }
    const wsPayload = workspacePayload(reloadTabs, reloadIds[0]!);
    fakeReload.leaves.set(WORKSPACE_LEAF_KEY, wsPayload);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, wsPayload);

    const reloadRes = await restoreWorkspaceSessionAtStart({
        native: fakeReload.native,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: false, unreadable: false }),
    });
    expect(reloadRes).toEqual({ kind: "skipped", reason: "reload" });

    const jotaiReload = createJotaiStore();
    jotaiReload.set(tabsAtom, reloadTabs);
    const mirrorReload = new WorkspaceSessionMirror({
        native: fakeReload.native,
        jotaiStore: jotaiReload,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirrorReload.start();
    await vi.advanceTimersByTimeAsync(0);
    // Allow listNames() + workspace write to settle while all 3 tree writes remain held.
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
    expect(fakeReload.calls).toContain("listNames");
    expect(fakeReload.calls).toContain(`write:${WORKSPACE_LEAF_KEY}`);
    const firstReloadWs = parseStoredWorkspaceStrict(fakeReload.leaves.get(WORKSPACE_LEAF_KEY)!)!;
    expect(firstReloadWs.tabs.map((t) => t.value)).toEqual(reloadIds);
    // Present-on-disk eligibility does not mark tabs confirmed before their current tree is written.
    for (const id of reloadIds) {
        expect(mirrorReload.isConfirmed(id)).toBe(false);
    }
    for (const id of reloadIds) fakeReload.releaseKey(id);
    await mirrorReload.drain();
    for (const id of reloadIds) {
        expect(mirrorReload.isConfirmed(id)).toBe(true);
    }

    // 2. resume({ clearedCompletely: false }): leaves remain on disk, re-writes held -> workspace keeps all 3.
    mirrorReload.pause();
    for (const id of reloadIds) fakeReload.holdKey(id);
    fakeReload.calls.length = 0;
    mirrorReload.resume({ clearedCompletely: false });
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
    expect(fakeReload.calls).toContain("listNames");
    expect(fakeReload.calls).toContain(`write:${WORKSPACE_LEAF_KEY}`);
    const resumedWs = parseStoredWorkspaceStrict(fakeReload.leaves.get(WORKSPACE_LEAF_KEY)!)!;
    expect(resumedWs.tabs.map((t) => t.value)).toEqual(reloadIds);
    for (const id of reloadIds) {
        expect(mirrorReload.isConfirmed(id)).toBe(false);
    }
    for (const id of reloadIds) fakeReload.releaseKey(id);
    await mirrorReload.drain();
    mirrorReload.stop();

    // 3. listNames failure -> enters store-unavailable mode with notice, no workspace write.
    sessionStorage.clear();
    resetWorkspaceSessionForTests();
    const fakeFail = fakeSessionNative();
    const failId = crypto.randomUUID();
    const failTab = analysisTab(failId, "Protected");
    const failTree = encodedTree({ dirty: true });
    fakeFail.leaves.set(failId, failTree);
    fakeFail.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload([failTab], failId));
    sessionStorage.setItem(failId, failTree);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([failTab], failId));
    fakeFail.holdKey(failId);

    const failingNative: WorkspaceSessionNative = {
        ...fakeFail.native,
        listNames: async () => {
            fakeFail.calls.push("listNames");
            throw new Error("disk unreadable");
        },
    };
    const jotaiFail = createJotaiStore();
    jotaiFail.set(tabsAtom, [failTab]);
    const notifyFail = vi.fn();
    const mirrorFail = new WorkspaceSessionMirror({
        native: failingNative,
        jotaiStore: jotaiFail,
        notify: notifyFail,
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirrorFail.start();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 10; i++) {
        await Promise.resolve();
    }
    expect(fakeFail.calls).toContain("listNames");
    expect(fakeFail.calls).not.toContain(`write:${WORKSPACE_LEAF_KEY}`);
    expect(sessionStorage.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY)).toBe("1");
    expect(notifyFail).toHaveBeenCalledTimes(1);
    expect(notifyFail.mock.calls[0]?.[0]).toBe(
        enUSCatalogue.translation["WorkspaceSession.WriteFailed"].replace(
            "{{category}}",
            errorCategoryOf(new Error("disk unreadable")),
        ),
    );
    expect(mirrorFail.isConfirmed(failId)).toBe(false);
    fakeFail.releaseKey(failId);
    await mirrorFail.drain();
    expect(fakeFail.calls).not.toContain(`write:${WORKSPACE_LEAF_KEY}`);
    mirrorFail.stop();
});

test("a truncated leaf listing still counts an open tab's present leaf as durable for the first workspace write", async () => {
    const fake = fakeSessionNative();
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    const tabs = ids.map((id, i) => analysisTab(id, `Game ${i + 1}`));
    for (const id of ids) {
        fake.leaves.set(id, encodedTree({ dirty: true, comment: `saved-${id}` }));
        sessionStorage.setItem(id, encodedTree({ dirty: true, comment: `live-${id}` }));
        fake.holdKey(id);
    }
    const payload = workspacePayload(tabs, ids[0]!);
    fake.leaves.set(WORKSPACE_LEAF_KEY, payload);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, payload);
    // The listing hides the second tab's leaf beyond its cap.
    const native = {
        ...fake.native,
        listNames: async (): Promise<WorkspaceSessionNames> => {
            fake.calls.push("listNames");
            return { names: [ids[0]!], omitted: 1 };
        },
    };
    const jotai = createJotaiStore();
    jotai.set(tabsAtom, tabs);
    const mirror = new WorkspaceSessionMirror({
        native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    });
    mirror.start();
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(fake.calls).toContain(`write:${WORKSPACE_LEAF_KEY}`);
    const durable = parseStoredWorkspaceStrict(fake.leaves.get(WORKSPACE_LEAF_KEY)!)!;
    expect(durable.tabs.map((t) => t.value)).toEqual(ids);
    for (const id of ids) fake.releaseKey(id);
    await mirror.drain();
    mirror.stop();
});

test("restore classification keeps a dirty review tab and never treats a malformed review field as undecodable", async () => {
    const fake = fakeSessionNative();
    const dirtyId = crypto.randomUUID();
    const cleanMalformedId = crypto.randomUUID();
    const tabs = [analysisTab(dirtyId, "Review"), analysisTab(cleanMalformedId, "Clean Malformed")];

    const dirtyTree = defaultTree();
    dirtyTree.dirty = true;
    dirtyTree.scoresheetReview = { stopped: { ply: 2, tokens: ["Nf3"] } };
    fake.leaves.set(
        dirtyId,
        serializeStorageValue({ version: TREE_STORAGE_VERSION, state: dirtyTree }),
    );

    const cleanMalformed = defaultTree() as unknown as Record<string, unknown>;
    cleanMalformed.dirty = false;
    cleanMalformed.scoresheetReview = { stopped: { ply: -5, tokens: ["bad"] } };
    fake.leaves.set(
        cleanMalformedId,
        serializeStorageValue({ version: TREE_STORAGE_VERSION, state: cleanMalformed }),
    );
    fake.leaves.set(WORKSPACE_LEAF_KEY, workspacePayload(tabs, dirtyId));

    // With "Restore open tabs at start" off, only dirty/undecodable/append-outstanding tabs stay.
    // A clean tab with a malformed scoresheetReview must be classified as clean (dropped), never undecodable.
    const result = await restoreWorkspaceSessionAtStart({
        native: fake.native,
        session: sessionStorage,
        local: localStorage,
        warn: () => undefined,
        sampleFresh: () => ({ fresh: true, unreadable: false }),
        readRestorePreference: () => false,
    });

    expect(result).toEqual({ kind: "restored", tabCount: 1, skippedCount: 0 });
    const restoredWorkspace = parseStoredWorkspaceStrict(
        sessionStorage.getItem(WORKSPACE_STORAGE_KEY)!,
    )!;
    expect(restoredWorkspace.tabs.map((tab) => tab.value)).toEqual([dirtyId]);
    const restoredReview = decodeLegacyOrCompressed(sessionStorage.getItem(dirtyId)!)!;
    expect(restoredReview.state.scoresheetReview).toEqual({ stopped: { ply: 2, tokens: ["Nf3"] } });
});

test("a value a closing surface writes reaches the disk through the running mirror's drain", async () => {
    expect(await drainWorkspaceSession()).toEqual({ finished: true });

    const fake = fakeSessionNative();
    const jotai = createJotaiStore();
    const id = crypto.randomUUID();
    const tab = analysisTab(id);
    const before = encodedTree({ dirty: true, comment: "before closing" });
    sessionStorage.setItem(id, before);
    sessionStorage.setItem(WORKSPACE_STORAGE_KEY, workspacePayload([tab], id));
    jotai.set(tabsAtom, [tab]);
    const mirror = getWorkspaceSessionMirror(() => ({
        native: fake.native,
        jotaiStore: jotai,
        notify: vi.fn(),
        warn: () => undefined,
        treeStoreFor: () => null,
    }));
    mirror.start();
    await drainWorkspaceSession();
    expect(fake.leaves.get(id)).toBe(before);

    const closing = encodedTree({ dirty: true, comment: "written while closing" });
    const save = () => sessionStorage.setItem(id, closing);
    window.addEventListener("beforeunload", save);
    try {
        await settleBeforeExit(drainWorkspaceSession, vi.fn());
    } finally {
        window.removeEventListener("beforeunload", save);
    }
    expect(fake.leaves.get(id)).toBe(closing);
});
