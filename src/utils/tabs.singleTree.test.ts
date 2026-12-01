import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createStore } from "jotai";
import { initializeI18n } from "@/i18n";
import type { FileMetadata } from "@/components/files/file";
import { tabsAtom, updateTabById } from "@/state/atoms";
import { closeTreeStore, createTreeStore } from "@/state/store/tree";
import { tabStorage } from "@/state/store/tabStorage";
import { removeFileFreshness } from "@/state/fileFreshness";
import { defaultTree } from "./treeReducer";
import { saveToFile, saveToLibraryFile, type GameOrigin, type Tab } from "./tabs";

const native = vi.hoisted(() => ({
    writeGame: vi.fn(),
    countPgnGames: vi.fn(),
    collectionForDatabase: vi.fn(),
}));
const layout = vi.hoisted(() => ({ singleTreeChapterOf: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: native }));
vi.mock("@/components/files/repertoireColor", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/components/files/repertoireColor")>()),
    singleTreeChapterOf: layout.singleTreeChapterOf,
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@/state/persistError", () => ({ reportPersistError: vi.fn() }));

const treeFile: FileMetadata = {
    type: "file",
    handle: { id: { id: "tree-file" }, kind: "fileWorkspace" },
    name: "White tree.pgn",
    numGames: 1,
    metadata: { type: "repertoire", tags: [] },
    lastModified: 1,
};
const ids: string[] = [];

function fixture(origin: GameOrigin) {
    const id = crypto.randomUUID();
    ids.push(id);
    const workspace = createStore();
    const tab: Tab = { value: id, type: "analysis", name: "Draft", gameOrigin: origin };
    workspace.set(tabsAtom, [tab], id);
    const store = createTreeStore(id, { ...defaultTree(), sourceStamp: null });
    store.getState().makeMove({ payload: "e4" });
    const getTab = (key: string) => workspace.get(tabsAtom).find((item) => item.value === key);
    const updateTab: Parameters<typeof saveToFile>[0]["updateTab"] = (key, update, acknowledge) =>
        updateTabById((...args) => workspace.set(tabsAtom, ...args), key, update, acknowledge);
    return {
        id,
        workspace,
        store,
        getTab,
        args: () => ({ tab: getTab(id), store, getTab, updateTab }),
    };
}

beforeEach(async () => {
    await initializeI18n();
    native.writeGame.mockReset().mockResolvedValue({ stamp: "b".repeat(64), revision: "saved" });
    native.countPgnGames.mockReset().mockResolvedValue(1);
    native.collectionForDatabase.mockReset().mockResolvedValue(null);
    layout.singleTreeChapterOf
        .mockReset()
        .mockResolvedValue({ chapter: 0, headers: {}, nodes: [] });
});
afterEach(() => {
    ids.splice(0).forEach((id) => {
        closeTreeStore(id);
        removeFileFreshness(id);
    });
    tabStorage.flush();
    sessionStorage.clear();
});

test("Save to an existing single-tree file refuses before anything is written", async () => {
    const f = fixture({ kind: "none" });
    const result = await saveToLibraryFile({ ...f.args(), file: treeFile });
    expect(result).toMatchObject({
        status: "failed",
        error: { message: expect.stringContaining("Add lines to a repertoire") },
    });
    expect(native.countPgnGames).not.toHaveBeenCalled();
    expect(native.writeGame).not.toHaveBeenCalled();
    // Nothing was attempted, so a later store to another file is not reported as uncertain.
    expect(f.store.getState().storeAttempts ?? []).toEqual([]);
    expect(f.getTab(f.id)?.gameOrigin).toEqual({ kind: "none" });
});

test("a new-game draft of a single-tree file refuses its save the same way", async () => {
    const f = fixture({ kind: "fileDraft", file: treeFile });
    const result = await saveToFile({ ...f.args(), isUserSave: true });
    expect(result).toMatchObject({ status: "failed" });
    expect(native.writeGame).not.toHaveBeenCalled();
    expect(f.getTab(f.id)?.gameOrigin).toEqual({ kind: "fileDraft", file: treeFile });
});

test("a chapter repertoire still takes the game", async () => {
    layout.singleTreeChapterOf.mockResolvedValue(null);
    const f = fixture({ kind: "none" });
    expect(await saveToLibraryFile({ ...f.args(), file: treeFile })).toBe("saved");
    expect(native.writeGame).toHaveBeenCalledExactlyOnceWith(
        treeFile.handle,
        1,
        expect.stringContaining("e4"),
        { kind: "append" },
    );
});

test("a tab closed while the kind is asked writes nothing", async () => {
    let answer!: (chapter: null) => void;
    layout.singleTreeChapterOf.mockReturnValue(
        new Promise((resolve) => {
            answer = resolve;
        }),
    );
    const f = fixture({ kind: "none" });
    const saving = saveToLibraryFile({ ...f.args(), file: treeFile });
    await vi.waitFor(() => expect(layout.singleTreeChapterOf).toHaveBeenCalledOnce());
    f.workspace.set(tabsAtom, []);
    answer(null);
    expect(await saving).toBe("superseded");
    expect(native.countPgnGames).not.toHaveBeenCalled();
    expect(native.writeGame).not.toHaveBeenCalled();
});
