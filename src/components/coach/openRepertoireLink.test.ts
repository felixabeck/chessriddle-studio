import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PersonalRepertoireLink } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { activeTabAtom, fileWorkspaceAtom, focusLandingFamily, tabsAtom } from "@/state/atoms";
import { openedInBackgroundAtom } from "@/state/openedInBackground";
import type { IndexedRepertoireFile, RepertoireSnapshot } from "@/state/repertoireIndex";
import type { Tab } from "@/utils/tabs";
import { defaultTree, getBoardState, type TreeNode } from "@/utils/treeReducer";
import { openRepertoireLink } from "./openRepertoireLink";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));

const index = vi.hoisted(() => ({
    refreshRepertoireIndex: vi.fn(),
    readRepertoireIndex: vi.fn(),
}));
vi.mock("@/state/repertoireIndex", async (original) => ({
    ...(await original<typeof import("@/state/repertoireIndex")>()),
    ...index,
}));

const tabTree = vi.hoisted(() => ({ currentTabTreeState: vi.fn() }));
vi.mock("@/utils/tabTree", async (original) => ({
    ...(await original<typeof import("@/utils/tabTree")>()),
    ...tabTree,
}));

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_D4 = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";
const AFTER_D4_F5 = "rnbqkbnr/ppppp1pp/8/5p2/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2";

/** A chapter of 1. d4 f5, with `before` other first moves ahead of it. */
function chapter(number: number, white: string, before = 0) {
    const others = Array.from({ length: before }, (_, at) => ({
        boardState: `other-${at}`,
        parent: 0,
        san: "a3",
        path: [at],
        halfMoves: 1,
        hasContinuation: false,
    }));
    return {
        chapter: number - 1,
        headers: { white, orientation: "black" },
        nodes: [
            { boardState: getBoardState(START), parent: -1, san: null, path: [], halfMoves: 0 },
            ...others,
            {
                boardState: getBoardState(AFTER_D4),
                parent: 0,
                san: "d4",
                path: [before],
                halfMoves: 1,
            },
            {
                boardState: getBoardState(AFTER_D4_F5),
                parent: before + 1,
                san: "f5",
                path: [before, 0],
                halfMoves: 2,
            },
        ],
    } as unknown as IndexedRepertoireFile["chapters"][number];
}

function file(key: string, name: string, chapters = [chapter(1, "Dutch")], partial = false) {
    const metadata = {
        type: "file",
        handle: { id: { id: key }, kind: "fileWorkspace" },
        name,
        numGames: chapters.length,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
    } as FileMetadata;
    return { workspaceKey: key, file: metadata, label: name, path: name, chapters, partial };
}

/** A "Holland" beside a namesake: labelled with its folder. */
function inFolder(key: string, folder: string): IndexedRepertoireFile {
    const path = `${folder} / Holland`;
    return { ...file(key, "Holland"), label: path, path };
}

function show(files: IndexedRepertoireFile[], partial = false) {
    const snapshot: RepertoireSnapshot = {
        files,
        partial,
        partialReason: partial ? "bound-reached" : null,
        signature: "read-1",
    };
    index.readRepertoireIndex.mockReturnValue(snapshot);
}

const link = (number = 1, title = "Dutch", line = ["d4", "f5"]): PersonalRepertoireLink => ({
    fileKey: "f1",
    fileName: "Holland",
    chapter: {
        number,
        title,
        line,
        path: line.map(() => 0),
        halfMoves: line.length,
        fen: line.length ? AFTER_D4_F5 : START,
        orientation: "black",
    },
});

const GAME_TAB: Tab = {
    value: "game",
    name: "Game",
    type: "analysis",
    gameOrigin: { kind: "none" },
};

function harness(tabs: Tab[] = [GAME_TAB]) {
    const store = createStore();
    store.set(fileWorkspaceAtom, { id: { id: "ws" }, kind: "fileWorkspace" });
    store.set(tabsAtom, tabs, "game");
    const openFile = vi.fn(async () => "opened");
    const navigateToBoard = vi.fn();
    return {
        store,
        openFile,
        navigateToBoard,
        open: (target: PersonalRepertoireLink, signal?: AbortSignal, background?: boolean) =>
            openRepertoireLink(target, {
                store,
                setTabs: vi.fn(),
                navigateToBoard,
                openFile: openFile as never,
                signal,
                background,
            }),
    };
}

