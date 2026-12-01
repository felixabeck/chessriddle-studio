import { describe, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle, WriteStamp } from "@/bindings";
import type { Tab } from "@/utils/tabs";
import {
    advanceRowsAfterTagWrite,
    certainWriteIdentity,
    fileGameHasBlockingOpenTab,
    firstBlockingTabOfFile,
} from "./fileGameWrite";

const mocks = vi.hoisted(() => ({
    scanBlockingTabs: vi.fn(),
    isTabOfFileGame: vi.fn(),
}));

vi.mock("@/state/quitGate", () => ({ scanBlockingTabs: mocks.scanBlockingTabs }));
vi.mock("@/utils/tabs", async (original) => ({
    ...(await original<typeof import("@/utils/tabs")>()),
    isTabOfFileGame: mocks.isTabOfFileGame,
}));

const handle: FileWorkspaceHandle = { id: { id: "file" }, kind: "fileWorkspace" };

function tab(gameNumber: number): Tab {
    return {
        value: `tab-${gameNumber}`,
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: { handle }, gameNumber },
    } as Tab;
}

describe("fileGameHasBlockingOpenTab", () => {
    test("refuses when a blocking tab belongs to this file game", () => {
        const line = tab(3);
        const other = tab(4);
        mocks.isTabOfFileGame.mockImplementation(
            (candidate: Tab, file: FileWorkspaceHandle, gameNumber: number) =>
                candidate === line && file === handle && gameNumber === 3,
        );
        mocks.scanBlockingTabs.mockReturnValue([{ value: line.value }]);
        expect(fileGameHasBlockingOpenTab([line, other], handle, 3)).toBe(true);
        expect(mocks.scanBlockingTabs).toHaveBeenCalledExactlyOnceWith([line]);
    });

    test("allows a clean open tab of this game", () => {
        const line = tab(3);
        mocks.isTabOfFileGame.mockReturnValue(true);
        mocks.scanBlockingTabs.mockReturnValue([]);
        expect(fileGameHasBlockingOpenTab([line], handle, 3)).toBe(false);
    });
});

describe("firstBlockingTabOfFile", () => {
    const other: FileWorkspaceHandle = { id: { id: "other" }, kind: "fileWorkspace" };
    const draft = {
        value: "draft",
        name: "New game",
        type: "analysis",
        gameOrigin: { kind: "fileDraft", file: { handle } },
    } as Tab;
    const otherFile = {
        value: "other-file",
        name: "Other",
        type: "analysis",
        gameOrigin: { kind: "file", file: { handle: other }, gameNumber: 0 },
    } as Tab;

    test("scans every game's tab and a drafted new game of the file, not other files", () => {
        mocks.scanBlockingTabs.mockImplementation((tabs: Tab[]) =>
            tabs.map((candidate) => ({ value: candidate.value, name: candidate.name })),
        );
        expect(firstBlockingTabOfFile([otherFile, tab(2), draft, tab(5)], handle)).toEqual({
            value: "tab-2",
            name: "Game",
        });
        expect(mocks.scanBlockingTabs).toHaveBeenLastCalledWith([tab(2), draft, tab(5)]);
        expect(firstBlockingTabOfFile([otherFile, draft], handle)).toEqual({
            value: "draft",
            name: "New game",
        });
    });

    test("is null when no tab of the file blocks", () => {
        mocks.scanBlockingTabs.mockReturnValue([]);
        expect(firstBlockingTabOfFile([tab(1), draft], handle)).toBeNull();
    });
});

describe("certainWriteIdentity", () => {
    test("requires both stamp and revision", () => {
        expect(certainWriteIdentity({ stamp: "s2", revision: "r2" } as WriteStamp)).toEqual({
            stamp: "s2",
            revision: "r2",
        });
        expect(certainWriteIdentity({ stamp: null, revision: "r2" } as WriteStamp)).toBeNull();
        expect(certainWriteIdentity({ stamp: "s2", revision: null } as WriteStamp)).toBeNull();
    });
});

describe("advanceRowsAfterTagWrite", () => {
    test("updates the edited row and advances siblings read at the same revision", () => {
        const rows = new Map([
            [0, { name: "First", identity: { stamp: "s0", revision: "r1" } }],
            [1, { name: "Second", section: "old", identity: { stamp: "s1", revision: "r1" } }],
            [2, { name: "Older", identity: { stamp: "s2", revision: "r0" } }],
        ]);
        const next = advanceRowsAfterTagWrite(
            rows,
            1,
            { stamp: "s9", revision: "r2" },
            "r1",
            (row) => ({ ...row, section: "Neu" }),
        );
        expect(next.get(1)).toEqual({
            name: "Second",
            section: "Neu",
            identity: { stamp: "s9", revision: "r2" },
        });
        expect(next.get(0)?.identity).toEqual({ stamp: "s0", revision: "r2" });
        expect(next.get(2)?.identity).toEqual({ stamp: "s2", revision: "r0" });
    });
});
