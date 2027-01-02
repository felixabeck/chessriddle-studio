import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { defaultTree } from "@/utils/treeReducer";

// The debounced tree storage flush with a module worker (f-20261201-06). jsdom has no Worker, so
// each test installs a fake one before loading the repository and its compressor.
const native = vi.hoisted(() => ({
    warn: vi.fn().mockResolvedValue(undefined),
    info: vi.fn().mockResolvedValue(undefined),
}));
const persistError = vi.hoisted(() => ({ reportPersistError: vi.fn() }));
vi.mock("@/platform/native", () => native);
vi.mock("@/state/persistError", () => persistError);

type Message = { id: number; json: string };

class FakeWorker {
    static instances: FakeWorker[] = [];
    static refuseConstruction = false;
    static refuseEveryPost = false;
    posted: Message[] = [];
    refusePost = false;
    terminated = false;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    onerror: ((event: { message: string; preventDefault: () => void }) => void) | null = null;

    constructor() {
        if (FakeWorker.refuseConstruction) throw new Error("worker refused");
        FakeWorker.instances.push(this);
    }

    postMessage(message: Message) {
        if (this.refusePost || FakeWorker.refuseEveryPost) throw new Error("post refused");
        this.posted.push(message);
    }

    terminate() {
        this.terminated = true;
    }
}

let modules: Awaited<ReturnType<typeof load>>;
const TAB = "background-tab";

async function load() {
    vi.resetModules();
    vi.stubGlobal("Worker", FakeWorker);
    const storage = await import("./tabStorage");
    const encoding = await import("./debouncedStorage");
    const compressor = await import("./storageCompressor");
    return {
        ...storage,
        ...encoding,
        ...compressor,
        repository: new storage.TabStorageRepository(),
    };
}

function worker() {
    expect(FakeWorker.instances).toHaveLength(1);
    return FakeWorker.instances[0];
}

/** Answers a posted request the way the real worker does. */
function reply(index: number, override?: { compressed?: string; error?: string }) {
    const { id, json } = worker().posted[index];
    worker().onmessage?.({
        data: override
            ? { id, ...override }
            : { id, compressed: modules.compressStorageJson(json) },
    });
}

function tree(comment: string) {
    const state = defaultTree();
    state.root = { ...state.root, comment };
    return state;
}

function stored(comment: string) {
    return modules.serializeStorageValue({
        version: modules.TREE_STORAGE_VERSION,
        state: tree(comment),
    });
}

async function settle() {
    for (let round = 0; round < 3; round++) await Promise.resolve();
}

beforeEach(async () => {
    sessionStorage.clear();
    FakeWorker.instances = [];
    FakeWorker.refuseConstruction = false;
    FakeWorker.refuseEveryPost = false;
    native.warn.mockClear();
    native.info.mockClear();
    persistError.reportPersistError.mockClear();
    vi.useFakeTimers();
    modules = await load();
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

test("the debounced flush compresses in the worker and stores the bytes of a main-thread write", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    expect(worker().posted).toHaveLength(1);
    // Validated and serialized, not yet written: the write stays pending until the reply.
    expect(sessionStorage.getItem(TAB)).toBeNull();
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(true);

    reply(0);
    await settle();
    expect(sessionStorage.getItem(TAB)).toBe(stored("a"));
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(false);
    expect(native.info).toHaveBeenCalledOnce();
    expect(native.info).toHaveBeenCalledWith("Tree storage compresses in a worker");

    repository.write(TAB, { state: tree("b") });
    await vi.advanceTimersByTimeAsync(300);
    reply(1);
    await settle();
    expect(sessionStorage.getItem(TAB)).toBe(stored("b"));
    expect(native.info).toHaveBeenCalledOnce();
});

test("one compression per tab; an older result is stored and the newer tree follows", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    repository.write(TAB, { state: tree("b") });
    await vi.advanceTimersByTimeAsync(300);
    expect(worker().posted).toHaveLength(1);

    reply(0);
    await settle();
    // "a" is stored; the timer of "b" fired meanwhile, so "b" is posted at once.
    expect(sessionStorage.getItem(TAB)).toBe(stored("a"));
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(true);
    expect(worker().posted).toHaveLength(2);
    reply(1);
    await settle();
    expect(sessionStorage.getItem(TAB)).toBe(stored("b"));
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(false);
});