/** A tab that shows chapter `number` of the file, with `root` as its unsaved tree. */
function chapterTab(number: number, root: TreeNode): Tab {
    tabTree.currentTabTreeState.mockReturnValue({ root });
    return {
        value: "chapter",
        name: "Dutch",
        type: "analysis",
        gameOrigin: { kind: "file", file: file("f1", "Holland").file, gameNumber: number - 1 },
    };
}

/** A tree of first moves `sans`; "d4" goes on with 1... f5. */
function tree(sans: string[], start = START): TreeNode {
    const node = (san: string, fen: string, children: TreeNode[] = []) =>
        ({ ...defaultTree(fen).root, san, children }) as TreeNode;
    const root = defaultTree(start).root;
    root.children = sans.map((san) =>
        san === "d4" ? node(san, AFTER_D4, [node("f5", AFTER_D4_F5)]) : node(san, `x ${san} - -`),
    );
    return root;
}

beforeEach(() => {
    vi.resetAllMocks();
    index.refreshRepertoireIndex.mockResolvedValue(undefined);
});

describe("openRepertoireLink", () => {
    test("opens the chapter in its own tab at the position", async () => {
        show([file("f1", "Holland", [chapter(1, "Dutch", 2)])]);
        const { open, openFile, store, navigateToBoard } = harness();
        expect(await open(link())).toEqual({ status: "opened", tabId: "opened" });
        expect(openFile).toHaveBeenCalledWith(
            expect.objectContaining({ name: "Holland" }),
            expect.anything(),
            expect.objectContaining({ gameNumber: 0 }),
        );
        expect(store.get(focusLandingFamily("opened"))).toEqual({
            path: [2, 0],
            boardState: getBoardState(AFTER_D4_F5),
        });
        expect(store.get(focusLandingFamily("game"))).toBeNull();
        expect(navigateToBoard).toHaveBeenCalledOnce();
    });

    test("a background open leaves the shown tab and the page, and waits at the position", async () => {
        show([file("f1", "Holland", [chapter(1, "Dutch", 2)])]);
        const { open, openFile, store, navigateToBoard } = harness();
        expect(await open(link(), undefined, true)).toEqual({ status: "opened", tabId: "opened" });
        expect(openFile).toHaveBeenCalledWith(
            expect.objectContaining({ name: "Holland" }),
            expect.anything(),
            expect.objectContaining({
                gameNumber: 0,
                background: true,
                landing: { path: [2, 0], boardState: getBoardState(AFTER_D4_F5) },
            }),
        );
        expect(store.get(focusLandingFamily("opened"))).toMatchObject({ path: [2, 0] });
        expect(store.get(openedInBackgroundAtom).has("opened")).toBe(true);
        expect(store.get(activeTabAtom)).toBe("game");
        expect(navigateToBoard).not.toHaveBeenCalled();
    });

    test("a background open takes the chapter's open tab, and a click then shows it", async () => {
        show([file("f1", "Holland")]);
        const { open, openFile, store, navigateToBoard } = harness([
            GAME_TAB,
            chapterTab(1, tree(["d4"])),
        ]);
        await open(link(), undefined, true);
        expect(store.get(activeTabAtom)).toBe("game");
        expect(store.get(focusLandingFamily("chapter"))).toMatchObject({ path: [0, 0] });
        await open(link());
        expect(store.get(activeTabAtom)).toBe("chapter");
        expect(navigateToBoard).toHaveBeenCalledOnce();
        expect(openFile).not.toHaveBeenCalled();
    });

    test("a click while the background open runs waits for its tab instead of opening a second", async () => {
        show([file("f1", "Holland")]);
        const { open, openFile, store } = harness();
        let finish!: () => void;
        openFile.mockImplementation(
            () =>
                new Promise((resolve) => {
                    finish = () => {
                        store.set(tabsAtom, [GAME_TAB, chapterTab(1, tree(["d4"]))]);
                        resolve("chapter");
                    };
                }),
        );
        const behind = open(link(), undefined, true);
        await vi.waitFor(() => expect(openFile).toHaveBeenCalledOnce());
        const click = open(link());
        await new Promise((resolve) => setTimeout(resolve));
        finish();
        await behind;
        expect(await click).toEqual({ status: "opened", tabId: "chapter" });
        expect(openFile).toHaveBeenCalledOnce();
        expect(store.get(activeTabAtom)).toBe("chapter");
    });

    test("a file link opens the file's tree, without a chapter", async () => {
        show([file("f1", "Holland")]);
        const { open, openFile } = harness();
        await open({ ...link(), chapter: null });
        expect(openFile.mock.calls[0]).toEqual([
            expect.objectContaining({ name: "Holland" }),
            expect.anything(),
            expect.not.objectContaining({ gameNumber: expect.anything() }),
        ]);
    });

    test("a file link reuses the open tab of the file's tree", async () => {
        const holland = file("f1", "Holland");
        show([holland]);
        const { open, openFile, store } = harness([
            GAME_TAB,
            {
                value: "tree",
                name: "Holland",
                type: "analysis",
                gameOrigin: { kind: "repertoireTree", file: holland.file },
            },
        ]);
        expect(await open({ ...link(), chapter: null })).toEqual({
            status: "opened",
            tabId: "tree",
        });
        expect(openFile).not.toHaveBeenCalled();
        expect(store.get(activeTabAtom)).toBe("tree");
    });

    test("a renamed file is found by its key, a replaced one by its name", async () => {
        show([file("f1", "New name")]);
        expect((await harness().open(link())).status).toBe("opened");
        show([file("f9", "Holland")]);
        expect((await harness().open(link())).status).toBe("opened");
    });

    test("a replaced file is found by its label among files of its name", async () => {
        show([inFolder("a", "Black"), inFolder("b", "White")]);
        const { open, openFile } = harness();
        const target = { ...link(), fileName: "White / Holland" };
        expect((await open(target)).status).toBe("opened");
        expect(openFile).toHaveBeenCalledWith(
            expect.objectContaining({ handle: { id: { id: "b" }, kind: "fileWorkspace" } }),
            expect.anything(),
            expect.anything(),
        );
        // A link stored with the bare name can mean either.
        expect((await harness().open(link())).status).toBe("ambiguous");
        show([inFolder("a", "Black")]);
        expect((await harness().open(target)).status).toBe("gone");
        // The namesake is gone, so the file is called by its bare name: its path still tells.
        show([{ ...inFolder("b", "White"), label: "Holland" }]);
        expect((await harness().open(target)).status).toBe("opened");
        // Beside a namesake that is no repertoire, the stored bare name still means this file.
        show([inFolder("b", "White")]);
        expect((await harness().open(link())).status).toBe("opened");
    });

    test.each<[string, IndexedRepertoireFile[], boolean, string]>([
        ["no file", [], false, "gone"],
        ["no file in a partial index", [], true, "incomplete"],
        [
            "two files of the name",
            [inFolder("a", "Black"), inFolder("b", "White")],
            false,
            "ambiguous",
        ],
        ["no chapter plays the moves", [file("f1", "Holland", [])], false, "gone"],
        ["a partly read file", [file("f1", "Holland", [], true)], true, "incomplete"],
        [
            "a renamed chapter beside another that plays the moves",
            [file("f1", "Holland", [chapter(1, "A"), chapter(2, "B")])],
            false,
            "ambiguous",
        ],
        [
            "two chapters of the title, neither at the number",
            [file("f1", "Holland", [chapter(2, "Dutch"), chapter(3, "Dutch")])],
            false,
            "ambiguous",
        ],
    ])("%s opens nothing", async (_, files, partial, status) => {
        show(files, partial);
        const { open, openFile, store, navigateToBoard } = harness();
        expect(await open(link())).toEqual({ status });
        expect(openFile).not.toHaveBeenCalled();
        expect(navigateToBoard).not.toHaveBeenCalled();
        expect(store.get(activeTabAtom)).toBe("game");
    });

    test.each<[string, IndexedRepertoireFile["chapters"][number][], number, number]>([
        ["moved: the title tells", [chapter(1, "Other"), chapter(2, "Dutch")], 1, 1],
        ["renamed: the only one with the moves", [chapter(1, "New title")], 1, 0],
        ["two of one title: the number tells", [chapter(1, "Dutch"), chapter(2, "Dutch")], 2, 1],
    ])("a chapter that was %s", async (_, chapters, number, gameNumber) => {
        show([file("f1", "Holland", chapters)]);
        const { open, openFile } = harness();
        await open(link(number));
        expect(openFile).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            expect.objectContaining({ gameNumber }),
        );
    });

    /** A chapter with a place before 1. d4 f5 that has its position or its moves. */
    function withEarlierPlace(sans: [string, string], boardState: string) {
        const other = chapter(1, "Dutch");
        const [root, first, second] = other.nodes;
        const shifted = [
            { ...first, path: [1], parent: 0 },
            { ...second, path: [1, 0], parent: 3 },
        ];
        const earlier = [
            { ...first, san: sans[0], boardState: "before" },
            { ...second, san: sans[1], boardState },
        ];
        return { ...other, nodes: [root, ...earlier, ...shifted] };
    }

    test.each<[string, [string, string], string, string[], number[], number[]]>([
        // The same position by other moves comes first in the chapter; the old path names neither.
        ["other moves", ["a3", "f5"], getBoardState(AFTER_D4_F5), ["d4", "f5"], [7, 0], [1, 0]],
        // The same moves twice, each place with its own comments.
        ["the same moves", ["d4", "f5"], getBoardState(AFTER_D4_F5), ["d4", "f5"], [1, 0], [1, 0]],
        // Its path is taken by now: the first place that plays the moves.
        ["an old path", ["d4", "f5"], getBoardState(AFTER_D4_F5), ["d4", "f5"], [7, 0], [0, 0]],
        // The same moves to another position, as after an edited start.
        ["another position", ["d4", "f5"], "elsewhere", ["d4", "f5"], [0, 0], [1, 0]],
    ])("keeps the place meant beside one with %s", async (_, sans, state, line, path, landing) => {
        show([file("f1", "Holland", [withEarlierPlace(sans, state)])]);
        const { open, store } = harness();
        const target = link(1, "Dutch", line);
        await open({ ...target, chapter: { ...target.chapter!, path } });
        expect(store.get(focusLandingFamily("opened"))?.path).toEqual(landing);
    });

    test("a failed listing is not known, also with the file known before", async () => {
        const files = [file("f1", "Holland", [])];
        index.readRepertoireIndex.mockReturnValue({
            files,
            partial: true,
            partialReason: "listing-failed",
        });
        expect(await harness().open(link())).toEqual({ status: "incomplete" });
    });

    test("an open tab is reused, and its unsaved edits decide where the place is", async () => {
        show([file("f1", "Holland")]);
        const { open, openFile, store } = harness([GAME_TAB, chapterTab(1, tree(["c4", "d4"]))]);
        expect(await open(link())).toEqual({ status: "opened", tabId: "chapter" });
        expect(openFile).not.toHaveBeenCalled();
        expect(store.get(activeTabAtom)).toBe("chapter");
        // The index has 1. d4 first, the open tab has it second.
        expect(store.get(focusLandingFamily("chapter"))?.path).toEqual([1, 0]);
    });

    test("in an open tab the place meant of two with the same moves is kept", async () => {
        show([file("f1", "Holland", [withEarlierPlace(["d4", "f5"], getBoardState(AFTER_D4_F5))])]);
        const { open, store } = harness([GAME_TAB, chapterTab(1, tree(["d4", "d4"]))]);
        const target = link();
        await open({ ...target, chapter: { ...target.chapter!, path: [1, 0] } });
        expect(store.get(focusLandingFamily("chapter"))?.path).toEqual([1, 0]);
    });

    test.each([
        ["deleted the moves", tree(["c4"])],
        ["changed the start", tree(["d4"], "4k3/8/8/8/8/8/8/4K3 w - - 0 1")],
    ])("an open tab that %s is not switched to", async (name, root) => {
        show([file("f1", "Holland")]);
        const { open, store } = harness([GAME_TAB, chapterTab(1, root)]);
        const target = name === "changed the start" ? link(1, "Dutch", []) : link();
        expect(await open(target)).toEqual({ status: "gone" });
        expect(store.get(activeTabAtom)).toBe("game");
    });

    test("an unsettled index is not known, no library is gone, and a newer click cancels", async () => {
        index.readRepertoireIndex.mockReturnValue(null);
        expect(await harness().open(link())).toEqual({ status: "incomplete" });
        const without = harness();
        without.store.set(fileWorkspaceAtom, null);
        expect(await without.open(link())).toEqual({ status: "gone" });
        show([file("f1", "Holland")]);
        expect(await harness().open(link(), AbortSignal.abort())).toEqual({ status: "cancelled" });
    });
});
