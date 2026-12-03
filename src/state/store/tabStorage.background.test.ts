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

test("one compression per tab; a tree that became pending meanwhile starts when it settles", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    repository.write(TAB, { state: tree("b") });
    await vi.advanceTimersByTimeAsync(300);
    expect(worker().posted).toHaveLength(1);

    reply(0);
    await settle();
    // "a" is superseded and not written; "b" is posted at once.
    expect(sessionStorage.getItem(TAB)).toBeNull();
    expect(worker().posted).toHaveLength(2);
    reply(1);
    await settle();
    expect(sessionStorage.getItem(TAB)).toBe(stored("b"));
    expect(repository.hasPendingOrFailedWrite(TAB)).toBe(false);
});

test.each([
    ["a synchronous flush", (repository: typeof modules.repository) => repository.flush()],
    ["a removal", (repository: typeof modules.repository) => repository.remove(TAB)],
    ["a seed", (repository: typeof modules.repository) => repository.seed(TAB, tree("seeded"))],
])("%s supersedes an in-flight compression on the reply path", async (_name, supersede) => {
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

test("a superseded tree is not written on the fallback path either", async () => {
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
    // The main-thread flush reports its failure once; the request refused before it falls back
    // and reports its own. Nothing is reported for the loop, which claimed nothing.
    expect(persistError.reportPersistError).toHaveBeenCalledTimes(2);
    for (const [error] of persistError.reportPersistError.mock.calls) {
        expect(String(error)).toContain("session storage is full");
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
    // The loop's limit failure, then the refused request's fallback; the main-thread flush adds
    // no notice of its own.
    expect(persistError.reportPersistError).toHaveBeenCalledTimes(2);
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

test("a compressed tree written on the reply path reports nothing", async () => {
    const { repository } = modules;
    repository.write(TAB, { state: tree("a") });
    await vi.advanceTimersByTimeAsync(300);
    reply(0);
    await settle();
    expect(sessionStorage.getItem(TAB)).toBe(stored("a"));
    expect(persistError.reportPersistError).not.toHaveBeenCalled();
});
