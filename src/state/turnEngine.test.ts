import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";

const read = vi.hoisted(() => ({ outcome: vi.fn() }));
vi.mock("./engineOwnerStorage", async (importOriginal) => {
    const original = await importOriginal<typeof import("./engineOwnerStorage")>();
    return {
        ...original,
        createEngineOwnerStorage: (key: never, ...rest: [never, never]) => ({
            ...original.createEngineOwnerStorage(key, ...rest),
            ...(key === "engines" ? { readOutcome: read.outcome } : {}),
        }),
    };
});

// Saving a list reconciles its files natively first.
vi.mock("@/platform/tauri", () => ({
    tauri: {
        admitEngineBinary: async () => null,
        retireEngineBinary: async () => null,
        reconcileEngineAttachments: async () => null,
    },
    tauriSubscriptions: {},
}));

const { turnEngine } = await import("./turnEngine");
const { coachEngineAtom } = await import("./coach");
const { enginesAtom } = await import("./atoms/engineOwners");

const engine = (id: string, loaded = true) => ({
    type: "local",
    id,
    name: id,
    version: "18",
    filename: id,
    loaded,
    handle: { id: { id: `ref-${id}` }, kind: "engine" },
    settings: [],
});

beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
});

test("waits for the list of engines and takes the Coach's", async () => {
    let finish!: (outcome: unknown) => void;
    read.outcome.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const atoms = createStore();
    atoms.set(coachEngineAtom, "second");
    let settled = false;
    const asked = turnEngine(atoms).finally(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    finish({ value: [engine("first"), engine("second")] });
    expect(await asked).toEqual({
        engine: { id: { id: "ref-second" }, kind: "engine" },
        engineId: "second",
        uciOptions: [],
    });
});

test.each([
    ["no engine", { value: [] }],
    ["no loaded engine", { value: [engine("first", false)] }],
    ["an unreadable list", { error: new Error("corrupt") }],
])("%s is no engine, and nothing waits for ever", async (_name, outcome) => {
    read.outcome.mockResolvedValue(outcome);
    expect(await turnEngine(createStore())).toBeUndefined();
});

test("an engine added after the start is there, and a removed one is not", async () => {
    read.outcome.mockResolvedValue({ value: [engine("first")] });
    const atoms = createStore();
    expect((await turnEngine(atoms))?.engineId).toBe("first");
    expect(await atoms.set(enginesAtom, [engine("later")] as never)).toMatchObject({ saved: true });
    expect((await turnEngine(atoms))?.engineId).toBe("later");
});
