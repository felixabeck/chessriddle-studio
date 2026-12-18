import { expect, test } from "vitest";
import { continuationBrushes } from "@/components/boards/continuationArrows";
import {
    ENGINE_ARROW_BRUSHES,
    ENGINE_COLORS,
    type EngineColor,
    resolveEngineColors,
    stampEngineColors,
} from "@/utils/engineColors";
import type { Engine } from "@/utils/engines";

const engine = (id: string, color?: EngineColor): Engine => ({
    type: "lichess",
    id,
    name: id,
    url: "https://lichess.org",
    ...(color && { color }),
});
const colorsOf = (engines: Engine[]) =>
    Object.fromEntries(engines.map(({ id, color }) => [id, color]));

test("engines without a colour get the first free ones, and the least used once all are taken", () => {
    const engines = [engine("a"), engine("b", "blue"), engine("c")];
    expect([...resolveEngineColors(engines).values()]).toEqual(["green", "blue", "yellow"]);
    const many = Array.from({ length: ENGINE_COLORS.length + 2 }, (_, index) => engine(`${index}`));
    expect([...resolveEngineColors(many).values()]).toEqual([...ENGINE_COLORS, "blue", "green"]);
});

test("reordering, removing and adding engines never recolours the others", () => {
    const [a, b, c] = [engine("a"), engine("b"), engine("c")];
    const reordered = stampEngineColors([a, b, c], [c, a, b]);
    expect(colorsOf(reordered)).toEqual({ a: "blue", b: "green", c: "yellow" });
    const removed = stampEngineColors(reordered, [reordered[0], reordered[2]]);
    expect(colorsOf(removed)).toEqual({ b: "green", c: "yellow" });
    // The freed colour goes to the next engine.
    const added = stampEngineColors(removed, [engine("d"), ...removed]);
    expect(colorsOf(added)).toEqual({ b: "green", c: "yellow", d: "blue" });
});

test("a picked colour leaves the engine that already shows it alone", () => {
    const [a, b] = [engine("a"), engine("b")];
    expect(colorsOf(stampEngineColors([a, b], [a, { ...b, color: "blue" }]))).toEqual({
        a: "blue",
        b: "blue",
    });
});

test("every engine colour has two different board brushes, none of them red", () => {
    for (const color of ENGINE_COLORS) {
        const { strong, pale } = ENGINE_ARROW_BRUSHES[color];
        expect(continuationBrushes[strong].color).toBe(continuationBrushes[pale].color);
        expect(continuationBrushes[pale].opacity).toBeLessThan(continuationBrushes[strong].opacity);
        expect(continuationBrushes[strong].color).not.toBe(continuationBrushes.red.color);
    }
    // Chessground names an arrow head after its brush key, so equal keys would share a colour.
    const keys = Object.values(ENGINE_ARROW_BRUSHES).flatMap(({ strong, pale }) => [
        continuationBrushes[strong].key,
        continuationBrushes[pale].key,
    ]);
    expect(new Set(keys).size).toBe(keys.length);
});
