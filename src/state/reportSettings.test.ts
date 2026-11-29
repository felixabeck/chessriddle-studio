import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Engine, LocalEngine } from "@/utils/engines";

const mocks = vi.hoisted(() => ({
    warn: vi.fn(),
    reportPersistError: vi.fn(),
}));

vi.mock("@/platform/native", () => ({
    error: vi.fn(),
    warn: mocks.warn,
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
}));
vi.mock("@/state/persistError", () => ({
    reportPersistError: mocks.reportPersistError,
}));
vi.mock("@/i18n", () => ({
    default: {
        t: (key: string, options?: { cause?: string }) =>
            options?.cause === undefined ? key : `${key}: ${options.cause}`,
    },
}));

import { activeUserReportsAtom, reportSettingsAtom } from "./atoms";
import {
    defaultReportSettings,
    pickReportEngine,
    REPORT_SETTINGS_STORAGE_KEY,
    reportSettingsSchema,
} from "./reportSettings";

const localOne: LocalEngine = {
    type: "local",
    id: "engine-1",
    name: "Stockfish",
    version: "17",
    filename: "stockfish",
    handle: { id: { id: "handle-1" }, kind: "engine" },
    settings: [],
};

const localTwo: LocalEngine = {
    type: "local",
    id: "engine-2",
    name: "Komodo",
    version: "1",
    filename: "komodo",
    handle: { id: { id: "handle-2" }, kind: "engine" },
    settings: [],
};

const remoteEngine: Engine = {
    type: "chessdb",
    id: "remote-1",
    name: "ChessDB",
    url: "https://chessdb.cn",
};

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    mocks.warn.mockClear();
    mocks.reportPersistError.mockClear();
});

describe("pickReportEngine", () => {
    test("returns the stored local engine when installed", () => {
        expect(pickReportEngine("engine-2", [remoteEngine, localOne, localTwo])).toBe(localTwo);
    });

    test("falls back to the first local engine when the stored engine was removed without rewriting storage", () => {
        const stored = { ...defaultReportSettings, engine: "removed-engine" };
        localStorage.setItem(REPORT_SETTINGS_STORAGE_KEY, JSON.stringify(stored));

        const store = createStore();
        store.sub(reportSettingsAtom, () => {});
        const settings = store.get(reportSettingsAtom);
        expect(settings.engine).toBe("removed-engine");

        const picked = pickReportEngine(settings.engine, [remoteEngine, localOne, localTwo]);
        expect(picked).toBe(localOne);
        // Stored preference is never rewritten by the fallback helper.
        expect(store.get(reportSettingsAtom).engine).toBe("removed-engine");
        expect(JSON.parse(localStorage.getItem(REPORT_SETTINGS_STORAGE_KEY)!).engine).toBe(
            "removed-engine",
        );
    });

    test("returns null when no local engine is installed or engines are not loaded", () => {
        expect(pickReportEngine("engine-1", [])).toBeNull();
        expect(pickReportEngine("engine-1", [remoteEngine])).toBeNull();
        expect(pickReportEngine("engine-1", null)).toBeNull();
        expect(pickReportEngine("engine-1", undefined)).toBeNull();
    });
});

describe("reportSettingsAtom and activeUserReportsAtom", () => {
    test("hydrates existing report-settings storage key and repairs corrupt values", () => {
        localStorage.setItem(REPORT_SETTINGS_STORAGE_KEY, "{not-valid-json");
        const store = createStore();
        store.sub(reportSettingsAtom, () => {});
        expect(store.get(reportSettingsAtom)).toEqual(defaultReportSettings);
        expect(JSON.parse(localStorage.getItem(REPORT_SETTINGS_STORAGE_KEY)!)).toEqual(
            defaultReportSettings,
        );
    });

    test.each([
        // The on/off switch stored until 2026-11-28.
        { stored: true, marks: "unmarked" },
        { stored: false, marks: "none" },
        // The choices stored since.
        { stored: "unmarked", marks: "unmarked" },
        { stored: "unannotated", marks: "unannotated" },
        { stored: "all", marks: "all" },
        { stored: "none", marks: "none" },
        // Unreadable values fall back to the default.
        { stored: "ALL", marks: "unmarked" },
        { stored: 1, marks: "unmarked" },
        { stored: null, marks: "unmarked" },
        { stored: ["all"], marks: "unmarked" },
    ] as const)(
        "a stored marks value $stored hydrates as $marks and is stored back in the new shape",
        ({ stored, marks }) => {
            const others = {
                novelty: false,
                variations: false,
                goMode: { t: "Depth", c: 16 },
                engine: "engine-9",
            };
            localStorage.setItem(
                REPORT_SETTINGS_STORAGE_KEY,
                JSON.stringify({ ...others, marks: stored }),
            );
            const store = createStore();
            store.sub(reportSettingsAtom, () => {});
            // The other fields survive the migration untouched.
            expect(store.get(reportSettingsAtom)).toEqual({ ...others, marks });
            expect(JSON.parse(localStorage.getItem(REPORT_SETTINGS_STORAGE_KEY)!)).toEqual({
                ...others,
                marks,
            });
        },
    );

    test("settings stored without a marks value get the default choice", () => {
        localStorage.setItem(
            REPORT_SETTINGS_STORAGE_KEY,
            JSON.stringify({
                novelty: true,
                variations: true,
                goMode: { t: "Time", c: 500 },
                engine: "engine-1",
            }),
        );
        const store = createStore();
        store.sub(reportSettingsAtom, () => {});
        expect(store.get(reportSettingsAtom).marks).toBe("unmarked");
        expect(defaultReportSettings.marks).toBe("unmarked");
        expect(JSON.parse(localStorage.getItem(REPORT_SETTINGS_STORAGE_KEY)!).marks).toBe(
            "unmarked",
        );
    });

    test("a choice written through the atom is what the next document reads", () => {
        const store = createStore();
        store.sub(reportSettingsAtom, () => {});
        store.set(reportSettingsAtom, (current) => ({ ...current, marks: "all" }));
        expect(JSON.parse(localStorage.getItem(REPORT_SETTINGS_STORAGE_KEY)!).marks).toBe("all");
        expect(
            reportSettingsSchema.parse(
                JSON.parse(localStorage.getItem(REPORT_SETTINGS_STORAGE_KEY)!),
            ).marks,
        ).toBe("all");
    });

    test("activeUserReportsAtom is non-persisted and starts at 0", () => {
        const store = createStore();
        expect(store.get(activeUserReportsAtom)).toBe(0);
        store.set(activeUserReportsAtom, 2);
        expect(store.get(activeUserReportsAtom)).toBe(2);
        expect(localStorage.length).toBe(0);
        expect(sessionStorage.length).toBe(0);
    });
});
