import { createStore, getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
    DatabaseHandle,
    PersonalSegment,
    PersonalTurnInput,
    PersonalTurnUpdate,
} from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { coachLookupAtom, ownGamesIdentityAtom } from "@/state/atoms";
import { EMPTY_OWN_GAMES_IDENTITY, markGameSource } from "@/state/ownGamesIdentity";
import type { CoachLookupPreference } from "@/state/coachLookup";
import type { LocalEngine } from "@/utils/engines";
import { defaultTree } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
    prepareAnalysis: vi.fn(),
    cancelAnalysis: vi.fn(),
    prepareNativeRead: vi.fn(),
    cancelNativeRead: vi.fn(),
    personalTurn: vi.fn(),
    notebookListCoachChanges: vi.fn(),
    notebookListEntries: vi.fn(),
    reviewCacheQueryReviewedWindow: vi.fn(),
    reviewCacheReportInvalid: vi.fn(),
    repertoireContext: vi.fn(),
    computeAnalysisKeyFromRoot: vi.fn(),
    reviewPacketFromGame: vi.fn(),
    getDatabases: vi.fn(),
    toolSubscriptions: [] as string[],
}));
vi.mock("@/platform/tauri", () => ({
    tauri: mocks,
    // The window serves no Coach tools in these tests (step 18, G).
    tauriSubscriptions: {
        personalToolRequest: async () => {
            mocks.toolSubscriptions.push("request");
            return () => mocks.toolSubscriptions.push("request-stopped");
        },
        personalToolCancel: async () => {
            mocks.toolSubscriptions.push("cancel");
            return () => mocks.toolSubscriptions.push("cancel-stopped");
        },
    },
}));
vi.mock("@/utils/db", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getDatabases: mocks.getDatabases,
}));
vi.mock("./repertoireIndex", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    repertoireContext: mocks.repertoireContext,
}));
vi.mock("@/utils/coach/reviewDocuments", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    computeAnalysisKeyFromRoot: mocks.computeAnalysisKeyFromRoot,
}));
vi.mock("@/utils/coach/reviewPacket", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    reviewPacketFromGame: (...args: unknown[]) => mocks.reviewPacketFromGame(...args),
}));
vi.mock("@/platform/native", () => ({
    warn: vi.fn(() => Promise.resolve()),
    error: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

const { closingTabsAtom, tabsAtom } = await import("./atoms");
const turnEngine = vi.hoisted(() => vi.fn());
vi.mock("./turnEngine", () => ({ turnEngine }));

const {
    boundPersonalConversation,
    MAX_PERSONAL_SEGMENTS,
    personalCoachNoticeAcceptedAtom,
    personalConversationAtom,
    personalHistory,
    personalRunningTurnAtom,
} = await import("./personalCoach");
const {
    activePersonalTurnCount,
    addWaitingQuestion,
    applyPersonalTurnEvent,
    resetPersonalTurnForTests,
    sendPersonalCoachMessage,
    stopPersonalCoachTurn,
} = await import("./personalCoachTurns");
const { closeTreeStore, createTreeStore } = await import("./store/tree");
const { MAX_PERSONAL_MAINLINE_PLIES, boardNoteGame, boundedMainLine } =
    await import("./personalCoachBoard");
const { boardTurnGame, coachGameContext, MAX_COACH_GAME_BYTES } =
    await import("@/utils/coachContext");
const { getVariationLine } = await import("@/utils/chess");
const { normalizeEngineOptions } = await import("@/components/engines/engineOptions");

const KEY = "a".repeat(64);
const engine = {
    type: "local",
    id: "engine-1",
    name: "Engine",
    handle: { id: { id: "engine-ref" }, kind: "engine" },
    loaded: true,
    settings: [{ type: "string", name: "Threads", value: "4" }],
} as unknown as LocalEngine;

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let tabs: string[] = [];
let nextTab = 0;

function openTab() {
    const tab = `personal-board-tab-${nextTab++}`;
    tabs.push(tab);
    const tree = createTreeStore(tab);
    tree.getState().setState(defaultTree());
    tree.getState().makeMoves({ payload: ["e4", "e5"] });
    tree.getState().setComment("my idea");
    return { tab, tree };
}

function boardSend(tab: string, tree: ReturnType<typeof createTreeStore>) {
    const state = tree.getState();
    return {
        tab,
        tree,
        documentId: state.documentId,
        root: state.root,
        headers: state.headers,
        fen: state.currentNode().fen,
        path: [...state.position],
        engine,
        referenceDb: null as DatabaseHandle | null,
        summary: null,
        ownNames: new Set<string>(),
        workspace: null,
        debrief: false,
    };
}

function request(board?: ReturnType<typeof boardSend> & { origin?: string }) {
    return {
        question: "What now?",
        connection: "conn-1",
        model: "model",
        effort: null,
        language: "en-US",
        page: board ? ("board" as const) : ("coach" as const),
        ...(board ? { board } : {}),
    };
}

function acceptedStore() {
    const atoms = createStore();
    atoms.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    return atoms;
}

const completedBoard = {
    type: "completed",
    text: "Play [[Nf3]].",
    segments: [
        { type: "text", text: "Play " },
        { type: "line", san: ["Nf3"], uci: ["g1f3"], startFen: null },
        { type: "text", text: "." },
    ],
    board: { failedLines: 1 },
} satisfies PersonalTurnUpdate;

beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    resetPersonalTurnForTests();
    mocks.getDatabases.mockRejectedValue(new Error("no Library here"));
    mocks.prepareAnalysis.mockResolvedValue("analysis-ticket");
    mocks.cancelAnalysis.mockResolvedValue(undefined);
    mocks.prepareNativeRead.mockResolvedValue("read-ticket");
    mocks.cancelNativeRead.mockResolvedValue(undefined);
    mocks.notebookListCoachChanges.mockResolvedValue([]);
    mocks.notebookListEntries.mockResolvedValue({ entries: [], total: 1 });
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows: [], cut: false });
    mocks.repertoireContext.mockResolvedValue({ text: "1. e4 e5 2. Nf3", partial: true });
    mocks.computeAnalysisKeyFromRoot.mockResolvedValue(KEY);
});

