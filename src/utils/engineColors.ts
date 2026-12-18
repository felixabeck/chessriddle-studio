import type { DrawBrush } from "@lichess-org/chessground/draw";
import { z } from "zod";
import type { Engine } from "@/utils/engines";
import { pgnDrawingBrushes } from "@/utils/drawings";

/**
 * The colours an engine can have, in the order new engines receive them. Red is left out because it
 * marks the threat, purple because it marks the variations of the game.
 */
export const ENGINE_COLORS = ["blue", "green", "yellow", "cyan", "pink", "orange"] as const;
export const engineColorSchema = z.enum(ENGINE_COLORS);
export type EngineColor = z.infer<typeof engineColorSchema>;

/** The board brush of an engine's first line and the paler one of its other lines. */
export const ENGINE_ARROW_BRUSHES: Record<EngineColor, { strong: string; pale: string }> = {
    blue: { strong: "blue", pale: "paleBlue" },
    green: { strong: "green", pale: "paleGreen" },
    yellow: { strong: "yellow", pale: "paleYellow" },
    cyan: { strong: "cyan", pale: "paleCyan" },
    pink: { strong: "enginePink", pale: "paleEnginePink" },
    orange: { strong: "orange", pale: "paleOrange" },
};

// Chessground has no pink of full strength and pale variants of blue and green only.
const ENGINE_PINK: DrawBrush = { key: "ep", color: "#e64980", opacity: 1, lineWidth: 10 };
const pale = (brush: DrawBrush): DrawBrush => ({
    ...brush,
    key: `p${brush.key}`,
    opacity: 0.4,
    lineWidth: 15,
});

/** The engine arrow brushes the board's own set lacks. */
export const addedEngineBrushes: Record<string, DrawBrush> = {
    paleYellow: pale(pgnDrawingBrushes.yellow),
    paleCyan: pale(pgnDrawingBrushes.cyan),
    paleOrange: pale(pgnDrawingBrushes.orange),
    enginePink: ENGINE_PINK,
    paleEnginePink: pale(ENGINE_PINK),
};

/** The CSS colour of an engine's stripe and swatch. */
export function engineColorVar(color: EngineColor): string {
    return `var(--mantine-color-${color}-6)`;
}

/**
 * Every engine's colour by id: its own, or for an engine that has none yet the first of the least
 * used colours.
 */
export function resolveEngineColors(
    engines: readonly Pick<Engine, "id" | "color">[],
): Map<string, EngineColor> {
    const uses = new Map<EngineColor, number>(ENGINE_COLORS.map((color) => [color, 0]));
    const use = (color: EngineColor) => uses.set(color, uses.get(color)! + 1);
    for (const { color } of engines) if (color) use(color);
    return new Map(
        engines.map(({ id, color }) => {
            if (color) return [id, color];
            const least = Math.min(...uses.values());
            const free = ENGINE_COLORS.find((candidate) => uses.get(candidate) === least)!;
            use(free);
            return [id, free];
        }),
    );
}

/**
 * Writes the colour each engine is shown in into its record, so reordering or removing engines
 * never recolours the others.
 */
export function stampEngineColors(current: readonly Engine[], next: readonly Engine[]): Engine[] {
    const shown = resolveEngineColors(current);
    const kept = next.map((engine) => ({ ...engine, color: engine.color ?? shown.get(engine.id) }));
    const colors = resolveEngineColors(kept);
    return kept.map((engine) => ({ ...engine, color: colors.get(engine.id) }));
}
