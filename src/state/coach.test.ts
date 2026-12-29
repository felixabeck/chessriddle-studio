import { createStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ConnectionSummary, ModelInfo } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import type { Engine } from "@/utils/engines";

const mocks = vi.hoisted(() => ({
    coachAvailable: vi.fn(),
    coachConnections: vi.fn(),
    coachModels: vi.fn(),
    coachOpenUsage: vi.fn(),
    warn: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));
vi.mock("@/platform/native", () => ({ warn: mocks.warn, error: vi.fn() }));

const {
    coachConnectionsAtom,
    coachEnabledAtom,
    coachEngines,
    coachModelsAtom,
    effectiveCoachConnection,
    coachPlanNoticeSeenAtom,
    defaultCoachEffort,
    effectiveCoachEngine,
    effectiveCoachSelection,
    KEYRING_RETRY_DELAYS_MS,
    openCoachUsage,
} = await import("./coach");

function connection(handle: string): ConnectionSummary {
    return {
        handle,
        kind: "api",
        label: handle,
        address: "http://localhost:11434/v1",
        hasKey: false,
        account: null,
        status: "ready",
    };
}

function model(id: string, effortLevels: string[] = [], defaultEffort: string | null = null) {
    return { id, name: id, effortLevels, defaultEffort } satisfies ModelInfo;
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    vi.resetAllMocks();
});

afterEach(() => {
    vi.useRealTimers();
});

test("the Coach counts as off until the native side confirms it, and stays off when the read fails", async () => {
    const pending = deferred<boolean>();
    mocks.coachAvailable.mockReturnValue(pending.promise);
    const store = createStore();
    const unsubscribe = store.sub(coachEnabledAtom, () => {});
    expect(store.get(coachEnabledAtom)).toBe(false);
    pending.resolve(true);
    await settle();
    expect(store.get(coachEnabledAtom)).toBe(true);
    unsubscribe();

    const replies = [() => Promise.resolve(false), () => Promise.reject(new Error("no native"))];
    for (const reply of replies) {
        mocks.coachAvailable.mockImplementation(reply);
        const other = createStore();
        const stop = other.sub(coachEnabledAtom, () => {});
        await settle();
        expect(other.get(coachEnabledAtom)).toBe(false);
        stop();
    }
});

test("mounting reads the native connections and only the newest read is accepted", async () => {
    const first = deferred<ConnectionSummary[]>();
    const second = deferred<ConnectionSummary[]>();
    mocks.coachConnections.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const store = createStore();
    const unsubscribe = store.sub(coachConnectionsAtom, () => {});
    expect(store.get(coachConnectionsAtom)).toEqual({ status: "loading" });
    const reread = store.set(coachConnectionsAtom);
    second.resolve([connection("new")]);
    await reread;
    expect(store.get(coachConnectionsAtom)).toEqual({
        status: "ready",
        connections: [connection("new")],
    });
    // The first read answers last and must not replace the newer list.
    first.resolve([connection("old")]);
    await settle();
    expect(store.get(coachConnectionsAtom)).toEqual({
        status: "ready",
        connections: [connection("new")],
    });
    unsubscribe();
});

test("only the newest model list request is accepted, also for the same connection", async () => {
    const atoms = createStore();
    const first = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    const second = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    const other = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    mocks.coachModels
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(other.promise)
        .mockReturnValueOnce(second.promise);
    // The connection is asked, another one is looked at, then the first is asked again.
    const stale = atoms.set(coachModelsAtom, "a");
    const between = atoms.set(coachModelsAtom, "b");
    const newest = atoms.set(coachModelsAtom, "a");
    expect(atoms.get(coachModelsAtom)).toEqual({ connection: "a", status: "loading" });

    // The first request answers while the newest one for the same connection is still open.
    first.reject(new CoachCommandError("keyRejected"));
    await stale;
    expect(atoms.get(coachModelsAtom)).toEqual({ connection: "a", status: "loading" });
    other.resolve({ models: [model("b-model")], truncated: false });
    await between;
    expect(atoms.get(coachModelsAtom)).toEqual({ connection: "a", status: "loading" });

    second.resolve({ models: [model("fresh")], truncated: false });
    await newest;
    expect(atoms.get(coachModelsAtom)).toMatchObject({
        connection: "a",
        status: "ready",
        models: [model("fresh")],
    });

    // Asking for no connection drops what a request that is still open would bring.
    const late = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    mocks.coachModels.mockReturnValueOnce(late.promise);
    const open = atoms.set(coachModelsAtom, "a");
    await atoms.set(coachModelsAtom, null);
    late.resolve({ models: [model("late")], truncated: false });
    await open;
    expect(atoms.get(coachModelsAtom)).toEqual({ connection: null, status: "idle" });
});

