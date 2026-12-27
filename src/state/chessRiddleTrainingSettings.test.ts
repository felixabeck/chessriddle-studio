import { expect, test, vi } from "vitest";
import type { TrainingSettings, TrainingSettingsChange } from "@/bindings";
import { trainingOpenings } from "@/tests/trainingFixtures";
import {
    createTrainingSettingsStore,
    defaultTrainingSettings,
} from "./chessRiddleTrainingSettings";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}
function fixture() {
    const api = {
        chessriddleTrainingSettings: vi
            .fn()
            .mockResolvedValue({ ...defaultTrainingSettings, difficulty: 250, motif: "fork" }),
        chessriddleSaveTrainingSettings: vi.fn(
            async (change: TrainingSettingsChange): Promise<TrainingSettings> => change.settings,
        ),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue(["fork", "pin"]),
        chessriddleTrainingOpenings: vi.fn().mockResolvedValue(trainingOpenings),
    };
    return { api, store: createTrainingSettingsStore(api) };
}

test("load is shared and waits for settings and a delayed catalogue", async () => {
    const { api, store } = fixture();
    const motifs = deferred<string[]>();
    api.chessriddleTrainingMotifs.mockReturnValueOnce(motifs.promise);
    let done = false;
    const load = store.load().then(() => {
        done = true;
    });
    expect(store.load()).toBe(store.load());
    await vi.waitFor(() => expect(store.get().status).toBe("ready"));
    expect(done).toBe(false);
    expect(store.effective().motif).toBeNull();
    motifs.resolve(["fork"]);
    await load;
    expect(store.effective().motif).toBe("fork");
    expect(api.chessriddleTrainingSettings).toHaveBeenCalledOnce();
});

test("settings the website does not open run at the defaults, without an error", async () => {
    const { api, store } = fixture();
    api.chessriddleTrainingSettings.mockRejectedValueOnce("updateRequired");
    await store.load();
    expect(store.get().status).toBe("unavailable");
    expect(store.readError()).toBeNull();
    expect(store.effective()).toEqual(defaultTrainingSettings);
    await store.load();
    expect(api.chessriddleTrainingSettings).toHaveBeenCalledOnce();
    await store.load(true);
    expect(store.get().status).toBe("ready");
});

test.each(["load", "refresh"] as const)(
    "a failed settings read is named and %s reads again, with the catalogue",
    async (again) => {
        const { api, store } = fixture();
        api.chessriddleTrainingSettings.mockRejectedValueOnce("network");
        api.chessriddleTrainingMotifs.mockRejectedValueOnce("network");
        await store.load();
        expect(store.get()).toMatchObject({ status: "unavailable", error: "network" });
        expect(store.readError()).toBe("network");
        await store[again]();
        expect(store.readError()).toBeNull();
        expect(store.get().status).toBe("ready");
        expect(store.effective()).toMatchObject({ difficulty: 250, motif: "fork" });
        await store.load();
        expect(api.chessriddleTrainingSettings).toHaveBeenCalledTimes(2);
    },
);

test.each([false, true])(
    "missing or failed catalogue keeps the saved motif untouched, failure=%s",
    async (failed) => {
        const { api, store } = fixture();
        if (failed) api.chessriddleTrainingMotifs.mockRejectedValueOnce("network");
        else api.chessriddleTrainingMotifs.mockResolvedValueOnce(["pin"]);
        await store.load();
        expect(store.get().values.motif).toBe("fork");
        expect(store.effective().motif).toBeNull();
        expect(store.get().status).toBe("ready");
        expect(store.get().motifError).toBe(failed ? "network" : null);
        await store.retryMotifs();
        expect(store.effective().motif).toBe("fork");
        expect(api.chessriddleSaveTrainingSettings).not.toHaveBeenCalled();
    },
);