afterEach(() => {
    for (const tab of tabs) closeTreeStore(tab);
    tabs = [];
    if (activePersonalTurnCount() !== 0) throw new Error("a personal turn was left running");
});

describe("the board part of a personal turn (step 4, K1)", () => {
    test("is built with the board turn's own assembly and sent under the tab's analysis reservation", async () => {
        const atoms = acceptedStore();
        const { tab, tree } = openTab();
        const game = {
            game: {
                sourceId: "database:mine.db3",
                contentId: "c".repeat(64),
                rowNumberHint: 9,
                players: "Me – Elena",
                dateKey: null,
                analysisKey: null,
            },
            orientation: "black" as const,
        };
        mocks.personalTurn.mockResolvedValue({
            ...completedBoard,
            board: { ...completedBoard.board, game },
        });
        await sendPersonalCoachMessage(
            atoms,
            request({ ...boardSend(tab, tree), origin: "database:db-1:9" }),
        );

        expect(mocks.prepareAnalysis).toHaveBeenCalledWith(tab);
        expect(mocks.prepareNativeRead).not.toHaveBeenCalled();
        const [, ticket, input] = mocks.personalTurn.mock.calls[0] as [
            string,
            string,
            PersonalTurnInput,
        ];
        expect(ticket).toBe("analysis-ticket");
        // The board part brings its own engine: a second one is refused natively.
        expect(turnEngine).not.toHaveBeenCalled();
        expect(input.engine).toBeUndefined();
        const state = tree.getState();
        // The same results as the board's own assembly for the same tree.
        expect(input.board).toEqual({
            tab,
            startFen: state.root.fen,
            moves: getVariationLine(state.root, state.position),
            // The game's main line from its root (step 11b, T1).
            mainline: ["e2e4", "e7e5"],
            game: coachGameContext(
                state.root,
                state.headers,
                state.position,
                MAX_COACH_GAME_BYTES,
                "readable",
            ),
            engine: engine.handle,
            engineId: "engine-1",
            uciOptions: normalizeEngineOptions(engine.settings ?? []),
            repertoire: "1. e4 e5 2. Nf3",
            repertoirePartial: true,
            analysisKey: KEY,
            debrief: false,
            noteGame: expect.objectContaining({ orientation: "white" }),
        });
        expect(input.board?.game).toContain("my idea");
        expect(mocks.repertoireContext).toHaveBeenCalledWith(state.currentNode().fen);
        expect(boardTurnGame(state.root, state.headers, state.position).game).toBe(
            input.board?.game,
        );

        // The answer keeps its segments, failed lines, position, path and game.
        const [, answer] = atoms.get(personalConversationAtom).messages;
        expect(answer).toMatchObject({
            role: "assistant",
            state: "completed",
            text: "Play [[Nf3]].",
            segments: completedBoard.segments,
            board: {
                failedLines: 1,
                fen: state.currentNode().fen,
                path: state.position,
                // What opens the board's game again once the tab shows another one.
                tab,
                origin: "database:db-1:9",
                game,
            },
        });
        // A later turn's history carries the answer's lines in double brackets.
        expect(personalHistory(atoms.get(personalConversationAtom))).toEqual([
            { role: "user", text: "What now?" },
            { role: "assistant", text: "Play [[Nf3]]." },
        ]);
    });

    test("names the stored game behind a clean board tab (area 2)", async () => {
        const atoms = acceptedStore();
        const database: DatabaseHandle = { id: { id: "games-db" }, kind: "database" };
        const tab = "cccccccc-cccc-4ccc-8ccc-000000000001";
        tabs.push(tab);
        const tree = createTreeStore(tab);
        tree.getState().setState(defaultTree());
        tree.getState().makeMoves({ payload: ["e4", "e5"] });
        tree.getState().save("b".repeat(64));
        atoms.set(
            tabsAtom,
            [
                {
                    value: tab,
                    name: "Game",
                    type: "analysis",
                    gameOrigin: { kind: "database", database, gameId: 7 },
                },
            ],
            tab,
        );
        mocks.personalTurn.mockResolvedValue(completedBoard);
        await sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
        let input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
        expect(input.board?.storedGame).toEqual({
            kind: "database",
            database,
            gameId: 7,
            mainlineKey: KEY,
        });
        expect(input.writesGameComments).toBe(true);

        // Unsaved changes on the board: the board names no stored game.
        tree.getState().setComment("an edit");
        await sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
        input = mocks.personalTurn.mock.calls[1][2] as PersonalTurnInput;
        expect(input.board?.storedGame).toBeUndefined();
    });

    /** A clean board on game 7, a turn that runs, and a question about that game which waits. */
    async function waitingAboutGame7() {
        const atoms = acceptedStore();
        const database: DatabaseHandle = { id: { id: "games-db" }, kind: "database" };
        const { tab, tree } = openTab();
        tree.getState().save("b".repeat(64));
        const showGame = (gameId: number) =>
            atoms.set(tabsAtom, [
                {
                    value: tab,
                    name: "Game",
                    type: "analysis",
                    gameOrigin: { kind: "database", database, gameId },
                },
            ]);
        showGame(7);
        const first = deferred<typeof completedBoard>();
        mocks.personalTurn.mockReturnValueOnce(first.promise);
        mocks.personalTurn.mockResolvedValue(completedBoard);
        const running = sendPersonalCoachMessage(atoms, request());
        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
        expect(addWaitingQuestion(atoms, request(boardSend(tab, tree)))).toBeNull();
        return {
            tree,
            showGame,
            answered: async () => {
                first.resolve(completedBoard);
                await running;
                await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
                await vi.waitFor(() => expect(activePersonalTurnCount()).toBe(0));
                return (mocks.personalTurn.mock.calls[1][2] as PersonalTurnInput).board;
            },
        };
    }

    test("a waiting question names no stored game once the tab stepped to another one", async () => {
        const { tree, showGame, answered } = await waitingAboutGame7();
        const next = defaultTree();
        next.sourceStamp = "c".repeat(64);
        tree.getState().setState(next);
        showGame(8);
        const board = await answered();
        expect(board?.mainline).toEqual(["e2e4", "e7e5"]);
        expect(board).not.toHaveProperty("storedGame");
    });

    test("a waiting question still names its game after a move was added and saved", async () => {
        const { tree, answered } = await waitingAboutGame7();
        tree.getState().makeMoves({ payload: ["Nf3"] });
        tree.getState().save("c".repeat(64));
        const saved = "d".repeat(64);
        mocks.computeAnalysisKeyFromRoot.mockImplementation(async (root) =>
            root === tree.getState().root ? saved : KEY,
        );
        // The key of the line as saved, not the one from when the question was asked.
        const board = await answered();
        expect(board?.analysisKey).toBe(KEY);
        expect(board?.storedGame).toMatchObject({ gameId: 7, mainlineKey: saved });
    });

    test("carries the chosen reference database, as the board's own turn does", async () => {
        const atoms = acceptedStore();
        const { tab, tree } = openTab();
        const referenceDb: DatabaseHandle = { id: { id: "reference-db" }, kind: "database" };
        mocks.personalTurn.mockResolvedValue(completedBoard);
        await sendPersonalCoachMessage(atoms, request({ ...boardSend(tab, tree), referenceDb }));
        const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
        expect(input.board?.referenceDb).toEqual(referenceDb);
    });

    test("a reference database switched off for the Coach, or an unreadable switch list, is not sent", async () => {
        const referenceDb: DatabaseHandle = { id: { id: "reference-db" }, kind: "database" };
        mocks.personalTurn.mockResolvedValue(completedBoard);
        mocks.getDatabases.mockResolvedValue({
            databases: [
                { type: "success", filename: "reference.db3", title: "Ref", file: referenceDb },
            ],
            unread: [],
        });
        const defaults = getDefaultStore();
        try {
            for (const [preference, sent] of [
                [{ off: [{ kind: "database" as const, fileName: "reference.db3" }] }, false],
                [{ off: [{ kind: "database" as const, fileName: "other.db3" }] }, true],
                [{ off: [], unreadable: true as const }, false],
            ] as [CoachLookupPreference, boolean][]) {
                mocks.personalTurn.mockClear();
                defaults.set(coachLookupAtom, preference);
                const atoms = acceptedStore();
                const { tab, tree } = openTab();
                await sendPersonalCoachMessage(
                    atoms,
                    request({ ...boardSend(tab, tree), referenceDb }),
                );
                const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
                expect(input.board).toBeDefined();
                expect(input.board?.referenceDb).toEqual(sent ? referenceDb : undefined);
            }
        } finally {
            defaults.set(coachLookupAtom, { off: [] });
        }
    });

    test("the turn serves its window's tools from before the command until it settles", async () => {
        mocks.toolSubscriptions.length = 0;
        const atoms = acceptedStore();
        const { tab, tree } = openTab();
        mocks.personalTurn.mockImplementation(async () => {
            mocks.toolSubscriptions.push("turn");
            return completedBoard;
        });
        await sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
        expect(mocks.toolSubscriptions).toEqual([
            "request",
            "cancel",
            "turn",
            "request-stopped",
            "cancel-stopped",
        ]);
        const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
        // Without a repertoire workspace the overview says there is none.
        expect(input.overview).toEqual({ kind: "none" });
    });

    test("the turn names the ready review sources of the same listing (area 1)", async () => {
        const club: DatabaseHandle = { id: { id: "club.db3" }, kind: "database" };
        mocks.getDatabases.mockResolvedValueOnce({
            databases: [{ type: "success", filename: "club.db3", title: "Club", file: club }],
            unread: [],
        });
        const atoms = acceptedStore();
        atoms.set(
            ownGamesIdentityAtom,
            markGameSource(EMPTY_OWN_GAMES_IDENTITY, { kind: "database", fileName: "club.db3" }),
        );
        mocks.personalTurn.mockResolvedValue(completedBoard);
        const { tab, tree } = openTab();
        await sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
        const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
        expect(input.reviewSources).toEqual([{ sourceId: "database:club.db3", database: club }]);
    });

    test("a turn whose Library cannot be listed says the look-up list is unavailable", async () => {
        mocks.getDatabases.mockRejectedValueOnce(new Error("listing failed"));
        const atoms = acceptedStore();
        mocks.personalTurn.mockResolvedValue(completedBoard);
        const { tab, tree } = openTab();
        await sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
        const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
        expect(input.lookup).toEqual({ kind: "unavailable" });
    });

    test("a game whose analysis key cannot be computed is sent without it and without a note game", async () => {
        const atoms = acceptedStore();
        const { tab, tree } = openTab();
        mocks.computeAnalysisKeyFromRoot.mockRejectedValueOnce(new Error("no digest"));
        mocks.personalTurn.mockResolvedValue(completedBoard);
        await sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
        const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
        expect(input.board).toBeDefined();
        expect(input.board).not.toHaveProperty("analysisKey");
        // Without a key no note game is offered either.
        expect(input.board).not.toHaveProperty("noteGame");
    });

    test("is absent from a question sent from the dock, which keeps the window's read reservation", async () => {
        const atoms = acceptedStore();
        mocks.personalTurn.mockResolvedValue({
            type: "completed",
            text: "Hi.",
            segments: [{ type: "text", text: "Hi." }],
        });
        await sendPersonalCoachMessage(atoms, request());
        const [, ticket, input] = mocks.personalTurn.mock.calls[0] as [
            string,
            string,
            PersonalTurnInput,
        ];
        expect(ticket).toBe("read-ticket");
        expect(input.board).toBeUndefined();
        expect(mocks.prepareAnalysis).not.toHaveBeenCalled();
        expect(mocks.repertoireContext).not.toHaveBeenCalled();
        expect(atoms.get(personalConversationAtom).messages[1]).not.toHaveProperty("board");
    });

    test("Stop cancels through the reservation the turn holds", async () => {
        for (const atBoard of [true, false]) {
            const atoms = acceptedStore();
            const { tab, tree } = openTab();
            const command = deferred<PersonalTurnUpdate>();
            mocks.personalTurn.mockReturnValueOnce(command.promise);
            const sent = sendPersonalCoachMessage(
                atoms,
                request(atBoard ? boardSend(tab, tree) : undefined),
            );
            await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalled());
            stopPersonalCoachTurn(atoms);
            expect(mocks.cancelAnalysis.mock.calls).toEqual(atBoard ? [["analysis-ticket"]] : []);
            expect(mocks.cancelNativeRead.mock.calls).toEqual(atBoard ? [] : [["read-ticket"]]);
            command.resolve({ type: "cancelled", text: "" });
            await sent;
            vi.clearAllMocks();
        }
    });

    const waits = ["repertoire", "analysis key", "games digest", "reservation"] as const;
    for (const wait of waits) {
        for (const ending of ["closing", "retired"] as const) {
            test(`a tab that is ${ending} during the ${wait} starts no turn`, async () => {
                const atoms = acceptedStore();
                const { tab, tree } = openTab();
                const gate = deferred<unknown>();
                if (wait === "repertoire")
                    mocks.repertoireContext.mockReturnValueOnce(gate.promise);
                if (wait === "analysis key") {
                    mocks.computeAnalysisKeyFromRoot.mockReturnValueOnce(gate.promise);
                }
                if (wait === "games digest") {
                    mocks.reviewCacheQueryReviewedWindow.mockReturnValueOnce(gate.promise);
                }
                if (wait === "reservation") mocks.prepareAnalysis.mockReturnValueOnce(gate.promise);
                const sent = sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
                await settle();
                await settle();
                if (ending === "closing") atoms.set(closingTabsAtom, new Set([tab]));
                else closeTreeStore(tab);
                const value =
                    wait === "repertoire"
                        ? { text: null, partial: false }
                        : wait === "analysis key"
                          ? KEY
                          : wait === "games digest"
                            ? { rows: [], cut: false }
                            : "late-ticket";
                gate.resolve(value);
                await sent;
                expect(mocks.personalTurn).not.toHaveBeenCalled();
                // A reservation that exists is given back, and no engine starts; before it,
                // nothing was reserved.
                expect(mocks.cancelAnalysis.mock.calls).toEqual(
                    wait === "reservation" ? [["late-ticket"]] : [],
                );
                expect(mocks.prepareAnalysis.mock.calls.length).toBe(
                    wait === "reservation" ? 1 : 0,
                );
                expect(atoms.get(personalRunningTurnAtom)).toBeNull();
                const answer = atoms.get(personalConversationAtom).messages[1];
                expect(answer).toMatchObject({ role: "assistant", state: "cancelled" });
            });
        }
    }

    test("a rejected command ends as cancelled when its tab began to close, and as failed otherwise", async () => {
        for (const closing of [true, false]) {
            const atoms = acceptedStore();
            const { tab, tree } = openTab();
            const command = deferred<PersonalTurnUpdate>();
            mocks.personalTurn.mockReturnValueOnce(command.promise);
            const sent = sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
            await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalled());
            if (closing) atoms.set(closingTabsAtom, new Set([tab]));
            command.reject(new CoachCommandError("invalidInput"));
            await sent;
            const answer = atoms.get(personalConversationAtom).messages[1];
            expect(answer).toMatchObject(
                closing ? { state: "cancelled" } : { state: "failed", error: "invalidInput" },
            );
            vi.clearAllMocks();
        }
    });

    test("the main line is sent whole up to the native bound and empty above it", () => {
        const atBound = Array.from({ length: MAX_PERSONAL_MAINLINE_PLIES }, () => "g1f3");
        expect(boundedMainLine(atBound)).toBe(atBound);
        expect(boundedMainLine([...atBound, "g1f3"])).toEqual([]);
    });

    test("a stopped board answer keeps its resolved moves with the board and game they are from", async () => {
        const atoms = acceptedStore();
        const { tab, tree } = openTab();
        const command = deferred<PersonalTurnUpdate>();
        mocks.personalTurn.mockReturnValueOnce(command.promise);
        const board = { ...boardSend(tab, tree), origin: "database:db-1:9" };
        const sent = sendPersonalCoachMessage(atoms, request(board));
        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalled());
        const turn = mocks.personalTurn.mock.calls[0][0] as string;
        const segment = {
            type: "gameMove" as const,
            halfMoves: 1,
            san: "e4",
            startFen: null,
            fen: "after e4",
        };
        const game = {
            game: {
                sourceId: "src",
                contentId: "c",
                rowNumberHint: 9,
                players: "Me – Elena",
                dateKey: null,
                analysisKey: null,
            },
            orientation: "white" as const,
        };
        applyPersonalTurnEvent(atoms, {
            turn,
            update: { type: "marks", marks: [{ written: "move:1.e4", segment }] },
        });
        applyPersonalTurnEvent(atoms, { turn, update: { type: "boardGame", game } });
        command.resolve({ type: "cancelled", text: "[[move:1.e4]]" });
        await sent;
        expect(atoms.get(personalConversationAtom).messages[1]).toMatchObject({
            state: "cancelled",
            segments: [segment],
            board: { fen: board.fen, path: board.path, tab, origin: "database:db-1:9", game },
        });
    });

    test("an engine or database activity carries its line into the running turn", async () => {
        const atoms = acceptedStore();
        const { tab, tree } = openTab();
        const command = deferred<PersonalTurnUpdate>();
        mocks.personalTurn.mockReturnValueOnce(command.promise);
        const sent = sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
        await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalled());
        const turnId = mocks.personalTurn.mock.calls[0][0] as string;
        applyPersonalTurnEvent(atoms, {
            turn: turnId,
            update: { type: "activity", source: "engine", text: null, line: ["Nf3", "Nc6"] },
        });
        expect(atoms.get(personalRunningTurnAtom)?.activity).toEqual({
            source: "engine",
            text: null,
            line: ["Nf3", "Nc6"],
        });
        // A call from a move of the game carries where it starts (step 11b, T3).
        applyPersonalTurnEvent(atoms, {
            turn: turnId,
            update: {
                type: "activity",
                source: "database",
                text: null,
                line: [],
                startHalfMoves: 0,
                beforeMove: "e4",
            },
        });
        expect(atoms.get(personalRunningTurnAtom)?.activity).toEqual({
            source: "database",
            text: null,
            line: [],
            startHalfMoves: 0,
            beforeMove: "e4",
        });
        command.resolve({ type: "cancelled", text: "" });
        await sent;
    });
});