test("a ready list of the same connection stays in place while it is read again (plan 13, T1)", async () => {
    const atoms = createStore();
    mocks.coachModels.mockResolvedValueOnce({ models: [model("known")], truncated: false });
    await atoms.set(coachModelsAtom, "a");
    const again = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    mocks.coachModels.mockReturnValueOnce(again.promise);
    const reread = atoms.set(coachModelsAtom, "a");
    // The known list stays while the new read runs: no "loading" in between.
    expect(atoms.get(coachModelsAtom)).toMatchObject({
        connection: "a",
        status: "ready",
        models: [model("known")],
    });
    again.resolve({ models: [model("fresh")], truncated: false });
    await reread;
    expect(atoms.get(coachModelsAtom)).toMatchObject({ status: "ready", models: [model("fresh")] });
});

test("a failed re-read keeps the known list and logs the failure (plan 13, T1)", async () => {
    const atoms = createStore();
    mocks.coachModels.mockResolvedValueOnce({ models: [model("known")], truncated: false });
    await atoms.set(coachModelsAtom, "a");
    mocks.coachModels.mockRejectedValueOnce(new CoachCommandError("network"));
    await atoms.set(coachModelsAtom, "a");
    expect(atoms.get(coachModelsAtom)).toMatchObject({
        connection: "a",
        status: "ready",
        models: [model("known")],
    });
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("(network)"));
});

test("another connection, idle and a failed list still pass through loading (plan 13, T1)", async () => {
    const atoms = createStore();
    // Idle → loading.
    const first = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    mocks.coachModels.mockReturnValueOnce(first.promise);
    const read = atoms.set(coachModelsAtom, "a");
    expect(atoms.get(coachModelsAtom)).toEqual({ connection: "a", status: "loading" });
    first.resolve({ models: [model("a-model")], truncated: false });
    await read;
    // A ready list of another connection → loading.
    const other = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    mocks.coachModels.mockReturnValueOnce(other.promise);
    const readOther = atoms.set(coachModelsAtom, "b");
    expect(atoms.get(coachModelsAtom)).toEqual({ connection: "b", status: "loading" });
    other.reject(new CoachCommandError("keyRejected"));
    await readOther;
    expect(atoms.get(coachModelsAtom)).toEqual({
        connection: "b",
        status: "failed",
        error: "keyRejected",
    });
    // A failed list → loading; with no list to keep, a failure shows.
    const retry = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    mocks.coachModels.mockReturnValueOnce(retry.promise);
    const readRetry = atoms.set(coachModelsAtom, "b");
    expect(atoms.get(coachModelsAtom)).toEqual({ connection: "b", status: "loading" });
    retry.reject(new CoachCommandError("network"));
    await readRetry;
    expect(atoms.get(coachModelsAtom)).toMatchObject({ connection: "b", status: "failed" });
});

test("an older re-read's late answer is ignored while a known list is kept (plan 13, T1)", async () => {
    const atoms = createStore();
    mocks.coachModels.mockResolvedValueOnce({ models: [model("known")], truncated: false });
    await atoms.set(coachModelsAtom, "a");
    const older = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    const newer = deferred<{ models: ModelInfo[]; truncated: boolean }>();
    mocks.coachModels.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const first = atoms.set(coachModelsAtom, "a");
    const second = atoms.set(coachModelsAtom, "a");
    newer.resolve({ models: [model("newer")], truncated: false });
    await second;
    older.resolve({ models: [model("older")], truncated: false });
    await first;
    expect(atoms.get(coachModelsAtom)).toMatchObject({ models: [model("newer")] });
});

test("a model list the keyring kept back is read again by itself and fails only after the last try", async () => {
    vi.useFakeTimers();
    const atoms = createStore();
    mocks.coachModels
        .mockRejectedValueOnce(new CoachCommandError("storage"))
        .mockResolvedValueOnce({ models: [model("m")], truncated: false });
    const read = atoms.set(coachModelsAtom, "a");
    await vi.advanceTimersByTimeAsync(KEYRING_RETRY_DELAYS_MS[0] - 1);
    expect(atoms.get(coachModelsAtom)).toEqual({ connection: "a", status: "loading" });
    await vi.advanceTimersByTimeAsync(1);
    await read;
    expect(atoms.get(coachModelsAtom)).toMatchObject({ status: "ready", models: [model("m")] });

    mocks.coachModels.mockClear();
    mocks.coachModels.mockRejectedValue(new CoachCommandError("storage"));
    void atoms.set(coachModelsAtom, "b");
    await vi.runAllTimersAsync();
    expect(mocks.coachModels).toHaveBeenCalledTimes(1 + KEYRING_RETRY_DELAYS_MS.length);
    expect(atoms.get(coachModelsAtom)).toEqual({
        connection: "b",
        status: "failed",
        error: "storage",
    });
});

