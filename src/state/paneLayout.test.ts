import { expect, test } from "vitest";
import type { MosaicNode } from "react-mosaic-component";
import {
    arrangementFitsWidth,
    enforceLeafFloors,
    MOSAIC_DIVIDER_ALLOWANCE_PX,
    needsTwoPaneStack,
    resizeBesideDivider,
    widthInPanes,
} from "./paneLayout";

test("two pane floors keep the database boundary and scale with the root font", () => {
    expect(needsTwoPaneStack(645, 16)).toBe(true);
    expect(needsTwoPaneStack(646, 16)).toBe(false);
    expect(needsTwoPaneStack(1285, 32)).toBe(true);
    expect(needsTwoPaneStack(1286, 32)).toBe(false);
});

test("widthInPanes sums rows and takes the larger side of columns", () => {
    expect(widthInPanes("left")).toBe(1);
    expect(
        widthInPanes({
            direction: "column",
            first: "left",
            second: { direction: "column", first: "topRight", second: "bottomRight" },
        }),
    ).toBe(1);
    expect(
        widthInPanes({
            direction: "row",
            first: "left",
            second: { direction: "column", first: "topRight", second: "bottomRight" },
        }),
    ).toBe(2);
    expect(
        widthInPanes({
            direction: "row",
            first: "left",
            second: {
                direction: "column",
                first: "database",
                second: { direction: "row", first: "bottomRight", second: "topRight" },
            },
        }),
    ).toBe(3);
    expect(
        widthInPanes({
            direction: "column",
            first: {
                direction: "row",
                first: "left",
                second: { direction: "row", first: "topRight", second: "bottomRight" },
            },
            second: "database",
        }),
    ).toBe(3);
    expect(
        widthInPanes({
            direction: "column",
            first: { direction: "row", first: "left", second: "topRight" },
            second: {
                direction: "row",
                first: "bottomRight",
                second: {
                    direction: "row",
                    first: "database",
                    second: { direction: "row", first: "analysis", second: "info" },
                },
            },
        }),
    ).toBe(4);
});

test("arrangementFitsWidth checks pane floors and divider allowance at the root font", () => {
    const twoPanes = {
        direction: "row" as const,
        first: "left",
        second: { direction: "column" as const, first: "topRight", second: "bottomRight" },
    };
    const threePanes = {
        direction: "row" as const,
        first: "left",
        second: { direction: "row" as const, first: "bottomRight", second: "topRight" },
    };
    const fourPanes = {
        direction: "row" as const,
        first: "left",
        second: {
            direction: "row" as const,
            first: "database",
            second: { direction: "row" as const, first: "bottomRight", second: "topRight" },
        },
    };
    expect(arrangementFitsWidth("left", 319, 16)).toBe(false);
    expect(arrangementFitsWidth("left", 320, 16)).toBe(true);
    expect(arrangementFitsWidth(twoPanes, 645, 16)).toBe(false);
    expect(arrangementFitsWidth(twoPanes, 646, 16)).toBe(true);
    expect(arrangementFitsWidth(threePanes, 971, 16)).toBe(false);
    expect(arrangementFitsWidth(threePanes, 972, 16)).toBe(true);
    expect(arrangementFitsWidth(fourPanes, 1297, 16)).toBe(false);
    expect(arrangementFitsWidth(fourPanes, 1298, 16)).toBe(true);
    expect(arrangementFitsWidth(fourPanes, 2577, 32)).toBe(false);
    expect(arrangementFitsWidth(fourPanes, 2578, 32)).toBe(true);
});

const engineFloor = (leaf: string, axis: "row" | "column") =>
    axis === "row" && leaf.startsWith("engine:") ? 320 : 0;
const least = ((320 + MOSAIC_DIVIDER_ALLOWANCE_PX / 2) / 1000) * 100;

