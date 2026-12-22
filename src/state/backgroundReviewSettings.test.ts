import { describe, expect, test, vi } from "vitest";
import { createZodStorage } from "@/state/utils";
import {
    BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
    backgroundReviewSettingsSchema,
    defaultBackgroundReviewSettings,
} from "./backgroundReviewSettings";

vi.mock("@/platform/native", () => ({
    warn: vi.fn(),
    error: vi.fn(),
}));

describe("backgroundReviewSettings", () => {
    test("defaults have background review enabled and older games excluded", () => {
        expect(defaultBackgroundReviewSettings).toEqual({
            enabled: true,
            includeOlderGames: false,
            strength: "quick",
        });
    });

    test("round-trips valid settings and falls back on corrupt or outdated stored values", () => {
        const backing = new Map<string, string>();
        const memoryStorage = {
            getItem: (k: string) => backing.get(k) ?? null,
            setItem: (k: string, v: string) => backing.set(k, v),
            removeItem: (k: string) => backing.delete(k),
            clear: () => backing.clear(),
            key: () => null,
            length: 0,
        } satisfies Storage;

        const storage = createZodStorage(backgroundReviewSettingsSchema, memoryStorage);

        // Absent value -> default
        expect(
            storage.getItem(
                BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
                defaultBackgroundReviewSettings,
            ),
        ).toEqual(defaultBackgroundReviewSettings);

        // Valid write/read
        storage.setItem(BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY, {
            enabled: false,
            includeOlderGames: true,
            strength: "quick",
        });
        expect(
            storage.getItem(
                BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
                defaultBackgroundReviewSettings,
            ),
        ).toEqual({ enabled: false, includeOlderGames: true, strength: "quick" });

        // Corrupt JSON -> default
        backing.set(BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY, "{not-valid");
        expect(
            storage.getItem(
                BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
                defaultBackgroundReviewSettings,
            ),
        ).toEqual(defaultBackgroundReviewSettings);

        // Non-object -> default
        backing.set(BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY, JSON.stringify("bad"));
        expect(
            storage.getItem(
                BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
                defaultBackgroundReviewSettings,
            ),
        ).toEqual(defaultBackgroundReviewSettings);

        // Outdated extra fields + one invalid field -> keeps valid field, falls back invalid field
        backing.set(
            BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
            JSON.stringify({ enabled: false, includeOlderGames: "yes", legacyField: 123 }),
        );
        expect(
            storage.getItem(
                BACKGROUND_REVIEW_SETTINGS_STORAGE_KEY,
                defaultBackgroundReviewSettings,
            ),
        ).toEqual({ enabled: false, includeOlderGames: false, strength: "quick" });
    });

    test("settings without a strength, or with an unknown one, review quickly", () => {
        for (const strength of [undefined, "fast"]) {
            expect(
                backgroundReviewSettingsSchema.parse({
                    enabled: false,
                    includeOlderGames: true,
                    strength,
                }),
            ).toEqual({ enabled: false, includeOlderGames: true, strength: "quick" });
        }
    });
});
