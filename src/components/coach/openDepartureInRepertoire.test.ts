import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import {
    activeTabAtom,
    closingTabsAtom,
    fileWorkspaceAtom,
    focusLandingFamily,
    tabsAtom,
} from "@/state/atoms";
import type {
    IndexedRepertoireChapter,
    IndexedRepertoireFile,
    RepertoireSnapshot,
} from "@/state/repertoireIndex";
import { computeGameContentId } from "@/utils/coach/reviewDocuments";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Tab } from "@/utils/tabs";
import { getBoardState } from "@/utils/treeReducer";
import { findRepertoirePosition, openDepartureInRepertoire } from "./openDepartureInRepertoire";

const native = vi.hoisted(() => ({ lexPgn: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: native }));

const treeTab = vi.hoisted(() => ({ treeLandingOf: vi.fn() }));
vi.mock("@/utils/openTreeTab", () => treeTab);

const index = vi.hoisted(() => ({
    refreshRepertoireIndex: vi.fn(),
    readRepertoireIndex: vi.fn(),
}));
vi.mock("@/state/repertoireIndex", async (original) => ({
    ...(await original<typeof import("@/state/repertoireIndex")>()),
    ...index,
}));

/** The position after 1. e4 e5, before 2. Nf3: where the game below left the repertoire. */
const AFTER_E4_E5 = getBoardState("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2");
const START = getBoardState("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");

const database: DatabaseHandle = { id: { id: "db-1" }, kind: "database" };
const workspace = { id: { id: "workspace-1" }, kind: "fileWorkspace" as const };

function makeGame(): NormalizedGame {
    return {
        id: 42,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        event: "Casual",
        event_id: 1,
        site: "Local",
        site_id: 1,
        date: "2026.11.20",
        time: null,
        round: "1",
        white: "Felix",
        white_id: 1,
        white_elo: null,
        black: "Opponent",
        black_id: 2,
        black_elo: null,
        result: "1-0",
        time_control: null,
        eco: "C20",
        ply_count: 4,
        moves: "1. e4 e5 2. Nf3 Nc6 1-0",
    };
}

function chapter(
    number: number,
    orientation: "white" | "black",
    nodes: { boardState: string; path: number[]; hasContinuation: boolean }[],
): IndexedRepertoireChapter {
    return {
        chapter: number,
        headers: { orientation } as IndexedRepertoireChapter["headers"],
        nodes: nodes.map((node, at) => ({
            ...node,
            parent: at - 1,
            san: at === 0 ? null : "x",
            halfMoves: node.path.length,
        })),
    };
}

function file(name: string, chapters: IndexedRepertoireChapter[]): IndexedRepertoireFile {
    const handle = { id: { id: `file:${name}` }, kind: "fileWorkspace" } as FileMetadata["handle"];
    return {
        workspaceKey: fileWorkspaceKey(handle),
        label: name,
        path: name,
        file: {
            type: "file",
            handle,
            name,
            numGames: 6,
            metadata: { type: "repertoire", tags: [] },
            lastModified: 1,
        },
        chapters,
        partial: false,
    };
}

function snapshot(files: IndexedRepertoireFile[], partial = false): RepertoireSnapshot {
    return { files, partial, partialReason: partial ? "bound-reached" : null, signature: "read-1" };
}

/** A white chapter that plays 1. e4 e5 2. Nf3: it has the position and goes on from it. */
const whiteLine = (number: number) =>
    chapter(number, "white", [
        { boardState: START, path: [], hasContinuation: true },
        { boardState: AFTER_E4_E5, path: [0, 0], hasContinuation: true },
    ]);

