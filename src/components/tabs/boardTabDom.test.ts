import { expect, test, vi } from "vitest";
import {
    databaseTabIdFromPath,
    boardTabId,
    boardTabPanelId,
    isBoardsPath,
    isCoachPath,
    isLibraryFamilyPath,
    returnTargetFromPath,
    startTargetFromPath,
    pageTabOf,
} from "./boardTabDom";
import { preventMiddleMouseAutoscroll, runOnMiddleClick } from "@/utils/openGesture";

test("the shared tab and panel ids are a function of the tab id", () => {
    expect(boardTabId("abc")).toBe("board-tab-abc");
    expect(boardTabPanelId("abc")).toBe("board-tab-panel-abc");
    expect(boardTabId("a-uuid")).toBe("board-tab-a-uuid");
    expect(boardTabPanelId("a-uuid")).toBe("board-tab-panel-a-uuid");
});

test("library family matching covers databases routes and not a lookalike", () => {
    expect(isLibraryFamilyPath("/library")).toBe(true);
    expect(isLibraryFamilyPath("/library/")).toBe(true);
    expect(isLibraryFamilyPath("/databases")).toBe(true);
    expect(isLibraryFamilyPath("/databases/")).toBe(true);
    expect(isLibraryFamilyPath("/databases/abc")).toBe(true);
    expect(isLibraryFamilyPath("/databasesX")).toBe(false);
    expect(isBoardsPath("/")).toBe(true);
    expect(isBoardsPath("/library")).toBe(false);
});

test("page tabs are derived from the route", () => {
    expect(pageTabOf("/settings")).toBe("settings");
    expect(pageTabOf("/accounts")).toBe("accounts");
    expect(pageTabOf("/engines")).toBe("engines");
    expect(pageTabOf("/guide")).toBe("guide");
    expect(pageTabOf("/guide/")).toBe("guide");
    expect(pageTabOf("/guide/topics")).toBe("guide");
    expect(pageTabOf("/guideX")).toBeNull();
    expect(pageTabOf("/library")).toBeNull();
    expect(pageTabOf("/")).toBeNull();
});

test("the return target is the last boards, coach, or library-family location", () => {
    expect(returnTargetFromPath("/")).toEqual({ to: "/" });
    expect(returnTargetFromPath("/library")).toEqual({ to: "/library" });
    expect(returnTargetFromPath("/coach")).toEqual({ to: "/coach" });
    expect(isCoachPath("/coach")).toBe(true);
    expect(isCoachPath("/coach/")).toBe(true);
    expect(isCoachPath("/coachX")).toBe(false);
    expect(pageTabOf("/coach")).toBeNull();
    expect(returnTargetFromPath("/databases/database-A")).toEqual({ to: "/library" });
});

test("the start target is the Library family or Coach, and nothing else", () => {
    expect(startTargetFromPath("/library")).toEqual({ to: "/library" });
    expect(startTargetFromPath("/databases")).toEqual({ to: "/library" });
    expect(startTargetFromPath("/databases/database-A")).toEqual({ to: "/library" });
    expect(startTargetFromPath("/coach")).toEqual({ to: "/coach" });
    expect(startTargetFromPath("/coach/conversation-1/")).toEqual({ to: "/coach" });
    expect(startTargetFromPath("/")).toBeNull();
    expect(startTargetFromPath("/settings")).toBeNull();
    expect(startTargetFromPath("/database-tabs/tab-1")).toBeNull();
    expect(startTargetFromPath("/coachX")).toBeNull();
});

test("a database tab path names its tab and is neither a page nor the Library", () => {
    expect(databaseTabIdFromPath("/database-tabs/tab-1")).toBe("tab-1");
    expect(databaseTabIdFromPath("/database-tabs/tab-1/")).toBe("tab-1");
    expect(databaseTabIdFromPath("/database-tabs/")).toBeNull();
    expect(databaseTabIdFromPath("/databases/db-1")).toBeNull();
    expect(isLibraryFamilyPath("/database-tabs/tab-1")).toBe(false);
    expect(pageTabOf("/database-tabs/tab-1")).toBeNull();
});

test("middle click closes and cancels the default; other buttons do not", () => {
    const close = vi.fn();
    const ignored = {
        button: 0,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
    };
    runOnMiddleClick(ignored, close);
    preventMiddleMouseAutoscroll(ignored);
    expect(close).not.toHaveBeenCalled();
    expect(ignored.preventDefault).not.toHaveBeenCalled();
    expect(ignored.stopPropagation).not.toHaveBeenCalled();

    const right = {
        button: 2,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
    };
    runOnMiddleClick(right, close);
    preventMiddleMouseAutoscroll(right);
    expect(close).not.toHaveBeenCalled();
    expect(right.preventDefault).not.toHaveBeenCalled();

    const middle = {
        button: 1,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
    };
    preventMiddleMouseAutoscroll(middle);
    expect(middle.preventDefault).toHaveBeenCalledTimes(1);
    runOnMiddleClick(middle, close);
    expect(close).toHaveBeenCalledTimes(1);
    expect(middle.preventDefault).toHaveBeenCalledTimes(2);
    expect(middle.stopPropagation).toHaveBeenCalledTimes(1);
});
