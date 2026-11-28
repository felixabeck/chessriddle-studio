/** Hydrated preference for background game review settings (O7). */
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