describe("a board answer in the window's conversation", () => {
    test("is measured with its segments, position and path, and one over the segment bound keeps its words", () => {
        const long = "x".repeat(10_000);
        const plain = {
            id: crypto.randomUUID(),
            role: "assistant" as const,
            state: "completed" as const,
            text: long,
        };
        const board = {
            ...plain,
            id: crypto.randomUUID(),
            text: "short",
            segments: [{ type: "text" as const, text: long }] as PersonalSegment[],
            board: {
                fen: "8/8/8/8/8/8/8/8 w - - 0 1",
                path: [0, 0],
            },
        };
        // Ten board answers whose text is short still fill the 96 KiB bound by their segments.
        const messages = Array.from({ length: 10 }, () => ({ ...board, id: crypto.randomUUID() }));
        const bounded = boundPersonalConversation({ id: "c", messages });
        expect(bounded.messages.length).toBeLessThan(10);
        expect(boundPersonalConversation({ id: "c", messages: [plain] }).messages).toHaveLength(1);

        const segments = Array.from({ length: MAX_PERSONAL_SEGMENTS + 1 }, (_, index) =>
            index % 2 === 0
                ? { type: "text" as const, text: "a " }
                : { type: "line" as const, san: ["Nf3"], uci: ["g1f3"], startFen: null },
        );
        const many = { ...board, segments };
        const [fitted] = boundPersonalConversation({ id: "c", messages: [many] }).messages;
        expect(fitted).toMatchObject({
            segments: [{ type: "text" }],
            board: { fen: board.board.fen, path: [0, 0] },
        });
        const words = (fitted as typeof many).segments[0];
        expect(words.type === "text" && words.text.startsWith("a Nf3a ")).toBe(true);
    });
});

