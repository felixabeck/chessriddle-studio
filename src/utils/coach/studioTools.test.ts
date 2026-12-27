import { createStore } from "jotai";
import { beforeEach, describe, expect, type Mock, test, vi } from "vitest";
import type { FileWorkspaceHandle, NormalizedGame, StudioTarget } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import {
    activeTabAtom,
    askPuzzleNoteAtom,
    closingTabsAtom,
    coachReadAloudAtom,
    coachVoiceSpeedAtom,
    focusLandingFamily,
    moveInputAtom,
    pieceSizeAtom,
    practiceStartRequestFamily,
    practiceTrainMinutesAtom,
    backgroundReviewStrengthAtom,
    backgroundReviewTriggerAtom,
    reportLinesAtom,
    soundVolumeAtom,
    tabsAtom,
} from "@/state/atoms";
import { coachToolHostAtom, type StudioNavigate } from "@/state/coachToolHost";
import { closeTreeStore, createTreeStore } from "@/state/store/tree";
import type { Tab } from "@/state/workspaceTypes";
import { computeAnalysisKeyFromRoot, computeGameContentId } from "@/utils/coach/reviewDocuments";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { defaultTree } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
    createTab: vi.fn(),
    openFile: vi.fn(),
    openDatabaseGame: vi.fn(),
    getDbGame: vi.fn(),
    getGames: vi.fn(),
    resolveLinkedGame: vi.fn(),
    lexPgn: vi.fn(),
    warnSafely: vi.fn(),
}));

vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    warnSafely: mocks.warnSafely,
}));

vi.mock("@/utils/tabs", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createTab: mocks.createTab,
}));
vi.mock("@/utils/openFile", () => ({ openFile: mocks.openFile }));
vi.mock("@/utils/databaseGame", () => ({ openDatabaseGame: mocks.openDatabaseGame }));
vi.mock("@/platform/tauri", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    tauri: {
        getDbGame: mocks.getDbGame,
        getGames: mocks.getGames,
        resolveLinkedGame: mocks.resolveLinkedGame,
        lexPgn: mocks.lexPgn,
    },
}));

const { openInStudio, studioSettings } = await import("./studioTools");
const { STUDIO_SETTINGS } = await import("./studioSettingsRegistry");

const handle = { id: { id: "caro" }, kind: "fileWorkspace" } as unknown as FileWorkspaceHandle;
const caro: FileMetadata = {
    type: "file",
    handle,
    name: "Caro",
    numGames: 3,
    metadata: { type: "repertoire", tags: [] },
    lastModified: 1,
};
const fileOf = async (wanted: FileWorkspaceHandle) =>
    wanted === handle ? { file: caro, label: "Black / Caro" } : null;

let store: ReturnType<typeof createStore>;
let navigate: Mock<StudioNavigate>;

beforeEach(() => {
    // Reset, not cleared: a test that stops early leaves no answer queued for the next one.
    vi.resetAllMocks();
    // The tokens of the stored game's moves, 1. e4 e5 2. Nf3 Nc6.
    mocks.lexPgn.mockResolvedValue(
        ["e4", "e5", "Nf3", "Nc6"].map((value) => ({ type: "San", value })),
    );
    localStorage.clear();
    store = createStore();
    navigate = vi.fn<StudioNavigate>(async () => undefined);
    store.set(coachToolHostAtom, {
        listingCache: { cache: new Map(), mutate: vi.fn() } as never,
        navigate,
    });
});

const open = (target: StudioTarget, signal = new AbortController().signal) =>
    openInStudio(store, target, signal, fileOf);

const stoppedSignal = () => {
    const controller = new AbortController();
    controller.abort();
    return controller.signal;
};

const tooSlow = { kind: "error", code: "tooSlow" };

/** A tab of the workspace, and another one shown, so a switch to the tab is seen. */
function withShownOther(tab: Tab) {
    const other: Tab = {
        value: crypto.randomUUID(),
        name: "Other",
        type: "new",
        gameOrigin: { kind: "none" },
    };
    expect(store.set(tabsAtom, [other, tab], other.value)).toBe(true);
    return other;
}