test("saves serialize and send the newest change after the in-flight save", async () => {
    const { api, store } = fixture();
    await store.load();
    const save = deferred<TrainingSettings>();
    api.chessriddleSaveTrainingSettings.mockReturnValueOnce(save.promise);
    store.change({ difficulty: -250 });
    store.change({ motif: "pin" });
    store.change({ showTimer: true });
    expect(api.chessriddleSaveTrainingSettings).toHaveBeenCalledOnce();
    expect(store.effective().difficulty).toBe(250);
    save.resolve({ ...store.get().values, motif: "fork", showTimer: false });
    await vi.waitFor(() => expect(store.get().saving).toBe(false));
    expect(api.chessriddleSaveTrainingSettings).toHaveBeenCalledTimes(2);
    expect(api.chessriddleSaveTrainingSettings).toHaveBeenNthCalledWith(1, {
        settings: { ...defaultTrainingSettings, difficulty: -250, motif: "fork" },
        fields: ["difficulty"],
    });
    expect(api.chessriddleSaveTrainingSettings).toHaveBeenLastCalledWith({
        settings: {
            ...defaultTrainingSettings,
            difficulty: -250,
            motif: "pin",
            showTimer: true,
        },
        fields: ["motif", "showTimer"],
    });
    expect(store.effective().motif).toBe("pin");
});

test.each([false, true])(
    "failed save reconciles before accepting changes, read failure=%s",
    async (readFails) => {
        const { api, store } = fixture();
        await store.load();
        const read = deferred<TrainingSettings>();
        api.chessriddleSaveTrainingSettings.mockRejectedValueOnce("network");
        api.chessriddleTrainingSettings.mockReturnValueOnce(read.promise);
        store.change({ difficulty: -500 });
        store.change({ motif: "pin" });
        await vi.waitFor(() => expect(store.get().reconciling).toBe(true));
        store.change({ timerDuration: 60 });
        if (readFails) read.reject("server");
        else read.resolve({ ...defaultTrainingSettings, difficulty: 500 });
        await vi.waitFor(() => expect(store.get().saving).toBe(false));
        expect(api.chessriddleSaveTrainingSettings).toHaveBeenCalledOnce();
        expect(store.get().saveError).toBe("network");
        expect(store.get().values).toEqual({
            ...defaultTrainingSettings,
            // The last confirmed values stay when the account cannot be read either.
            ...(readFails ? { difficulty: 250, motif: "fork" } : { difficulty: 500 }),
        });
        expect(store.readError()).toBe(readFails ? "server" : null);
        expect(store.get().error).toBe(readFails ? "server" : null);
        expect(store.get().status).toBe(readFails ? "unavailable" : "ready");
    },
);

test("reset retires late reads and saves", async () => {
    const { api, store } = fixture();
    const old = deferred<TrainingSettings>();
    api.chessriddleTrainingSettings.mockReturnValueOnce(old.promise);
    const load = store.load();
    store.reset();
    await store.load();
    old.resolve({ ...defaultTrainingSettings, difficulty: -500 });
    await load;
    expect(store.get().values.difficulty).toBe(250);
    const save = deferred<TrainingSettings>();
    api.chessriddleSaveTrainingSettings.mockReturnValueOnce(save.promise);
    store.change({ difficulty: -250 });
    store.reset();
    save.resolve({ ...defaultTrainingSettings, difficulty: -250 });
    await vi.waitFor(() => expect(store.get().status).toBe("idle"));
    expect(store.get().values).toEqual(defaultTrainingSettings);
});

test("solution length is off by default and survives saves in the existing settings body", async () => {
    expect(defaultTrainingSettings.showMoveCounter).toBe(false);
    const { api, store } = fixture();
    api.chessriddleTrainingSettings.mockResolvedValueOnce({
        ...defaultTrainingSettings,
        showMoveCounter: true,
    });
    await store.load();
    expect(store.effective().showMoveCounter).toBe(true);
    store.change({ difficulty: 500 });
    await store.settled();
    expect(api.chessriddleSaveTrainingSettings).toHaveBeenCalledWith({
        settings: { ...defaultTrainingSettings, difficulty: 500, showMoveCounter: true },
        fields: ["difficulty"],
    });
});

test("Show moves is off by default and a save sends only that field", async () => {
    expect(defaultTrainingSettings.showMoves).toBe(false);
    const { api, store } = fixture();
    await store.load();
    // The website changed the timer since Studio read the settings: the save must not undo it.
    api.chessriddleSaveTrainingSettings.mockImplementationOnce(async ({ settings }) => ({
        ...settings,
        timerDuration: 60,
    }));
    store.change({ showMoves: true });
    await store.settled();
    expect(api.chessriddleSaveTrainingSettings).toHaveBeenCalledWith({
        settings: { ...defaultTrainingSettings, difficulty: 250, motif: "fork", showMoves: true },
        fields: ["showMoves"],
    });
    expect(store.get().values.showMoves).toBe(true);
    expect(store.get().values.timerDuration).toBe(60);
});