test("a tree pending behind a stored older one waits for its own timer", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    repository.write(TAB, { state: tree("b") });
    reply(0);
    await settle();
    expect(sessionStorage.getItem(TAB)).toBe(stored("a"));
    expect(worker().posted).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(worker().posted).toHaveLength(2);
});

test.each([
    ["a synchronous flush", (repository: typeof modules.repository) => repository.flush()],
    ["a removal", (repository: typeof modules.repository) => repository.remove(TAB)],
    ["a seed", (repository: typeof modules.repository) => repository.seed(TAB, tree("seeded"))],
    ["a wipe", (repository: typeof modules.repository) => repository.discardPending()],
])("%s cancels an in-flight compression on the reply path", async (_name, supersede) => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    supersede(repository);
    const after = sessionStorage.getItem(TAB);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    reply(0);
    await settle();
    expect(setItem).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(TAB)).toBe(after);
});

test("a removed tree is not written on the fallback path either", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    repository.remove(TAB);
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    reply(0, { error: "compression failed" });
    await settle();
    expect(setItem).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(TAB)).toBeNull();
});

test.each([
    ["an error reply", () => reply(0, { error: "compression failed" })],
    ["a messageerror", () => worker().onmessageerror?.()],
    [
        "an error event",
        () => worker().onerror?.({ message: "script failed", preventDefault: () => undefined }),
    ],
    [
        "no reply within the timeout",
        () => vi.advanceTimersByTime(modules.STORAGE_COMPRESSOR_REPLY_TIMEOUT_MS),
    ],
])("%s falls back to the main thread and disables the worker", async (_name, fail) => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    fail();
    await settle();
    expect(sessionStorage.getItem(TAB)).toBe(stored("a"));
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(false);
    expect(worker().terminated).toBe(true);
    expect(native.warn).toHaveBeenCalledOnce();
    expect(String(native.warn.mock.calls[0][0])).toContain(
        "Tree storage compresses on the main thread",
    );

    // Later flushes compress on the main thread, without a new worker.
    repository.write(TAB, { state: tree("b") });
    await vi.advanceTimersByTimeAsync(300);
    expect(sessionStorage.getItem(TAB)).toBe(stored("b"));
    expect(FakeWorker.instances).toHaveLength(1);
    expect(worker().posted).toHaveLength(1);
});

test("a refused message falls back to the main thread", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("warm") });
    await vi.advanceTimersByTimeAsync(300);
    reply(0);
    await settle();
    worker().refusePost = true;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    expect(sessionStorage.getItem(TAB)).toBe(stored("a"));
    expect(worker().terminated).toBe(true);
});

test("a worker that cannot be constructed leaves the flush synchronous", async () => {
    FakeWorker.refuseConstruction = true;
    modules = await load();
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    expect(sessionStorage.getItem(TAB)).toBe(stored("a"));
    expect(native.warn).toHaveBeenCalledOnce();
});

test("a storage failure on the reply path records the failed write and reports it", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
    });
    reply(0);
    await settle();
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(true);
    expect(persistError.reportPersistError).toHaveBeenCalledOnce();
    // The same tree is not retried in a loop.
    expect(worker().posted).toHaveLength(1);
});

test("an invalid tree is refused before it is posted and reported", async () => {
    const { repository } = modules;
    const invalid = defaultTree() as unknown as { root: { fen: unknown } };
    invalid.root = { ...invalid.root, fen: 42 };
    repository.write(TAB, { state: invalid });
    await vi.advanceTimersByTimeAsync(300);
    expect(FakeWorker.instances.flatMap((instance) => instance.posted)).toHaveLength(0);
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(true);
    expect(persistError.reportPersistError).toHaveBeenCalledOnce();
});

test("flushSoon starts the background flush in a later task, not in the caller's", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    repository.flushSoon();
    expect(FakeWorker.instances).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(worker().posted).toHaveLength(1);
});

test("a successful reply clears its timeout, so the worker stays in use", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    reply(0);
    await settle();
    await vi.advanceTimersByTimeAsync(modules.STORAGE_COMPRESSOR_REPLY_TIMEOUT_MS * 2);
    expect(worker().terminated).toBe(false);
    expect(native.warn).not.toHaveBeenCalled();
    repository.write(TAB, { state: tree("b") });
    await vi.advanceTimersByTimeAsync(300);
    expect(worker().posted).toHaveLength(2);
});

