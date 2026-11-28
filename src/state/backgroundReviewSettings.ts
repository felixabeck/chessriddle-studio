import { z } from "zod";

export const BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY = "background-review-settings";

/** Delay after application startup before the background reviewer begins its first pass (O7). */
export const BACKGROUND_REVIEW_STARTUP_DELAY_MS = 20_000;

export type BackgroundReviewSettings = {
    /** Whether automatic background game review is enabled (D5: on by default). */
    enabled: boolean;
    /** Whether games older than 12 months are included in background review (D6: off by default). */
    includeOlderGames: boolean;
};

export const defaultBackgroundReviewSettings: BackgroundReviewSettings = {
    enabled: true,
    includeOlderGames: false,
};

/**
 * Validates the persisted background-review settings preference. Non-objects fail validation so
 * `createZodStorage` resets them to defaults; objects with outdated extra fields or invalid field
 * types keep valid fields and fall back to defaults for invalid ones.
 */
export const backgroundReviewSettingsSchema: z.ZodType<
    BackgroundReviewSettings,
    z.ZodTypeDef,
    unknown
> = z.object({
    enabled: z.boolean().catch(defaultBackgroundReviewSettings.enabled),
    includeOlderGames: z.boolean().catch(defaultBackgroundReviewSettings.includeOlderGames),
});
