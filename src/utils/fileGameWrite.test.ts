import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import type { FileWorkspaceHandle, WriteStamp } from "@/bindings";
import { cancellationError } from "@/platform/tauri";
import { parseSanOrUci, positionFromFen } from "@/utils/chessops";
import type { Tab } from "@/utils/tabs";
import { createNode, defaultTree, type TreeNode, type TreeState } from "@/utils/treeReducer";
import {
    addLinesToFileGame,
    advanceRowsAfterTagWrite,
    certainWriteIdentity,
    deleteFileGames,
    fileGameHasBlockingOpenTab,
    firstBlockingTabOfFile,
    firstBlockingTabOfFileGame,
    FileStructureWriteUncertain,
    runFileStructureWrite,
} from "./fileGameWrite";
import { getFileFreshness, removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";

const mocks = vi.hoisted(() => ({
    scanBlockingTabs: vi.fn(),
    readFileGame: vi.fn(),
    writeFileGame: vi.fn(),
    applyFileBatch: vi.fn(),
    parsePGNWithLossReport: vi.fn(),
    mergerOverride: null as null | ((...args: unknown[]) => unknown),
}));

vi.mock("@/state/quitGate", () => ({ scanBlockingTabs: mocks.scanBlockingTabs }));
vi.mock("@/utils/files", async (original) => ({
    ...(await original<typeof import("@/utils/files")>()),
    readFileGame: mocks.readFileGame,
    writeFileGame: mocks.writeFileGame,
    applyFileBatch: mocks.applyFileBatch,
}));
vi.mock("@/utils/chess", async (original) => ({
    ...(await original<typeof import("@/utils/chess")>()),
    parsePGNWithLossReport: mocks.parsePGNWithLossReport,
}));
vi.mock("@/utils/repertoireImport", async (original) => {
    const actual = await original<typeof import("@/utils/repertoireImport")>();
    return {
        ...actual,
        createRepertoireMerger: (...args: Parameters<typeof actual.createRepertoireMerger>) =>
            mocks.mergerOverride
                ? mocks.mergerOverride(...args)
                : actual.createRepertoireMerger(...args),
    };
});

const handle: FileWorkspaceHandle = { id: { id: "file" }, kind: "fileWorkspace" };

function tab(gameNumber: number): Tab {
    return {
        value: `tab-${gameNumber}`,
        name: "Game",
        type: "analysis",
        gameOrigin: { kind: "file", file: { handle }, gameNumber },
    } as Tab;
}

describe("fileGameHasBlockingOpenTab", () => {
    test("refuses when a blocking tab belongs to this file game", () => {
        const line = tab(3);
        const other = tab(4);
        mocks.scanBlockingTabs.mockReturnValue([{ value: line.value }]);
        expect(fileGameHasBlockingOpenTab([line, other], handle, 3)).toBe(true);
        expect(mocks.scanBlockingTabs).toHaveBeenCalledExactlyOnceWith([line]);
    });

    test("allows a clean open tab of this game", () => {
        const line = tab(3);
        mocks.scanBlockingTabs.mockReturnValue([]);
        expect(fileGameHasBlockingOpenTab([line], handle, 3)).toBe(false);
    });
});

describe("the file's tree tab holds every game (f-20261212-08)", () => {
    const tree = {
        value: "tree",
        name: "Repertoire",
        type: "analysis",
        gameOrigin: { kind: "repertoireTree", file: { handle } },
    } as Tab;

    test("a blocking tree tab blocks a write into any game of its file, except its own save", () => {
        mocks.scanBlockingTabs.mockImplementation((tabs: Tab[]) =>
            tabs.map((candidate) => ({ value: candidate.value })),
        );
        expect(firstBlockingTabOfFileGame([tree], handle, 5)).toEqual({ value: "tree" });
        expect(firstBlockingTabOfFileGame([tree], handle, 5, "tree")).toBeNull();
        expect(
            firstBlockingTabOfFileGame([tree], { id: { id: "other" }, kind: "fileWorkspace" }, 5),
        ).toBeNull();
    });
});

describe("runFileStructureWrite", () => {
    function gameTab(value: string, gameNumber: number): Tab {
        return {
            value,
            name: value,
            type: "analysis",
            gameOrigin: { kind: "file", file: { handle, numGames: 3 }, gameNumber },
        } as unknown as Tab;
    }

    function harness() {
        let tabs: Tab[] = [
            gameTab("g0", 0),
            gameTab("g1", 1),
            gameTab("g2", 2),
            {
                value: "tree",
                name: "Repertoire",
                type: "analysis",
                gameOrigin: { kind: "repertoireTree", file: { handle, numGames: 3 } },
            } as unknown as Tab,
        ];
        for (const tab of tabs) setFileFreshness(tab.value, "verified");
        const setTabs = vi.fn((update: Tab[] | ((tabs: Tab[]) => Tab[])) => {
            tabs = typeof update === "function" ? update(tabs) : update;
            return true;
        });
        return { setTabs, getTabs: () => tabs };
    }

    afterEach(() => {
        for (const id of ["g0", "g1", "g2", "tree"]) removeFileFreshness(id);
    });

    test("a write deleting game 1 moves later game tabs, withholds the deleted game's tab and counts", async () => {
        const { setTabs, getTabs } = harness();
        const write = vi.fn(async () => undefined);
        const outcome = await runFileStructureWrite({
            handle,
            setTabs,
            getTabs,
            originalCount: 3,
            numGames: 2,
            deleted: [1],
            write,
            unavailableMessage: "gone",
        });
        expect(outcome).toBe("written");
        expect(write).toHaveBeenCalledOnce();
        const byValue = new Map(getTabs().map((tab) => [tab.value, tab.gameOrigin]));
        expect(byValue.get("g2")).toMatchObject({ gameNumber: 1, file: { numGames: 2 } });
        expect(byValue.get("g0")).toMatchObject({ gameNumber: 0, file: { numGames: 2 } });
        expect(byValue.get("tree")).toMatchObject({ file: { numGames: 2 } });
        expect(getFileFreshness("g1").state).toBe("unavailable");
        expect(getFileFreshness("g0").state).toBe("unverified");
        expect(getFileFreshness("tree").state).toBe("unverified");
    });

    test("the writing tab records its own outcome and is not sent back to be checked", async () => {
        const { setTabs, getTabs } = harness();
        await runFileStructureWrite({
            handle,
            setTabs,
            getTabs,
            originalCount: 3,
            numGames: 3,
            deleted: [],
            write: async () => undefined,
            unavailableMessage: "gone",
            writer: "tree",
        });
        expect(getFileFreshness("tree").state).toBe("verified");
        expect(getFileFreshness("g0").state).toBe("unverified");
    });

    test("an uncertain write puts every tab of the file into conflict and rebinds nothing", async () => {
        const { setTabs, getTabs } = harness();
        const onFailure = vi.fn();
        await expect(
            runFileStructureWrite({
                handle,
                setTabs,
                getTabs,
                originalCount: 3,
                numGames: 2,
                deleted: [1],
                write: async () => {
                    throw { category: "applied-despite-error", message: "installed" };
                },
                onFailure,
                unavailableMessage: "gone",
            }),
        ).rejects.toBeInstanceOf(FileStructureWriteUncertain);
        expect(onFailure).toHaveBeenCalledWith(expect.anything(), {
            uncertain: true,
            written: false,
        });
        expect(getTabs().find((tab) => tab.value === "g2")?.gameOrigin).toMatchObject({
            gameNumber: 2,
        });
        for (const id of ["g0", "g1", "g2", "tree"])
            expect(getFileFreshness(id).state).toBe("conflict");
    });

    test("a refused write changes nothing and reports the failure before it is rethrown", async () => {
        const { setTabs, getTabs } = harness();
        const onFailure = vi.fn();
        const stale = { category: "backend", backendCategory: "stale-game", message: "stale" };
        await expect(
            runFileStructureWrite({
                handle,
                setTabs,
                getTabs,
                originalCount: 3,
                numGames: 2,
                deleted: [1],
                write: async () => {
                    throw stale;
                },
                onFailure,
                unavailableMessage: "gone",
            }),
        ).rejects.toBe(stale);
        expect(onFailure).toHaveBeenCalledWith(stale, { uncertain: false, written: false });
        expect(setTabs).not.toHaveBeenCalled();
        expect(getFileFreshness("g1").state).toBe("verified");
    });
});

describe("deleteFileGames (f-20261212-07)", () => {
    function harness(dirty: readonly string[]) {
        let tabs: Tab[] = [0, 1, 2].map(
            (gameNumber) =>
                ({
                    value: `g${gameNumber}`,
                    name: `Game ${gameNumber + 1}`,
                    type: "analysis",
                    gameOrigin: { kind: "file", file: { handle, numGames: 3 }, gameNumber },
                }) as unknown as Tab,
        );
        mocks.scanBlockingTabs.mockImplementation((candidates: Tab[]) =>
            candidates
                .filter((candidate) => dirty.includes(candidate.value))
                .map((candidate) => ({ value: candidate.value, name: candidate.name })),
        );
        const setTabs = vi.fn((update: Tab[] | ((tabs: Tab[]) => Tab[])) => {
            tabs = typeof update === "function" ? update(tabs) : update;
            return true;
        });
        return { setTabs, getTabs: () => tabs };
    }
    const run = (
        context: ReturnType<typeof harness>,
        snapshots: { index: number; stamp: string; revision: string }[],
    ) =>
        deleteFileGames({
            handle,
            snapshots,
            originalCount: 3,
            unavailableMessage: "gone",
            ...context,
        });

    afterEach(() => {
        for (const id of ["g0", "g1", "g2"]) removeFileFreshness(id);
        mocks.applyFileBatch.mockReset();
    });

    test("a dirty tab of a chosen game refuses, naming it, without a write", async () => {
        const outcome = await run(harness(["g1"]), [
            { index: 0, stamp: "s0", revision: "r" },
            { index: 1, stamp: "s1", revision: "r" },
        ]);
        expect(outcome).toEqual({ status: "blocked", tab: { value: "g1", name: "Game 2" } });
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
    });

    test("a dirty tab of a game not chosen does not hold the delete back", async () => {
        mocks.applyFileBatch.mockResolvedValue({ revision: "r2", stamps: ["s1"] });
        const context = harness(["g1"]);
        const outcome = await run(context, [
            { index: 0, stamp: "s0", revision: "r" },
            { index: 2, stamp: "s2", revision: "r" },
        ]);
        expect(outcome).toEqual({ status: "deleted" });
        expect(mocks.applyFileBatch).toHaveBeenCalledExactlyOnceWith(handle, "r", {
            replace: [],
            delete: [
                { n: 0, stamp: "s0" },
                { n: 2, stamp: "s2" },
            ],
            append: [],
        });
        expect(context.getTabs().find((tab) => tab.value === "g1")?.gameOrigin).toMatchObject({
            gameNumber: 0,
            file: { numGames: 1 },
        });
    });

    test("games read at two revisions are stale without a write", async () => {
        const outcome = await run(harness([]), [
            { index: 0, stamp: "s0", revision: "r" },
            { index: 1, stamp: "s1", revision: "q" },
        ]);
        expect(outcome).toEqual({ status: "stale" });
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
    });

    test("a refused game is named and a stale batch is stale", async () => {
        mocks.applyFileBatch.mockRejectedValueOnce({
            tag: "backend-error",
            category: "invalid-input",
            message: "two games",
            pgnBatch: { game: 1, reason: "severalGames" },
        });
        expect(await run(harness([]), [{ index: 1, stamp: "s1", revision: "r" }])).toEqual({
            status: "refused",
            refusal: { game: 1, reason: "severalGames" },
        });
        mocks.applyFileBatch.mockRejectedValueOnce({
            tag: "backend-error",
            category: "stale-game",
            message: "stale",
        });
        expect(await run(harness([]), [{ index: 1, stamp: "s1", revision: "r" }])).toEqual({
            status: "stale",
        });
    });
});

describe("firstBlockingTabOfFile", () => {
    const other: FileWorkspaceHandle = { id: { id: "other" }, kind: "fileWorkspace" };
    const draft = {
        value: "draft",
        name: "New game",
        type: "analysis",
        gameOrigin: { kind: "fileDraft", file: { handle } },
    } as Tab;
    const otherFile = {
        value: "other-file",
        name: "Other",
        type: "analysis",
        gameOrigin: { kind: "file", file: { handle: other }, gameNumber: 0 },
    } as Tab;

    test("scans every game's tab and a drafted new game of the file, not other files", () => {
        mocks.scanBlockingTabs.mockImplementation((tabs: Tab[]) =>
            tabs.map((candidate) => ({ value: candidate.value, name: candidate.name })),
        );
        expect(firstBlockingTabOfFile([otherFile, tab(2), draft, tab(5)], handle)).toEqual({
            value: "tab-2",
            name: "Game",
        });
        expect(mocks.scanBlockingTabs).toHaveBeenLastCalledWith([tab(2), draft, tab(5)]);
        expect(firstBlockingTabOfFile([otherFile, draft], handle)).toEqual({
            value: "draft",
            name: "New game",
        });
    });

    test("is null when no tab of the file blocks", () => {
        mocks.scanBlockingTabs.mockReturnValue([]);
        expect(firstBlockingTabOfFile([tab(1), draft], handle)).toBeNull();
    });
});

describe("certainWriteIdentity", () => {
    test("requires both stamp and revision", () => {
        expect(certainWriteIdentity({ stamp: "s2", revision: "r2" } as WriteStamp)).toEqual({
            stamp: "s2",
            revision: "r2",
        });
        expect(certainWriteIdentity({ stamp: null, revision: "r2" } as WriteStamp)).toBeNull();
        expect(certainWriteIdentity({ stamp: "s2", revision: null } as WriteStamp)).toBeNull();
    });
});

describe("advanceRowsAfterTagWrite", () => {
    test("updates the edited row and advances siblings read at the same revision", () => {
        const rows = new Map([
            [0, { name: "First", identity: { stamp: "s0", revision: "r1" } }],
            [1, { name: "Second", section: "old", identity: { stamp: "s1", revision: "r1" } }],
            [2, { name: "Older", identity: { stamp: "s2", revision: "r0" } }],
        ]);
        const next = advanceRowsAfterTagWrite(
            rows,
            1,
            { stamp: "s9", revision: "r2" },
            "r1",
            (row) => ({ ...row, section: "Neu" }),
        );
        expect(next.get(1)).toEqual({
            name: "Second",
            section: "Neu",
            identity: { stamp: "s9", revision: "r2" },
        });
        expect(next.get(0)?.identity).toEqual({ stamp: "s0", revision: "r2" });
        expect(next.get(2)?.identity).toEqual({ stamp: "s2", revision: "r0" });
    });
});

describe("firstBlockingTabOfFileGame", () => {
    test("names the first blocking tab of that file game and ignores other games", () => {
        const line = tab(3);
        mocks.scanBlockingTabs.mockImplementation((tabs: Tab[]) =>
            tabs.map((candidate) => ({ value: candidate.value, name: candidate.name })),
        );
        expect(firstBlockingTabOfFileGame([tab(4), line], handle, 3)).toEqual({
            value: "tab-3",
            name: "Game",
        });
        expect(mocks.scanBlockingTabs).toHaveBeenLastCalledWith([line]);
    });
});

/** A one-line tree of `moves` (SAN) from `fen`, or the standard position. */
function line(moves: string[], fen?: string): TreeState {
    const tree = defaultTree(fen);
    const [pos] = positionFromFen(tree.root.fen);
    if (!pos) throw new Error("bad fixture FEN");
    let parent: TreeNode = tree.root;
    for (const text of moves) {
        const move = parseSanOrUci(pos, text);
        if (!move) throw new Error(`illegal fixture move ${text}`);
        const san = makeSan(pos, move);
        pos.play(move);
        const child = createNode({
            fen: makeFen(pos.toSetup()),
            move,
            san,
            halfMoves: parent.halfMoves + 1,
        });
        parent.children.push(child);
        parent = child;
    }
    return tree;
}

describe("addLinesToFileGame", () => {
    const read = { pgn: "target pgn", stamp: "s1", revision: "r1", present: true, omission: null };
    let target: TreeState;

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.mergerOverride = null;
        mocks.scanBlockingTabs.mockReturnValue([]);
        target = line(["e4", "e5", "Nf3"]);
        target.headers = { ...target.headers, orientation: "white" };
        mocks.readFileGame.mockResolvedValue(read);
        mocks.parsePGNWithLossReport.mockImplementation(async () => ({ tree: target, losses: [] }));
        mocks.writeFileGame.mockResolvedValue({ stamp: "s2", revision: "r2" });
    });

    const run = (
        source: TreeState,
        getTabs: () => readonly Tab[] = () => [],
        signal?: AbortSignal,
    ) => addLinesToFileGame({ getTabs, handle, gameNumber: 2, source, signal });

    test("success merges the source and writes with the stamp and revision it read", async () => {
        const outcome = await run(line(["e4", "c5", "Nf3"]));
        expect(outcome).toEqual({ status: "added", added: 2 });
        expect(mocks.readFileGame).toHaveBeenCalledWith(handle, 2, undefined);
        expect(mocks.writeFileGame).toHaveBeenCalledExactlyOnceWith(
            handle,
            2,
            expect.stringMatching(/1\. e4 e5\s+\(1\.\.\. c5\s+2\. Nf3\) 2\. Nf3/),
            { kind: "gameAtRevision", stamp: "s1", revision: "r1" },
        );
    });

    // No "for review" marks on add-lines (2026-12-02): every own reply counts in practice.
    test("an own reply that differs is added beside the existing one without a mark", async () => {
        const outcome = await run(line(["e4", "e5", "Bc4"]));
        expect(outcome).toEqual({ status: "added", added: 1 });
        expect(mocks.writeFileGame.mock.calls[0][2]).toMatch(/2\. Nf3\s+\(2\. Bc4\s*\)/);
        expect(mocks.writeFileGame.mock.calls[0][2]).not.toContain("[%crreview]");
    });

    test("an open tab of the target that blocks refuses before anything is read", async () => {
        const open = tab(2);
        mocks.scanBlockingTabs.mockImplementation((tabs: Tab[]) =>
            tabs.map((candidate) => ({
                value: candidate.value,
                name: candidate.name,
                uninspectable: false,
            })),
        );
        const outcome = await run(line(["e4", "c5"]), () => [tab(3), open]);
        expect(outcome).toEqual({
            status: "blocked",
            tab: { value: "tab-2", name: "Game", uninspectable: false },
        });
        // The tabs asked about are the target game's own.
        expect(mocks.scanBlockingTabs).toHaveBeenCalledWith([open]);
        expect(mocks.readFileGame).not.toHaveBeenCalled();
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test("a tab of the target that starts blocking after the read still refuses the write", async () => {
        const open = tab(2);
        mocks.scanBlockingTabs
            .mockReturnValueOnce([])
            .mockReturnValueOnce([{ value: "tab-2", name: "Game", uninspectable: false }]);
        const outcome = await run(line(["e4", "c5"]), () => [open]);
        expect(outcome.status).toBe("blocked");
        expect(mocks.readFileGame).toHaveBeenCalledOnce();
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test.each([
        ["a missing game", { ...read, present: false }, "missing"],
        ["a game omitted as too large", { ...read, omission: "tooLarge" }, "too-large"],
    ])("%s refuses and writes nothing", async (_label, answer, status) => {
        mocks.readFileGame.mockResolvedValue(answer);
        expect(await run(line(["e4", "c5"]))).toEqual({ status });
        expect(mocks.parsePGNWithLossReport).not.toHaveBeenCalled();
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test.each(["missing-resource", "invalid-input"])(
        "a read refused as %s means the game is missing",
        async (category) => {
            mocks.readFileGame.mockRejectedValueOnce({
                tag: "backend-error",
                category,
                message: "gone",
            });
            expect(await run(line(["e4", "c5"]))).toEqual({ status: "missing" });
            expect(mocks.writeFileGame).not.toHaveBeenCalled();
        },
    );

    test("a read over the read limit is too large; other read failures are thrown", async () => {
        mocks.readFileGame.mockRejectedValueOnce({
            tag: "backend-error",
            category: "resource-limit",
            message: "big",
        });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "too-large" });
        mocks.readFileGame.mockRejectedValueOnce({
            tag: "backend-error",
            category: "permission",
            message: "no",
        });
        await expect(run(line(["e4", "c5"]))).rejects.toMatchObject({ category: "permission" });
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test("a lossy target refuses and writes nothing", async () => {
        mocks.parsePGNWithLossReport.mockResolvedValue({ tree: target, losses: ["%unknown"] });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "lossy" });
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test("a bound refusal while merging or when finishing writes nothing", async () => {
        mocks.mergerOverride = () => ({ add: () => "max-nodes", finish: vi.fn() });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "refused", reason: "max-nodes" });
        mocks.mergerOverride = () => ({
            add: () => null,
            finish: () => ({ ok: false, reason: "max-bytes", message: "too big" }),
        });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "refused", reason: "max-bytes" });
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test("a start position that does not occur in the target writes nothing", async () => {
        const custom = "4k3/8/8/8/8/8/8/4K2R w K - 0 1";
        expect(await run(line(["Kf1"], custom))).toEqual({ status: "unplaced" });
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test("a start position deeper in the target attaches there", async () => {
        const afterE4 = target.root.children[0].fen;
        expect(await run(line(["c5"], afterE4))).toEqual({
            status: "added",
            added: 1,
        });
    });

    test("nothing new writes nothing", async () => {
        expect(await run(line(["e4", "e5"]))).toEqual({ status: "nothing-new" });
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test("a target changed since the read is stale", async () => {
        mocks.writeFileGame.mockRejectedValue({
            tag: "backend-error",
            category: "stale-game",
            message: "stale",
        });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "stale" });
    });

    test("a write that finds the game index past the file's end is stale", async () => {
        mocks.writeFileGame.mockRejectedValue({
            tag: "backend-error",
            category: "invalid-input",
            message: "out of bounds",
        });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "stale" });
    });

    test("a write into a file that is gone is missing; other write failures are thrown", async () => {
        mocks.writeFileGame.mockRejectedValueOnce({
            tag: "backend-error",
            category: "missing-resource",
            message: "gone",
        });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "missing" });
        mocks.writeFileGame.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "disk",
        });
        await expect(run(line(["e4", "c5"]))).rejects.toMatchObject({ category: "io" });
    });

    test("a write refused at the native size limit is the byte bound", async () => {
        mocks.writeFileGame.mockRejectedValue({
            tag: "backend-error",
            category: "resource-limit",
            message: "replacement PGN exceeds 10 MiB",
        });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "refused", reason: "max-bytes" });
    });

    test("a Black repertoire adds a differing Black reply and a new White move alike, unmarked", async () => {
        target = line(["e4", "e5", "Nf3"]);
        target.headers = { ...target.headers, orientation: "black" };
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "added", added: 1 });
        expect(mocks.writeFileGame.mock.calls[0][2]).toMatch(/\(1\.\.\. c5\s*\)/);
        mocks.writeFileGame.mockClear();
        expect(await run(line(["d4"]))).toEqual({ status: "added", added: 1 });
        expect(mocks.writeFileGame.mock.calls[0][2]).not.toContain("[%crreview]");
    });

    test("an unconfirmed write is uncertain", async () => {
        mocks.writeFileGame.mockResolvedValueOnce({ stamp: null, revision: "r2" });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "uncertain" });
        mocks.writeFileGame.mockRejectedValueOnce({
            tag: "backend-error",
            category: "durability",
            message: "fsync",
        });
        expect(await run(line(["e4", "c5"]))).toEqual({ status: "uncertain" });
    });

    test("cancellation before the write throws and writes nothing", async () => {
        const controller = new AbortController();
        mocks.parsePGNWithLossReport.mockImplementation(async () => {
            controller.abort();
            return { tree: target, losses: [] };
        });
        await expect(run(line(["e4", "c5"]), () => [], controller.signal)).rejects.toMatchObject(
            cancellationError(),
        );
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });
});
