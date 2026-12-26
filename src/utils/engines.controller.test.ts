import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
    stopEngine: vi.fn(),
    releaseEngineSearch: vi.fn(),
    killEngine: vi.fn(),
    retireEngine: vi.fn(),
    getBestMoves: vi.fn(),
    prepareEngineSearch: vi.fn(),
    getEngineWorkspace: vi.fn(),
    engineArchiveDestination: vi.fn(),
    downloadEngineArchive: vi.fn(),
    registerInstalledEngine: vi.fn(),
    getEngineConfig: vi.fn(),
    isBmi2Compatible: vi.fn(),
    verifySignedBytes: vi.fn(),
}));

const remote = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/platform/http", () => ({ remoteHttp: remote }));
vi.mock("@/platform/native", () => ({ warn: vi.fn() }));

vi.mock("@/platform/tauri", async () => {
    const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
    return { ...actual, tauri: native };
});

import { createElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SWRConfig } from "swr";
import { CatalogVerificationError } from "@/utils/signedCatalog";
import engineCatalogDocument from "@/catalogs/engines.json?raw";
import engineCatalogSignature from "@/catalogs/engines.json.minisig?raw";
import {
    bundledEngineImagePath,
    EngineCatalogVerificationError,
    loadDefaultEngineCatalog,
    useDefaultEngines,
    getBestMoves,
    prepareEngineSearch,
    releaseEngineSearch,
    killEngine,
    retireEngine,
    stopEngine,
} from "./engines";

const bundledPortraitUrls = new Set(
    Object.keys(import.meta.glob("../../public/engines/*", { eager: true })).map(
        (path) => `/engines/${path.split("/").at(-1)}`,
    ),
);

const engine = {
    type: "local" as const,
    id: "engine-1",
    name: "Stockfish",
    version: "17",
    filename: "stockfish",
    handle: { id: { id: "engine-capability" }, kind: "engine" as const },
};

describe("engine IPC controllers", () => {
    it("stops and kills the selected engine through the opaque engine id", async () => {
        native.stopEngine.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        native.killEngine.mockResolvedValue(undefined);

        await expect(stopEngine(engine, "tab-1", "42")).resolves.toBe(false);
        await expect(stopEngine(engine, "tab-1", "9007199254740993")).resolves.toBe(true);
        await expect(killEngine(engine, "tab-1")).resolves.toBeUndefined();

        expect(native.stopEngine).toHaveBeenNthCalledWith(1, "engine-1", "tab-1", "42");
        expect(native.stopEngine).toHaveBeenNthCalledWith(
            2,
            "engine-1",
            "tab-1",
            "9007199254740993",
        );
        expect(native.killEngine).toHaveBeenCalledWith("engine-1", "tab-1");
    });

    it("releases only the exact native search owner and propagates release failures", async () => {
        native.releaseEngineSearch.mockResolvedValueOnce(undefined);
        await expect(
            releaseEngineSearch(engine, "tab-1", "9007199254740993"),
        ).resolves.toBeUndefined();
        expect(native.releaseEngineSearch).toHaveBeenCalledWith(
            "engine-1",
            "tab-1",
            "9007199254740993",
        );
        const failure = new Error("release failed");
        native.releaseEngineSearch.mockRejectedValueOnce(failure);
        await expect(releaseEngineSearch(engine, "tab-1", "42")).rejects.toBe(failure);
    });

    it("retires every process owned by the immutable engine id", async () => {
        native.retireEngine.mockResolvedValue(undefined);

        await expect(retireEngine(engine)).resolves.toBeUndefined();

        expect(native.retireEngine).toHaveBeenCalledWith("engine-1");
    });

    it("starts the search of its generation and preserves native failures", async () => {
        native.getBestMoves.mockResolvedValue(null);

        await expect(
            getBestMoves(engine, "tab-2", { t: "Depth", c: 12 }, {} as never, "42"),
        ).resolves.toBeNull();
        expect(native.getBestMoves).toHaveBeenCalledWith(
            "engine-1",
            engine.handle,
            "tab-2",
            { t: "Depth", c: 12 },
            {},
            "42",
        );

        const failure = new Error("native analysis failed");
        native.getBestMoves.mockRejectedValueOnce(failure);
        await expect(
            getBestMoves(engine, "tab-2", { t: "Infinite" }, {} as never, "42"),
        ).rejects.toBe(failure);
    });

    it("prepares an opaque native search generation for the exact engine handle", async () => {
        native.prepareEngineSearch.mockResolvedValue("9007199254740993");

        await expect(prepareEngineSearch(engine, "tab-2")).resolves.toBe("9007199254740993");
        expect(native.prepareEngineSearch).toHaveBeenCalledWith("engine-1", engine.handle, "tab-2");
    });
});

