import { describe, expect, test } from "vitest";
import {
    anchorOf,
    createPageTurner,
    fittedPage,
    listPlacedAt,
    listScrolledTo,
    pageAt,
    pageInList,
    pageOffsets,
    PAGE_GAP,
    scrollFor,
    scrollToArea,
    snappedZoom,
    wheelPixels,
    wheelZoom,
    zoomStep,
} from "./bookLayout";

describe("the book's layout", () => {
    test("a whole page fits by its height in a wide panel and by its width in a tall one", () => {
        expect(fittedPage({ width: 1016, height: 816 }, 0.5, 1)).toEqual({
            width: 400,
            height: 800,
        });
        expect(fittedPage({ width: 216, height: 816 }, 0.5, 1)).toEqual({
            width: 200,
            height: 400,
        });
        expect(fittedPage({ width: 216, height: 816 }, 0.5, 2).width).toBe(400);
        expect(fittedPage({ width: 0, height: 0 }, 0.5, 1).width).toBe(0);
    });

    test("offsets and the page at a height", () => {
        const offsets = pageOffsets([0.5, 1], 100);
        expect(offsets).toEqual([0, 200 + PAGE_GAP, 300 + 2 * PAGE_GAP]);
        expect(pageAt(offsets, 0)).toBe(1);
        expect(pageAt(offsets, 200 + PAGE_GAP)).toBe(2);
        expect(pageAt(offsets, 9999)).toBe(2);
    });

    test("a jump to a page makes it the current one, for every page, shape, zoom and height", () => {
        for (const ratio of [0.5, 0.7, 1.41, 3]) {
            for (const width of [150, 300, 900, 3600]) {
                const offsets = pageOffsets(Array<number>(30).fill(ratio), width);
                for (const height of [200, 700, 1400]) {
                    const end = Math.max(0, offsets.at(-1)! - height);
                    for (let page = 1; page <= 30; page++) {
                        // Whole pixels, and never further than the end: what a browser makes of it.
                        const top = Math.min(Math.floor(offsets[page - 1]!), end);
                        const jumped = listPlacedAt(offsets, top, height, page);
                        expect(pageInList(jumped, height)).toBe(page);
                    }
                }
            }
        }
    });

    test("after scrolling, the page a third down is current, and the last one at the list's end", () => {
        // Ten pages of 100 px with their gaps, in a view of 600 px.
        const offsets = pageOffsets(Array<number>(10).fill(1), 100);
        const jumped = listPlacedAt(offsets, 108, 600, 2);
        // The event of the jump itself, a pixel off in some webviews.
        expect(listScrolledTo(jumped, 107)).toBe(jumped);
        const scrolled = listScrolledTo(jumped, 120);
        expect(pageInList(scrolled, 600)).toBe(3);
        expect(pageInList(listScrolledTo(scrolled, 460), 600)).toBe(7);
        expect(pageInList(listScrolledTo(scrolled, 472), 600)).toBe(10);
    });

    test("a page that a new size moved out of view is not the current one any more", () => {
        const offsets = pageOffsets(Array<number>(10).fill(1), 100);
        expect(pageInList(listPlacedAt(offsets, 324, 300, 6), 300)).toBe(6);
        expect(pageInList(listPlacedAt(offsets, 324, 300, 7), 300)).toBe(4);
        expect(pageInList(listPlacedAt(offsets, 324, 300, 3), 300)).toBe(4);
    });

    test("the point under the pointer stays there when the page grows", () => {
        const place = { page: 3, left: 10, top: 500, width: 200, height: 400 };
        const anchor = anchorOf(place, { left: 0, top: 450 }, { x: 110, y: 150 });
        expect(anchor).toEqual({ page: 3, x: 0.5, y: 0.25, viewX: 110, viewY: 150 });
        const grown = { page: 3, left: 0, top: 1000, width: 400, height: 800 };
        expect(scrollFor(anchor, grown)).toEqual({ left: 90, top: 1050 });
    });

    test("a place found by a search comes into view a third down, centred, never before the start", () => {
        const place = { page: 2, left: 0, top: 1000, width: 2000, height: 4000 };
        const area = { x0: 400, y0: 500, x1: 600, y1: 510 };
        expect(scrollToArea(area, place, { width: 600, height: 900 })).toEqual({
            left: 700,
            top: 2700,
        });
        const corner = { x0: 0, y0: 0, x1: 10, y1: 10 };
        expect(scrollToArea(corner, { ...place, top: 0 }, { width: 600, height: 900 })).toEqual({
            left: 0,
            top: 0,
        });
    });

    test("− and + walk the levels and stop at the ends, also from between two levels", () => {
        expect(zoomStep(1, 1)).toBe(1.25);
        expect(zoomStep(1, -1)).toBe(0.8);
        expect(zoomStep(1.1, -1)).toBe(1);
        expect(zoomStep(4, 1)).toBeNull();
        expect(zoomStep(0.5, -1)).toBeNull();
    });

    test("a wheel zooms both ways within the bounds and snaps to the fit", () => {
        expect(wheelZoom(1, -120)).toBeCloseTo(1.197, 2);
        expect(wheelZoom(wheelZoom(1, -120), 120)).toBeCloseTo(1, 6);
        expect(wheelZoom(1, -100_000)).toBe(wheelZoom(1, -120));
        expect(wheelZoom(3.9, -120)).toBe(4);
        expect(wheelZoom(0.51, 120)).toBe(0.5);
        expect(snappedZoom(1.03)).toBe(1);
        expect(snappedZoom(1.2)).toBe(1.2);
    });

    test("wheel units", () => {
        expect(wheelPixels({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 800)).toBe(60);
        expect(wheelPixels({ deltaX: 0, deltaY: -1, deltaMode: 2 }, 800)).toBe(-800);
        expect(wheelPixels({ deltaX: 50, deltaY: 10, deltaMode: 0 }, 800)).toBe(0);
    });
});

describe("turning pages with the wheel", () => {
    const whole = { start: true, end: true };

    test("each notch turns one page, in its direction", () => {
        const turn = createPageTurner();
        expect(turn(120, whole, 0)).toBe(1);
        expect(turn(120, whole, 300)).toBe(1);
        expect(turn(-53, whole, 600)).toBe(-1);
    });

    test("a trackpad's stream turns at a bounded rate, and a touch turns nothing", () => {
        const turn = createPageTurner();
        let turns = 0;
        for (let time = 0; time < 1000; time += 10) turns += turn(25, whole, time);
        expect(turns).toBeGreaterThanOrEqual(3);
        expect(turns).toBeLessThanOrEqual(5);
        expect(turn(8, whole, 2000)).toBe(0);
        expect(turn(8, whole, 3000)).toBe(0);
    });

    test("the movement that reaches a page's edge stops there; the next one turns", () => {
        const turn = createPageTurner();
        const middle = { start: false, end: false };
        const bottom = { start: false, end: true };
        expect(turn(120, middle, 0)).toBe(0);
        expect(turn(120, bottom, 50)).toBe(0);
        expect(turn(120, bottom, 100)).toBe(0);
        expect(turn(120, bottom, 400)).toBe(1);
        expect(turn(-120, bottom, 900)).toBe(0);
    });
});
