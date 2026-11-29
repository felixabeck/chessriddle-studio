import { z } from "zod";
import type { GoMode } from "@/bindings";
import { boundedGoModeSchema, type Engine, type LocalEngine } from "@/utils/engines";

export type ReportGoMode = Extract<GoMode, { t: "Depth" | "Time" | "Nodes" }>;

export function isReportGoMode(mode: GoMode): mode is ReportGoMode {
    return mode.t === "Depth" || mode.t === "Time" || mode.t === "Nodes";
}

/**
 * Which main-line moves a game review marks with `!`, `?`, `!!`, `??`, `!?` or `?!`:
 * `unmarked` only moves that carry no such mark of the user's, `unannotated` as `none` in a game
 * the user annotated and as `unmarked` otherwise, `all` every move (replacing the user's marks),
 * `none` no move.
 */
export const REPORT_MARKS_MODES = ["unmarked", "unannotated", "all", "none"] as const;
export type ReportMarksMode = (typeof REPORT_MARKS_MODES)[number];

export function isReportMarksMode(value: unknown): value is ReportMarksMode {
    return (REPORT_MARKS_MODES as readonly unknown[]).includes(value);
}

export type ReportSettings = {
    novelty: boolean;
    marks: ReportMarksMode;
    variations: boolean;
    goMode: ReportGoMode;
    engine: string;
};

export const REPORT_SETTINGS_STORAGE_KEY = "report-settings";

export const defaultReportSettings: ReportSettings = {
    novelty: true,
    marks: "unmarked",
    variations: true,
    goMode: { t: "Time", c: 500 },
    engine: "",
};

/**
 * The stored choice. Until 2026-11-28 it was an on/off switch: `true` becomes the default
 * `unmarked`, `false` becomes `none`. Anything else unreadable falls back to the default.
 */
const reportMarksSchema = z
    .preprocess(
        (value) => (value === true ? "unmarked" : value === false ? "none" : value),
        z.enum(REPORT_MARKS_MODES),
    )
    .catch(defaultReportSettings.marks);

export const reportSettingsSchema: z.ZodType<ReportSettings, z.ZodTypeDef, unknown> = z.object({
    novelty: z.boolean().catch(defaultReportSettings.novelty),
    marks: reportMarksSchema,
    variations: z.boolean().catch(defaultReportSettings.variations),
    goMode: boundedGoModeSchema.catch(defaultReportSettings.goMode),
    engine: z.string().catch(defaultReportSettings.engine),
});

/**
 * Picks the local engine for a report: the engine matching `storedEngineId` when installed, else
 * the first installed local engine, or `null` when no local engine is available. Never rewrites
 * the stored preference.
 */
export function pickReportEngine(
    storedEngineId: string,
    engines: readonly Engine[] | null | undefined,
): LocalEngine | null {
    if (!engines) return null;
    let firstLocal: LocalEngine | null = null;
    for (const engine of engines) {
        if (engine.type !== "local") continue;
        if (firstLocal === null) firstLocal = engine;
        if (storedEngineId !== "" && engine.id === storedEngineId) return engine;
    }
    return firstLocal;
}