test("replies are matched to their requests across tabs, in any order", async () => {
    const { repository } = modules;
    repository.write("tab-1", { state: tree("one") });
    repository.write("tab-2", { state: tree("two") });
    await vi.advanceTimersByTimeAsync(300);
    expect(worker().posted).toHaveLength(2);
    const first = worker().posted.findIndex(({ json }) => json.includes('"one"'));
    const second = 1 - first;
    reply(second);
    // A reply nobody waits for changes nothing.
    worker().onmessage?.({ data: { id: 999, compressed: "stray" } });
    await settle();
    expect(sessionStorage.getItem("tab-1")).toBeNull();
    expect(sessionStorage.getItem("tab-2")).toBe(stored("two"));
    reply(first);
    await settle();
    expect(sessionStorage.getItem("tab-1")).toBe(stored("one"));
});

test("a failing worker releases every tab's request to the main thread", async () => {
    const { repository } = modules;
    repository.write("tab-1", { state: tree("one") });
    repository.write("tab-2", { state: tree("two") });
    await vi.advanceTimersByTimeAsync(300);
    worker().onmessageerror?.();
    await settle();
    expect(repository.hasPendingOrFailedWrite("tab-1")).toBe(false);
    expect(repository.hasPendingOrFailedWrite("tab-2")).toBe(false);
    expect(sessionStorage.getItem("tab-2")).toBe(stored("two"));
});

/** A tree deeper than a tab may hold: a limit failure, refused before validation. */
function tooDeep(comment: string) {
    const state = tree(comment);
    let node = state.root;
    for (let depth = 0; depth <= modules.MAX_TREE_DEPTH; depth++) {
        const child = { ...state.root, children: [] };
        node.children = [child];
        node = child;
    }
    return state;
}

test("a limit failure on the background flush is reported once per tab", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tooDeep("a") });
    await vi.advanceTimersByTimeAsync(300);
    expect(persistError.reportPersistError).toHaveBeenCalledOnce();
    repository.write(TAB, { state: tooDeep("b") });
    await vi.advanceTimersByTimeAsync(300);
    expect(persistError.reportPersistError).toHaveBeenCalledOnce();
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(true);
});

test("without a worker an invalid tree is reported once per flush", async () => {
    FakeWorker.refuseConstruction = true;
    modules = await load();
    const { repository } = modules;
    const invalid = defaultTree() as unknown as { root: { fen: unknown } };
    invalid.root = { ...invalid.root, fen: 42 };
    repository.write("tab-1", { state: invalid });
    repository.write("tab-2", { state: tree("two") });
    await vi.advanceTimersByTimeAsync(300);
    expect(persistError.reportPersistError).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem("tab-2")).not.toBeNull();
});

test("a worker failing during a flush still reports the limit failure claimed before it", async () => {
    FakeWorker.refuseEveryPost = true;
    const { repository } = modules;
    repository.write("tab-1", { state: tooDeep("deep") });
    repository.write("tab-2", { state: tree("two") });
    repository.write("tab-3", { state: tree("three") });
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    const reported = persistError.reportPersistError.mock.calls.map(([error]) => String(error));
    expect(reported.some((message) => message.includes("half-moves"))).toBe(true);
    expect(sessionStorage.getItem("tab-2")).toBe(stored("two"));
    expect(sessionStorage.getItem("tab-3")).toBe(stored("three"));
});

// f-20261203-04: the branches of the background flush the scheduled mutation sweep found
// unpinned.

test("without a worker an invalid tree is recorded as a failed write once, on the main thread", async () => {
    FakeWorker.refuseConstruction = true;
    modules = await load();
    const { repository } = modules;
    const invalid = defaultTree() as unknown as { root: { fen: unknown } };
    invalid.root = { ...invalid.root, fen: 42 };
    repository.write("tab-1", { state: invalid });
    repository.write("tab-2", { state: tree("two") });
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    // The synchronous flush validates each tree once; the worker loop does not run first.
    const failures = native.warn.mock.calls.filter(([message]) =>
        String(message).includes("Could not persist tree storage tab-1"),
    );
    expect(failures).toHaveLength(1);
    expect(sessionStorage.getItem("tab-2")).toBe(stored("two"));
});

