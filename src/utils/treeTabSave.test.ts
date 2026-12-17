import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle } from "@/bindings";
import { lex } from "@/state/tests/lexPgn";

const mocks = vi.hoisted(() => ({
    lexPgn: vi.fn(),
    applyFileBatch: vi.fn(),
    writeFileGame: vi.fn(),
    document: null as unknown,
    blocking: new Set<string>(),
    duringPlan: null as null | (() => void),
}));

vi.mock("@/platform/tauri", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/platform/tauri")>();
    return { ...actual, tauri: { ...actual.tauri, lexPgn: mocks.lexPgn } };
});
vi.mock("@/utils/files", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/files")>()),
    applyFileBatch: mocks.applyFileBatch,
    writeFileGame: mocks.writeFileGame,
}));
vi.mock("@/state/repertoireDocument", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/state/repertoireDocument")>()),
    acquireRepertoireDocument: () => ({
        document: async () => mocks.document,
        refresh: async () => mocks.document,
        release: () => undefined,
    }),
}));
vi.mock("@/utils/repertoireTreeSave", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/utils/repertoireTreeSave")>();
    return {
        ...actual,
        planTreeSave: async (...args: Parameters<typeof actual.planTreeSave>) => {
            mocks.duringPlan?.();
            return actual.planTreeSave(...args);
        },
    };
});
// The tabs as plain state: the persisted workspace's schema is not what these tests are about.
vi.mock("@/state/atoms", async (importOriginal) => {
    const { atom } = await import("jotai");
    const base = atom<unknown[]>([]);
    return {
        ...(await importOriginal<typeof import("@/state/atoms")>()),
        tabsAtom: atom(
            (get) => get(base),
            (get, set, update: unknown[] | ((tabs: unknown[]) => unknown[])) => {
                set(base, typeof update === "function" ? update(get(base)) : update);
                return true;
            },
        ),
    };
});
vi.mock("@/i18n", () => ({
    default: {
        t: (key: string, options?: { tab?: string; context?: string }) =>
            `${key}${options?.context ? `_${options.context}` : ""} ${options?.tab ?? ""}`,
    },
}));
vi.mock("@/state/quitGate", () => ({
    scanBlockingTabs: (tabs: readonly { value: string; name: string }[]) =>
        tabs
            .filter((tab) => mocks.blocking.has(tab.value))
            .map((tab) => ({ value: tab.value, name: tab.name })),
}));

import { tabsAtom } from "@/state/atoms";
import {
    getFileFreshness,
    removeFileFreshness,
    setFileFreshness,
    subscribeFileFreshness,
} from "@/state/fileFreshness";
import { buildDocument, documentStamp, stampOfGameStamps } from "@/state/repertoireDocument";
import { beginFileOpen } from "@/state/fileStructureChange";
import { createTreeStore } from "@/state/store/tree";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Tab } from "@/state/workspaceTypes";
import { parsePGNWithLossReport } from "@/utils/chess";
import type { TreeTab } from "@/utils/tabs";
import { saveTreeTab } from "@/utils/treeTabSave";
import type { TreeNode } from "@/utils/treeReducer";

const handle: FileWorkspaceHandle = { id: { id: "tree-save" }, kind: "fileWorkspace" };
const W = (moves: string) => `[Event "?"]\n[Orientation "white"]\n\n${moves} *\n\n`;

async function documentOf(texts: readonly string[]) {
    const read = [];
    for (const [index, pgn] of texts.entries()) {
        read.push({ index, stamp: `s${index}`, parsed: await parsePGNWithLossReport(pgn) });
    }
    return buildDocument("r1", read, null);
}

function child(node: TreeNode, san: string): TreeNode {
    const found = node.children.find((next) => next.san === san);
    if (!found) throw new Error(`no ${san}`);
    return found;
}

function treeTab(numGames: number): TreeTab {
    return {
        value: "tree",
        name: "Repertoire",
        type: "analysis",
        gameOrigin: { kind: "repertoireTree", file: { handle, numGames } },
    } as unknown as TreeTab;
}

function gameTab(value: string, gameNumber: number, numGames: number): Tab {
    return {
        value,
        name: value,
        type: "analysis",
        gameOrigin: { kind: "file", file: { handle, numGames }, gameNumber },
    } as unknown as Tab;
}

