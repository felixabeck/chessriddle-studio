import { createStore } from "jotai";
import { describe, expect, test, vi } from "vitest";
import {
    arrangementLeaves,
    type BoardArrangement,
    defaultBoardArrangement,
    engineAreaId,
    PANEL_AREA_IDS,
} from "./boardArrangement";
import {
    addWindowArea,
    enginesOutsideList,
    switchEngineCards,
    withoutDeletedEngines,
    type WindowLayout,
} from "./secondWindow";

const [a, b, c] = ["a", "b", "c"].map(engineAreaId);

const boardWith = (...engines: (typeof a)[]): BoardArrangement =>
    engines.reduce<BoardArrangement>(
        (first, second) => ({ direction: "row", first, second }),
        defaultBoardArrangement(),
    );
const windowWith = (...areas: Parameters<typeof addWindowArea>[1][]): WindowLayout | null =>
    areas.reduce<WindowLayout | null>((layout, area) => addWindowArea(layout, area), null);

describe("switchEngineCards", () => {
    test.each([
        {
            what: "an engine from the list takes the window card's place and its place to return to",
            before: [boardWith(a), windowWith("database", a)],
            shown: false,
            after: [boardWith(b), windowWith("database", b)],
        },
        {
            what: "a card here and a card there trade places, each in one tree only",
            before: [boardWith(a), windowWith(b)],
            shown: true,
            after: [boardWith(b), windowWith(a)],
        },
        {
            what: "a card here trades with one that also has a place here",
            before: [boardWith(a, b), windowWith(b)],
            shown: true,
            after: [boardWith(b, a), windowWith(a)],
        },
        {
            what: "an engine that is not loaded leaves its hidden places in both first",
            before: [boardWith(a, b), windowWith("coach", b)],
            shown: false,
            after: [boardWith(b), "coach"],
        },
        {
            what: "the window is left with nothing when only the hidden engine was in it",
            before: [boardWith(a), b],
            shown: false,
            after: [boardWith(b), null],
        },
        {
            what: "without a second window only the board changes",
            before: [boardWith(a), null],
            shown: false,
            after: [boardWith(b), null],
        },
    ] as const)("$what", ({ before: [board, layout], shown, after }) => {
        const next = switchEngineCards(board, layout, a, b, shown);
        expect([next.board, next.layout]).toEqual(after);
    });

    test("a card that is gone, or the same engine, changes nothing", () => {
        const board = boardWith(b);
        const layout = windowWith("coach");
        expect(switchEngineCards(board, layout, a, b, true)).toEqual({ board, layout });
        expect(switchEngineCards(board, layout, b, b, true)).toEqual({ board, layout });
    });
});

test("the engines outside the list are those with a card in either window", () => {
    expect([
        ...enginesOutsideList({
            shownEngineAreas: new Set([a]),
            windowAreas: new Set(["database", c, "bottomRight"]),
        }),
    ]).toEqual([a, c]);
});

test("the fullest layout the window can get is read back at the next start", async () => {
    const engines = Array.from({ length: 7 }, (_, index) => engineAreaId(`e${index}`));
    const full = windowWith(...PANEL_AREA_IDS, "bottomRight", ...engines)!;
    // The engines added last stay; the first ones made room for them.
    expect(arrangementLeaves(full)).toEqual([
        ...PANEL_AREA_IDS,
        "bottomRight",
        ...engines.slice(-4),
    ]);
    localStorage.setItem(
        "second-window",
        JSON.stringify({ version: 1, layout: full, screen: null }),
    );
    vi.resetModules();
    const { secondWindowStateAtom } = await import("./secondWindow");
    expect(createStore().get(secondWindowStateAtom).layout).toEqual(full);
    localStorage.clear();
});

test("only deleted engines lose their place", () => {
    const layout = windowWith("database", a, b)!;
    expect(withoutDeletedEngines(layout, [{ id: "a" }, { id: "b" }])).toBe(layout);
    expect(withoutDeletedEngines(layout, [{ id: "a" }])).toEqual(windowWith("database", a));
    expect(withoutDeletedEngines(b, [])).toBeNull();
});