test("a retry of a model list ends when another connection is chosen meanwhile", async () => {
    vi.useFakeTimers();
    const atoms = createStore();
    mocks.coachModels.mockRejectedValueOnce(new CoachCommandError("storage"));
    void atoms.set(coachModelsAtom, "a");
    await vi.advanceTimersByTimeAsync(0);
    await atoms.set(coachModelsAtom, null);
    await vi.runAllTimersAsync();
    expect(mocks.coachModels).toHaveBeenCalledTimes(1);
    expect(atoms.get(coachModelsAtom)).toEqual({ connection: null, status: "idle" });
});

test("a connection the keyring did not answer for shows at once and is read again by itself", async () => {
    vi.useFakeTimers();
    const atoms = createStore();
    const away = { ...connection("a"), status: "storageUnavailable" as const };
    mocks.coachConnections.mockResolvedValueOnce([away]).mockResolvedValueOnce([connection("a")]);
    const read = atoms.set(coachConnectionsAtom);
    await vi.advanceTimersByTimeAsync(0);
    expect(atoms.get(coachConnectionsAtom)).toEqual({
        status: "ready",
        connections: [away],
        retrying: true,
    });
    await vi.runAllTimersAsync();
    await read;
    expect(atoms.get(coachConnectionsAtom)).toEqual({
        status: "ready",
        connections: [connection("a")],
    });
    expect(mocks.coachConnections).toHaveBeenCalledTimes(2);
});

test("a connection list the keyring kept back is read again and fails after the last try", async () => {
    vi.useFakeTimers();
    const atoms = createStore();
    mocks.coachConnections.mockRejectedValue(new CoachCommandError("storage"));
    void atoms.set(coachConnectionsAtom);
    await vi.advanceTimersByTimeAsync(0);
    expect(atoms.get(coachConnectionsAtom)).toEqual({
        status: "failed",
        error: "storage",
        retrying: true,
    });
    await vi.runAllTimersAsync();
    expect(mocks.coachConnections).toHaveBeenCalledTimes(1 + KEYRING_RETRY_DELAYS_MS.length);
    expect(atoms.get(coachConnectionsAtom)).toEqual({ status: "failed", error: "storage" });
});

test("a newer connection read ends the retries of an older one", async () => {
    vi.useFakeTimers();
    const atoms = createStore();
    mocks.coachConnections.mockRejectedValueOnce(new CoachCommandError("storage"));
    void atoms.set(coachConnectionsAtom);
    await vi.advanceTimersByTimeAsync(0);
    mocks.coachConnections.mockResolvedValue([connection("a")]);
    await atoms.set(coachConnectionsAtom);
    await vi.runAllTimersAsync();
    expect(mocks.coachConnections).toHaveBeenCalledTimes(2);
    expect(atoms.get(coachConnectionsAtom)).toEqual({
        status: "ready",
        connections: [connection("a")],
    });
});

test.each(["storageUnavailable", "signInAgain", "needsRepair"] as const)(
    "a stored connection listed as %s is not replaced by the only ready one",
    (status) => {
        const away = { ...connection("a"), status };
        const other = connection("b");
        expect(effectiveCoachConnection("a", [away, other])).toBeNull();
        // Nothing chosen, or the chosen one was removed: the only ready one is used.
        expect(effectiveCoachConnection(null, [away, other])).toBe(other);
        expect(effectiveCoachConnection("gone", [away, other])).toBe(other);
    },
);

test.each([false, true])(
    "a model list read that finds the sign-in ended reads the connections again (known list: %s)",
    async (known) => {
        const atoms = createStore();
        if (known) {
            mocks.coachModels.mockResolvedValueOnce({ models: [model("m")], truncated: false });
            await atoms.set(coachModelsAtom, "a");
        }
        const ended = { ...connection("a"), status: "signInAgain" as const };
        mocks.coachConnections.mockResolvedValue([ended]);
        mocks.coachModels.mockRejectedValue(new CoachCommandError("signInAgain"));
        await atoms.set(coachModelsAtom, "a");
        await vi.waitFor(() =>
            expect(atoms.get(coachConnectionsAtom)).toEqual({
                status: "ready",
                connections: [ended],
            }),
        );
        expect(mocks.coachConnections).toHaveBeenCalledTimes(1);
    },
);