test("refresh shows a change made on the website", async () => {
    const { api, store } = fixture();
    await store.load();
    api.chessriddleTrainingSettings.mockResolvedValueOnce({
        ...defaultTrainingSettings,
        showMoves: true,
    });
    await store.refresh();
    expect(store.get().values.showMoves).toBe(true);
    expect(store.effective().showMoves).toBe(true);
    api.chessriddleTrainingSettings.mockRejectedValueOnce("network");
    await store.refresh();
    expect(store.get().values.showMoves).toBe(true);
    expect(store.get().status).toBe("ready");
});

test("a local change wins over a refresh that is still running", async () => {
    const { api, store } = fixture();
    await store.load();
    const read = deferred<TrainingSettings>();
    api.chessriddleTrainingSettings.mockReturnValueOnce(read.promise);
    const refresh = store.refresh();
    store.change({ showMoves: true });
    read.resolve({ ...defaultTrainingSettings, showMoves: false });
    await refresh;
    await store.settled();
    expect(store.get().values.showMoves).toBe(true);
    // A refresh does not start while a change is being saved.
    const save = deferred<TrainingSettings>();
    api.chessriddleSaveTrainingSettings.mockReturnValueOnce(save.promise);
    store.change({ showTimer: true });
    const calls = api.chessriddleTrainingSettings.mock.calls.length;
    await store.refresh();
    expect(api.chessriddleTrainingSettings.mock.calls.length).toBe(calls);
    save.resolve({ ...store.get().values });
    await store.settled();
});

test("subscribers observe the effective solution length after confirmation and reconciliation", async () => {
    const { api, store } = fixture();
    await store.load();
    const observed: boolean[] = [];
    const unsubscribe = store.subscribe(() => observed.push(store.effective().showMoveCounter));
    const save = deferred<TrainingSettings>();
    api.chessriddleSaveTrainingSettings.mockReturnValueOnce(save.promise);
    store.change({ showMoveCounter: true });
    expect(store.get().values.showMoveCounter).toBe(true);
    expect(observed.at(-1)).toBe(false);
    save.resolve({ ...defaultTrainingSettings, showMoveCounter: true });
    await store.settled();
    expect(observed.at(-1)).toBe(true);

    api.chessriddleSaveTrainingSettings.mockRejectedValueOnce("network");
    const read = deferred<TrainingSettings>();
    api.chessriddleTrainingSettings.mockReturnValueOnce(read.promise);
    store.change({ showMoveCounter: false });
    await vi.waitFor(() => expect(store.get().reconciling).toBe(true));
    expect(observed.at(-1)).toBe(true);
    read.resolve({ ...defaultTrainingSettings, showMoveCounter: false });
    await store.settled();
    expect(observed.at(-1)).toBe(false);
    unsubscribe();
    const count = observed.length;
    store.reset();
    expect(observed).toHaveLength(count);
});

test("refresh waits for loaded settings and a reset retires a running refresh", async () => {
    const { api, store } = fixture();
    await store.refresh();
    expect(api.chessriddleTrainingSettings).not.toHaveBeenCalled();
    api.chessriddleTrainingSettings.mockRejectedValueOnce("network");
    await store.load();
    expect(store.get().status).toBe("unavailable");
    await store.refresh();
    expect(api.chessriddleTrainingSettings).toHaveBeenCalledTimes(2);
    expect(store.get().status).toBe("ready");
    const read = deferred<TrainingSettings>();
    api.chessriddleTrainingSettings.mockReturnValueOnce(read.promise);
    const refresh = store.refresh();
    store.reset();
    read.resolve({ ...defaultTrainingSettings, showMoves: true });
    await refresh;
    expect(store.get().status).toBe("idle");
    expect(store.get().values).toEqual(defaultTrainingSettings);
});

test("a forced load supersedes a running refresh", async () => {
    const { api, store } = fixture();
    await store.load();
    const read = deferred<TrainingSettings>();
    api.chessriddleTrainingSettings.mockReturnValueOnce(read.promise);
    const refresh = store.refresh();
    api.chessriddleTrainingSettings.mockResolvedValueOnce({
        ...defaultTrainingSettings,
        showTimer: true,
    });
    await store.load(true);
    read.resolve({ ...defaultTrainingSettings, showTimer: false });
    await refresh;
    expect(store.get().values.showTimer).toBe(true);
});

