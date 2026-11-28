/** Hydrated preference for background game review settings (O7). */
import { atom, type PrimitiveAtom } from "jotai";
import {
    BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
    type BackgroundReviewSettings,
    backgroundReviewSettingsSchema,
    defaultBackgroundReviewSettings,
} from "../backgroundReviewSettings";
import { createZodStorage } from "../utils";
import { documentPreferences } from "./rendererState";

/**
 * Hydrated preference holding the user's background-review switches (on/off and whether games
 * older than 12 months are included).
 */
export const backgroundReviewSettingsAtom =
    documentPreferences.atomWithStorage<BackgroundReviewSettings>(
        BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
        defaultBackgroundReviewSettings,
        createZodStorage(backgroundReviewSettingsSchema, localStorage),
    );

export const backgroundReviewEnabledAtom: PrimitiveAtom<boolean> = atom(
    (get) => get(backgroundReviewSettingsAtom).enabled,
    (get, set, next) => {
        const current = get(backgroundReviewSettingsAtom);
        const value = typeof next === "function" ? next(current.enabled) : next;
        set(backgroundReviewSettingsAtom, { ...current, enabled: value });
    },
);

export const backgroundReviewIncludeOlderAtom: PrimitiveAtom<boolean> = atom(
    (get) => get(backgroundReviewSettingsAtom).includeOlderGames,
    (get, set, next) => {
        const current = get(backgroundReviewSettingsAtom);
        const value = typeof next === "function" ? next(current.includeOlderGames) : next;
        set(backgroundReviewSettingsAtom, { ...current, includeOlderGames: value });
    },
);