test("limit failures of two tabs in one flush are each reported once, the second on a later flush", async () => {
    const { repository } = modules;
    repository.write("tab-1", { state: tooDeep("one") });
    repository.write("tab-2", { state: tooDeep("two") });
    await vi.advanceTimersByTimeAsync(300);
    // One notice per flush: the first tab's failure is reported and claimed, the second's is not.
    expect(persistError.reportPersistError).toHaveBeenCalledTimes(1);
    repository.write("tab-1", { state: tooDeep("one again") });
    repository.write("tab-2", { state: tooDeep("two again") });
    await vi.advanceTimersByTimeAsync(300);
    expect(persistError.reportPersistError).toHaveBeenCalledTimes(2);
    repository.write("tab-2", { state: tooDeep("two once more") });
    await vi.advanceTimersByTimeAsync(300);
    expect(persistError.reportPersistError).toHaveBeenCalledTimes(2);
});

test("a worker failing during a flush with nothing claimed lets the main-thread flush report", async () => {
    FakeWorker.refuseEveryPost = true;
    const { repository } = modules;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
    });
    repository.write("tab-1", { state: tree("one") });
    repository.write("tab-2", { state: tree("two") });
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    // The main-thread flush takes over the request refused before it and gives its one notice.
    expect(persistError.reportPersistError).toHaveBeenCalledOnce();
    for (const [error] of persistError.reportPersistError.mock.calls) {
        expect(String(error)).toContain("the storage for open tabs is full");
    }
});

test("a worker failing during a flush after a claimed failure gives the main-thread flush no second notice", async () => {
    FakeWorker.refuseEveryPost = true;
    const { repository } = modules;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
    });
    repository.write("tab-1", { state: tooDeep("deep") });
    repository.write("tab-2", { state: tree("two") });
    repository.write("tab-3", { state: tree("three") });
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    // The loop's limit failure; the main-thread flush adds no notice of its own.
    expect(persistError.reportPersistError).toHaveBeenCalledOnce();
});

test("a compression superseded by a removal starts no other tab's flush before its debounce", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    repository.remove(TAB);
    repository.write("other-tab", { state: tree("other") });
    reply(0);
    await settle();
    expect(worker().posted).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(worker().posted).toHaveLength(2);
});

test("a newer tree that follows its compression starts no other tab's flush", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    repository.write(TAB, { state: tree("b") });
    await vi.advanceTimersByTimeAsync(300);
    repository.write("other-tab", { state: tree("other") });
    reply(0);
    await settle();
    expect(worker().posted.map(({ json }) => JSON.parse(json).state.root.comment)).toEqual([
        "a",
        "b",
    ]);
});

test("a flush that comes due for the tree being compressed does not repeat it after a failure", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    repository.flushSoon();
    await vi.advanceTimersByTimeAsync(0);
    fillStorage();
    reply(0);
    await settle();
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(true);
    expect(worker().posted).toHaveLength(1);
});

test("a state that is no record is refused like any other invalid tree", async () => {
    modules.repository.write(TAB, { state: null });
    await vi.advanceTimersByTimeAsync(300);
    modules.repository.write("other-tab", { state: {} });
    await vi.advanceTimersByTimeAsync(300);
    const [[first], [second]] = persistError.reportPersistError.mock.calls;
    expect(first).toEqual(second);
    expect(FakeWorker.instances.flatMap(({ posted }) => posted)).toHaveLength(0);
});

test("a compressed tree written on the reply path reports nothing", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    reply(0);
    await settle();
    expect(sessionStorage.getItem(TAB)).toBe(stored("a"));
    expect(persistError.reportPersistError).not.toHaveBeenCalled();
});

// f-20270102-04: changes in quick succession may not keep the stored copy behind, and quick
// stepping alone may not store anything.

type State = ReturnType<typeof defaultTree>;

/** Lists each stored tree of TAB as its time and comment. */
function recordStores() {
    const stores: { at: number; comment: string }[] = [];
    const startedAt = performance.now();
    modules.repository.subscribeCommittedWrite((tabId) => {
        const { state } = modules.decodeLegacyOrCompressed(sessionStorage.getItem(tabId)!)!;
        stores.push({ at: performance.now() - startedAt, comment: state.root.comment });
    });
    return stores;
}

/** Lets the time pass in small steps while the worker answers every request at once. */
async function pass(ms: number) {
    for (let step = 0; step < ms; step += 10) {
        await vi.advanceTimersByTimeAsync(10);
        const posted = FakeWorker.instances[0]?.posted ?? [];
        for (; answered < posted.length; answered++) reply(answered);
        await settle();
    }
}
let answered = 0;
beforeEach(() => {
    answered = 0;
});

