import { z } from "zod";
import type { GoMode } from "@/bindings";
import { boundedGoModeSchema, type Engine, type LocalEngine } from "@/utils/engines";

export type ReportGoMode = Extract<GoMode, { t: "Depth" | "Time" | "Nodes" }>;

export function isReportGoMode(mode: GoMode): mode is ReportGoMode {
    return mode.t === "Depth" || mode.t === "Time" || mode.t === "Nodes";
}

export type ReportSettings = {
    novelty: boolean;
    marks: boolean;
    variations: boolean;
    goMode: ReportGoMode;
    engine: string;
};

export const REPORT_SETTINGS_STORAGE_KEY = "report-settings";

export const defaultReportSettings: ReportSettings = {
    novelty: true,
    marks: true,
    variations: true,
    goMode: { t: "Time", c: 500 },
    engine: "",
};

export const reportSettingsSchema: z.ZodType<ReportSettings, z.ZodTypeDef, unknown> = z.object({
    novelty: z.boolean().catch(defaultReportSettings.novelty),
    marks: z.boolean().catch(defaultReportSettings.marks),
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
