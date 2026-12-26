import { describe, expect, test } from "vitest";
import engineCatalog from "@/catalogs/engines.json";
import { inspectEngineOwnerValue } from "@/state/engineOwnerStorage";
import { upgradeOpponentEngine, type OpponentSettings } from "@/state/opponentSettings";
import { toPlayerConfig } from "@/components/boards/playerConfig";
import {
    installedEngineFromCompletion,
    upgradeEngineFromCatalog,
    upgradeEngineSettings,
    withPickedProgram,
    type DefaultEngine,
    type LocalEngine,
} from "./engines";
import type { EngineConfig } from "@/bindings";

const oldEngine: LocalEngine = {
    type: "local",
    id: "26b262cb",
    name: "Stockfish 18",
    version: "18",
    handle: { id: { id: "ba059fcc" }, kind: "engine" },
    filename: "Stockfish 18",
    imageHandle: { id: { id: "101907e6" }, kind: "engineImage" },
    elo: 3650,
    loaded: true,
    enabled: true,
    go: { t: "Infinite" },
    settings: [
        { type: "string", name: "Threads", value: "20" },
        { type: "string", name: "Hash", value: "8192" },
        { type: "string", name: "MultiPV", value: "4" },
        { type: "string", name: "UCI_ShowWDL", value: "true" },
        {
            type: "resource",
            name: "EvalFileSmall",
            resources: [{ id: { id: "small-net" }, kind: "file", displayName: "small.nnue" }],
        },
    ],
};
const catalog: DefaultEngine = {
    type: "local",
    id: "catalog",
    name: "Stockfish",
    version: "19",
    elo: 3635,
    path: "stockfish/stockfish-linux-x86-64-universal",
    os: "linux",
    bmi2: false,
    sha256: "a".repeat(64),
    signature: "signature",
    downloadSize: 81388977,
    downloadLink: "https://example.com/stockfish.tar.gz",
};
const config: EngineConfig = {
    name: "Stockfish 19",
    options: [
        ...["Threads", "Hash", "MultiPV"].map((name) => ({
            type: "spin" as const,
            value: { name, default: 1n, min: 1n, max: 33554432n },
        })),
        { type: "check", value: { name: "UCI_ShowWDL", default: false } },
        { type: "string", value: { name: "SyzygyPath", default: "" } },
    ],
};
const installed = {
    handle: { id: { id: "sf19-binary" }, kind: "engine" as const },
    config,
    filename: "stockfish-linux-x86-64-universal",
};
const toCatalog = (engine: LocalEngine) => upgradeEngineFromCatalog(engine, catalog, installed);

test("upgrades Felix's entry without changing identity, preferences, or image", () => {
    const before = structuredClone(oldEngine);
    const upgraded = upgradeEngineFromCatalog(oldEngine, catalog, installed);
    expect(upgraded).toEqual({
        ...oldEngine,
        handle: installed.handle,
        filename: installed.filename,
        name: "Stockfish 19",
        version: "19",
        elo: 3635,
        downloadLink: catalog.downloadLink,
        downloadSize: catalog.downloadSize,
        settings: oldEngine.settings!.filter((option) => option.name !== "EvalFileSmall"),
    });
    expect(oldEngine).toEqual(before);
    expect(inspectEngineOwnerValue("engines", [upgraded])).not.toBeNull();
});

const picked = { handle: installed.handle, config };

test("a picked program keeps the entry and drops what described the old build", () => {
    const fromCatalog = { ...oldEngine, downloadLink: "https://example.com/18", downloadSize: 7 };
    const changed = withPickedProgram(fromCatalog, picked);
    const { elo: _elo, ...kept } = oldEngine;
    expect(changed).toEqual({
        ...kept,
        handle: installed.handle,
        // The name still equalled what the old program reported, so it follows the new one.
        filename: "Stockfish 19",
        name: "Stockfish 19",
        version: "",
        settings: oldEngine.settings!.filter((option) => option.name !== "EvalFileSmall"),
    });
    expect(inspectEngineOwnerValue("engines", [changed])).not.toBeNull();
});

/** The two ways an entry gets another program name it by the same rule. */
const programChanges = [
    [
        "catalog build",
        (engine: LocalEngine, name: string) =>
            upgradeEngineFromCatalog(engine, catalog, {
                ...installed,
                config: { ...config, name },
            }),
    ],
    [
        "picked program",
        (engine: LocalEngine, name: string) =>
            withPickedProgram(engine, { ...picked, config: { ...config, name } }),
    ],
] as const;

