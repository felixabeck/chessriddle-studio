import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createStore } from "jotai";
import { initializeI18n } from "@/i18n";
import type { FileMetadata } from "@/components/files/file";
import { tabsAtom, updateTabById } from "@/state/atoms";
import { closeTreeStore, createTreeStore } from "@/state/store/tree";
import { tabStorage } from "@/state/store/tabStorage";
import { fileWriteRevision } from "@/platform/fileWrites";
import { removeFileFreshness } from "@/state/fileFreshness";
import { defaultTree } from "./treeReducer";
import { saveToFile, saveToLibraryFile, type GameOrigin, type Tab } from "./tabs";

const native = vi.hoisted(() => ({
    writeGame: vi.fn(),
    countPgnGames: vi.fn(),
    collectionForDatabase: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({ tauri: native }));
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
});
afterEach(() => {
    ids.splice(0).forEach((id) => {
        closeTreeStore(id);
        removeFileFreshness(id);
    });
    tabStorage.flush();
    sessionStorage.clear();
});

// A repertoire is its games (f-20261212-08): a one-game repertoire — tagged single-tree once or
// not — takes a second game like any other file.
test("Save to an existing one-game repertoire appends the game as its second", async () => {
    const f = fixture({ kind: "none" });
    expect(await saveToLibraryFile({ ...f.args(), file: treeFile })).toBe("saved");
    expect(native.writeGame).toHaveBeenCalledExactlyOnceWith(
        treeFile.handle,
        1,
        expect.stringContaining("e4"),
        { kind: "append" },
    ); // No write marks a repertoire as one tree any more.
    expect(native.writeGame.mock.calls[0][2]).not.toContain("RepertoireLayout");
});

test("a new-game draft of a one-game repertoire saves as its second game", async () => {
    const f = fixture({ kind: "fileDraft", file: treeFile });
    expect(await saveToFile({ ...f.args(), isUserSave: true })).toBe("saved");
    expect(native.writeGame).toHaveBeenCalledExactlyOnceWith(
        treeFile.handle,
        1,
        expect.stringContaining("e4"),
        { kind: "append" },
    );
});

test("a tab closed while the games are counted writes nothing", async () => {
    let answer!: (count: number) => void;
    native.countPgnGames.mockReturnValue(
        new Promise((resolve) => {
            answer = resolve;
        }),
    );
    const f = fixture({ kind: "none" });
    const saving = saveToLibraryFile({ ...f.args(), file: treeFile });
    await vi.waitFor(() => expect(native.countPgnGames).toHaveBeenCalledOnce());
    f.workspace.set(tabsAtom, []);
    answer(1);
    expect(await saving).toBe("superseded");
    expect(native.writeGame).not.toHaveBeenCalled();
});

test("a saved game has the file's open views read it again; a refused save does not", async () => {
    const revision = () => fileWriteRevision(treeFile.handle);
    const save = () => {
        const f = fixture({ kind: "none" });
        return saveToLibraryFile({ ...f.args(), file: treeFile });
    };
    let before = revision();
    expect(await save()).toBe("saved");
    expect(revision()).toBe(before + 1);

    before = revision();
    native.writeGame.mockRejectedValueOnce({
        tag: "backend-error",
        category: "durability",
        message: "fsync",
    });
    await save();
    expect(revision()).toBe(before + 1);

    before = revision();
    native.writeGame.mockRejectedValueOnce({
        tag: "backend-error",
        category: "stale-game",
        message: "changed",
    });
    await save();
    expect(revision()).toBe(before);
});
