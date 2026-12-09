import { describe, expect, test } from "vitest";
import {
    headerActionsPlacement,
    headerActionsReserveRem,
    sourcesStacked,
} from "./headerActionsFit";

const base = { collapsed: false, sourceCount: 1, iconCount: 4, rootFontPx: 16 };

describe("headerActionsPlacement", () => {
    test("two icons reserve the collapsed line's 3.5rem", () => {
        expect(headerActionsReserveRem(2)).toBe(3.5);
    });

    test("the collapsed captions overlay at any width", () => {
        for (const wrapperWidthPx of [1, 50, 200, 2000]) {
            expect(
                headerActionsPlacement({
                    ...base,
                    collapsed: true,
                    sourceCount: 3,
                    wrapperWidthPx,
                }),
            ).toBe("overlay");
        }
    });

    test("an unmeasured wrapper counts as fitting", () => {
        expect(headerActionsPlacement({ ...base, wrapperWidthPx: 0 })).toBe("overlay");
    });

    test("one source uses the whole width", () => {
        // Four icons need (4 × 1.75 + 7) rem = 14rem = 224px at 16px.
        expect(headerActionsPlacement({ ...base, wrapperWidthPx: 224 })).toBe("overlay");
        expect(headerActionsPlacement({ ...base, wrapperWidthPx: 223 })).toBe("line");
    });

    test("two sources share the width after the 100px move column and the scrollbar strip", () => {
        // (W − 12 − 100) / 2 ≥ 224 → W ≥ 560.
        expect(headerActionsPlacement({ ...base, sourceCount: 2, wrapperWidthPx: 560 })).toBe(
            "overlay",
        );
        expect(headerActionsPlacement({ ...base, sourceCount: 2, wrapperWidthPx: 559 })).toBe(
            "line",
        );
    });

    test("three sources use the 72px move column", () => {
        // Three icons need (3 × 1.75 + 7) rem = 12.25rem = 196px; (W − 12 − 72) / 3 ≥ 196 → W ≥ 672.
        const three = { ...base, sourceCount: 3, iconCount: 3 };
        expect(headerActionsPlacement({ ...three, wrapperWidthPx: 672 })).toBe("overlay");
        expect(headerActionsPlacement({ ...three, wrapperWidthPx: 671 })).toBe("line");
    });

    test("a larger root font needs more room", () => {
        expect(headerActionsPlacement({ ...base, wrapperWidthPx: 300 })).toBe("overlay");
        expect(headerActionsPlacement({ ...base, wrapperWidthPx: 300, rootFontPx: 32 })).toBe(
            "line",
        );
    });

    test("the icon count decides at a fixed width", () => {
        // 200px: two icons need 168px, three 196px, four 224px.
        const fixed = { ...base, wrapperWidthPx: 200 };
        expect(headerActionsPlacement({ ...fixed, iconCount: 2 })).toBe("overlay");
        expect(headerActionsPlacement({ ...fixed, iconCount: 3 })).toBe("overlay");
        expect(headerActionsPlacement({ ...fixed, iconCount: 4 })).toBe("line");
    });
});

describe("sourcesStacked", () => {
    test("one source or an unmeasured wrapper never stacks", () => {
        expect(sourcesStacked({ wrapperWidthPx: 50, sourceCount: 1, rootFontPx: 32 })).toBe(false);
        expect(sourcesStacked({ wrapperWidthPx: 0, sourceCount: 3, rootFontPx: 32 })).toBe(false);
    });

    test("sources stack when a table column is narrower than 4rem", () => {
        // Two sources: (wrapper − 12px strip − 100px move column) / 2 against 4 × 16 = 64px.
        expect(sourcesStacked({ wrapperWidthPx: 240, sourceCount: 2, rootFontPx: 16 })).toBe(false);
        expect(sourcesStacked({ wrapperWidthPx: 239, sourceCount: 2, rootFontPx: 16 })).toBe(true);
        // Three sources use the 72px compact move column: (276 − 12 − 72) / 3 = 64px.
        expect(sourcesStacked({ wrapperWidthPx: 276, sourceCount: 3, rootFontPx: 16 })).toBe(false);
        expect(sourcesStacked({ wrapperWidthPx: 275, sourceCount: 3, rootFontPx: 16 })).toBe(true);
        // A 320px window at 200% text: about 270px of header for two sources.
        expect(sourcesStacked({ wrapperWidthPx: 270, sourceCount: 2, rootFontPx: 32 })).toBe(true);
    });
});