describe("findRepertoirePosition", () => {
    test("finds the chapter of the side that plays the move, with the path to land on", () => {
        const found = findRepertoirePosition(
            snapshot([file("e4.pgn", [whiteLine(2)])]),
            AFTER_E4_E5,
            "white",
            "e4.pgn",
        );
        expect(found?.file.file.name).toBe("e4.pgn");
        expect(found?.chapter).toBe(2);
        expect(found?.landing).toEqual({ path: [0, 0], boardState: AFTER_E4_E5 });
    });

    test("a chapter of the other colour does not count", () => {
        const black = chapter(0, "black", [
            { boardState: AFTER_E4_E5, path: [0, 0], hasContinuation: true },
        ]);
        expect(
            findRepertoirePosition(snapshot([file("e4.pgn", [black])]), AFTER_E4_E5, "white", ""),
        ).toBeNull();
    });

    test("a chapter without a colour counts with its repertoire's colour (f-20261212-08, O2)", () => {
        const black = (number: number) =>
            chapter(number, "black", [{ boardState: START, path: [], hasContinuation: true }]);
        const uncoloured = { ...whiteLine(4), headers: {} as IndexedRepertoireChapter["headers"] };
        const repertoire = snapshot([file("Black.pgn", [black(0), black(1), uncoloured])]);
        expect(findRepertoirePosition(repertoire, AFTER_E4_E5, "black", "")?.chapter).toBe(4);
        expect(findRepertoirePosition(repertoire, AFTER_E4_E5, "white", "")).toBeNull();
    });

    test("the file the review named wins over a place another file goes on from", () => {
        const lineEnd = chapter(3, "white", [
            { boardState: AFTER_E4_E5, path: [0, 0], hasContinuation: false },
        ]);
        const files = [file("other.pgn", [whiteLine(0)]), file("e4.pgn", [lineEnd])];
        const found = findRepertoirePosition(snapshot(files), AFTER_E4_E5, "white", "e4.pgn");
        expect(found?.file.file.name).toBe("e4.pgn");
        expect(found?.chapter).toBe(3);
    });

    test("among files of one name the label the review stored decides, an older bare name fits each", () => {
        const labelled = (folder: string, number: number) => ({
            ...file(`${folder}/e4.pgn`, [whiteLine(number)]),
            label: `${folder} / e4.pgn`,
            path: `${folder} / e4.pgn`,
        });
        const files = [labelled("A", 0), labelled("B", 1)].map((entry) => ({
            ...entry,
            file: { ...entry.file, name: "e4.pgn" },
        }));
        const chapterFor = (repertoire: IndexedRepertoireFile[], name: string) =>
            findRepertoirePosition(snapshot(repertoire), AFTER_E4_E5, "white", name)?.chapter;
        expect(chapterFor(files, "B / e4.pgn")).toBe(1);
        // The file in the Library's root is called by its bare name, also beside a namesake.
        expect(chapterFor([...files, file("e4.pgn", [whiteLine(5)])], "e4.pgn")).toBe(5);
        // Its namesake is gone since the review: the path still tells the file.
        const alone = { ...files[1], label: "e4.pgn" };
        expect(chapterFor([file("other.pgn", [whiteLine(7)]), alone], "B / e4.pgn")).toBe(1);
        expect(chapterFor([file("other.pgn", [whiteLine(7)]), ...files], "e4.pgn")).toBe(0);
    });

    test("within the named file, or without it, a place the chapter goes on from wins", () => {
        const lineEnd = chapter(0, "white", [
            { boardState: AFTER_E4_E5, path: [0, 0], hasContinuation: false },
        ]);
        const files = [file("e4.pgn", [lineEnd, whiteLine(5)])];
        expect(
            findRepertoirePosition(snapshot(files), AFTER_E4_E5, "white", "e4.pgn")?.chapter,
        ).toBe(5);
        expect(
            findRepertoirePosition(snapshot(files), AFTER_E4_E5, "white", "gone.pgn")?.chapter,
        ).toBe(5);
    });
});

