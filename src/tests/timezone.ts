import { vi } from "vitest";

/**
 * Whether `vi.stubEnv("TZ", …)` changes the timezone here. Stryker forces a thread pool, where it
 * cannot change the process timezone.
 */
export function timezoneStubTakesEffect(): boolean {
    try {
        vi.stubEnv("TZ", "America/New_York");
        const newYorkOffset = new Date(2026, 0, 1).getTimezoneOffset();
        vi.stubEnv("TZ", "Asia/Tokyo");
        const tokyoOffset = new Date(2026, 0, 1).getTimezoneOffset();
        return newYorkOffset === 300 && tokyoOffset === -540;
    } finally {
        vi.unstubAllEnvs();
    }
}
