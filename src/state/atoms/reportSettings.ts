/** Shared report dialog settings and window-wide active user-report counter (O7). */
import { atom, type PrimitiveAtom } from "jotai";
import {
    defaultReportSettings,
    REPORT_SETTINGS_STORAGE_KEY,
    type ReportSettings,
    reportSettingsSchema,
} from "../reportSettings";
import { createZodStorage } from "../utils";
import { documentPreferences } from "./rendererState";

/**
 * Shared report dialog settings, hydrated eagerly at document initialization under the existing
 * `"report-settings"` key so imperative readers (such as the background reviewer) see the stored
 * preference before any dialog mounts.
 */
export const reportSettingsAtom = documentPreferences.atomWithStorage<ReportSettings>(
    REPORT_SETTINGS_STORAGE_KEY,
    defaultReportSettings,
    createZodStorage(reportSettingsSchema, localStorage),
);

/**
 * Window-wide, non-persisted count of user-started report analyses currently in flight.
 * Maintained by `ReportModal` around its `analyzeGame` call across success, failure, cancellation,
 * and tab close, and by "Practice mistakes" while it checks a move.
 */
export const activeUserReportsAtom = atom(0);

/** "Add better lines": for the reports the user runs and for a stored review shown on a game. */
export const reportLinesAtom: PrimitiveAtom<boolean> = atom(
    (get) => get(reportSettingsAtom).variations,
    (get, set, next) => {
        const current = get(reportSettingsAtom);
        const value = typeof next === "function" ? next(current.variations) : next;
        set(reportSettingsAtom, { ...current, variations: value });
    },
);