test("enforceLeafFloors moves a row divider only as far as an engine leaf's floor", () => {
    const narrowFirst: MosaicNode<string> = {
        direction: "row",
        first: "engine:a",
        second: "engine:b",
        splitPercentage: 5,
    };
    expect(enforceLeafFloors(narrowFirst, { width: 1000, height: 0 }, engineFloor)).toEqual({
        ...narrowFirst,
        splitPercentage: least,
    });
    const narrowSecond = { ...narrowFirst, splitPercentage: 95 };
    expect(enforceLeafFloors(narrowSecond, { width: 1000, height: 0 }, engineFloor)).toEqual({
        ...narrowFirst,
        splitPercentage: 100 - least,
    });
    // A leaf without a floor may still be dragged to nothing beside an engine.
    const besideBoard: MosaicNode<string> = {
        direction: "row",
        first: "left",
        second: "engine:a",
        splitPercentage: 2,
    };
    expect(enforceLeafFloors(besideBoard, { width: 1000, height: 0 }, engineFloor)).toBe(
        besideBoard,
    );
});

test("enforceLeafFloors keeps identity when nothing moves and leaves impossible rows alone", () => {
    const wide: MosaicNode<string> = {
        direction: "column",
        first: "left",
        second: { direction: "row", first: "engine:a", second: "engine:b" },
    };
    expect(enforceLeafFloors(wide, { width: 1000, height: 0 }, engineFloor)).toBe(wide);
    const tooNarrow: MosaicNode<string> = {
        direction: "row",
        first: "engine:a",
        second: "engine:b",
        splitPercentage: 10,
    };
    expect(enforceLeafFloors(tooNarrow, { width: 600, height: 0 }, engineFloor)).toBe(tooNarrow);
    expect(enforceLeafFloors(tooNarrow, { width: 0, height: 0 }, engineFloor)).toBe(tooNarrow);
});

test("enforceLeafFloors sums the floors of a nested row and recurses into its share", () => {
    const nested: MosaicNode<string> = {
        direction: "row",
        first: "left",
        second: {
            direction: "column",
            first: "topRight",
            second: {
                direction: "row",
                first: "engine:a",
                second: "engine:b",
                splitPercentage: 10,
            },
        },
        splitPercentage: 80,
    };
    const result = enforceLeafFloors(nested, { width: 1000, height: 0 }, engineFloor);
    if (typeof result === "string" || typeof nested === "string") throw new Error("row expected");
    const nestedFloor = 320 + MOSAIC_DIVIDER_ALLOWANCE_PX + 320;
    expect(result.splitPercentage).toBeCloseTo(
        100 - ((nestedFloor + MOSAIC_DIVIDER_ALLOWANCE_PX / 2) / 1000) * 100,
    );
    expect(result.first).toBe(nested.first);
    const column = result.second;
    if (typeof column === "string" || column.direction !== "column") throw new Error("column");
    expect(column.first).toBe("topRight");
    // The inner row moves within its own share: the outer split's width less half a divider.
    const share = 1000 - (1000 * result.splitPercentage!) / 100 - MOSAIC_DIVIDER_ALLOWANCE_PX / 2;
    const inner = column.second;
    if (typeof inner === "string") throw new Error("row expected");
    expect(inner.splitPercentage).toBeCloseTo(
        ((320 + MOSAIC_DIVIDER_ALLOWANCE_PX / 2) / share) * 100,
    );
    expect(inner.first).toBe("engine:a");
    expect(inner.second).toBe("engine:b");
});

test("enforceLeafFloors clamps a one-engine row nested in a row clamped to its floor", () => {
    const nested: MosaicNode<string> = {
        direction: "row",
        first: "left",
        second: { direction: "row", first: "topRight", second: "engine:a", splitPercentage: 90 },
        splitPercentage: 80,
    };
    const result = enforceLeafFloors(nested, { width: 1000, height: 0 }, engineFloor);
    if (typeof result === "string") throw new Error("row expected");
    const inner = result.second;
    if (typeof inner === "string") throw new Error("row expected");
    const innerWidth =
        1000 - (1000 * result.splitPercentage!) / 100 - MOSAIC_DIVIDER_ALLOWANCE_PX / 2;
    const engineShare = innerWidth - (innerWidth * inner.splitPercentage!) / 100;
    expect(engineShare - MOSAIC_DIVIDER_ALLOWANCE_PX / 2).toBeGreaterThanOrEqual(320 - 1e-6);
});