test("another failure of the model list does not read the connections again", async () => {
    const atoms = createStore();
    mocks.coachModels.mockRejectedValue(new CoachCommandError("network"));
    await atoms.set(coachModelsAtom, "a");
    expect(atoms.get(coachModelsAtom)).toMatchObject({ status: "failed", error: "network" });
    expect(mocks.coachConnections).not.toHaveBeenCalled();
});

test("a failed connection read carries the native error code", async () => {
    mocks.coachConnections.mockRejectedValue(new CoachCommandError("keyRejected"));
    const store = createStore();
    await store.set(coachConnectionsAtom);
    expect(store.get(coachConnectionsAtom)).toEqual({ status: "failed", error: "keyRejected" });
    expect(mocks.coachConnections).toHaveBeenCalledTimes(1);
});

test("a stored selection is honoured only while its connection and model exist", () => {
    const connections = [connection("a"), connection("b")];
    const models = [model("plain"), model("leveled", ["low", "high"], "high")];
    const stored = { connection: "b", model: "plain", effort: "high" };

    expect(effectiveCoachSelection(stored, connections, models)).toEqual({
        connection: connections[1],
        model: models[0],
        effort: "high",
    });
    // With several connections left, a removed one is never replaced by a guess.
    expect(effectiveCoachSelection(stored, [connections[0], connection("c")], models)).toEqual({
        connection: null,
        model: null,
        effort: null,
    });
    // A sole connection counts as chosen, whether nothing was stored or the stored one is gone.
    expect(effectiveCoachSelection(stored, [connections[0]], null).connection).toBe(connections[0]);
    // The stored model and effort belong to the stored connection and never carry over.
    expect(effectiveCoachSelection(stored, [connections[0]], models)).toEqual({
        connection: connections[0],
        model: null,
        effort: null,
    });
    expect(
        effectiveCoachSelection(
            { connection: null, model: "plain", effort: null },
            [connections[0]],
            models,
        ),
    ).toEqual({ connection: connections[0], model: null, effort: null });
    expect(
        effectiveCoachSelection(
            { connection: null, model: null, effort: null },
            connections,
            models,
        ).connection,
    ).toBeNull();
    // An unloaded model list leaves model and effort undecided.
    expect(effectiveCoachSelection(stored, connections, null)).toEqual({
        connection: connections[1],
        model: null,
        effort: null,
    });
    expect(effectiveCoachSelection({ ...stored, model: "gone" }, connections, models)).toEqual({
        connection: connections[1],
        model: null,
        effort: null,
    });
});

test("effort is explicit only where the provider reports levels", () => {
    const connections = [connection("a")];
    const plain = model("plain");
    const leveled = model("leveled", ["low", "high"], "high");
    const medium = model("medium", ["low", "medium", "high"], "low");
    const select = (target: ModelInfo, effort: string | null) =>
        effectiveCoachSelection({ connection: "a", model: target.id, effort }, connections, [
            target,
        ]).effort;

    // Nothing reported: nothing is sent unless the user picked one of the common three.
    expect(select(plain, null)).toBeNull();
    expect(select(plain, "low")).toBe("low");
    expect(select(plain, "extreme")).toBeNull();
    // Reported levels: medium if offered, else the provider's default, else the first.
    expect(select(medium, null)).toBe("medium");
    expect(select(leveled, null)).toBe("high");
    expect(select(leveled, "medium")).toBe("high");
    expect(select(leveled, "low")).toBe("low");
    expect(defaultCoachEffort(model("first", ["minimal", "max"]))).toBe("minimal");
    expect(defaultCoachEffort(null)).toBeNull();
});

