import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";

// The repair of an invalid stored value logs a warning through the native log.
vi.mock("@/platform/native", () => ({ warn: vi.fn() }));

const KEY = "personal-coach-changed-card-dismissed";

/** Loads `./personalCoachIntro` again, as a restart does, so its atoms read storage on init. */
async function loadAfterRestart() {
    vi.resetModules();
    return import("./personalCoachIntro");
}

beforeEach(() => {
    localStorage.clear();
});

describe("the changed card's dismissal (step 8b)", () => {
    test("is stored as the notice version and read back after a restart", async () => {
        const first = await loadAfterRestart();
        const store = createStore();
        expect(store.get(first.personalCoachChangedCardDismissedAtom)).toBeNull();
        store.set(first.personalCoachChangedCardDismissedAtom, 9);
        expect(localStorage.getItem(KEY)).toBe("9");

        const restarted = await loadAfterRestart();
        expect(createStore().get(restarted.personalCoachChangedCardDismissedAtom)).toBe(9);
    });

    test("an invalid stored value counts as not dismissed", async () => {
        for (const stored of ['"9"', "not json", "0", "9.5", "true"]) {
            localStorage.setItem(KEY, stored);
            const { personalCoachChangedCardDismissedAtom } = await loadAfterRestart();
            expect(createStore().get(personalCoachChangedCardDismissedAtom)).toBeNull();
        }
    });
});