/** A tree tab over `texts`, its store holding the document tree, edited by `edit`. */
async function setup(texts: readonly string[], edit: (root: TreeNode) => void, others: Tab[] = []) {
    const document = await documentOf(texts);
    mocks.document = document;
    const stamp = await documentStamp(document);
    const tree = structuredClone(document.tree!);
    const store = createTreeStore(undefined, { ...tree, sourceStamp: stamp });
    const root = structuredClone(store.getState().root);
    edit(root);
    store.setState({ root, dirty: true });
    const tab = treeTab(texts.length);
    getDefaultStore().set(tabsAtom, [tab as unknown as Tab, ...others]);
    for (const other of [tab as unknown as Tab, ...others])
        setFileFreshness(other.value, "verified");
    return { document, store, tab, stamp };
}

function tabsByValue() {
    return new Map(
        getDefaultStore()
            .get(tabsAtom)
            .map((tab) => [tab.value, tab.gameOrigin]),
    );
}

beforeEach(() => {
    mocks.lexPgn.mockReset().mockImplementation(async (pgn: string) => lex(pgn));
    mocks.applyFileBatch.mockReset();
    mocks.writeFileGame.mockReset();
    mocks.blocking.clear();
});

afterEach(() => {
    for (const id of ["tree", "g0", "g1", "g2"]) removeFileFreshness(id);
    getDefaultStore().set(tabsAtom, []);
});