test("enforceLeafFloors meets a nested floor at widths whose percentages round", () => {
    const nested: MosaicNode<string> = {
        direction: "row",
        first: "left",
        second: {
            direction: "column",
            first: "topRight",
            second: {
                direction: "row",
                first: "engine:a",
                second: "engine:b",
                splitPercentage: 10,
            },
        },
        splitPercentage: 80,
    };
    for (const width of [974, 1163, 1184]) {
        const result = enforceLeafFloors(nested, { width: width, height: 0 }, engineFloor);
        if (typeof result === "string") throw new Error("row expected");
        const column = result.second;
        if (typeof column === "string") throw new Error("column expected");
        const inner = column.second;
        if (typeof inner === "string") throw new Error("row expected");
        expect(inner.splitPercentage).toBeCloseTo(50, 5);
    }
});

test("enforceLeafFloors keeps every split within 0-100 at a floor met only within tolerance", () => {
    const splits = (node: MosaicNode<string>): number[] =>
        typeof node === "string"
            ? []
            : [
                  ...(node.splitPercentage === undefined ? [] : [node.splitPercentage]),
                  ...splits(node.first),
                  ...splits(node.second),
              ];
    const nested: MosaicNode<string> = {
        direction: "row",
        first: { direction: "column", first: "left", second: "bottomRight" },
        second: { direction: "row", first: "topRight", second: "engine:a", splitPercentage: 90 },
        splitPercentage: 80,
    };
    for (let width = 972; width <= 2500; width++) {
        for (const split of splits(
            enforceLeafFloors(nested, { width: width, height: 0 }, engineFloor),
        )) {
            expect(split).toBeGreaterThanOrEqual(0);
            expect(split).toBeLessThanOrEqual(100);
        }
    }
});

type Split = Exclude<MosaicNode<string>, string>;
const column = (first: MosaicNode<string>, second: MosaicNode<string>, splitPercentage: number) =>
    ({ direction: "column", first, second, splitPercentage }) satisfies Split;
const row = (first: MosaicNode<string>, second: MosaicNode<string>, splitPercentage: number) =>
    ({ direction: "row", first, second, splitPercentage }) satisfies Split;

/** Every leaf's pixels along one axis. */
function sizes(node: MosaicNode<string>, axis: "row" | "column", size: number) {
    const found: Record<string, number> = {};
    const visit = (current: MosaicNode<string>, own: number) => {
        if (typeof current === "string") {
            found[current] = Math.round(own * 1000) / 1000;
            return;
        }
        const share = current.direction === axis ? (current.splitPercentage ?? 50) / 100 : null;
        visit(current.first, share === null ? own : own * share);
        visit(current.second, share === null ? own : own * (1 - share));
    };
    visit(node, size);
    return found;
}

const dragSize = { width: 1000, height: 1000 };
// At 16px per rem a pushed pane keeps 48px of height and 128px of width, the engine 326px.
const drag = (shown: MosaicNode<string>, next: MosaicNode<string>, start = shown) =>
    resizeBesideDivider(start, shown, next, dragSize, 16, engineFloor);

test("dragging the line below a pair of panes resizes only the pane at the line", () => {
    // Database 400, Repertoire 100, tabs 500.
    const pair = column("database", "repertoire", 80);
    const shown = column(pair, "topRight", 50);
    expect(sizes(drag(shown, column(pair, "topRight", 70)), "column", 1000)).toEqual({
        database: 400,
        repertoire: 300,
        topRight: 300,
    });
});

test("the same line behaves the same when the panes are nested the other way", () => {
    // Database 400, Repertoire 100, tabs 500, with Repertoire and the tabs as the pair.
    const shown = column("database", column("repertoire", "topRight", 100 / 6), 40);
    const below = { ...shown, second: column("repertoire", "topRight", 50) };
    expect(sizes(drag(shown, below), "column", 1000)).toEqual({
        database: 400,
        repertoire: 300,
        topRight: 300,
    });
    // The line above Repertoire leaves the tabs alone.
    expect(sizes(drag(shown, { ...shown, splitPercentage: 30 }), "column", 1000)).toEqual({
        database: 300,
        repertoire: 200,
        topRight: 500,
    });
});

