import { beforeEach, expect, test } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { defaultTree } from "@/utils/treeReducer";
import { serializeStorageValue } from "./store/debouncedStorage";
import {
    defaultWorkspace,
    loadWorkspace,
    readStoredWorkspaceValue,
    WORKSPACE_STORAGE_KEY,
} from "./workspace";
import type { Tab } from "./workspaceTypes";

function fileOf(
    id: string,
    numGames = 1,
    type: "repertoire" | "game" = "repertoire",
): FileMetadata {
    return {
        type: "file",
        handle: { id: { id }, kind: "fileWorkspace" },
        name: `${id}.pgn`,
        numGames,
        metadata: { type, tags: [] },
        lastModified: 1,
    };
}

function fileTab(file: FileMetadata, gameNumber = 0): Tab {
    return {
        value: crypto.randomUUID(),
        name: file.name,
        type: "analysis",
        gameOrigin: { kind: "file", file, gameNumber },
    };
}

function storeTree(tab: Tab, tree: unknown) {
    sessionStorage.setItem(
        tab.value,
        typeof tree === "string" ? tree : serializeStorageValue({ version: 1, state: tree }),
    );
}

/** The stored workspace of `tabs` (each with a clean stored tree unless set), loaded at start. */
function load(tabs: Tab[]) {
    for (const tab of tabs)
        if (sessionStorage.getItem(tab.value) === null) storeTree(tab, defaultTree());
    sessionStorage.setItem(
        WORKSPACE_STORAGE_KEY,
        serializeStorageValue({ ...defaultWorkspace(), tabs, activeTab: tabs[0]?.value ?? null }),
    );
    const loaded = loadWorkspace(sessionStorage, WORKSPACE_STORAGE_KEY);
    return new Map(loaded.tabs.map((tab) => [tab.value, tab.gameOrigin.kind]));
}

beforeEach(() => sessionStorage.clear());

test("a clean tab on the only game of a repertoire file becomes the file's tree tab, stored so", () => {
    const tab = fileTab(fileOf("rep"));
    expect(load([tab]).get(tab.value)).toBe("repertoireTree");
    // The stored workspace names the same origin as the loaded one.
    const stored = readStoredWorkspaceValue(sessionStorage, WORKSPACE_STORAGE_KEY) as {
        tabs: Tab[];
    };
    expect(stored.tabs[0].gameOrigin.kind).toBe("repertoireTree");
});

test("a tab with unsaved work, an unreadable stored tree or an attempted append stays a game tab", () => {
    const dirty = fileTab(fileOf("a"));
    storeTree(dirty, { ...defaultTree(), dirty: true });
    const unreadable = fileTab(fileOf("b"));
    storeTree(unreadable, "not a tree");
    const appended = fileTab(fileOf("c"));
    storeTree(appended, { ...defaultTree(), appendAttempted: true });
    const kinds = load([dirty, unreadable, appended]);
    expect(kinds.get(dirty.value)).toBe("file");
    expect(kinds.get(unreadable.value)).toBe("file");
    expect(kinds.get(appended.value)).toBe("file");
});

test("only the first tab of a file converts, and a file that has a tree tab keeps its game tabs", () => {
    const file = fileOf("rep");
    const first = fileTab(file);
    const second = fileTab(file);
    const other = fileOf("other");
    const existing: Tab = {
        value: crypto.randomUUID(),
        name: "Tree",
        type: "analysis",
        gameOrigin: { kind: "repertoireTree", file: other },
    };
    const beside = fileTab(other);
    const kinds = load([first, second, existing, beside]);
    expect(kinds.get(first.value)).toBe("repertoireTree");
    expect(kinds.get(second.value)).toBe("file");
    expect(kinds.get(beside.value)).toBe("file");
});

test("a game file, a file of several games and a later game stay game tabs", () => {
    const game = fileTab(fileOf("games", 1, "game"));
    const several = fileTab(fileOf("rep", 2));
    const later = fileTab(fileOf("rep2", 1), 1);
    const kinds = load([game, several, later]);
    expect([...kinds.values()]).toEqual(["file", "file", "file"]);
});

test("a tab that is no analysis and a game of a temporary file stay as they are", () => {
    const playing: Tab = { ...fileTab(fileOf("played")), type: "play" };
    const temporary: Tab = {
        ...fileTab(fileOf("temporary")),
        gameOrigin: { kind: "temp_file", file: fileOf("temporary"), gameNumber: 0 },
    };
    const kinds = load([playing, temporary]);
    expect([...kinds.values()]).toEqual(["file", "temp_file"]);
});