test.each(["notConnected", "authentication", "invalidGrant"])(
    "a refresh that finds the account gone (%s) forgets its settings and shows why",
    async (code) => {
        const { api, store } = fixture();
        await store.load();
        api.chessriddleTrainingSettings.mockRejectedValueOnce(code);
        await store.refresh();
        expect(store.get().status).toBe("unavailable");
        expect(store.get().error).toBe(code);
        expect(store.get().values).toEqual(defaultTrainingSettings);
        // A change made while the refresh ran wins; the save reports its own failure.
        await store.load(true);
        const read = deferred<TrainingSettings>();
        api.chessriddleTrainingSettings.mockReturnValueOnce(read.promise);
        const refresh = store.refresh();
        store.change({ showMoves: true });
        read.reject(code);
        await refresh;
        await store.settled();
        expect(store.get().status).toBe("ready");
        expect(store.get().values.showMoves).toBe(true);
    },
);

test("while a later change waits, a confirmed save shows the server's other values under it", async () => {
    const { api, store } = fixture();
    await store.load();
    const first = deferred<TrainingSettings>();
    const second = deferred<TrainingSettings>();
    api.chessriddleSaveTrainingSettings
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
    store.change({ difficulty: -250 });
    store.change({ motif: "pin" });
    // The website changed the timer meanwhile; the server answers with it.
    first.resolve({
        ...defaultTrainingSettings,
        difficulty: -250,
        motif: "fork",
        timerDuration: 60,
    });
    await vi.waitFor(() => expect(api.chessriddleSaveTrainingSettings).toHaveBeenCalledTimes(2));
    expect(store.get().values).toEqual({
        ...defaultTrainingSettings,
        difficulty: -250,
        motif: "pin",
        timerDuration: 60,
    });
    second.resolve({
        ...defaultTrainingSettings,
        difficulty: -250,
        motif: "pin",
        timerDuration: 60,
    });
    await store.settled();
    expect(store.effective().motif).toBe("pin");
});

test("the openings are read once when they are needed, and again after a failure", async () => {
    const { api, store } = fixture();
    await store.load();
    expect(api.chessriddleTrainingOpenings).not.toHaveBeenCalled();
    api.chessriddleTrainingOpenings.mockRejectedValueOnce("network");
    await store.loadOpenings();
    expect(store.get()).toMatchObject({ openings: null, openingsError: "network" });
    await Promise.all([store.loadOpenings(), store.loadOpenings()]);
    expect(store.get()).toMatchObject({ openings: trainingOpenings, openingsError: null });
    await store.loadOpenings();
    expect(api.chessriddleTrainingOpenings).toHaveBeenCalledTimes(2);
});

test.each([false, true])(
    "another account starts without the opening, and a late answer does not reach it, failure=%s",
    async (failure) => {
        const { api, store } = fixture();
        const late = deferred<typeof trainingOpenings>();
        api.chessriddleTrainingOpenings.mockReturnValueOnce(late.promise);
        store.chooseOpening({ opening: "sicilian-defense", variation: null });
        const reading = store.loadOpenings();
        store.reset();
        const own = deferred<typeof trainingOpenings>();
        api.chessriddleTrainingOpenings.mockReturnValueOnce(own.promise);
        const ownReading = store.loadOpenings();
        if (failure) late.reject("network");
        else late.resolve([]);
        await reading;
        expect(store.get()).toMatchObject({ opening: null, openings: null, openingsError: null });
        // The late answer did not end the new account's own read either.
        expect(store.loadOpenings()).toBe(ownReading);
        own.resolve(trainingOpenings);
        await ownReading;
        expect(store.get().openings).toEqual(trainingOpenings);
    },
);

test("a connection lost while the openings are read shows in the settings too", async () => {
    const { api, store } = fixture();
    await store.load();
    api.chessriddleTrainingOpenings.mockRejectedValueOnce("invalidGrant");
    await store.loadOpenings();
    expect(store.get()).toMatchObject({ status: "unavailable", error: "invalidGrant" });
});