describe("bundled default-engine catalog", () => {
    beforeEach(() => {
        native.verifySignedBytes.mockReset();
        native.isBmi2Compatible.mockReset();
        remote.get.mockReset();
    });

    it("verifies the exact bundled bytes before parsing", async () => {
        native.verifySignedBytes.mockResolvedValue(null);
        const engines = await loadDefaultEngineCatalog();
        expect(native.verifySignedBytes).toHaveBeenCalledWith(
            engineCatalogDocument,
            engineCatalogSignature,
        );
        expect(engines.length).toBeGreaterThan(0);
        expect(engines.every((entry) => entry.type === "local")).toBe(true);
        expect(
            engines.map((entry) => {
                const portrait = entry.imageUrl;
                return [
                    portrait,
                    bundledEngineImagePath.safeParse(portrait).success,
                    portrait !== undefined && bundledPortraitUrls.has(portrait),
                ];
            }),
        ).toStrictEqual(engines.map((entry) => [entry.imageUrl, true, true]));
    });

    it("reports a failed document signature as a distinct error without parsing", async () => {
        const failure = new Error("artifact manifest signature verification failed");
        native.verifySignedBytes.mockRejectedValue(failure);
        const parse = vi.spyOn(JSON, "parse");
        const error = await loadDefaultEngineCatalog("not json", "sig").catch((e: unknown) => e);
        expect(error).toBeInstanceOf(EngineCatalogVerificationError);
        expect(error).toBeInstanceOf(CatalogVerificationError);
        expect((error as EngineCatalogVerificationError).cause).toBe(failure);
        expect(parse).not.toHaveBeenCalledWith("not json");
        parse.mockRestore();
    });

    async function renderDefaultEngines() {
        const seen: Array<ReturnType<typeof useDefaultEngines>> = [];
        function Probe() {
            seen.push(useDefaultEngines("linux", true));
            return null;
        }
        const container = document.createElement("div");
        const root = createRoot(container);
        await act(async () => {
            root.render(
                createElement(
                    SWRConfig,
                    { value: { provider: () => new Map(), dedupingInterval: 0 } },
                    createElement(Probe),
                ),
            );
        });
        await vi.waitFor(() => expect(seen.at(-1)?.isLoading).toBe(false));
        const result = seen.at(-1)!;
        act(() => root.unmount());
        return result;
    }

    it("filters the verified catalog by OS and BMI2 without any HTTP call", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch");
        native.isBmi2Compatible.mockResolvedValue(true);
        native.verifySignedBytes.mockResolvedValue(null);
        const { defaultEngines, error } = await renderDefaultEngines();
        expect(error).toBeUndefined();
        expect(defaultEngines?.length).toBeGreaterThan(0);
        expect(defaultEngines?.every((entry) => entry.os === "linux" && entry.bmi2 === true)).toBe(
            true,
        );
        expect(remote.get).not.toHaveBeenCalled();
        expect(fetchSpy).not.toHaveBeenCalled();
        fetchSpy.mockRestore();
    });

    it("exposes a verification failure as an error rather than an empty list", async () => {
        native.isBmi2Compatible.mockResolvedValue(true);
        native.verifySignedBytes.mockRejectedValue(new Error("verification failed"));
        const { defaultEngines, error } = await renderDefaultEngines();
        expect(defaultEngines).toBeUndefined();
        expect(error).toBeInstanceOf(EngineCatalogVerificationError);
        expect(remote.get).not.toHaveBeenCalled();
    });
});