describe("open_in_studio", () => {
    test("without the mounted app nothing is opened", async () => {
        store.set(coachToolHostAtom, null);
        expect(await open({ kind: "page", page: "library" })).toEqual({
            kind: "error",
            code: "unavailable",
        });
    });

    test("a page is navigated to, and a stopped call changes nothing", async () => {
        expect(await open({ kind: "page", page: "coachNotebook" })).toMatchObject({ kind: "ok" });
        expect(navigate).toHaveBeenCalledWith({ to: "/coach", search: { section: "notebook" } });
        expect(await open({ kind: "page", page: "settings" }, stoppedSignal())).toEqual(tooSlow);
        expect(navigate).toHaveBeenCalledTimes(1);
    });

    test("a trainer switches to its open tab", async () => {
        const endgames: Tab = {
            value: crypto.randomUUID(),
            name: "Endgames",
            type: "endgames",
            gameOrigin: { kind: "none" },
        };
        withShownOther(endgames);
        expect(await open({ kind: "trainer", trainer: "endgames" })).toMatchObject({ kind: "ok" });
        expect(mocks.createTab).not.toHaveBeenCalled();
        expect(store.get(activeTabAtom)).toBe(endgames.value);
        expect(navigate).toHaveBeenLastCalledWith({ to: "/" });
    });

    test("a puzzle tab without a source is the offline trainer's, a ChessRiddle one is not", async () => {
        const offline: Tab = {
            value: crypto.randomUUID(),
            name: "Puzzles",
            type: "puzzles",
            gameOrigin: { kind: "none" },
        };
        withShownOther(offline);
        expect(await open({ kind: "trainer", trainer: "offlinePuzzles" })).toMatchObject({
            kind: "ok",
        });
        expect(store.get(activeTabAtom)).toBe(offline.value);
        mocks.createTab.mockResolvedValueOnce("p1");
        expect(await open({ kind: "trainer", trainer: "puzzles" })).toMatchObject({ kind: "ok" });
        expect(mocks.createTab).toHaveBeenCalledWith(
            expect.objectContaining({
                tab: expect.objectContaining({ type: "puzzles", puzzleSource: "chessriddle" }),
                signal: expect.any(AbortSignal),
            }),
        );
    });

    test("a closing trainer tab is not reused, and a new tab that is not made is unconfirmed", async () => {
        const endgames: Tab = {
            value: crypto.randomUUID(),
            name: "Endgames",
            type: "endgames",
            gameOrigin: { kind: "none" },
        };
        withShownOther(endgames);
        store.set(closingTabsAtom, new Set([endgames.value]));
        mocks.createTab.mockResolvedValueOnce(null);
        expect(await open({ kind: "trainer", trainer: "endgames" })).toEqual({
            kind: "error",
            code: "unconfirmed",
        });
        expect(mocks.createTab).toHaveBeenCalledTimes(1);
        expect(navigate).not.toHaveBeenCalled();
    });

    test("a call stopped while the file is looked up opens nothing", async () => {
        const controller = new AbortController();
        const lookUp = async (wanted: FileWorkspaceHandle) => {
            controller.abort();
            return fileOf(wanted);
        };
        for (const target of [
            { kind: "repertoireFile", file: handle },
            { kind: "practice", file: handle },
            { kind: "chapter", file: handle, gameNumber: 1 },
        ] as const) {
            expect(await openInStudio(store, target, controller.signal, lookUp)).toEqual(tooSlow);
        }
        expect(await open({ kind: "trainer", trainer: "play" }, stoppedSignal())).toEqual(tooSlow);
        expect(mocks.openFile).not.toHaveBeenCalled();
        expect(mocks.createTab).not.toHaveBeenCalled();
    });

    test("a repertoire opens as its tree; its practice gets one start request", async () => {
        mocks.openFile.mockResolvedValueOnce("t0");
        expect(await open({ kind: "repertoireFile", file: handle })).toMatchObject({ kind: "ok" });
        expect(mocks.openFile).toHaveBeenLastCalledWith(caro, expect.any(Function), {
            store,
            signal: expect.any(AbortSignal),
        });
        expect(store.get(practiceStartRequestFamily("t0"))).toBeNull();
        mocks.openFile.mockResolvedValueOnce("t1");
        expect(await open({ kind: "practice", file: handle })).toEqual({
            kind: "ok",
            text: '"Black / Caro" is shown and its practice starts.',
        });
        expect(mocks.openFile).toHaveBeenLastCalledWith(caro, expect.any(Function), {
            store,
            signal: expect.any(AbortSignal),
            panel: "practice",
        });
        expect(store.get(practiceStartRequestFamily("t1"))).toEqual({ whole: true });
        // No tab: nothing is asked to start.
        mocks.openFile.mockResolvedValueOnce(null);
        expect(await open({ kind: "practice", file: handle })).toEqual({
            kind: "error",
            code: "unconfirmed",
        });
        const other = { id: { id: "x" }, kind: "fileWorkspace" } as unknown as FileWorkspaceHandle;
        expect(await open({ kind: "repertoireFile", file: other })).toEqual({
            kind: "error",
            code: "unknownTarget",
        });
    });

    test("a chapter switches to the tab that has it, else opens in a new one; past the last it is unknown", async () => {
        const chapter: Tab = {
            value: crypto.randomUUID(),
            name: "Caro 3",
            type: "analysis",
            gameOrigin: { kind: "file", file: caro, gameNumber: 2 },
        };
        withShownOther(chapter);
        expect(await open({ kind: "chapter", file: handle, gameNumber: 2 })).toEqual({
            kind: "ok",
            text: '"Black / Caro" is shown at that chapter.',
        });
        expect(store.get(activeTabAtom)).toBe(chapter.value);
        expect(mocks.openFile).not.toHaveBeenCalled();
        mocks.openFile.mockResolvedValueOnce("c0");
        expect(await open({ kind: "chapter", file: handle, gameNumber: 0 })).toMatchObject({
            kind: "ok",
        });
        expect(mocks.openFile).toHaveBeenCalledWith(caro, expect.any(Function), {
            gameNumber: 0,
            store,
            signal: expect.any(AbortSignal),
        });
        expect(await open({ kind: "chapter", file: handle, gameNumber: 3 })).toEqual({
            kind: "error",
            code: "unknownTarget",
        });
        expect(mocks.openFile).toHaveBeenCalledTimes(1);
    });

    const database = { id: { id: "db" }, kind: "database" } as never;

    const storedGame: NormalizedGame = {
        id: 7,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        event: "Casual",
        event_id: 1,
        site: "Local",
        site_id: 1,
        date: "2026.11.20",
        time: "14:00:00",
        round: "1",
        white: "A",
        white_id: 1,
        white_elo: null,
        black: "B",
        black_id: 2,
        black_elo: null,
        result: "1-0",
        time_control: "300+0",
        eco: "C20",
        ply_count: 4,
        moves: "1. e4 e5 2. Nf3 Nc6 1-0",
    };
    const beforeNf3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

    test("a game opens at the move named; a game that is gone is unknown", async () => {
        mocks.getDbGame.mockResolvedValueOnce({ kind: "found", game: storedGame });
        mocks.resolveLinkedGame.mockResolvedValueOnce(null);
        mocks.openDatabaseGame.mockResolvedValueOnce("g7");
        expect(await open({ kind: "game", database, gameId: 7, fen: beforeNf3 })).toMatchObject({
            kind: "ok",
        });
        expect(mocks.getDbGame).toHaveBeenCalledWith(database, 7, null, {
            signal: expect.any(AbortSignal),
        });
        expect(mocks.resolveLinkedGame).toHaveBeenCalledWith(database, 7, null, {
            signal: expect.any(AbortSignal),
        });
        expect(mocks.openDatabaseGame).toHaveBeenCalledWith(
            expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
        // The new tab lands before 2. Nf3: after the first two moves of the main line.
        expect(store.get(focusLandingFamily("g7"))).toMatchObject({ path: [0, 0] });
        expect(navigate).toHaveBeenLastCalledWith({ to: "/" });
        mocks.getDbGame.mockResolvedValueOnce({ kind: "missing" });
        expect(await open({ kind: "game", database, gameId: 8 })).toEqual({
            kind: "error",
            code: "unknownTarget",
        });
    });

    test("a position the game repeats lands on the move named; a move the game no longer has is said", async () => {
        const repeating: NormalizedGame = {
            ...storedGame,
            ply_count: 5,
            moves: "1. Nf3 Nf6 2. Ng1 Ng8 3. e4 1-0",
        };
        mocks.getDbGame.mockResolvedValue({ kind: "found", game: repeating });
        mocks.lexPgn.mockResolvedValue(
            ["Nf3", "Nf6", "Ng1", "Ng8", "e4"].map((value) => ({ type: "San", value })),
        );
        mocks.resolveLinkedGame.mockResolvedValue(null);
        mocks.openDatabaseGame.mockResolvedValueOnce("g9");
        // Before 3. e4: the start position again, after four moves.
        const beforeE4 = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 4 3";
        expect(await open({ kind: "game", database, gameId: 7, fen: beforeE4 })).toEqual({
            kind: "ok",
            text: "The game is shown.",
        });
        expect(store.get(focusLandingFamily("g9"))).toMatchObject({ path: [0, 0, 0, 0] });
        // A move after the game's end: it opens as it is and the answer says so.
        mocks.openDatabaseGame.mockResolvedValueOnce("g10");
        const later = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 8 5";
        expect(await open({ kind: "game", database, gameId: 7, fen: later })).toEqual({
            kind: "ok",
            text: "The game is shown; it no longer has that position.",
        });
        expect(store.get(focusLandingFamily("g10"))).toBeNull();
    });

    test("a game already open moves to the move named, or is shown as it is when its tab lost it", async () => {
        const gameTab: Tab = {
            value: crypto.randomUUID(),
            name: "A - B",
            type: "analysis",
            gameOrigin: { kind: "database", database, gameId: 7 },
        };
        withShownOther(gameTab);
        mocks.getDbGame.mockResolvedValue({ kind: "found", game: storedGame });
        mocks.resolveLinkedGame.mockResolvedValue(null);
        createTreeStore(gameTab.value, await databaseGameToTree(storedGame));
        try {
            expect(await open({ kind: "game", database, gameId: 7, fen: beforeNf3 })).toMatchObject(
                { kind: "ok", text: "The game is shown." },
            );
            expect(store.get(activeTabAtom)).toBe(gameTab.value);
            expect(store.get(focusLandingFamily(gameTab.value))).toMatchObject({ path: [0, 0] });
        } finally {
            closeTreeStore(gameTab.value);
        }
        focusLandingFamily.remove(gameTab.value);
        createTreeStore(gameTab.value, defaultTree());
        try {
            const answer = await open({ kind: "game", database, gameId: 7, fen: beforeNf3 });
            expect(answer).toMatchObject({ kind: "ok" });
            expect(answer.kind === "ok" && answer.text).toContain("no longer has that position");
            expect(store.get(focusLandingFamily(gameTab.value))).toBeNull();
        } finally {
            closeTreeStore(gameTab.value);
        }
        expect(mocks.openDatabaseGame).not.toHaveBeenCalled();
    });

    test("a linked collection's game switches to its file's open tab", async () => {
        mocks.getDbGame.mockResolvedValueOnce({ kind: "found", game: storedGame });
        mocks.resolveLinkedGame.mockResolvedValueOnce({
            file: handle,
            ordinal: 1,
            name: "Caro",
            numGames: 3,
            purpose: "repertoire",
        });
        const fileTab: Tab = {
            value: crypto.randomUUID(),
            name: "Caro 2",
            type: "analysis",
            gameOrigin: { kind: "file", file: caro, gameNumber: 1 },
        };
        withShownOther(fileTab);
        expect(await open({ kind: "game", database, gameId: 7 })).toMatchObject({ kind: "ok" });
        expect(store.get(activeTabAtom)).toBe(fileTab.value);
        expect(mocks.openDatabaseGame).not.toHaveBeenCalled();
    });

    test("a game call stopped while its origin is read opens nothing; a failed open is unconfirmed", async () => {
        mocks.getDbGame.mockResolvedValue({ kind: "found", game: storedGame });
        // The read is stopped by the call's own signal, and answers as stopped even when the
        // read's error says nothing of a cancel.
        const controller = new AbortController();
        mocks.resolveLinkedGame.mockImplementationOnce(async () => {
            controller.abort();
            throw new Error("read failed");
        });
        expect(
            await openInStudio(
                store,
                { kind: "game", database, gameId: 7 },
                controller.signal,
                fileOf,
            ),
        ).toEqual(tooSlow);
        // A cancel the read reports itself, with the call still running.
        mocks.resolveLinkedGame.mockRejectedValueOnce(new DOMException("stopped", "AbortError"));
        expect(await open({ kind: "game", database, gameId: 7 })).toEqual(tooSlow);
        expect(mocks.openDatabaseGame).not.toHaveBeenCalled();
        // Any other failure of the origin's read opens the game as before.
        mocks.resolveLinkedGame.mockRejectedValueOnce(new Error("read failed"));
        mocks.openDatabaseGame.mockResolvedValueOnce("g7");
        expect(await open({ kind: "game", database, gameId: 7 })).toMatchObject({ kind: "ok" });
        mocks.resolveLinkedGame.mockResolvedValueOnce(null);
        mocks.openDatabaseGame.mockRejectedValueOnce(new Error("the game could not be read"));
        expect(await open({ kind: "game", database, gameId: 7 })).toEqual({
            kind: "error",
            code: "unconfirmed",
        });
        expect(mocks.warnSafely).toHaveBeenCalledWith(
            expect.stringContaining("the game could not be read"),
        );
        // Stopped before the read: nothing is asked.
        mocks.getDbGame.mockClear();
        expect(await open({ kind: "game", database, gameId: 7 }, stoppedSignal())).toEqual(tooSlow);
        expect(mocks.getDbGame).not.toHaveBeenCalled();
    });

    /** The target native code names for `storedGame`, reviewed at row 7. */
    async function reviewed(beforeHalfMoves?: number): Promise<StudioTarget> {
        const { root } = await databaseGameToTree(storedGame);
        return {
            kind: "reviewedGame",
            database,
            game: {
                sourceId: "database:my-games.db3",
                contentId: await computeGameContentId(storedGame),
                rowNumberHint: 7,
                players: "A – B",
                dateKey: "20261120",
                analysisKey: await computeAnalysisKeyFromRoot(root),
            },
            ...(beforeHalfMoves === undefined ? {} : { beforeHalfMoves }),
        };
    }
    const otherGame: NormalizedGame = { ...storedGame, white: "Somebody", black: "Else" };
    /** The source's only page of games. */
    const listed = (...games: NormalizedGame[]) =>
        mocks.getGames.mockResolvedValueOnce({ data: games, count: games.length });

    test("a reviewed game whose row holds another game now is found where it is", async () => {
        const moved = { ...storedGame, id: 12 };
        mocks.getDbGame.mockResolvedValueOnce({ kind: "found", game: otherGame });
        listed(otherGame, moved);
        mocks.resolveLinkedGame.mockResolvedValue(null);
        mocks.openDatabaseGame.mockResolvedValueOnce("g12");
        const target = await reviewed(2);
        mocks.lexPgn.mockClear();
        // Before 2. Nf3.
        expect(await open(target)).toEqual({ kind: "ok", text: "The game is shown." });
        // The moves are read once: the place of the move is known from finding it.
        expect(mocks.lexPgn).toHaveBeenCalledTimes(1);
        expect(mocks.openDatabaseGame).toHaveBeenCalledTimes(1);
        expect(mocks.openDatabaseGame).toHaveBeenCalledWith(
            expect.objectContaining({ game: moved, database }),
        );
        expect(mocks.resolveLinkedGame).toHaveBeenCalledWith(database, 12, null, {
            signal: expect.any(AbortSignal),
        });
        expect(store.get(focusLandingFamily("g12"))).toMatchObject({ path: [0, 0] });
    });

    test("a reviewed game already open moves to the move named, or is shown as it is when its tab lost it", async () => {
        const gameTab: Tab = {
            value: crypto.randomUUID(),
            name: "A - B",
            type: "analysis",
            gameOrigin: { kind: "database", database, gameId: 7 },
        };
        const other = withShownOther(gameTab);
        mocks.getDbGame.mockResolvedValue({ kind: "found", game: storedGame });
        mocks.resolveLinkedGame.mockResolvedValue(null);
        const target = await reviewed(2);
        for (const [tree, path, text] of [
            [await databaseGameToTree(storedGame), [0, 0], "The game is shown."],
            [
                defaultTree(),
                null,
                "The game is shown in its open tab, which no longer has that position.",
            ],
        ] as const) {
            focusLandingFamily.remove(gameTab.value);
            store.set(activeTabAtom, other.value);
            createTreeStore(gameTab.value, tree);
            try {
                expect(await open(target)).toEqual({ kind: "ok", text });
                expect(store.get(activeTabAtom)).toBe(gameTab.value);
                expect(store.get(focusLandingFamily(gameTab.value))?.path ?? null).toEqual(path);
            } finally {
                closeTreeStore(gameTab.value);
            }
        }
        expect(mocks.openDatabaseGame).not.toHaveBeenCalled();
    });

    test("a reviewed game still at its row opens without a search, also after a comment edit", async () => {
        mocks.resolveLinkedGame.mockResolvedValue(null);
        const commented = { ...storedGame, moves: "1. e4 {Mine.} e5 2. Nf3 Nc6 1-0" };
        for (const game of [storedGame, commented]) {
            mocks.getDbGame.mockResolvedValueOnce({ kind: "found", game });
            mocks.openDatabaseGame.mockResolvedValueOnce("g7");
            expect(await open(await reviewed())).toMatchObject({ kind: "ok" });
            expect(mocks.openDatabaseGame).toHaveBeenLastCalledWith(
                expect.objectContaining({ game }),
            );
        }
        expect(mocks.getGames).not.toHaveBeenCalled();
    });

    test("a reviewed game that is gone opens nothing and asks for a review pass", async () => {
        const passes = store.get(backgroundReviewTriggerAtom);
        mocks.getDbGame.mockResolvedValueOnce({ kind: "found", game: otherGame });
        listed(otherGame);
        expect(await open(await reviewed(2))).toEqual({ kind: "error", code: "gameNotFound" });
        expect(store.get(backgroundReviewTriggerAtom)).toBe(passes + 1);
        // A review without the main line names two games of the same players and day: neither opens.
        const target = await reviewed(2);
        if (target.kind !== "reviewedGame") throw new Error("a reviewed game");
        target.game.contentId = "f".repeat(64);
        target.game.analysisKey = null;
        mocks.getDbGame.mockResolvedValueOnce({ kind: "missing" });
        listed(storedGame, { ...storedGame, id: 8, moves: "1. d4 d5 1-0" });
        expect(await open(target)).toEqual({ kind: "error", code: "gameNotFound" });
        expect(store.get(backgroundReviewTriggerAtom)).toBe(passes + 1);
        expect(mocks.openDatabaseGame).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
    });

    test("a move the reviewed game does not have opens nothing", async () => {
        mocks.getDbGame.mockResolvedValue({ kind: "found", game: storedGame });
        // The game ends with 2... Nc6: four half-moves are played before a move it does not have.
        expect(await open(await reviewed(4))).toEqual({ kind: "error", code: "unknownMove" });
        expect(mocks.openDatabaseGame).not.toHaveBeenCalled();
        mocks.resolveLinkedGame.mockResolvedValue(null);
        mocks.openDatabaseGame.mockResolvedValueOnce("g7");
        expect(await open(await reviewed(3))).toMatchObject({ kind: "ok" });
        expect(store.get(focusLandingFamily("g7"))).toMatchObject({ path: [0, 0, 0] });
    });

    test("a reviewed game's move is counted from move 1, also in a game that starts later", async () => {
        const target = await reviewed(20);
        // Starts at move 10 with Black to move: 10... Nc6 11. Nf3.
        const later: NormalizedGame = {
            ...storedGame,
            fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 10",
            moves: "10... Nc6 11. Nf3 1-0",
        };
        if (target.kind !== "reviewedGame") throw new Error("a reviewed game");
        target.game.contentId = await computeGameContentId(later);
        mocks.lexPgn.mockResolvedValue(["Nc6", "Nf3"].map((value) => ({ type: "San", value })));
        mocks.getDbGame.mockResolvedValue({ kind: "found", game: later });
        mocks.resolveLinkedGame.mockResolvedValue(null);
        mocks.openDatabaseGame.mockResolvedValueOnce("g7");
        // Before 11. Nf3: after one move of the game.
        expect(await open(target)).toMatchObject({ kind: "ok" });
        expect(store.get(focusLandingFamily("g7"))).toMatchObject({ path: [0] });
        expect(await open({ ...target, beforeHalfMoves: 18 })).toEqual({
            kind: "error",
            code: "unknownMove",
        });
    });

    test("a reviewed game call stopped while it searches opens nothing; a failed read is thrown", async () => {
        const controller = new AbortController();
        const target = await reviewed();
        mocks.getDbGame.mockResolvedValueOnce({ kind: "missing" });
        mocks.getGames.mockImplementationOnce(async () => {
            controller.abort();
            return { data: [storedGame], count: 1 };
        });
        expect(await open(target, controller.signal)).toEqual(tooSlow);
        // Stopped while the move is looked up in the game found.
        const landing = await reviewed(2);
        const late = new AbortController();
        mocks.getDbGame.mockResolvedValueOnce({ kind: "found", game: storedGame });
        mocks.lexPgn.mockImplementationOnce(async () => {
            late.abort();
            throw new Error("read failed");
        });
        expect(await open(landing, late.signal)).toEqual(tooSlow);
        expect(mocks.lexPgn).toHaveBeenLastCalledWith(expect.anything(), {
            signal: late.signal,
        });
        // Any other failure there is the handler's to report.
        mocks.getDbGame.mockResolvedValueOnce({ kind: "found", game: storedGame });
        mocks.lexPgn.mockRejectedValueOnce(new Error("no such file"));
        await expect(open(landing)).rejects.toThrow("no such file");
        mocks.getDbGame.mockRejectedValueOnce(new Error("the database is locked"));
        await expect(open(target)).rejects.toThrow("the database is locked");
        expect(mocks.openDatabaseGame).not.toHaveBeenCalled();
        mocks.getDbGame.mockClear();
        expect(await open(target, stoppedSignal())).toEqual(tooSlow);
        expect(mocks.getDbGame).not.toHaveBeenCalled();
    });

    test("a repertoire's open stopped while it reads answers as stopped", async () => {
        const controller = new AbortController();
        mocks.openFile.mockImplementationOnce(async () => {
            controller.abort();
            throw new DOMException("Cancellation", "AbortError");
        });
        expect(
            await openInStudio(
                store,
                { kind: "practice", file: handle },
                controller.signal,
                fileOf,
            ),
        ).toEqual(tooSlow);
        mocks.openFile.mockRejectedValueOnce(new Error("disk gone"));
        await expect(open({ kind: "repertoireFile", file: handle })).rejects.toThrow("disk gone");
    });
});

describe("studio_settings", () => {
    const signal = new AbortController().signal;

    test("read lists every setting with its stored value and allowed values", () => {
        localStorage.setItem("piece-size", "80");
        const answer = studioSettings(store, { action: "read" }, signal);
        expect(answer.kind).toBe("ok");
        if (answer.kind !== "ok") return;
        const lines = answer.text.split("\n");
        expect(lines).toHaveLength(Object.keys(STUDIO_SETTINGS).length);
        // The stored value, not the default, although no view holds the setting.
        expect(lines).toContain("pieceSize: 80 (a whole number from 70 to 100 in steps of 5)");
    });

    test("set changes one setting within its bounds and says old and new", () => {
        expect(
            studioSettings(store, { action: "set", key: "pieceSize", value: "85" }, signal),
        ).toEqual({
            kind: "ok",
            text: "pieceSize: 100 -> 85",
        });
        expect(store.get(pieceSizeAtom)).toBe(85);
        expect(
            studioSettings(store, { action: "set", key: "moveInput", value: "true" }, signal),
        ).toMatchObject({
            kind: "ok",
        });
        expect(store.get(moveInputAtom)).toBe(true);
        for (const value of ["87", "120", "big"]) {
            expect(
                studioSettings(store, { action: "set", key: "pieceSize", value }, signal),
            ).toEqual({
                kind: "error",
                code: "invalidValue",
            });
        }
        expect(store.get(pieceSizeAtom)).toBe(85);
        expect(
            studioSettings(
                store,
                { action: "set", key: "pieceSize", value: "90" },
                stoppedSignal(),
            ),
        ).toEqual(tooSlow);
        expect(store.get(pieceSizeAtom)).toBe(85);
    });

    test("each kind of value is checked as its setting allows", () => {
        const set = (key: string, value: string) =>
            studioSettings(store, { action: "set", key: key as never, value }, signal);
        const invalid = { kind: "error", code: "invalidValue" };
        for (const value of ["60", "85.5", "-5"]) expect(set("pieceSize", value)).toEqual(invalid);
        expect(set("practiceTrainMinutes", "30")).toMatchObject({ kind: "ok" });
        expect(store.get(practiceTrainMinutesAtom)).toBe(30);
        expect(set("practiceTrainMinutes", "25")).toEqual(invalid);
        expect(set("soundVolume", "0.5")).toMatchObject({ kind: "ok" });
        expect(store.get(soundVolumeAtom)).toBe(0.5);
        for (const value of ["1.5", "-0.1", "loud"])
            expect(set("soundVolume", value)).toEqual(invalid);
        expect(set("moveInput", "false")).toMatchObject({ kind: "ok" });
        expect(store.get(moveInputAtom)).toBe(false);
        expect(set("moveInput", "yes")).toEqual(invalid);
        expect(set("apiKey", "x")).toEqual({ kind: "error", code: "settingUnavailable" });
    });

    test("asking for the note after a wrong puzzle is read and set", () => {
        expect(studioSettings(store, { action: "read" }, signal)).toMatchObject({
            text: expect.stringContaining("askPuzzleNote: false (true or false)"),
        });
        expect(
            studioSettings(store, { action: "set", key: "askPuzzleNote", value: "true" }, signal),
        ).toEqual({ kind: "ok", text: "askPuzzleNote: false -> true" });
        expect(store.get(askPuzzleNoteAtom)).toBe(true);
    });

    test("the strength of automatic reviews and the better lines of reports are read and set", () => {
        const answer = studioSettings(store, { action: "read" }, signal);
        expect(answer).toMatchObject({
            text: expect.stringContaining("automaticReviewStrength: quick (one of quick, own)"),
        });
        const set = (key: "automaticReviewStrength" | "betterLines", value: string) =>
            studioSettings(store, { action: "set", key, value }, signal);
        expect(set("automaticReviewStrength", "own")).toMatchObject({ kind: "ok" });
        expect(store.get(backgroundReviewStrengthAtom)).toBe("own");
        expect(set("automaticReviewStrength", "deep")).toMatchObject({ code: "invalidValue" });
        expect(set("betterLines", "false")).toEqual({
            kind: "ok",
            text: "betterLines: true -> false",
        });
        expect(store.get(reportLinesAtom)).toBe(false);
    });

    test("the Coach voice's two settings are read and set, apart from the training voice", () => {
        const signal = new AbortController().signal;
        const set = (key: string, value: string) =>
            studioSettings(store, { action: "set", key: key as never, value }, signal);
        const invalid = { kind: "error", code: "invalidValue" };
        const answer = studioSettings(store, { action: "read" }, signal);
        expect(answer.kind === "ok" && answer.text.split("\n")).toEqual(
            expect.arrayContaining([
                "coachReadAloud: voice (one of never, voice, always)",
                "coachVoiceSpeed: 100 (a whole number from 50 to 300 in steps of 5)",
            ]),
        );
        expect(set("coachReadAloud", "always")).toEqual({
            kind: "ok",
            text: "coachReadAloud: voice -> always",
        });
        expect(store.get(coachReadAloudAtom)).toBe("always");
        for (const value of ["Always", "sometimes"])
            expect(set("coachReadAloud", value)).toEqual(invalid);
        expect(set("coachVoiceSpeed", "130")).toMatchObject({ kind: "ok" });
        expect(store.get(coachVoiceSpeedAtom)).toBe(130);
        for (const value of ["40", "305", "123", "1.3"])
            expect(set("coachVoiceSpeed", value)).toEqual(invalid);
    });

    test("a setting the store does not take is not stored, also while a view holds it", () => {
        const stop = store.sub(pieceSizeAtom, () => {});
        const original = Storage.prototype.setItem;
        // Only the setting's own write fails: any other write still goes through.
        const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
            this: Storage,
            key: string,
            value: string,
        ) {
            if (key === "piece-size") throw new DOMException("full", "QuotaExceededError");
            original.call(this, key, value);
        });
        try {
            expect(
                studioSettings(store, { action: "set", key: "pieceSize", value: "85" }, signal),
            ).toEqual({ kind: "error", code: "notStored" });
            // Nothing was changed: the view holding the setting keeps its value.
            expect(store.get(pieceSizeAtom)).toBe(100);
            expect(
                studioSettings(store, { action: "set", key: "moveInput", value: "true" }, signal),
            ).toMatchObject({ kind: "ok" });
        } finally {
            setItem.mockRestore();
            stop();
        }
    });
});