/** Writes `change(index)` every `everyMs` for `forMs`. */
async function keepWriting(everyMs: number, forMs: number, change: (index: number) => State) {
    for (let index = 0; index * everyMs < forMs; index++) {
        modules.repository.write(TAB, { state: change(index) });
        await pass(everyMs);
    }
}

const withScore = (state: State, value: number): State => ({
    ...state,
    engineScores: { [state.root.fen]: { value: { type: "cp", value }, wdl: null } },
});
const withStep = (state: State, index: number): State => ({ ...state, position: [index] });

test.each([150, 250])("edits every %i ms are stored within the limit", async (everyMs) => {
    const stores = recordStores();
    await keepWriting(everyMs, 10_000, (index) => tree(String(index)));
    const times = [0, ...stores.map(({ at }) => at), 10_000];
    for (let index = 1; index < times.length; index++) {
        expect(times[index] - times[index - 1]).toBeLessThanOrEqual(
            modules.MAX_FLUSH_WAIT_MS + everyMs + 10,
        );
    }
    expect(stores.length).toBeLessThanOrEqual(5);
});

test("edits every 500 ms are each stored after the debounce", async () => {
    const stores = recordStores();
    await keepWriting(500, 2_000, (index) => tree(String(index)));
    expect(stores.map(({ comment }) => comment)).toEqual(["0", "1", "2", "3"]);
});

test("live scores after an edit do not postpone it, and alone are stored after the limit", async () => {
    const stores = recordStores();
    const edited = tree("edited");
    modules.repository.write(TAB, { state: edited });
    await pass(200);
    await keepWriting(200, 1_000, (index) => withScore(edited, index));
    expect(stores).toHaveLength(1);
    expect(stores[0]).toMatchObject({ comment: "edited" });
    expect(stores[0].at).toBeLessThanOrEqual(310);

    await keepWriting(200, 1_600, (index) => withScore(edited, 100 + index));
    expect(stores).toHaveLength(2);
});

test("quick steps store nothing until a pause", async () => {
    const shown = tree("shown");
    modules.repository.write(TAB, { state: shown });
    await pass(300);
    const stores = recordStores();
    await keepWriting(150, 10_000, (index) => withScore(withStep(shown, index), index));
    expect(stores).toHaveLength(0);
    await pass(300);
    expect(stores).toHaveLength(1);
});

test("an edit followed by quick steps is stored exactly once, within the limit", async () => {
    const stores = recordStores();
    const edited = tree("edited");
    modules.repository.write(TAB, { state: edited });
    await pass(100);
    await keepWriting(150, 10_000, (index) => withStep(edited, index));
    expect(stores).toHaveLength(1);
    expect(stores[0].at).toBeLessThanOrEqual(modules.MAX_FLUSH_WAIT_MS + 10);
});

/** Steps through a stored tree of another tab every 150 ms for longer than the limit. */
async function stepInAnotherTab(shown: State) {
    for (let index = 0; index < 20; index++) {
        modules.repository.write("stepped-tab", { state: withStep(shown, index) });
        await pass(150);
    }
}

test("a copied tree is stored within the limit although quick steps follow", async () => {
    const { repository } = modules;
    const shown = tree("shown");
    repository.write("stepped-tab", { state: shown });
    await pass(300);
    const stored = vi.fn();
    repository.subscribeCommittedWrite(stored);
    repository.clone("stepped-tab", TAB);
    await stepInAnotherTab(shown);
    expect(stored.mock.calls.filter(([tabId]) => tabId === TAB)).toHaveLength(1);
});

test("a write after flushSoon does not postpone it", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    repository.flushSoon();
    repository.write(TAB, { state: tree("b") });
    await vi.advanceTimersByTimeAsync(0);
    expect(worker().posted).toHaveLength(1);
});

test("a known root is validated without its moves, and everything beside it still is", async () => {
    const { repository } = modules;
    const state = tree("root");
    let walks = 0;
    const child = { ...state.root, comment: "child" };
    state.root.children = [child];
    // Only the validation reads a move's `nags` as a property of its own.
    const nags = child.nags;
    Object.defineProperty(child, "nags", {
        enumerable: true,
        get: () => {
            walks++;
            return nags;
        },
    });
    repository.write(TAB, { state });
    await pass(300);
    const firstFlush = walks;
    repository.write(TAB, { state: withStep(state, 0) });
    await pass(300);
    // The serialization reads it once.
    expect(walks - firstFlush).toBe(1);
    expect(firstFlush).toBeGreaterThan(1);

    const invalid = { ...state, headers: { ...state.headers, event: 42 } };
    repository.write(TAB, { state: invalid as unknown as State });
    await pass(300);
    expect(persistError.reportPersistError).toHaveBeenCalledOnce();
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(true);
});

