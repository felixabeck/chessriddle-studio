import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/native")>()),
    warn: vi.fn().mockResolvedValue(undefined),
}));

type BooleanPreference =
    | "showClockTimesAtom"
    | "showEvaluationsAtom"
    | "repertoireOtherMovesOpenAtom"
    | "printIncludeEvaluationsAtom"
    | "showKeyMomentInaccuraciesAtom"
    | "readCurrentCommentOnlyAtom"
    | "askPuzzleNoteAtom";

/** Boolean preferences stored through `createPreferenceStorage(default)`. */
const preferences: { name: string; atom: BooleanPreference; key: string; fallback: boolean }[] = [
    {
        name: "clock times in the notation",
        atom: "showClockTimesAtom",
        key: "notation-clock-times",
        fallback: true,
    },
    {
        name: "evaluations in the notation",
        atom: "showEvaluationsAtom",
        key: "notation-evaluations",
        fallback: true,
    },
    {
        name: "the Repertoire panel's other database moves",
        atom: "repertoireOtherMovesOpenAtom",
        key: "repertoire-other-moves-open",
        fallback: false,
    },
    {
        name: "printed evaluations",
        atom: "printIncludeEvaluationsAtom",
        key: "print-include-evaluations",
        fallback: false,
    },
    {
        name: "Key moments inaccuracies",
        atom: "showKeyMomentInaccuraciesAtom",
        key: "key-moments-inaccuracies",
        fallback: true,
    },
    {
        name: "Read's current-move comment only",
        atom: "readCurrentCommentOnlyAtom",
        key: "read-current-comment-only",
        fallback: true,
    },
    {
        name: "asking for the note after a wrong puzzle",
        atom: "askPuzzleNoteAtom",
        key: "ask-puzzle-note",
        fallback: false,
    },
];

/** The named atom from a freshly imported module, as after an app restart. */
async function freshAtom(atom: BooleanPreference) {
    vi.resetModules();
    return { ...(await import("./preferences")), ...(await import("./puzzles")) }[atom];
}

/** A fresh module and store, as after an app restart, read the way a mounted component reads it. */
async function readAfterRestart(atom: BooleanPreference) {
    const fresh = await freshAtom(atom);
    const store = createStore();
    const unsubscribe = store.sub(fresh, () => {});
    const value = store.get(fresh);
    unsubscribe();
    return value;
}

describe.each(preferences)("$name", ({ atom, key, fallback }) => {
    beforeEach(() => {
        localStorage.removeItem(key);
    });

    test(`is ${fallback ? "on" : "off"} by default`, async () => {
        expect(await readAfterRestart(atom)).toBe(fallback);
    });

    test("a change is stored and read back after a restart, and the change back too", async () => {
        const fresh = await freshAtom(atom);
        const store = createStore();
        store.set(fresh, !fallback);
        expect(localStorage.getItem(key)).toBe(String(!fallback));
        expect(await readAfterRestart(atom)).toBe(!fallback);
        store.set(fresh, fallback);
        expect(await readAfterRestart(atom)).toBe(fallback);
    });

    test("an unreadable stored value falls back to the default", async () => {
        localStorage.setItem(key, "not json");
        expect(await readAfterRestart(atom)).toBe(fallback);
        localStorage.setItem(key, JSON.stringify("yes"));
        expect(await readAfterRestart(atom)).toBe(fallback);
    });
});
