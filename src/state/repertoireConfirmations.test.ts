import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
    confirmedRepliesSchema,
    MAX_CONFIRMED_REPLIES,
    withConfirmed,
    withoutConfirmed,
} from "./repertoireConfirmations";

const mocks = vi.hoisted(() => ({ reportPersistError: vi.fn() }));

vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/native")>()),
    warn: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./persistError", () => ({ reportPersistError: mocks.reportPersistError }));

const KEY = "repertoire-confirmed-replies";
const key = (n: number) => n.toString(16).padStart(16, "0");

/** The atom from a freshly imported module, as after an app restart. */
async function freshAtom() {
    vi.resetModules();
    return (await import("./atoms/preferences")).confirmedRepliesAtom;
}

/** A fresh module and store, as after an app restart, read the way a mounted component reads it. */
async function readAfterRestart() {
    const atom = await freshAtom();
    const store = createStore();
    const unsubscribe = store.sub(atom, () => {});
    const value = store.get(atom);
    unsubscribe();
    return value;
}

beforeEach(() => localStorage.removeItem(KEY));
afterEach(() => {
    vi.restoreAllMocks();
    mocks.reportPersistError.mockReset();
});

describe("the stored list", () => {
    test("a valid list parses to itself", () => {
        const keys = [key(1), key(2)];
        expect(confirmedRepliesSchema.parse(keys)).toEqual(keys);
    });

    test("drops what is not a key, folds repeats to their last place and keeps the newest", () => {
        expect(
            confirmedRepliesSchema.parse([key(1), "e4,d4", 7, key(2), key(1), "ABCDEF0123456789"]),
        ).toEqual([key(2), key(1)]);
        expect(confirmedRepliesSchema.parse({ keys: [key(1)] })).toEqual([]);
        const many = Array.from({ length: MAX_CONFIRMED_REPLIES + 5 }, (_, n) => key(n));
        expect(confirmedRepliesSchema.parse(many)).toEqual(many.slice(5));
    });

    test("confirming moves the key to the end and drops the oldest beyond the bound", () => {
        const full = Array.from({ length: MAX_CONFIRMED_REPLIES }, (_, n) => key(n));
        const next = withConfirmed(full, key(MAX_CONFIRMED_REPLIES));
        expect(next).toHaveLength(MAX_CONFIRMED_REPLIES);
        expect(next[0]).toBe(key(1));
        expect(next.at(-1)).toBe(key(MAX_CONFIRMED_REPLIES));
        expect(withConfirmed([key(1), key(2)], key(1))).toEqual([key(2), key(1)]);
        expect(withoutConfirmed([key(1), key(2)], key(1))).toEqual([key(2)]);
    });
});

describe("the confirmations preference", () => {
    test("is empty by default and a confirmation is read back after a restart", async () => {
        expect(await readAfterRestart()).toEqual([]);
        const atom = await freshAtom();
        const store = createStore();
        store.set(atom, withConfirmed(store.get(atom), key(9)));
        expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([key(9)]);
        expect(await readAfterRestart()).toEqual([key(9)]);
    });

    test("an unreadable or wrong-shaped stored value reads as empty", async () => {
        localStorage.setItem(KEY, "not json");
        expect(await readAfterRestart()).toEqual([]);
        localStorage.setItem(KEY, JSON.stringify({ confirmed: [key(1)] }));
        expect(await readAfterRestart()).toEqual([]);
    });

    test("a refused write is reported and the confirmation still holds for the session", async () => {
        const atom = await freshAtom();
        const store = createStore();
        store.get(atom);
        const setItem = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(
            function (this: Storage, name, value) {
                if (name === KEY) throw new DOMException("full", "QuotaExceededError");
                return setItem.call(this, name, value);
            },
        );
        store.set(atom, [key(4)]);
        expect(store.get(atom)).toEqual([key(4)]);
        expect(mocks.reportPersistError).toHaveBeenCalledOnce();
    });
});
