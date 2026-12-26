import { expect, test, afterEach, vi } from "vitest";
import { legalCuts, paginate, type FlowMetrics, type Span, screenZoom } from "./printPages";

/** `count` lines of `height` pixels with `gap` pixels of leading between them. */
function lines(count: number, height = 16, gap = 4, from = 0): Span[] {
    return Array.from({ length: count }, (_, index) => ({
        top: from + index * (height + gap),
        bottom: from + index * (height + gap) + height,
    }));
}

test("a cut sits in the middle of the leading between two lines, never inside a line", () => {
    const metrics: FlowMetrics = { height: 56, spans: lines(3) };
    // Lines 0–16, 20–36, 40–56: cuts at 18, 38 and the end.
    expect(legalCuts(metrics)).toEqual([18, 38, 56]);
});

test("no cut falls inside a diagram, also where its own lines end inside it", () => {
    const diagram: Span = { top: 20, bottom: 120 };
    const caption = lines(2, 16, 4, 70);
    const metrics: FlowMetrics = { height: 140, spans: [...lines(1), diagram, ...caption] };
    const cuts = legalCuts(metrics);
    expect(cuts.some((cut) => cut > 20 && cut < 120)).toBe(false);
    expect(cuts).toContain(18);
    expect(cuts).toContain(140);
});

test("columns fill greedily up to the last legal cut that fits", () => {
    const metrics: FlowMetrics = { height: 196, spans: lines(10) };
    const pages = paginate(metrics, { columns: 2, columnHeight: 70, firstColumnHeight: 70 });
    // 70 px hold three lines and a half (cut at 58); every slice starts where the last one ended.
    expect(pages[0].columns).toEqual([
        { start: 0, end: 58 },
        { start: 58, end: 118 },
    ]);
    const slices = pages.flatMap((page) => page.columns);
    for (const slice of slices) expect(slice.end - slice.start).toBeLessThanOrEqual(70);
    expect(slices.slice(1).map((slice) => slice.start)).toEqual(
        slices.slice(0, -1).map((slice) => slice.end),
    );
    expect(slices.at(-1)!.end).toBe(196);
});

test("the first page's columns are shorter by the header above them", () => {
    const metrics: FlowMetrics = { height: 196, spans: lines(10) };
    const [first, second] = paginate(metrics, {
        columns: 2,
        columnHeight: 100,
        firstColumnHeight: 40,
    });
    expect(first.columns[0]).toEqual({ start: 0, end: 38 });
    expect(second.columns[0].end - second.columns[0].start).toBeGreaterThan(40);
});

test("a block taller than a column is cut at the column's height, so pagination progresses", () => {
    const metrics: FlowMetrics = { height: 300, spans: [{ top: 0, bottom: 300 }] };
    const pages = paginate(metrics, { columns: 1, columnHeight: 100, firstColumnHeight: 100 });
    expect(pages.map((page) => page.columns[0])).toEqual([
        { start: 0, end: 100 },
        { start: 100, end: 200 },
        { start: 200, end: 300 },
    ]);
});

test("one column takes twice the pages of two, and an empty flow still prints one page", () => {
    const metrics: FlowMetrics = { height: 396, spans: lines(20) };
    const two = paginate(metrics, { columns: 2, columnHeight: 100, firstColumnHeight: 100 });
    const one = paginate(metrics, { columns: 1, columnHeight: 100, firstColumnHeight: 100 });
    expect(one.length).toBe(2 * two.length);
    // A last page uses only the columns it needs.
    const short = paginate(
        { height: 50, spans: lines(3) },
        { columns: 2, columnHeight: 100, firstColumnHeight: 100 },
    );
    expect(short).toEqual([{ columns: [{ start: 0, end: 50 }] }]);
    expect(
        paginate({ height: 0, spans: [] }, { columns: 2, columnHeight: 100, firstColumnHeight: 0 }),
    ).toEqual([{ columns: [{ start: 0, end: 0 }] }]);
});

afterEach(() => vi.unstubAllGlobals());

test("the screen zoom makes a CSS pixel a whole number of device pixels and never shrinks", () => {
    for (const [pixelRatio, devicePixels] of [
        [1, 1],
        [2, 2],
        [1.25, 2],
        [1.7, 2],
        [2.5, 3],
        [0.8, 1],
    ]) {
        vi.stubGlobal("devicePixelRatio", pixelRatio);
        expect(screenZoom() * pixelRatio).toBeCloseTo(devicePixels, 10);
        expect(screenZoom()).toBeGreaterThanOrEqual(1);
    }
});
