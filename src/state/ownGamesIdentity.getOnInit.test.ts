import { createStore } from "jotai";
import { expect, test, vi } from "vitest";

vi.mock("@/platform/native", () => ({
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
}));

// Seed storage before the state modules are evaluated so documentPreferences hydrates on init.
localStorage.setItem(
    "own-games-identity",
    JSON.stringify({
        names: ["Müller"],
        sources: [{ kind: "collection", id: "col-1" }],
    }),
);
localStorage.setItem(
    "report-settings",
    JSON.stringify({
        novelty: false,
        marks: "all",
        variations: false,
        goMode: { t: "Depth", c: 16 },
        engine: "engine-9",
    }),
);

const { ownGamesIdentityAtom } = await import("./atoms/ownGamesIdentity");
const { reportSettingsAtom } = await import("./atoms/reportSettings");

test("ownGamesIdentityAtom and reportSettingsAtom hydrate eagerly without mounting a subscription", () => {
    const store = createStore();
    expect(store.get(ownGamesIdentityAtom)).toEqual({
        names: ["Müller"],
        sources: [{ kind: "collection", id: "col-1" }],
        excluded: [],
    });
    expect(store.get(reportSettingsAtom)).toEqual({
        novelty: false,
        marks: "all",
        variations: false,
        goMode: { t: "Depth", c: 16 },
        engine: "engine-9",
    });
});
