import { expect, test } from "vitest";
import type { MosaicNode } from "react-mosaic-component";
import {
    arrangementFitsWidth,
    enforceLeafFloors,
    MOSAIC_DIVIDER_ALLOWANCE_PX,
    needsTwoPaneStack,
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

const engineFloor = (leaf: string) => (leaf.startsWith("engine:") ? 320 : 0);
const least = ((320 + MOSAIC_DIVIDER_ALLOWANCE_PX / 2) / 1000) * 100;

test("enforceLeafFloors moves a row divider only as far as an engine leaf's floor", () => {
    const narrowFirst: MosaicNode<string> = {
        direction: "row",
        first: "engine:a",
        second: "engine:b",
        splitPercentage: 5,
    };
    expect(enforceLeafFloors(narrowFirst, 1000, engineFloor)).toEqual({
        ...narrowFirst,
        splitPercentage: least,
    });
    const narrowSecond = { ...narrowFirst, splitPercentage: 95 };
    expect(enforceLeafFloors(narrowSecond, 1000, engineFloor)).toEqual({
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
    expect(enforceLeafFloors(besideBoard, 1000, engineFloor)).toBe(besideBoard);
});

test("enforceLeafFloors keeps identity when nothing moves and leaves impossible rows alone", () => {
    const wide: MosaicNode<string> = {
        direction: "column",
        first: "left",
        second: { direction: "row", first: "engine:a", second: "engine:b" },
    };
    expect(enforceLeafFloors(wide, 1000, engineFloor)).toBe(wide);
    const tooNarrow: MosaicNode<string> = {
        direction: "row",
        first: "engine:a",
        second: "engine:b",
        splitPercentage: 10,
    };
    expect(enforceLeafFloors(tooNarrow, 600, engineFloor)).toBe(tooNarrow);
    expect(enforceLeafFloors(tooNarrow, 0, engineFloor)).toBe(tooNarrow);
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
    const result = enforceLeafFloors(nested, 1000, engineFloor);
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
    const result = enforceLeafFloors(nested, 1000, engineFloor);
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
        const result = enforceLeafFloors(nested, width, engineFloor);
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
        for (const split of splits(enforceLeafFloors(nested, width, engineFloor))) {
            expect(split).toBeGreaterThanOrEqual(0);
            expect(split).toBeLessThanOrEqual(100);
        }
    }
});