describe("saveTreeTab (f-20261212-08, C4)", () => {
    test("a change touching three games is one batch, and the tab is saved under the new stamp", async () => {
        const texts = [W("1. e4 e5"), W("1. e4 c5"), W("1. e4 e6")];
        const { store, tab } = await setup(texts, (root) => {
            child(root, "e4").nags = [1];
        });
        mocks.applyFileBatch.mockResolvedValue({ revision: "r2", stamps: ["t0", "t1", "t2"] });
        const result = await saveTreeTab({ tab, store, owns: () => true });
        expect(result).toBe("saved");
        expect(mocks.applyFileBatch).toHaveBeenCalledOnce();
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
        const [, revision, batch] = mocks.applyFileBatch.mock.calls[0];
        expect(revision).toBe("r1");
        expect(batch.replace.map((entry: { n: number }) => entry.n)).toEqual([0, 1, 2]);
        expect(store.getState().dirty).toBe(false);
        expect(store.getState().sourceStamp).toBe(await stampOfGameStamps(["t0", "t1", "t2"]));
        expect(getFileFreshness("tree").state).toBe("verified");
    });

    test("the saving tree tab is never sent back to be checked by its own write", async () => {
        const { store, tab } = await setup([W("1. e4 e5"), W("1. e4 c5")], (root) => {
            child(root, "e4").nags = [1];
        });
        mocks.applyFileBatch.mockResolvedValue({ revision: "r2", stamps: ["t0", "t1"] });
        // "unverified" would show the waiting panel over the board, and its panels would lose
        // what they show (the coverage figures, row 39).
        const seen: string[] = [];
        const stop = subscribeFileFreshness("tree", () =>
            seen.push(getFileFreshness("tree").state),
        );
        try {
            expect(await saveTreeTab({ tab, store, owns: () => true })).toBe("saved");
        } finally {
            stop();
        }
        expect(seen).not.toContain("unverified");
        expect(getFileFreshness("tree")).toMatchObject({
            state: "verified",
            verifiedRevision: "r2",
        });
    });

    test("a poll answering while the new stamp is computed already sees the tab's own revision", async () => {
        const { store, tab } = await setup([W("1. e4 e5"), W("1. e4 c5")], (root) => {
            child(root, "e4").nags = [1];
        });
        mocks.applyFileBatch.mockResolvedValue({ revision: "r2", stamps: ["t0", "t1"] });
        // The stamp is the last digest of the save: the revision a poll compares with in that gap.
        const atDigest: (string | null | undefined)[] = [];
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        const spy = vi.spyOn(crypto.subtle, "digest").mockImplementation((...args) => {
            atDigest.push(getFileFreshness("tree").verifiedRevision);
            return digest(...args);
        });
        try {
            expect(await saveTreeTab({ tab, store, owns: () => true })).toBe("saved");
        } finally {
            spy.mockRestore();
        }
        expect(atDigest.at(-1)).toBe("r2");
    });

    test("a stale document stamp is a conflict and writes nothing", async () => {
        const { store, tab } = await setup([W("1. e4 e5")], (root) => {
            child(root, "e4").nags = [1];
        });
        store.getState().setSourceStamp("an older document");
        expect(await saveTreeTab({ tab, store, owns: () => true })).toBe("conflict");
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
        expect(getFileFreshness("tree").state).toBe("conflict");
    });

    test("a touched game with unsaved work in another tab blocks the save, naming that tab; the tree tab never blocks itself", async () => {
        const { store, tab } = await setup(
            [W("1. e4 e5"), W("1. d4 d5")],
            (root) => {
                child(root, "e4").nags = [1];
            },
            [gameTab("g0", 0, 2), gameTab("g1", 1, 2)],
        );
        mocks.blocking.add("tree");
        mocks.blocking.add("g1");
        // Game 1 is untouched: its dirty tab does not block.
        mocks.applyFileBatch.mockResolvedValue({ revision: "r2", stamps: ["t0", "s1"] });
        expect(await saveTreeTab({ tab, store, owns: () => true })).toBe("saved");

        const { store: again, tab: againTab } = await setup(
            [W("1. e4 e5"), W("1. d4 d5")],
            (root) => {
                child(root, "e4").nags = [1];
            },
            [gameTab("g0", 0, 2)],
        );
        mocks.blocking.add("g0");
        mocks.applyFileBatch.mockClear();
        const blocked = await saveTreeTab({ tab: againTab, store: again, owns: () => true });
        expect(blocked).toMatchObject({
            status: "failed",
            error: { message: expect.stringContaining("g0") },
        });
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
        expect(again.getState().dirty).toBe(true);
    });

    test("a refused order writes nothing and keeps the edited tree", async () => {
        const { store, tab } = await setup([W("1. e4 e5"), W("1. d4 d5")], (root) => {
            root.children.reverse();
        });
        const root = store.getState().root;
        const result = await saveTreeTab({ tab, store, owns: () => true });
        expect(result).toMatchObject({ status: "failed" });
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
        expect(store.getState().root).toBe(root);
        expect(store.getState().dirty).toBe(true);
    });

    test("a save deleting game 0 shifts the clean tab of game 1 and counts the tree tab's games", async () => {
        const { store, tab } = await setup(
            [W("1. e4 e5"), W("1. d4 d5")],
            (root) => {
                root.children = root.children.filter((next) => next.san !== "e4");
            },
            [gameTab("g1", 1, 2)],
        );
        mocks.applyFileBatch.mockResolvedValue({ revision: "r2", stamps: ["s1"] });
        expect(await saveTreeTab({ tab, store, owns: () => true })).toBe("saved");
        const [, , batch] = mocks.applyFileBatch.mock.calls[0];
        expect(batch.delete.map((entry: { n: number }) => entry.n)).toEqual([0]);
        const origins = tabsByValue();
        expect(origins.get("g1")).toMatchObject({ gameNumber: 0, file: { numGames: 1 } });
        expect(origins.get("tree")).toMatchObject({ file: { numGames: 1 } });
    });

    test("an uncertain deleting batch puts the file's other tab in conflict unrebound and leaves the tree tab unverified", async () => {
        const { store, tab } = await setup(
            [W("1. e4 e5"), W("1. d4 d5")],
            (root) => {
                root.children = root.children.filter((next) => next.san !== "e4");
            },
            [gameTab("g1", 1, 2)],
        );
        mocks.applyFileBatch.mockRejectedValue({
            category: "applied-despite-error",
            message: "installed",
        });
        const onUncertainWrite = vi.fn();
        const result = await saveTreeTab({ tab, store, owns: () => true, onUncertainWrite });
        expect(result).toMatchObject({ status: "failed" });
        expect(onUncertainWrite).toHaveBeenCalledOnce();
        expect(store.getState().sourceStamp).toBeNull();
        expect(getFileFreshness("tree").state).toBe("unverified");
        expect(getFileFreshness("g1").state).toBe("conflict");
        expect(tabsByValue().get("g1")).toMatchObject({ gameNumber: 1 });
    });

    test("an edit during the write keeps the tab dirty under the new stamp", async () => {
        const { store, tab } = await setup([W("1. e4 e5")], (root) => {
            child(root, "e4").nags = [1];
        });
        mocks.applyFileBatch.mockImplementation(async () => {
            const root = structuredClone(store.getState().root);
            child(root, "e4").nags = [2];
            store.setState({ root, dirty: true });
            return { revision: "r2", stamps: ["t0"] };
        });
        expect(await saveTreeTab({ tab, store, owns: () => true })).toBe("superseded");
        expect(store.getState().dirty).toBe(true);
        expect(store.getState().sourceStamp).toBe(await stampOfGameStamps(["t0"]));
    });

    test("a tab without a stamp, or over an unreadable file, writes nothing", async () => {
        const { store, tab } = await setup([W("1. e4 e5")], (root) => {
            child(root, "e4").nags = [1];
        });
        store.getState().setSourceStamp(null);
        expect(await saveTreeTab({ tab, store, owns: () => true })).toBe("conflict");
        expect(getFileFreshness("tree").state).toBe("conflict");

        const again = await setup([W("1. e4 e5")], (root) => {
            child(root, "e4").nags = [1];
        });
        mocks.document = {
            status: "unavailable",
            error: { category: "not-found", message: "gone" },
        };
        expect(await saveTreeTab({ tab: again.tab, store: again.store, owns: () => true })).toBe(
            "conflict",
        );
        expect(getFileFreshness("tree")).toMatchObject({
            state: "unavailable",
            errorMessage: "gone",
        });
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
    });

    test("an edit that changes no game saves without a write, unless the tab changed meanwhile", async () => {
        const { store, tab } = await setup([W("1. e4 e5")], () => undefined);
        expect(await saveTreeTab({ tab, store, owns: () => true })).toBe("saved");
        expect(store.getState().dirty).toBe(false);
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();

        const again = await setup([W("1. e4 e5")], () => undefined);
        // An edit lands while the save is planned.
        mocks.duringPlan = () => {
            const root = structuredClone(again.store.getState().root);
            child(root, "e4").nags = [1];
            again.store.setState({ root, dirty: true });
        };
        try {
            expect(
                await saveTreeTab({ tab: again.tab, store: again.store, owns: () => true }),
            ).toBe("superseded");
        } finally {
            mocks.duringPlan = null;
        }
        expect(again.store.getState().dirty).toBe(true);
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
    });

    test("a file being opened defers the save without writing", async () => {
        const { store, tab } = await setup([W("1. e4 e5")], (root) => {
            child(root, "e4").nags = [1];
        });
        const endOpen = beginFileOpen(fileWorkspaceKey(handle));
        try {
            const result = await saveTreeTab({ tab, store, owns: () => true });
            expect(result).toMatchObject({
                status: "failed",
                error: { message: expect.stringContaining("Repertoire.Tree.SaveBusy") },
            });
        } finally {
            endOpen();
        }
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
        expect(store.getState().dirty).toBe(true);
    });

    test("a game changed on disk during the save is a conflict", async () => {
        const { store, tab } = await setup([W("1. e4 e5")], (root) => {
            child(root, "e4").nags = [1];
        });
        mocks.applyFileBatch.mockRejectedValue({
            category: "validation",
            backendCategory: "stale-game",
            message: "stale",
        });
        expect(await saveTreeTab({ tab, store, owns: () => true })).toBe("conflict");
        expect(getFileFreshness("tree").state).toBe("conflict");
        expect(store.getState().dirty).toBe(true);
    });

    test("a game the batch refuses is named and the tree keeps the change", async () => {
        const { store, tab } = await setup([W("1. e4 e5")], (root) => {
            child(root, "e4").nags = [1];
        });
        mocks.applyFileBatch.mockRejectedValue({
            category: "validation",
            backendCategory: "invalid-input",
            message: "Game 1 has an unclosed comment",
            pgnBatch: { game: 0, reason: "unclosedComment" },
        });
        expect(await saveTreeTab({ tab, store, owns: () => true })).toMatchObject({
            status: "failed",
            error: { message: expect.stringContaining("Files.PgnBatch.UnclosedComment_chapter") },
        });
        expect(store.getState().dirty).toBe(true);
    });

    test("a write whose read-back has no stamps is checked by content", async () => {
        const { store, tab } = await setup([W("1. e4 e5")], (root) => {
            child(root, "e4").nags = [1];
        });
        mocks.applyFileBatch.mockResolvedValue({ revision: null, stamps: null });
        const onUncertainWrite = vi.fn();
        expect(await saveTreeTab({ tab, store, owns: () => true, onUncertainWrite })).toBe(
            "conflict",
        );
        expect(store.getState().sourceStamp).toBeNull();
        expect(getFileFreshness("tree").state).toBe("unverified");
        expect(onUncertainWrite).toHaveBeenCalledOnce();
    });
});
