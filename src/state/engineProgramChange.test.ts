import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";
import { markErrorReported } from "@/platform/errors";
import type { LocalEngine } from "@/utils/engines";
import {
    engineRetryFamily,
    enginesAtom,
    engineTerminalFamily,
    gamePlayer1SettingsAtom,
    gamePlayer2SettingsAtom,
} from "./atoms";
import { changeEngineProgram } from "./engineProgramChange";

const native = vi.hoisted(() => ({ admit: vi.fn(), retire: vi.fn(), reconcile: vi.fn() }));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        admitEngineBinary: native.admit,
        retireEngineBinary: native.retire,
        reconcileEngineAttachments: native.reconcile,
    },
    tauriSubscriptions: {},
}));
vi.mock("@/platform/native", () => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));

const engine: LocalEngine = {
    id: "own",
    type: "local",
    name: "My Stockfish",
    version: "18",
    filename: "Stockfish 18",
    handle: { id: { id: "old" }, kind: "engine" },
    imageHandle: { id: { id: "picture" }, kind: "engineImage" },
    color: "green",
    go: { t: "Depth", c: 30 },
    settings: [
        { type: "string", name: "Threads", value: "20" },
        { type: "string", name: "Gone", value: "1" },
    ],
};
const copy: LocalEngine = { ...engine, id: "copy", name: "Copy" };
const picked = {
    handle: { id: { id: "new" }, kind: "engine" as const },
    config: {
        name: "Stockfish 19",
        options: [
            {
                type: "spin" as const,
                value: { name: "Threads", default: 1n, min: 1n, max: 64n },
            },
        ],
    },
};
const player = (of: LocalEngine) => ({
    type: "engine" as const,
    engine: of,
    go: { t: "Depth" as const, c: 12 },
});

let store: ReturnType<typeof createStore>;
beforeEach(async () => {
    localStorage.clear();
    native.admit.mockReset().mockResolvedValue(null);
    native.retire.mockReset().mockResolvedValue(null);
    native.reconcile.mockReset().mockResolvedValue(null);
    store = createStore();
    await store.set(enginesAtom, [engine, copy]);
    // Chosen in Play before the engine list renamed it.
    await store.set(gamePlayer1SettingsAtom, player({ ...engine, name: engine.filename }));
    await store.set(gamePlayer2SettingsAtom, player(copy));
});

test("the entry and its copy in Play take the new program, then the old one stops", async () => {
    const before = store.get(enginesAtom)!;
    native.retire.mockImplementation(async () => {
        // The record already names the new program, so a restart cannot find the old one.
        expect(store.get(enginesAtom)![0]).toMatchObject({ handle: picked.handle });
    });
    await expect(changeEngineProgram("own", picked, store)).resolves.toBe(true);
    const [changed, duplicate] = store.get(enginesAtom)!;
    expect(changed).toMatchObject({
        id: "own",
        name: "My Stockfish",
        color: before[0].color,
        imageHandle: engine.imageHandle,
        go: engine.go,
        handle: picked.handle,
        settings: [{ type: "string", name: "Threads", value: "20" }],
    });
    expect(native.admit).toHaveBeenCalledExactlyOnceWith("own", picked.handle);
    // A duplicate with the same program keeps its own.
    expect(duplicate).toEqual(before[1]);
    expect(native.retire).toHaveBeenCalledExactlyOnceWith("own", engine.handle, picked.handle);
    expect(store.get(gamePlayer1SettingsAtom)).toMatchObject({
        go: { c: 12 },
        engine: { id: "own", name: "My Stockfish", handle: picked.handle },
    });
    expect(store.get(gamePlayer2SettingsAtom)).toMatchObject({ engine: { handle: copy.handle } });
});

test("an engine the user never renamed follows the program in the list and in Play", async () => {
    await store.set(enginesAtom, [{ ...engine, name: engine.filename }]);
    await changeEngineProgram("own", picked, store);
    expect(store.get(enginesAtom)).toMatchObject([{ name: "Stockfish 19" }]);
    expect(store.get(gamePlayer1SettingsAtom)).toMatchObject({ engine: { name: "Stockfish 19" } });
});

test.each([gamePlayer1SettingsAtom, gamePlayer2SettingsAtom])(
    "either player's copy follows",
    async (owner) => {
        await store.set(owner, player(engine));
        await changeEngineProgram("own", picked, store);
        expect(store.get(owner)).toMatchObject({ engine: { handle: picked.handle } });
    },
);

