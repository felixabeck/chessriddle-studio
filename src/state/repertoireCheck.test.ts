import { createStore } from "jotai";
import { expect, test, vi } from "vitest";
import {
    CHESSDB_NOTICE_STORAGE_KEY,
    type RepertoireCheck,
    repertoireCheckSchema,
    type RepertoireCheckScope,
    sameCheckScope,
} from "./repertoireCheck";

vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/native")>()),
    warn: vi.fn().mockResolvedValue(undefined),
}));

/** The atoms as a freshly started Studio reads them. */
async function started() {
    vi.resetModules();
    return { atoms: await import("./atoms/repertoireCheck"), store: createStore() };
}

const check: RepertoireCheck = {
    version: 1,
    id: "c1",
    workspace: "library",
    scope: { files: ["Openings / Najdorf"], chapters: [1, 3], color: "black" },
    startedAt: 10,
    reuseSince: 5,
    status: "running",
    failed: 0,
    partial: false,
};

test("a stored check is read back; anything else reads as no check", () => {
    expect(repertoireCheckSchema.parse(JSON.parse(JSON.stringify(check)))).toEqual(check);
    for (const stored of [
        null,
        "running",
        { ...check, version: 2 },
        { ...check, status: "awaitingNotice" },
        { ...check, startedAt: null },
        { ...check, scope: { ...check.scope, files: [] } },
        { ...check, scope: { ...check.scope, chapters: [0] } },
        { ...check, scope: undefined },
    ]) {
        expect(repertoireCheckSchema.parse(stored)).toBeNull();
    }
});

test("the same part of the same Library is the same scope, in any order", () => {
    const scoped = (scope: Partial<RepertoireCheckScope>, workspace = "library") => ({
        workspace,
        scope: { files: ["a", "b"], chapters: null, color: null, ...scope },
    });
    expect(sameCheckScope(scoped({}), scoped({ files: ["b", "a"] }))).toBe(true);
    expect(sameCheckScope(scoped({}), scoped({ files: null }))).toBe(false);
    expect(sameCheckScope(scoped({}), scoped({ color: "white" }))).toBe(false);
    expect(sameCheckScope(scoped({}), scoped({}, "other"))).toBe(false);
});

test("a new start finds the check and the accepted notice, but no check that waited for it", async () => {
    localStorage.clear();
    const before = await started();
    before.store.set(before.atoms.repertoireCheckAtom, check);
    before.store.set(before.atoms.wantedRepertoireCheckAtom, check);
    before.store.set(before.atoms.chessDbNoticeAcceptedAtom, true);
    const { atoms, store } = await started();
    expect(store.get(atoms.repertoireCheckAtom)).toEqual(check);
    expect(store.get(atoms.chessDbNoticeAcceptedAtom)).toBe(true);
    expect(store.get(atoms.wantedRepertoireCheckAtom)).toBeNull();
});

test.each(["yes", "{", "1"])("the stored notice answer %j is no acceptance", async (stored) => {
    localStorage.clear();
    localStorage.setItem(CHESSDB_NOTICE_STORAGE_KEY, stored);
    const { atoms, store } = await started();
    expect(store.get(atoms.chessDbNoticeAcceptedAtom)).toBe(false);
});