describe.each(programChanges)("the name after a %s", (_label, change) => {
    test("stays when the user edited it, also through later changes", () => {
        const once = change({ ...oldEngine, name: "My engine" }, "Stockfish 19");
        expect(once.name).toBe("My engine");
        expect(change(once, "Maia").name).toBe("My engine");
    });

    test("follows the program of an engine added from a file", () => {
        expect(change(oldEngine, "Maia").name).toBe("Maia");
    });

    // An engine that joins the catalog needs its line in `CATALOG_ENGINE_NAMES`.
    test.each([...new Map(engineCatalog.map((e) => [`${e.name} ${e.version} ${e.path}`, e]))])(
        "follows the program after a catalog install of %s",
        (_title, entry) => {
            const added = installedEngineFromCompletion("new", entry, {
                ...installed,
                filename: entry.path.split("/").at(-1)!,
            });
            expect(added.name).toBe(entry.name);
            expect(change(added, "New 1").name).toBe("New 1");
            expect(change({ ...added, name: "My engine" }, "New 1").name).toBe("My engine");
        },
    );

    test.each([
        ["stockfish-windows-x86-64-universal.exe", "19", "Stockfish 19"],
        ["lc0.exe", "0.32.1", "Lc0 v0.32.1"],
        ["lc0.exe", "0.30.0", "Lc0 v0.30.0+git.ee6866911"],
        ["RubiChess-20240817_x86-64-avx2", "20240817", "RubiChess"],
        ["RubiChess-20240817_x86-64-avx2", "20240817", "RubiChess 20240817 (avx2)"],
        ["RubiChess-20240817_x86-64-modern", "20240817", "RubiChess 20240817 (popcnt)"],
    ])("follows the program of %s %s, listed as %s", (filename, version, name) => {
        expect(change({ ...oldEngine, filename, version, name }, "New 1").name).toBe("New 1");
    });

    test.each([
        ["stockfish-linux-x86-64-universal", "19", "Stockfish 19 (Copy)"],
        ["stockfish-linux-x86-64-universal", "19", "Stockfish 17"],
        ["lc0.exe", "0.32.1", "Lc0 v0.32.1 fast"],
        ["maia3", "3", "Maia 1500"],
        ["RubiChess-20240817_x86-64-avx2", "20240817", "RubiChess (Copy)"],
        // Another engine's name was typed by the user.
        ["maia3", "3", "Stockfish"],
        // An engine from a file, whose program reported this name.
        ["Stockfish 18", "", "Stockfish"],
    ])("stays for %s %s, listed as %s", (filename, version, name) => {
        expect(change({ ...oldEngine, filename, version, name }, "New 1").name).toBe(name);
    });
});

test("a catalog build after another follows the name the first one reported", () => {
    const first = toCatalog({
        ...oldEngine,
        filename: "stockfish-linux-x86-64",
        name: "Stockfish",
    });
    expect(first).toMatchObject({ name: "Stockfish 19", filename: installed.filename });
    expect(
        upgradeEngineFromCatalog(first, catalog, {
            ...installed,
            config: { ...config, name: "Maia" },
        }).name,
    ).toBe("Maia");
});

test("adds missing required defaults and retains advertised resource preferences", () => {
    const resource = {
        type: "resource" as const,
        name: "SyzygyPath",
        resources: [{ id: { id: "syzygy" }, kind: "directory" as const, displayName: "Syzygy" }],
    };
    expect(upgradeEngineSettings([resource], config)).toEqual([
        resource,
        ...["Threads", "Hash", "MultiPV"].map((name) => ({ type: "string", name, value: "1" })),
    ]);
    expect(
        inspectEngineOwnerValue("engines", [
            upgradeEngineFromCatalog({ ...oldEngine, settings: [resource] }, catalog, installed),
        ]),
    ).not.toBeNull();
});

test("rewrites same-id player engine and keeps only the player's own overrides, go and time", () => {
    // The new engine no longer offers a rating.
    const elo = { type: "string" as const, name: "UCI_Elo", value: "1500" };
    const snapshot: OpponentSettings = {
        type: "engine",
        engine: oldEngine,
        go: { t: "Depth", c: 12 },
        timeControl: { seconds: 3000 },
        engineSettings: [...oldEngine.settings!.filter((option) => option.name !== "Hash"), elo],
    };
    const next = upgradeOpponentEngine(snapshot, oldEngine.id, "My engine", config, toCatalog);
    expect(next).toMatchObject({
        go: snapshot.go,
        timeControl: snapshot.timeControl,
        // Renamed in the engine list after it was chosen in Play.
        engine: { handle: installed.handle, name: "My engine" },
    });
    if (next.type !== "engine") throw new Error("expected engine player");
    // Hash was never changed in Play, so it is not added and keeps following the engine.
    expect(next.engineSettings).toEqual([{ type: "string", name: "Threads", value: "20" }]);
    expect(inspectEngineOwnerValue("game-player1-settings", next)).not.toBeNull();
    expect(upgradeOpponentEngine(snapshot, "another-id", "My engine", config, toCatalog)).toBe(
        snapshot,
    );
});

test.each([
    ["absent", {}],
    ["undefined", { engineSettings: undefined }],
    ["null", { engineSettings: null }],
] as const)(
    "preserves %s player overrides so game configuration uses the upgraded live settings",
    (_label, overrides) => {
        // Null is a legacy runtime value, outside the current storage schema; preserve it too.
        const snapshot = {
            type: "engine",
            engine: oldEngine,
            go: { t: "Infinite" },
            ...overrides,
        } as unknown as OpponentSettings;
        const upgradedInstall = {
            ...installed,
            config: {
                ...config,
                options: config.options.map((option) =>
                    option.type === "spin" && option.value.name === "Hash"
                        ? { ...option, value: { ...option.value, default: 16n } }
                        : option,
                ),
            },
        };
        const live = upgradeEngineFromCatalog(oldEngine, catalog, upgradedInstall);
        const next = upgradeOpponentEngine(
            snapshot,
            oldEngine.id,
            live.name,
            upgradedInstall.config,
            (engine) => upgradeEngineFromCatalog(engine, catalog, upgradedInstall),
        );
        if (next.type !== "engine" || snapshot.type !== "engine")
            throw new Error("expected engine player");
        expect
            .soft(Object.hasOwn(next, "engineSettings"))
            .toBe(Object.hasOwn(snapshot, "engineSettings"));
        expect.soft(next.engineSettings).toBe(snapshot.engineSettings);
        expect(toPlayerConfig(next, [live])).toMatchObject({
            type: "engine",
            options: expect.arrayContaining([
                { type: "string", name: "Threads", value: "20" },
                { type: "string", name: "Hash", value: "8192" },
            ]),
        });
    },
);