test("a Play copy that cannot be saved is reported and the old program still stops", async () => {
    const write = Storage.prototype.setItem;
    const refusal = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
            if (key === "game-player1-settings") throw new DOMException("quota");
            write.call(this, key, value);
        });
    await expect(changeEngineProgram("own", picked, store)).rejects.toThrow("Engines.SaveError");
    refusal.mockRestore();
    expect(native.retire).toHaveBeenCalledOnce();
});

test.each([true, false])(
    "no failure hides behind another one, the first already reported: %s",
    async (reported) => {
        const stop = new Error("still running");
        if (reported) markErrorReported(stop);
        native.retire.mockRejectedValue(stop);
        const broken = new Error("broken copy");
        const failing = {
            ...store,
            set: (atom: never, ...args: never[]) =>
                atom === gamePlayer2SettingsAtom
                    ? Promise.reject(broken)
                    : store.set(atom, ...args),
        } as typeof store;
        const failure = await changeEngineProgram("own", picked, failing).catch(
            (error: unknown) => error,
        );
        expect(failure instanceof AggregateError ? failure.errors : [failure]).toEqual(
            reported ? [broken] : [stop, broken],
        );
    },
);

test("the record names a program only after native allowed it", async () => {
    const before = store.get(enginesAtom);
    let allow!: (value: null) => void;
    native.admit.mockReturnValueOnce(new Promise((resolve) => (allow = resolve)));
    const changed = changeEngineProgram("own", picked, store);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(native.admit).toHaveBeenCalledOnce();
    expect(store.get(enginesAtom)).toEqual(before);
    allow(null);
    await expect(changed).resolves.toBe(true);

    native.admit.mockRejectedValueOnce(new Error("not allowed"));
    const after = store.get(enginesAtom);
    await expect(
        changeEngineProgram("own", { ...picked, handle: engine.handle }, store),
    ).rejects.toThrow("not allowed");
    expect(store.get(enginesAtom)).toEqual(after);
});

test("an engine removed by a save that is still running gets no program", async () => {
    let finish!: (value: null) => void;
    native.reconcile.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    // An ordinary update: the record still holds the engine until this save ends.
    const removal = store.set(enginesAtom, (engines) =>
        engines.filter((candidate) => candidate.id !== "own"),
    );
    const changed = changeEngineProgram("own", picked, store);
    await new Promise((resolve) => setTimeout(resolve, 0));
    finish(null);
    await removal;
    await expect(changed).resolves.toBe(false);
    expect(native.admit).not.toHaveBeenCalled();
    expect(native.retire).not.toHaveBeenCalled();
});

test("a failed analysis of the engine is tried again, others are left alone", async () => {
    const failed = {
        searchedKey: "",
        context: "",
        engineIdentity: "",
        retry: 0,
        type: "failed" as const,
    };
    const own = { tab: "failed", engine: "own" };
    const idle = { tab: "idle", engine: "own" };
    const other = { tab: "failed", engine: "copy" };
    for (const param of [own, other]) store.set(engineTerminalFamily(param), failed);
    store.set(engineTerminalFamily(idle), { ...failed, type: "completed-without-lines" });
    native.retire.mockImplementation(async () => {
        expect(store.get(engineRetryFamily(own))).toBe(0);
    });
    // The same file again: nothing else about the search changes.
    await changeEngineProgram("own", { ...picked, handle: engine.handle }, store);
    expect([own, idle, other].map((param) => store.get(engineRetryFamily(param)))).toEqual([
        1, 0, 0,
    ]);
});

test("a program that does not stop is reported and Play still follows", async () => {
    native.retire.mockRejectedValue(new Error("still running"));
    await expect(changeEngineProgram("own", picked, store)).rejects.toThrow("still running");
    expect(store.get(gamePlayer1SettingsAtom)).toMatchObject({ engine: { handle: picked.handle } });
});

test("a refused save and a removed engine leave everything as it was", async () => {
    const before = store.get(enginesAtom);
    native.reconcile.mockRejectedValueOnce(new Error("refused"));
    await expect(changeEngineProgram("own", picked, store)).resolves.toBe(false);
    native.admit.mockClear();
    await expect(changeEngineProgram("removed", picked, store)).resolves.toBe(false);
    expect(native.admit).not.toHaveBeenCalled();
    expect(store.get(enginesAtom)).toEqual(before);
    expect(native.retire).not.toHaveBeenCalled();
    expect(store.get(gamePlayer1SettingsAtom)).toMatchObject({ engine: { handle: engine.handle } });
});
