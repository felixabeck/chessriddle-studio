import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import type { FileWorkspaceHandle, WriteStamp } from "@/bindings";
import { parseSanOrUci, positionFromFen } from "@/utils/chessops";
import type { Tab } from "@/utils/tabs";
import { createNode, defaultTree, type TreeNode, type TreeState } from "@/utils/treeReducer";
import {
    advanceRowsAfterTagWrite,
    appendFileGames,
    certainWriteIdentity,
    deleteFileGames,
    fileGameHasBlockingOpenTab,
    firstBlockingTabOfFile,
    firstBlockingTabOfFileGame,
    FileStructureWriteUncertain,
    runFileStructureWrite,
    writeGamesOrientation,
} from "./fileGameWrite";
import { fileWriteRevision } from "@/platform/fileWrites";
import { getFileFreshness, removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";

const mocks = vi.hoisted(() => ({
    scanBlockingTabs: vi.fn(),
    applyFileBatch: vi.fn(),
    deleteGame: vi.fn(),
    countPgnGames: vi.fn(),
    setGamesOrientation: vi.fn(),
    withFileWrite: vi.fn(),
    document: null as unknown,
}));

vi.mock("@/state/quitGate", () => ({ scanBlockingTabs: mocks.scanBlockingTabs }));
vi.mock("@/platform/tauri", async (original) => {
    const actual = await original<typeof import("@/platform/tauri")>();
    return {
        ...actual,
        tauri: {
            ...actual.tauri,
            deleteGame: mocks.deleteGame,
            countPgnGames: mocks.countPgnGames,
            setGamesOrientation: mocks.setGamesOrientation,
        },
    };
});
vi.mock("@/state/repertoireDocument", async (original) => ({
    ...(await original<typeof import("@/state/repertoireDocument")>()),
    acquireRepertoireDocument: () => ({
        document: async () => mocks.document,
        refresh: async () => mocks.document,
        release: () => undefined,
    }),
}));
vi.mock("@/utils/files", async (original) => {
    const actual = await original<typeof import("@/utils/files")>();
    mocks.withFileWrite.mockImplementation(actual.withFileWrite);
    return {
        ...actual,
        applyFileBatch: mocks.applyFileBatch,
        withFileWrite: mocks.withFileWrite,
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

test("writeGamesOrientation colors all games in one write and tells the file's views once", async () => {
    const colored: FileWorkspaceHandle = { id: { id: "colored" }, kind: "fileWorkspace" };
    const during: number[] = [];
    mocks.setGamesOrientation.mockImplementation(async () => {
        during.push(fileWriteRevision(colored));
    });
    await writeGamesOrientation(colored, new Set([0, 1, 4]), "black");
    expect(mocks.setGamesOrientation).toHaveBeenCalledExactlyOnceWith(colored, [0, 1, 4], "black");
    expect(during).toEqual([0]);
    expect(mocks.withFileWrite).toHaveBeenCalledExactlyOnceWith(colored, expect.any(Function));
    expect(fileWriteRevision(colored)).toBe(1);

    await writeGamesOrientation(colored, [], "black");
    expect(mocks.setGamesOrientation).toHaveBeenCalledOnce();
    expect(fileWriteRevision(colored)).toBe(1);

    const failure = new Error("the write failed");
    mocks.setGamesOrientation.mockRejectedValueOnce(failure);
    await expect(writeGamesOrientation(colored, [0, 1], "black")).rejects.toBe(failure);
    expect(fileWriteRevision(colored)).toBe(2);
});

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
    function harness(dirty: readonly string[], counts: readonly number[] = [3, 3, 3]) {
        let tabs: Tab[] = counts.map(
            (numGames, gameNumber) =>
                ({
                    value: `g${gameNumber}`,
                    name: `Game ${gameNumber + 1}`,
                    type: "analysis",
                    gameOrigin: { kind: "file", file: { handle, numGames }, gameNumber },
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
            unavailableMessage: "gone",
            ...context,
        });

    afterEach(() => {
        for (const id of ["g0", "g1", "g2", "g3"]) removeFileFreshness(id);
        mocks.applyFileBatch.mockReset();
        mocks.deleteGame.mockReset();
        mocks.countPgnGames.mockReset();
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
        mocks.countPgnGames.mockResolvedValue(1);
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

    // A game added in one tab leaves the others with the old count (f-20270102-19).
    test("tabs move with their games and get the real count, whatever count each of them held", async () => {
        mocks.deleteGame.mockResolvedValue(null);
        // Neither count held by a tab, less one: another program added games meanwhile.
        mocks.countPgnGames.mockResolvedValue(5);
        const context = harness([], [4, 4, 3, 4]);
        expect(await run(context, [{ index: 0, stamp: "s0", revision: "r" }])).toEqual({
            status: "deleted",
        });
        expect(mocks.countPgnGames).toHaveBeenCalledExactlyOnceWith(handle);
        const origins = context.getTabs().map((tab) => tab.gameOrigin);
        expect(origins[2]).toMatchObject({ gameNumber: 1, file: { numGames: 5 } });
        expect(origins[3]).toMatchObject({ gameNumber: 2, file: { numGames: 5 } });
        expect(getFileFreshness("g2").state).toBe("unverified");
        // The deleted game's tab is withheld; another game holds its number now.
        expect(origins[0]).toMatchObject({ gameNumber: 0, file: { numGames: 5 } });
        expect(getFileFreshness("g0")).toMatchObject({ state: "unavailable", gameReplaced: true });
    });

    test("tabs are moved and the deleted game's tab is withheld before the file is counted", async () => {
        mocks.deleteGame.mockResolvedValue(null);
        const context = harness([]);
        mocks.countPgnGames.mockImplementation(async () => {
            expect(context.getTabs()[2].gameOrigin).toMatchObject({ gameNumber: 1 });
            expect(getFileFreshness("g1").state).toBe("unavailable");
            // The player acts on the withheld tab meanwhile: its newer state stays.
            setFileFreshness("g1", "verified");
            return 2;
        });
        await run(context, [{ index: 1, stamp: "s1", revision: "r" }]);
        expect(mocks.countPgnGames).toHaveBeenCalledOnce();
        expect(getFileFreshness("g1").state).toBe("verified");
    });

    test("a delete whose file cannot be counted afterwards still succeeds and moves the tabs", async () => {
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        mocks.deleteGame.mockResolvedValue(null);
        mocks.countPgnGames.mockRejectedValue(new Error("unreadable"));
        const context = harness([]);
        expect(await run(context, [{ index: 0, stamp: "s0", revision: "r" }])).toEqual({
            status: "deleted",
        });
        expect(context.getTabs()[2].gameOrigin).toMatchObject({
            gameNumber: 1,
            file: { numGames: 3 },
        });
        expect(getFileFreshness("g2").state).toBe("unverified");
        expect(getFileFreshness("g0")).toMatchObject({ state: "unavailable", gameReplaced: false });
        expect(logged).toHaveBeenCalledOnce();
        logged.mockRestore();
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
        const two = [
            { index: 0, stamp: "s0", revision: "r" },
            { index: 1, stamp: "s1", revision: "r" },
        ];
        expect(await run(harness([]), two)).toEqual({
            status: "refused",
            refusal: { game: 1, reason: "severalGames" },
        });
        mocks.applyFileBatch.mockRejectedValueOnce({
            tag: "backend-error",
            category: "stale-game",
            message: "stale",
        });
        expect(await run(harness([]), two)).toEqual({ status: "stale" });
    });

    test("one game goes through the single-game delete, pinned to its revision", async () => {
        mocks.deleteGame.mockResolvedValueOnce(null);
        mocks.countPgnGames.mockResolvedValue(2);
        const context = harness([]);
        expect(await run(context, [{ index: 1, stamp: "s1", revision: "r" }])).toEqual({
            status: "deleted",
        });
        expect(mocks.deleteGame).toHaveBeenCalledExactlyOnceWith(handle, 1, "s1", "r");
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
        expect(context.getTabs().find((tab) => tab.value === "g2")?.gameOrigin).toMatchObject({
            gameNumber: 1,
            file: { numGames: 2 },
        });
        mocks.deleteGame.mockRejectedValueOnce({
            tag: "backend-error",
            category: "stale-game",
            message: "stale",
        });
        expect(await run(harness([]), [{ index: 1, stamp: "s1", revision: "r" }])).toEqual({
            status: "stale",
        });
        mocks.deleteGame.mockRejectedValueOnce({
            tag: "backend-error",
            category: "invalid-input",
            message: "two games",
            pgnBatch: { game: 1, reason: "severalGames" },
        });
        expect(await run(harness([]), [{ index: 1, stamp: "s1", revision: "r" }])).toEqual({
            status: "refused",
            refusal: { game: 1, reason: "severalGames" },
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

describe("appendFileGames (f-20261212-07)", () => {
    type Ready = Extract<RepertoireDocument, { status: "ready" }>;
    const colored = (moves: string[], color: "white" | "black", fen?: string) => {
        const tree = line(moves, fen);
        tree.headers = { ...tree.headers, orientation: color };
        return tree;
    };
    const fileOf = (trees: TreeState[], extra: Partial<Ready> = {}): Ready => ({
        ...buildDocument(
            "r1",
            trees.map((tree, index) => ({
                index,
                stamp: `s${index}`,
                parsed: { tree, losses: [] },
            })),
            null,
            trees.length,
            1000,
        ),
        ...extra,
    });
    function harness(document: RepertoireDocument, dirty: readonly string[] = []) {
        mocks.document = document;
        let tabs: Tab[] = [
            ...[0, 1, 2].map(
                (gameNumber) =>
                    ({
                        value: `g${gameNumber}`,
                        name: `Game ${gameNumber + 1}`,
                        type: "analysis",
                        gameOrigin: { kind: "file", file: { handle, numGames: 3 }, gameNumber },
                    }) as unknown as Tab,
            ),
            {
                value: "tree",
                name: "Repertoire",
                type: "analysis",
                gameOrigin: { kind: "repertoireTree", file: { handle, numGames: 3 } },
            } as unknown as Tab,
        ];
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
        games: TreeState[] | ((document: Ready) => TreeState[]),
        signal?: AbortSignal,
    ) =>
        appendFileGames({
            handle,
            games: typeof games === "function" ? games : () => games,
            unavailableMessage: "gone",
            signal,
            ...context,
        });

    beforeEach(() => {
        mocks.applyFileBatch.mockReset();
        mocks.applyFileBatch.mockResolvedValue({ revision: "r2", stamps: [] });
    });
    afterEach(() => {
        for (const id of ["g0", "g1", "g2", "tree"]) removeFileFreshness(id);
    });

    test("games are appended in one batch pinned to the read revision, judged on the file they make", async () => {
        const context = harness(fileOf([colored(["e4", "e5"], "white")]));
        const outcome = await run(context, [
            colored(["d4", "d5"], "black"),
            colored(["c4", "e5"], "black"),
        ]);
        // Two black games outvote the white one: the tree turns black and holds both.
        expect(outcome).toEqual({
            status: "added",
            first: 1,
            outside: { color: 0, start: 0, unusable: 0 },
            noTree: null,
        });
        expect(mocks.applyFileBatch).toHaveBeenCalledExactlyOnceWith(handle, "r1", {
            replace: [],
            delete: [],
            append: [expect.stringContaining("1. d4 d5"), expect.stringContaining("1. c4 e5")],
        });
    });

    test("a game of the other colour is reported outside the tree", async () => {
        const white = colored(["e4", "e5"], "white");
        const context = harness(fileOf([white, white, white]));
        const outcome = await run(context, [colored(["d4", "d5"], "black")]);
        expect(outcome).toMatchObject({
            status: "added",
            outside: { color: 1, start: 0, unusable: 0 },
        });
    });

    test("a standard-start game joins a file whose only game starts elsewhere", async () => {
        const later = colored(
            ["e5"],
            "white",
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        );
        const context = harness(fileOf([later]));
        const outcome = await run(context, [colored(["d4"], "white")]);
        // The tree now starts from the standard position; the older game is outside, the new one in.
        expect(outcome).toMatchObject({ status: "added", outside: { color: 0, start: 0 } });
    });

    test("the file's tree tab or its last game's tab with unsaved work refuses; another game's tab does not", async () => {
        const games = [0, 1, 2].map(() => colored(["e4"], "white"));
        expect(await run(harness(fileOf(games), ["tree"]), [line(["d4"])])).toEqual({
            status: "blocked",
            tab: { value: "tree", name: "Repertoire" },
        });
        expect(await run(harness(fileOf(games), ["g2"]), [line(["d4"])])).toEqual({
            status: "blocked",
            tab: { value: "g2", name: "Game 3" },
        });
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
        expect(await run(harness(fileOf(games), ["g0"]), [line(["d4"])])).toMatchObject({
            status: "added",
        });
    });

    test("bounds refuse without a write", async () => {
        const one = [colored(["e4"], "white")];
        expect(
            await run(harness(fileOf(one, { gameCount: 1999 })), [line(["d4"]), line(["c4"])]),
        ).toEqual({ status: "bound", bound: "games" });
        expect(
            await run(harness(fileOf(one, { bytes: 32 * 1024 * 1024 - 10 })), [line(["d4"])]),
        ).toEqual({ status: "bound", bound: "bytes" });
        expect(await run(harness(fileOf(one, { complete: false })), [line(["d4"])])).toEqual({
            status: "bound",
            bound: "incomplete",
        });
        const long = line(["d4"]);
        long.root.children[0].comment = "x".repeat(1024 * 1024);
        expect(await run(harness(fileOf(one)), [long])).toEqual({
            status: "bound",
            bound: "line-bytes",
        });
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
    });

    test("a game from another start position is reported outside; games from two other starts leave no tree", async () => {
        const later = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const other = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";
        expect(
            await run(harness(fileOf([colored(["e4"], "white")])), [
                colored(["e5"], "white", later),
            ]),
        ).toMatchObject({ status: "added", outside: { color: 0, start: 1 }, noTree: null });
        expect(
            await run(harness(fileOf([colored(["e5"], "white", later)])), [
                colored(["d5"], "white", other),
            ]),
        ).toMatchObject({ status: "added", noTree: "starts" });
    });

    test("a game over 10 MiB, and a tree over its depth, refuse without a write", async () => {
        const one = [colored(["e4"], "white")];
        const large = line(["d4"]);
        // Many comments, so no line passes the line bound before the game passes its own.
        large.root.children[0].comment = Array.from({ length: 11 }, () =>
            "x".repeat(1024 * 1024 - 64),
        ).join("\n");
        expect(await run(harness(fileOf(one)), [large])).toEqual({
            status: "bound",
            bound: "game-bytes",
        });
        const shuffle = ["Nf3", "Nf6", "Ng1", "Ng8"];
        const deep = line(Array.from({ length: 2052 }, (_, ply) => shuffle[ply % 4]));
        expect(await run(harness(fileOf(one)), [deep])).toEqual({
            status: "bound",
            bound: "max-depth",
        });
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
    });

    test("the games are taken from the fresh document; nothing to add writes nothing", async () => {
        const black = colored(["e4", "c5"], "black");
        const seen: string[] = [];
        await run(harness(fileOf([black])), (document) => {
            seen.push(document.color);
            return [];
        });
        expect(seen).toEqual(["black"]);
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
    });

    test("a cancelled append writes nothing; an uncertain one is reported, never retried", async () => {
        const controller = new AbortController();
        controller.abort();
        expect(
            await run(harness(fileOf([line(["e4"])])), [line(["d4"])], controller.signal),
        ).toEqual({ status: "cancelled" });
        expect(mocks.applyFileBatch).not.toHaveBeenCalled();
        mocks.applyFileBatch.mockRejectedValueOnce({
            tag: "backend-error",
            category: "durability",
            message: "fsync",
        });
        expect(await run(harness(fileOf([line(["e4"])])), [line(["d4"])])).toMatchObject({
            status: "uncertain",
        });
        expect(mocks.applyFileBatch).toHaveBeenCalledOnce();
    });

    test("the file's open views read it again once it may have changed, not after a refusal", async () => {
        const revision = () => fileWriteRevision(handle);
        const append = () => run(harness(fileOf([line(["e4"])])), [line(["d4"])]);
        let before = revision();
        expect(await append()).toMatchObject({ status: "added" });
        expect(revision()).toBe(before + 1);

        before = revision();
        mocks.applyFileBatch.mockRejectedValueOnce({
            tag: "backend-error",
            category: "durability",
            message: "fsync",
        });
        expect(await append()).toMatchObject({ status: "uncertain" });
        expect(revision()).toBe(before + 1);

        before = revision();
        mocks.applyFileBatch.mockRejectedValueOnce({
            tag: "backend-error",
            category: "stale-game",
            message: "changed",
        });
        expect(await append()).toEqual({ status: "stale" });
        mocks.applyFileBatch.mockRejectedValueOnce(new Error("disk"));
        await expect(append()).rejects.toThrow("disk");
        expect(revision()).toBe(before);
    });

    test("an unreadable file is unavailable", async () => {
        const error = { category: "io", message: "gone" } as never;
        expect(await run(harness({ status: "unavailable", error }), [line(["d4"])])).toEqual({
            status: "unavailable",
            error,
        });
    });
});
