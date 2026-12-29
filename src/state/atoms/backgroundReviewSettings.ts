/** Hydrated preference for background game review settings (O7). */
import {
    BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
    type BackgroundReviewSettings,
    backgroundReviewSettingsSchema,
    defaultBackgroundReviewSettings,
} from "../backgroundReviewSettings";
import { createZodStorage } from "../utils";
import { fieldAtom } from "./fieldAtom";
import { documentPreferences } from "./rendererState";

/**
 * Hydrated preference holding the user's background-review settings: on/off, whether games older
 * than 12 months are included, and how strong the reviews are.
 */
export const backgroundReviewSettingsAtom =
    documentPreferences.atomWithStorage<BackgroundReviewSettings>(
        BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
        defaultBackgroundReviewSettings,
        createZodStorage(backgroundReviewSettingsSchema, localStorage),
    );

export const backgroundReviewEnabledAtom = fieldAtom(backgroundReviewSettingsAtom, "enabled");

export const backgroundReviewIncludeOlderAtom = fieldAtom(
    backgroundReviewSettingsAtom,
    "includeOlderGames",
);

export const backgroundReviewStrengthAtom = fieldAtom(backgroundReviewSettingsAtom, "strength");