test("the connection's recommended model applies while none is chosen for it, never over a choice", () => {
    const connections = [connection("a"), connection("b")];
    const models = [model("other"), model("best", ["low", "medium", "high"])];
    const select = (stored: {
        connection: string | null;
        model: string | null;
        effort: string | null;
    }) => effectiveCoachSelection(stored, connections, models, undefined, "best");

    // Nothing chosen on this connection: the recommended model at its default effort.
    expect(select({ connection: "a", model: null, effort: null })).toEqual({
        connection: connections[0],
        model: models[1],
        effort: "medium",
    });
    // A choice stands, with its effort.
    expect(select({ connection: "a", model: "other", effort: "low" })).toMatchObject({
        model: models[0],
        effort: "low",
    });
    // A chosen model that is gone is not replaced by the recommendation.
    expect(select({ connection: "a", model: "gone", effort: null }).model).toBeNull();
    // A sole connection used without being chosen starts at the recommendation; the model and
    // effort stored for another connection do not carry over.
    expect(
        effectiveCoachSelection(
            { connection: "gone", model: "other", effort: "low" },
            [connections[0]],
            models,
            undefined,
            "best",
        ),
    ).toEqual({ connection: connections[0], model: models[1], effort: "medium" });
    // A recommendation missing from the list chooses nothing, and the panel's preferred effort
    // applies to the recommended model too.
    expect(
        effectiveCoachSelection(
            { connection: "a", model: null, effort: null },
            connections,
            models,
            undefined,
            "nope",
        ).model,
    ).toBeNull();
    expect(
        effectiveCoachSelection(
            { connection: "a", model: null, effort: null },
            connections,
            models,
            "high",
            "best",
        ).effort,
    ).toBe("high");
});

test("a panel's preferred effort applies when the model offers it, else the usual default (step 19, D)", () => {
    expect(defaultCoachEffort(model("m", ["low", "medium", "high"]), "high")).toBe("high");
    expect(defaultCoachEffort(model("m", ["low", "medium"]), "high")).toBe("medium");
    expect(defaultCoachEffort(model("first", ["minimal", "max"]), "high")).toBe("minimal");
    const connections = [connection("c1")];
    const models = [model("m", ["low", "medium", "high"])];
    const none = { connection: "c1", model: "m", effort: null };
    expect(effectiveCoachSelection(none, connections, models).effort).toBe("medium");
    expect(effectiveCoachSelection(none, connections, models, "high").effort).toBe("high");
    expect(
        effectiveCoachSelection({ ...none, effort: "low" }, connections, models, "high").effort,
    ).toBe("low");
});

test("the Coach engine is the picked loaded local engine, else the first one, else none", () => {
    const local = (id: string, loaded: boolean) =>
        ({ type: "local", id, name: id, loaded }) as unknown as Engine;
    const remote = {
        type: "lichess",
        id: "cloud",
        name: "cloud",
        loaded: true,
    } as unknown as Engine;
    const engines = [remote, local("unloaded", false), local("one", true), local("two", true)];

    expect(coachEngines(engines).map((engine) => engine.id)).toEqual(["one", "two"]);
    expect(effectiveCoachEngine(engines, "two")?.id).toBe("two");
    expect(effectiveCoachEngine(engines, "unloaded")?.id).toBe("one");
    expect(effectiveCoachEngine(engines, "cloud")?.id).toBe("one");
    expect(effectiveCoachEngine(engines, null)?.id).toBe("one");
    expect(effectiveCoachEngine([remote], "one")).toBeNull();
    expect(effectiveCoachEngine(undefined, "one")).toBeNull();
});

test("the usage page is opened natively, and a failure to open it is only logged", async () => {
    mocks.coachOpenUsage.mockResolvedValue(null);
    openCoachUsage();
    await Promise.resolve();
    expect(mocks.coachOpenUsage).toHaveBeenCalledOnce();
    expect(mocks.warn).not.toHaveBeenCalled();

    mocks.coachOpenUsage.mockRejectedValue(new CoachCommandError("signInFailed"));
    openCoachUsage();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.warn).toHaveBeenCalledOnce();
});

test("the plan notice is unseen until it is marked, and a stored value of another shape is not trusted", () => {
    localStorage.clear();
    // The stored value is read when the atom is mounted, as it is by the component that uses it.
    const mounted = () => {
        const atoms = createStore();
        atoms.sub(coachPlanNoticeSeenAtom, () => undefined);
        return atoms;
    };
    const atoms = mounted();
    expect(atoms.get(coachPlanNoticeSeenAtom)).toBe(false);
    atoms.set(coachPlanNoticeSeenAtom, true);
    expect(localStorage.getItem("coach-plan-notice-seen")).toBe("true");
    expect(mounted().get(coachPlanNoticeSeenAtom)).toBe(true);
    localStorage.setItem("coach-plan-notice-seen", JSON.stringify("yes"));
    expect(mounted().get(coachPlanNoticeSeenAtom)).toBe(false);
});