test("a pane at its title bar passes the push on, and the same drag gives the size back", () => {
    const pair = column("database", "repertoire", 80);
    const start = column(pair, "topRight", 50);
    const pushed = drag(start, column(pair, "topRight", 30));
    expect(sizes(pushed, "column", 1000)).toEqual({
        database: 252,
        repertoire: 48,
        topRight: 700,
    });
    const back = drag(pushed, { ...(pushed as Split), splitPercentage: 50 }, start);
    expect(sizes(back, "column", 1000)).toEqual({ database: 400, repertoire: 100, topRight: 500 });
    // Below both title bars the two shrink together.
    expect(sizes(drag(start, column(pair, "topRight", 4.8)), "column", 1000)).toEqual({
        database: 24,
        repertoire: 24,
        topRight: 952,
    });
    expect(sizes(drag(start, column(pair, "topRight", 0)), "column", 1000)).toEqual({
        database: 0,
        repertoire: 0,
        topRight: 1000,
    });
});

test("a pane already below its title bar is not enlarged by a push and grows from zero", () => {
    const pair = column("database", "repertoire", 98);
    const shown = column(pair, "topRight", 50);
    expect(sizes(drag(shown, column(pair, "topRight", 40)), "column", 1000)).toEqual({
        database: 390,
        repertoire: 10,
        topRight: 600,
    });
    const closed = column(pair, "topRight", 0);
    expect(sizes(drag(closed, column(pair, "topRight", 40)), "column", 1000)).toEqual({
        database: 0,
        repertoire: 400,
        topRight: 600,
    });
});

test("columns follow the same rule, through stacked rows and with an engine's floor", () => {
    const left = column("left", row("engine:a", "notation", 70), 60);
    const shown = row(left, "topRight", 60);
    // The board spans the column; below it only the notation touches the line.
    expect(sizes(drag(shown, row(left, "topRight", 70)), "row", 1000)).toEqual({
        left: 700,
        "engine:a": 420,
        notation: 280,
        topRight: 300,
    });
    // The notation keeps 128px, then the engine gives way.
    expect(sizes(drag(shown, row(left, "topRight", 50)), "row", 1000)).toEqual({
        left: 500,
        "engine:a": 372,
        notation: 128,
        topRight: 500,
    });
});

test("a push runs through a whole group of panes before the next pane gives way", () => {
    // Database 300 above a group of 200, tabs 500.
    const push = (group: MosaicNode<string>) => {
        const stack = column("database", group, 60);
        return sizes(
            drag(column(stack, "topRight", 50), column(stack, "topRight", 30)),
            "column",
            1000,
        );
    };
    expect(push(column("repertoire", "annotate", 50))).toEqual({
        database: 204,
        repertoire: 48,
        annotate: 48,
        topRight: 700,
    });
    expect(push(row("repertoire", "annotate", 50))).toEqual({
        database: 252,
        repertoire: 48,
        annotate: 48,
        topRight: 700,
    });
});

test("a pushed engine keeps its floor without squeezing the pane before it", () => {
    // Board 300, engine 350, notation 150, tabs 200.
    const left = row("left", row("engine:a", "notation", 70), 37.5);
    const pushed = sizes(drag(row(left, "topRight", 80), row(left, "topRight", 60)), "row", 1000);
    expect(pushed.left).toBeCloseTo(146);
    expect(pushed["engine:a"]).toBeGreaterThanOrEqual(326);
    expect(pushed.notation).toBeGreaterThan(125);
    // Past every pane's least size they shrink together, but the engine stays at its floor.
    const past = sizes(drag(row(left, "topRight", 80), row(left, "topRight", 45)), "row", 1000);
    expect(past["engine:a"]).toBeGreaterThanOrEqual(320);
});