describe("the debrief's packet and note game on the send path (step 4, K2; area 1)", () => {
    test("the review packet travels in the board part, built from the tab's review", async () => {
        const atoms = acceptedStore();
        const { tab, tree } = openTab();
        const summary = { fingerprint: "f" } as never;
        mocks.reviewPacketFromGame.mockReturnValue("Game: Me vs Them.");
        mocks.personalTurn.mockResolvedValue(completedBoard);
        await sendPersonalCoachMessage(atoms, request({ ...boardSend(tab, tree), summary }));
        const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
        expect(input.board?.reviewPacket).toBe("Game: Me vs Them.");
        expect(mocks.reviewPacketFromGame).toHaveBeenCalledWith(
            expect.objectContaining({ root: tree.getState().root, summary }),
        );
    });

    test("an unreviewed game with clocks sends its clock times, one without sends none", async () => {
        const atoms = acceptedStore();
        const { tab, tree } = openTab();
        mocks.reviewPacketFromGame.mockReturnValue(null);
        mocks.personalTurn.mockResolvedValue(completedBoard);
        await sendPersonalCoachMessage(atoms, request(boardSend(tab, tree)));
        const without = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
        expect(without.board && "clockTimes" in without.board).toBe(false);

        const root = structuredClone(tree.getState().root);
        root.children[0].clock = 5000;
        const headers = { ...tree.getState().headers, time_control: "5400+30" };
        await sendPersonalCoachMessage(
            atoms,
            request({ ...boardSend(tab, tree), root, headers, summary: null }),
        );
        const board = (mocks.personalTurn.mock.calls[1][2] as PersonalTurnInput).board;
        expect(board?.reviewPacket).toBeUndefined();
        expect(board?.clockTimes).toContain("Time control: 1:30:00 at the start, +0:30 per move.");
        expect(board?.clockTimes).toContain("1:23:20/7:10");
    });

    test("the board part carries the game for a note the Coach writes with game board (area 1)", async () => {
        const atoms = acceptedStore();
        const { tab, tree } = openTab();
        mocks.personalTurn.mockResolvedValue(completedBoard);
        await sendPersonalCoachMessage(atoms, request({ ...boardSend(tab, tree), debrief: true }));
        const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
        const { headers } = tree.getState();
        expect(input.board?.noteGame).toEqual({
            white: headers.white,
            black: headers.black,
            date: headers.date ?? "",
            result: headers.result,
            event: headers.event,
            orientation: headers.orientation === "black" ? "black" : "white",
        });
        expect(boardNoteGame({ ...headers, time_control: "900+10" })).toMatchObject({
            timeClass: "rapid",
        });
        // A completed answer carries no proposal of its own any more.
        const answer = atoms.get(personalConversationAtom).messages.at(-1);
        expect(answer && "gameNoteProposal" in answer).toBe(false);
    });
});