// f-20270102-05: a full storage.

/** Refuses every write of `TAB` until the returned function is called. */
function fillStorage() {
    const setItem = Storage.prototype.setItem;
    let full = true;
    const spy = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
            if (full && key === TAB) throw new DOMException("full", "QuotaExceededError");
            setItem.call(this, key, value);
        });
    return { free: () => (full = false), spy };
}

test.each([
    ["removed", (repository: typeof modules.repository) => repository.remove("other-tab")],
    [
        "discarded",
        (repository: typeof modules.repository) => {
            sessionStorage.setItem("other-tab", "undecodable");
            repository.readTree("other-tab");
            repository.discardUnreadable("other-tab");
        },
    ],
])("a write refused by a full storage is repeated once another tab is %s", async (_name, free) => {
    const { repository } = modules;
    if (_name === "removed") repository.seed("other-tab", tree("other"));
    const storage = fillStorage();
    repository.write(TAB, { state: tree("edited") });
    await pass(300);
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(true);
    storage.free();
    await pass(10_000);
    expect(sessionStorage.getItem(TAB)).toBeNull();

    free(repository);
    await pass(300);
    expect(sessionStorage.getItem(TAB)).toBe(stored("edited"));
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(false);
});

test("a repeated write is stored within the limit although quick steps follow", async () => {
    const { repository } = modules;
    const shown = tree("shown");
    repository.seed("other-tab", tree("other"));
    const storage = fillStorage();
    repository.write(TAB, { state: tree("edited") });
    repository.write("stepped-tab", { state: shown });
    await pass(300);
    expect(sessionStorage.getItem("stepped-tab")).toBe(stored("shown"));
    storage.free();
    repository.remove("other-tab");
    await stepInAnotherTab(shown);
    expect(sessionStorage.getItem(TAB)).toBe(stored("edited"));
});

test("removing a key without a value, or another kind of failure, repeats no write", async () => {
    const { repository } = modules;
    const storage = fillStorage();
    repository.write(TAB, { state: tree("edited") });
    await pass(300);
    repository.remove("absent-tab");
    expect(vi.getTimerCount()).toBe(0);
    storage.free();

    repository.seed("other-tab", tree("other"));
    repository.write(TAB, { state: tooDeep("deep") });
    await pass(300);
    const attempts = native.warn.mock.calls.length;
    repository.remove("other-tab");
    await pass(3_000);
    expect(native.warn).toHaveBeenCalledTimes(attempts);
});

test("a full storage is reported once per tab until a write succeeds, as unsaved changes", async () => {
    const { repository } = modules;
    const storage = fillStorage();
    const edited = tree("edited");
    repository.write(TAB, { state: edited });
    await pass(300);
    for (let index = 0; index < 20; index++) {
        repository.write(TAB, { state: withScore(edited, index) });
        await pass(modules.MAX_FLUSH_WAIT_MS);
    }
    expect(storage.spy.mock.calls.filter(([key]) => key === TAB).length).toBeGreaterThan(20);
    expect(persistError.reportPersistError).toHaveBeenCalledOnce();
    expect(String(persistError.reportPersistError.mock.calls[0][0])).toContain(
        "Your last changes to this game are not stored yet",
    );
    expect(() => repository.seed(TAB, edited)).toThrow("Could not open the game");

    storage.free();
    repository.write(TAB, { state: tree("stored") });
    await pass(300);
    fillStorage();
    repository.write(TAB, { state: tree("refused again") });
    await pass(300);
    expect(persistError.reportPersistError).toHaveBeenCalledTimes(2);
});

test("another kind of failure of the same tab is reported although no write succeeded between", async () => {
    const { repository } = modules;
    fillStorage();
    repository.write(TAB, { state: tree("edited") });
    await pass(300);
    repository.write(TAB, { state: tooDeep("deep") });
    await pass(300);
    const reported = persistError.reportPersistError.mock.calls.map(([error]) => String(error));
    expect(reported).toEqual([
        expect.stringContaining("the storage for open tabs is full"),
        expect.stringContaining("half-moves"),
    ]);
});
