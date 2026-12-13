import { describe, expect, test, vi } from "vitest";

const treeSave = vi.hoisted(() => ({ saveTreeTab: vi.fn() }));
vi.mock("./treeTabSave", () => treeSave);

import type { FileMetadata } from "@/components/files/file";
import { createTreeStore } from "@/state/store/tree";
import { defaultTree } from "@/utils/treeReducer";
import {
    findChapterTab,
    findTreeTab,
    getTabDestinationFile,
    getTabFile,
    getTabStoredFile,
    isCurrentOriginDestination,
    isRepertoireTab,
    patchFileTabsSidecar,
    rebindFileTabsAfterStructureChange,
    sameOrigin,
    saveToFile,
    type Tab,
} from "@/utils/tabs";

function fileOf(id: string, numGames = 3): FileMetadata {
    return {
        type: "file",
        handle: { id: { id }, kind: "fileWorkspace" },
        name: `${id}.pgn`,
        numGames,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 0,
    };
}

const fileA = fileOf("a");
const treeA: Tab = {
    value: "tree-a",
    name: "a",
    type: "analysis",
    gameOrigin: { kind: "repertoireTree", file: fileA },
};
const gameA0: Tab = {
    value: "game-a0",
    name: "Game",
    type: "analysis",
    gameOrigin: { kind: "file", file: fileA, gameNumber: 0 },
};

describe("a tree tab among the origin readers (f-20261212-08)", () => {
    test("is no game tab: game lookups pass it by, file lookups find it", () => {
        expect(findChapterTab([treeA, gameA0], "a", 0)).toBe(gameA0);
        expect(findChapterTab([treeA], "a", 0)).toBeUndefined();
        expect(findTreeTab([gameA0, treeA], "a")).toBe(treeA);
        expect(findTreeTab([treeA], "b")).toBeUndefined();
        expect(getTabFile(treeA)).toBeUndefined();
        expect(getTabStoredFile(treeA)).toBe(fileA);
        expect(getTabDestinationFile(treeA)).toBe(fileA);
        expect(isRepertoireTab(treeA)).toBe(true);
    });

    test("compares by file and is a save destination of its file", () => {
        const treeB: Tab = {
            ...treeA,
            gameOrigin: { kind: "repertoireTree", file: fileOf("b") },
        };
        expect(sameOrigin(treeA.gameOrigin, { ...treeA.gameOrigin })).toBe(true);
        expect(sameOrigin(treeA.gameOrigin, treeB.gameOrigin)).toBe(false);
        expect(sameOrigin(treeA.gameOrigin, gameA0.gameOrigin)).toBe(false);
        expect(isCurrentOriginDestination(treeA, { kind: "file", file: fileA.handle })).toBe(true);
        expect(isCurrentOriginDestination(treeA, { kind: "file", file: fileOf("b").handle })).toBe(
            false,
        );
    });

    test("follows its file's new name and game count", () => {
        let tabs = [treeA];
        const setTabs = vi.fn((update: Tab[] | ((tabs: Tab[]) => Tab[])) => {
            tabs = typeof update === "function" ? update(tabs) : update;
            return true;
        });
        patchFileTabsSidecar({
            setTabs,
            fileKey: "a",
            name: "renamed.pgn",
            metadata: fileA.metadata,
        });
        expect(tabs[0].gameOrigin).toMatchObject({ file: { name: "renamed.pgn" } });
        // A changed tree tab counts as matched, so a refused workspace write is reported.
        expect(
            rebindFileTabsAfterStructureChange({
                setTabs,
                fileKey: "a",
                captured: new Map(),
                count: { kind: "changed", originalCount: 3, numGames: 4 },
                ordinals: new Map(),
            }),
        ).toEqual({ matched: true, saved: true });
        expect(tabs[0].gameOrigin).toMatchObject({ file: { numGames: 4 } });
    });
});

test("saving a tree tab saves into its file's games, never as one game", async () => {
    treeSave.saveTreeTab.mockResolvedValue("saved");
    const store = createTreeStore(undefined, { ...defaultTree(), dirty: true });
    const onUncertainWrite = vi.fn();
    const result = await saveToFile({
        tab: treeA,
        store,
        getTab: () => treeA,
        updateTab: vi.fn(),
        onUncertainWrite,
    });
    expect(result).toBe("saved");
    expect(treeSave.saveTreeTab).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ tab: treeA, store, onUncertainWrite }),
    );
});