test("a divider stopped by an engine's floor leaves the panes behind it alone", () => {
    const left = row("left", "topRight", 50);
    const shown = row(left, "engine:a", 50);
    const stopped = { left: 250, topRight: 427, "engine:a": 323 };
    const once = drag(shown, row(left, "engine:a", 90));
    expect(sizes(once, "row", 1000)).toEqual(stopped);
    const further = drag(once, { ...(once as Split), splitPercentage: 95 }, shown);
    expect(sizes(further, "row", 1000)).toEqual(stopped);
});

test("a divider below the board changes its own column only", () => {
    const board = column(column("left", "database", 80), "bottomRight", 50);
    const shown = row(board, "topRight", 40);
    const next = { ...shown, first: { ...board, splitPercentage: 70 } };
    const result = drag(shown, next) as Split;
    expect(result.splitPercentage).toBe(40);
    expect(sizes(result.first, "column", 1000)).toEqual({
        left: 400,
        database: 300,
        bottomRight: 300,
    });
});

test("a nested divider changes its own column only", () => {
    const right = column(column("database", "repertoire", 80), "topRight", 50);
    const shown = row("left", right, 40);
    const next = { ...shown, second: { ...right, splitPercentage: 70 } };
    const result = drag(shown, next) as Split;
    expect(result.splitPercentage).toBe(40);
    expect(sizes(result.second, "column", 1000)).toEqual({
        database: 400,
        repertoire: 300,
        topRight: 300,
    });
});

test("a drag keeps Mosaic's own result when nothing moved, nothing is measured or panes changed", () => {
    const shown = column(column("database", "repertoire", 80), "topRight", 50);
    const released = { ...shown };
    const start = { ...shown, splitPercentage: 20 };
    expect(drag(shown, released, start)).toBe(released);
    const moved = { ...shown, splitPercentage: 70 };
    expect(resizeBesideDivider(shown, shown, moved, { width: 0, height: 0 }, 16, engineFloor)).toBe(
        moved,
    );
    expect(drag(shown, moved, "topRight")).toBe(moved);
    expect(drag(shown, moved, row("database", "topRight", 50))).toBe(moved);
});

/** The engine's width floor and a 60px height floor for the tabs. */
const tabsFloor = (leaf: string, axis: "row" | "column") =>
    axis === "column" ? (leaf === "topRight" ? 60 : 0) : engineFloor(leaf, axis);

test("enforceLeafFloors gives the tabs back the height of their line", () => {
    // Stored with 20px for the tabs, between Repertoire and the notation.
    const stored = row("left", column(column("repertoire", "topRight", 80), "bottomRight", 10), 50);
    const result = enforceLeafFloors(stored, { width: 1000, height: 1000 }, tabsFloor);
    const heights = sizes(result, "column", 1000);
    expect(heights.topRight).toBeGreaterThanOrEqual(60);
    expect(heights.topRight).toBeLessThan(70);
    expect(heights.repertoire + heights.topRight + heights.bottomRight).toBeCloseTo(1000, 2);
    // Its split across the width is untouched, and without a measured height nothing moves.
    expect(result).toMatchObject({ direction: "row", splitPercentage: 50 });
    expect(enforceLeafFloors(stored, { width: 1000, height: 0 }, tabsFloor)).toBe(stored);
    // Enough room: nothing moves.
    const roomy = column("topRight", "bottomRight", 50);
    expect(enforceLeafFloors(roomy, { width: 1000, height: 1000 }, tabsFloor)).toBe(roomy);
});

test("tabs pushed to their line keep it and pass the push on", () => {
    // Database 400, tabs 100, notation 500; the line above the notation goes up by 150.
    const pair = column("database", "topRight", 80);
    const shown = column(pair, "bottomRight", 50);
    const dragged = column(pair, "bottomRight", 35);
    const result = resizeBesideDivider(shown, shown, dragged, dragSize, 16, tabsFloor);
    const heights = sizes(result, "column", 1000);
    expect(heights.topRight).toBeCloseTo(66, 1);
    expect(heights.database).toBeCloseTo(284, 1);
    expect(heights.bottomRight).toBeCloseTo(650, 1);
});