describe("openDepartureInRepertoire", () => {
    beforeEach(() => {
        native.lexPgn.mockReset().mockResolvedValue([
            { type: "San", value: "e4" },
            { type: "San", value: "e5" },
            { type: "San", value: "Nf3" },
            { type: "San", value: "Nc6" },
            { type: "Outcome", value: "1-0" },
        ]);
        index.refreshRepertoireIndex.mockReset().mockResolvedValue(undefined);
        index.readRepertoireIndex.mockReset();
        // By default the merged tree does not hold the position: the game that holds it opens.
        treeTab.treeLandingOf.mockReset().mockResolvedValue(null);
    });

    async function open(
        store: ReturnType<typeof createStore>,
        options: {
            ply?: number;
            signal?: AbortSignal;
            fileName?: string;
            background?: boolean;
        } = {},
    ) {
        const game = makeGame();
        const openFile = vi.fn().mockResolvedValue("tab-rep");
        const navigateToBoard = vi.fn();
        const result = await openDepartureInRepertoire(
            {
                game: {
                    sourceId: "database:my.db3",
                    contentId: await computeGameContentId(game),
                    rowNumberHint: 42,
                    ply: options.ply ?? 3,
                },
                fileName: options.fileName ?? "e4.pgn",
            },
            {
                resolveDatabase: async () => ({ database }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                requestReviewerPass: vi.fn(),
                setTabs: vi.fn(),
                store,
                navigateToBoard,
                openFile,
                background: options.background,
                ...(options.signal ? { signal: options.signal } : {}),
            },
        );
        return { result, openFile, navigateToBoard };
    }

    function storeWithWorkspace() {
        const store = createStore();
        store.set(fileWorkspaceAtom, workspace);
        return store;
    }

    test("a background open stores the position with the tab and stays on the page", async () => {
        index.readRepertoireIndex.mockReturnValue(snapshot([file("e4.pgn", [whiteLine(1)])]));
        const { result, openFile, navigateToBoard } = await open(storeWithWorkspace(), {
            background: true,
        });
        expect(result).toEqual({ status: "opened", tabId: "tab-rep" });
        expect(openFile.mock.calls[0][2]).toMatchObject({
            background: true,
            landing: { path: [0, 0], boardState: AFTER_E4_E5 },
        });
        expect(navigateToBoard).not.toHaveBeenCalled();
    });

    test("opens the chapter at the position, read from the stored game", async () => {
        const e4 = file("e4.pgn", [whiteLine(1)]);
        index.readRepertoireIndex.mockReturnValue(snapshot([e4]));
        const store = storeWithWorkspace();
        const { result, openFile, navigateToBoard } = await open(store);
        expect(result).toEqual({ status: "opened", tabId: "tab-rep" });
        expect(index.refreshRepertoireIndex).toHaveBeenCalledWith(workspace);
        expect(openFile).toHaveBeenCalledWith(
            e4.file,
            expect.any(Function),
            expect.objectContaining({ gameNumber: 1, store }),
        );
        expect(store.get(focusLandingFamily("tab-rep"))).toEqual({
            path: [0, 0],
            boardState: AFTER_E4_E5,
        });
        expect(navigateToBoard).toHaveBeenCalledOnce();
    });

    test("a position of the merged tree opens the file's tree tab there (C6)", async () => {
        const e4 = file("e4.pgn", [whiteLine(1)]);
        index.readRepertoireIndex.mockReturnValue(snapshot([e4]));
        const landing = { path: [0, 0, 0], boardState: AFTER_E4_E5 };
        treeTab.treeLandingOf.mockResolvedValue(landing);
        const store = storeWithWorkspace();
        const { result, openFile } = await open(store);
        expect(result).toEqual({ status: "opened", tabId: "tab-rep" });
        expect(treeTab.treeLandingOf).toHaveBeenCalledWith(e4.file, AFTER_E4_E5, "white");
        expect(openFile).toHaveBeenCalledWith(
            e4.file,
            expect.any(Function),
            expect.not.objectContaining({ gameNumber: expect.anything() }),
        );
        expect(store.get(focusLandingFamily("tab-rep"))).toEqual(landing);

        // A tree tab already open is activated and lands there.
        const tree: Tab = {
            value: "tab-tree",
            name: "e4",
            type: "analysis",
            gameOrigin: { kind: "repertoireTree", file: e4.file },
        };
        store.set(tabsAtom, [tree], "tab-tree");
        const again = await open(store);
        expect(again.result).toEqual({ status: "opened", tabId: "tab-tree" });
        expect(again.openFile).not.toHaveBeenCalled();
        expect(store.get(focusLandingFamily("tab-tree"))).toEqual(landing);
    });

    test("a tree that cannot be looked up shows the game that holds the position", async () => {
        const e4 = file("e4.pgn", [whiteLine(1)]);
        index.readRepertoireIndex.mockReturnValue(snapshot([e4]));
        treeTab.treeLandingOf.mockRejectedValue(new Error("chunk failed"));
        const { result, openFile } = await open(storeWithWorkspace());
        expect(result).toEqual({ status: "opened", tabId: "tab-rep" });
        expect(openFile).toHaveBeenCalledWith(
            e4.file,
            expect.any(Function),
            expect.objectContaining({ gameNumber: 1 }),
        );
    });

    test("a departure of the side the repertoire does not play opens the game that holds it", async () => {
        // Two black chapters make the file a Black repertoire; the white departure is in chapter 1.
        const blackLine = (number: number) =>
            chapter(number, "black", [{ boardState: START, path: [], hasContinuation: true }]);
        const mixed = file("e4.pgn", [whiteLine(1), blackLine(2), blackLine(3)]);
        index.readRepertoireIndex.mockReturnValue(snapshot([mixed]));
        const { result, openFile } = await open(storeWithWorkspace());
        expect(result).toEqual({ status: "opened", tabId: "tab-rep" });
        expect(treeTab.treeLandingOf).not.toHaveBeenCalled();
        expect(openFile).toHaveBeenCalledWith(
            mixed.file,
            expect.any(Function),
            expect.objectContaining({ gameNumber: 1 }),
        );
    });

    test("a chapter already open in a tab becomes active and lands there", async () => {
        const e4 = file("e4.pgn", [whiteLine(1)]);
        index.readRepertoireIndex.mockReturnValue(snapshot([e4]));
        const store = storeWithWorkspace();
        const chapterTab: Tab = {
            value: "tab-chapter",
            name: "e4",
            type: "analysis",
            gameOrigin: { kind: "file", file: e4.file, gameNumber: 1 },
        };
        const otherTab: Tab = {
            value: "tab-other",
            name: "New",
            type: "new",
            gameOrigin: { kind: "none" },
        };
        store.set(tabsAtom, [chapterTab, otherTab], "tab-other");
        expect(store.get(activeTabAtom)).toBe("tab-other");
        const { result, openFile, navigateToBoard } = await open(store);
        expect(result).toEqual({ status: "opened", tabId: "tab-chapter" });
        expect(openFile).not.toHaveBeenCalled();
        expect(navigateToBoard).toHaveBeenCalledOnce();
        expect(store.get(activeTabAtom)).toBe("tab-chapter");
        expect(store.get(focusLandingFamily("tab-chapter"))).toEqual({
            path: [0, 0],
            boardState: AFTER_E4_E5,
        });
    });

    test("a position the repertoire no longer has opens nothing", async () => {
        index.readRepertoireIndex.mockReturnValue(snapshot([file("e4.pgn", [])]));
        const { result, openFile } = await open(storeWithWorkspace());
        expect(result).toEqual({ status: "not-in-repertoire", partial: false });
        expect(openFile).not.toHaveBeenCalled();
    });

    test("not found in a partly read repertoire says so", async () => {
        index.readRepertoireIndex.mockReturnValue(snapshot([file("e4.pgn", [])], true));
        expect((await open(storeWithWorkspace())).result).toEqual({
            status: "not-in-repertoire",
            partial: true,
        });
        // One file read only in part is enough.
        index.readRepertoireIndex.mockReturnValue(
            snapshot([{ ...file("e4.pgn", []), partial: true }]),
        );
        expect((await open(storeWithWorkspace())).result).toEqual({
            status: "not-in-repertoire",
            partial: true,
        });
        // An index another refresh is still building is not settled either.
        index.readRepertoireIndex.mockReturnValue(null);
        expect((await open(storeWithWorkspace())).result).toEqual({
            status: "not-in-repertoire",
            partial: true,
        });
    });

    test("without a library folder, or a move the game no longer has, nothing is looked up", async () => {
        expect((await open(createStore())).result).toEqual({
            status: "not-in-repertoire",
            partial: false,
        });
        expect((await open(storeWithWorkspace(), { ply: 9 })).result).toEqual({
            status: "not-in-repertoire",
            partial: false,
        });
        expect(index.readRepertoireIndex).not.toHaveBeenCalled();
    });

    test("a cancelled open opens nothing", async () => {
        index.readRepertoireIndex.mockReturnValue(snapshot([file("e4.pgn", [whiteLine(1)])]));
        const controller = new AbortController();
        index.refreshRepertoireIndex.mockImplementation(async () => controller.abort());
        const { result, openFile } = await open(storeWithWorkspace(), {
            signal: controller.signal,
        });
        expect(result).toEqual({ status: "cancelled" });
        expect(openFile).not.toHaveBeenCalled();
    });

    test("an open that fails reports the error", async () => {
        index.readRepertoireIndex.mockReturnValue(snapshot([file("e4.pgn", [whiteLine(1)])]));
        const store = storeWithWorkspace();
        const error = new Error("unreadable");
        const game = makeGame();
        const result = await openDepartureInRepertoire(
            {
                game: {
                    sourceId: "database:my.db3",
                    contentId: await computeGameContentId(game),
                    rowNumberHint: 42,
                    ply: 3,
                },
                fileName: "e4.pgn",
            },
            {
                resolveDatabase: async () => ({ database }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                requestReviewerPass: vi.fn(),
                setTabs: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                openFile: vi.fn().mockRejectedValue(error),
            },
        );
        expect(result).toEqual({ status: "failed", error });
    });

    test("a game whose moves cannot be read fails, and is not called missing from the repertoire", async () => {
        const failure = new Error("lexer refused");
        native.lexPgn.mockRejectedValue(failure);
        const { result, openFile } = await open(storeWithWorkspace());
        expect(result).toEqual({ status: "failed", error: failure });
        expect(index.readRepertoireIndex).not.toHaveBeenCalled();
        expect(openFile).not.toHaveBeenCalled();
    });

    test("a game that is gone from its source answers changed", async () => {
        const store = storeWithWorkspace();
        const requestReviewerPass = vi.fn();
        const result = await openDepartureInRepertoire(
            {
                game: {
                    sourceId: "database:my.db3",
                    contentId: "f".repeat(64),
                    rowNumberHint: 42,
                    ply: 3,
                },
                fileName: "e4.pgn",
            },
            {
                resolveDatabase: async () => ({ database }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "missing" }),
                getGames: vi.fn().mockResolvedValue({ data: [], count: null }),
                requestReviewerPass,
                setTabs: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
            },
        );
        expect(result).toEqual({ status: "changed" });
        expect(requestReviewerPass).toHaveBeenCalledWith("database:my.db3");
        expect(index.readRepertoireIndex).not.toHaveBeenCalled();
    });

    test("an open that creates no tab answers declined and goes nowhere", async () => {
        index.readRepertoireIndex.mockReturnValue(snapshot([file("e4.pgn", [whiteLine(1)])]));
        const store = storeWithWorkspace();
        const game = makeGame();
        const navigateToBoard = vi.fn();
        const result = await openDepartureInRepertoire(
            {
                game: {
                    sourceId: "database:my.db3",
                    contentId: await computeGameContentId(game),
                    rowNumberHint: 42,
                    ply: 3,
                },
                fileName: "e4.pgn",
            },
            {
                resolveDatabase: async () => ({ database }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                requestReviewerPass: vi.fn(),
                setTabs: vi.fn(),
                store,
                navigateToBoard,
                openFile: vi.fn().mockResolvedValue(null),
            },
        );
        expect(result).toEqual({ status: "declined" });
        expect(navigateToBoard).not.toHaveBeenCalled();
    });

    test("a chapter tab that is closing is no candidate: the file opens in a new tab", async () => {
        const e4 = file("e4.pgn", [whiteLine(1)]);
        index.readRepertoireIndex.mockReturnValue(snapshot([e4]));
        const store = storeWithWorkspace();
        const chapterTab: Tab = {
            value: "tab-chapter",
            name: "e4",
            type: "analysis",
            gameOrigin: { kind: "file", file: e4.file, gameNumber: 1 },
        };
        store.set(tabsAtom, [chapterTab], "tab-chapter");
        store.set(closingTabsAtom, new Set(["tab-chapter"]));
        const { result, openFile } = await open(store);
        expect(result).toEqual({ status: "opened", tabId: "tab-rep" });
        expect(openFile).toHaveBeenCalledOnce();
        expect(store.get(focusLandingFamily("tab-chapter"))).toBeNull();
    });
});
