import { createStore } from "jotai";
import { afterEach, describe, expect, test, vi } from "vitest";

// A stored value that does not pass its check is logged through the native log.
vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/native")>()),
    warn: vi.fn().mockResolvedValue(undefined),
}));
import type { CoachError, PersonalGameNoteProposal } from "@/bindings";
import { EMPTY_HISTORY_COUNTS, type HistoryGame, readGameKey } from "@/utils/coach/gameHistory";
import { GAME_NOTE_MAX_CONCLUSION_BYTES } from "@/utils/coach/notebook";
import {
    type GameNoteRun,
    gameNoteAnswered,
    gameNoteFailed,
    GAME_IMPORT_LAST_SOURCE_KEY,
    GAME_IMPORT_READ_GAMES_KEY,
    gameImportLastSourceAtom,
    gameImportReadGamesAtom,
    gameNotesToSave,
    gameReviewUnfinished,
    initialGameImportSource,
    MAX_READ_GAMES,
    openGameNoteEdit,
    PER_GAME_ERRORS,
    withReadGames,
    startGameNoteRun,
    stopGameNoteRun,
    unreadGames,
    updateGameNoteProposal,
} from "./gameNoteImport";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const CATEGORIES = [
    { id: "cat-tactic", name: "Missed tactic" },
    { id: "cat-time", name: "Time trouble" },
];

function game(index: number): HistoryGame {
    return {
        gameId: index,
        analysisKey: String(index).repeat(64).slice(0, 64),
        text: `1. e4 {comment ${index}} e5`,
        userSide: "white",
        snapshot: {
            analysisKey: String(index).repeat(64).slice(0, 64),
            white: "Me",
            black: `Rival ${index}`,
            date: "2026.11.01",
            dateKey: "20261101",
            result: "1-0",
            event: "Club",
            mainlinePlies: 2,
            startFen: START,
            orientation: "white",
            mainlineSan: ["e4", "e5"],
            mainlineMoves: [
                { movesBefore: 0, positionFen: START, moveSan: "e4", moveLabel: "1. e4" },
                { movesBefore: 1, positionFen: AFTER_E4, moveSan: "e5", moveLabel: "1… e5" },
            ],
        },
    };
}

function run(count: number): GameNoteRun {
    return startGameNoteRun(
        Array.from({ length: count }, (_, index) => game(index + 1)),
        { ...EMPTY_HISTORY_COUNTS, lookedAt: count },
        null,
    );
}

const PROPOSAL: PersonalGameNoteProposal = {
    conclusion: "I played too fast.",
    takeaways: [
        { moveNumber: 1, side: "black", category: "time trouble", text: "Two minutes left." },
        { moveNumber: 30, side: "white", category: "Unknown kind", text: "For the whole game." },
    ],
    shortened: false,
};
const NOTHING: PersonalGameNoteProposal = { conclusion: "", takeaways: [], shortened: false };

describe("a run of game notes", () => {
    test("an answer is laid onto its game with step 4's mapping; nothing to note makes no proposal", () => {
        let state = gameNoteAnswered(run(2), 0, PROPOSAL, CATEGORIES);
        expect(state.next).toBe(1);
        expect(state.proposals).toHaveLength(1);
        const [first, second] = state.proposals[0].takeaways;
        expect(first.move?.moveLabel).toBe("1… e5");
        expect(first.categoryId).toBe("cat-time");
        // A move the main line does not have becomes a takeaway for the whole game.
        expect(second.move).toBeNull();
        expect(second.categoryId).toBeNull();
        state = gameNoteAnswered(state, 1, NOTHING, CATEGORIES);
        expect(state.stage).toBe("review");
        expect(state.nothingToNote).toEqual([1]);
        expect(state.proposals).toHaveLength(1);
    });

    test("an answer for another game than the one read changes nothing", () => {
        const state = run(2);
        expect(gameNoteAnswered(state, 1, PROPOSAL, CATEGORIES)).toBe(state);
        expect(gameNoteFailed(state, 1, "network")).toBe(state);
        const stopped = stopGameNoteRun(state);
        expect(gameNoteAnswered(stopped, 0, PROPOSAL, CATEGORIES)).toBe(stopped);
    });

    // The seven codes the plan names as failures of one game (H2), and the overload that
    // d-20261207-06 split from providerFailure, written out here.
    const perGame: CoachError[] = [
        "proposalsUnreadable",
        "answerCutOff",
        "contentFiltered",
        "providerTimeout",
        "providerOverloaded",
        "requestTooLong",
        "providerFailure",
        "network",
        "limitExceeded",
    ];

    test("the per-game codes are exactly the plan's seven, the overload and the request that is too long", () => {
        expect([...PER_GAME_ERRORS].sort()).toEqual([...perGame].sort());
    });

    test.each(perGame)("%s lists the game as not read and goes on", (code) => {
        const state = gameNoteFailed(run(3), 0, code);
        expect(state.stage).toBe("reading");
        expect(state.next).toBe(1);
        expect(state.notRead).toEqual([{ game: 0, error: code }]);
    });

    test("three failures of single games in a row stop the run; an answer between resets the count", () => {
        let state = run(6);
        state = gameNoteFailed(state, 0, "network");
        state = gameNoteFailed(state, 1, "providerTimeout");
        state = gameNoteAnswered(state, 2, PROPOSAL, CATEGORIES);
        state = gameNoteFailed(state, 3, "proposalsUnreadable");
        state = gameNoteFailed(state, 4, "answerCutOff");
        expect(state.stage).toBe("reading");
        state = gameNoteFailed(state, 5, "contentFiltered");
        expect(state.stage).toBe("review");
        expect(state.stop).toEqual({ kind: "failuresInARow", error: "contentFiltered" });
        expect(state.notRead.map(({ game }) => game)).toEqual([0, 1, 3, 4, 5]);
        expect(unreadGames(state)).toBe(0);
    });

    test("three failures in a row in a longer run count the failed game once", () => {
        let state = run(10);
        state = gameNoteFailed(state, 0, "network");
        state = gameNoteFailed(state, 1, "network");
        state = gameNoteFailed(state, 2, "network");
        expect(state.notRead).toHaveLength(3);
        expect(unreadGames(state)).toBe(7);
    });

    test.each([
        "rateLimited",
        "usageLimitReached",
        "creditsExhausted",
        "signInAgain",
        "keyRejected",
        "modelUnavailable",
        "unavailable",
        "busy",
        "invalidInput",
    ] satisfies CoachError[])("%s stops the run at once and opens the review", (code) => {
        let state = gameNoteAnswered(run(4), 0, PROPOSAL, CATEGORIES);
        state = gameNoteFailed(state, 1, code);
        expect(state.stage).toBe("review");
        expect(state.stop).toEqual({ kind: "error", error: code });
        expect(state.proposals).toHaveLength(1);
        expect(unreadGames(state)).toBe(3);
    });

    test("Stop opens the review with the games read so far", () => {
        let state = gameNoteAnswered(run(3), 0, PROPOSAL, CATEGORIES);
        state = stopGameNoteRun(state);
        expect(state.stage).toBe("review");
        expect(state.stop).toEqual({ kind: "stopped" });
        expect(unreadGames(state)).toBe(2);
    });

    test("a proposal edited down to nothing is switched off and cannot be switched on", () => {
        let state = gameNoteAnswered(run(1), 0, PROPOSAL, CATEGORIES);
        state = updateGameNoteProposal(state, 0, { include: false });
        expect(state.proposals[0].include).toBe(false);
        state = updateGameNoteProposal(state, 0, { include: true });
        expect(state.proposals[0].include).toBe(true);
        state = updateGameNoteProposal(state, 0, { conclusion: "  ", takeaways: [] });
        expect(state.proposals[0].include).toBe(false);
        state = updateGameNoteProposal(state, 0, { include: true });
        expect(state.proposals[0].include).toBe(false);
    });
});

describe("the save of a run", () => {
    test("the switched-on proposals become notes as the board stores them, without marks", () => {
        let state = gameNoteAnswered(run(3), 0, PROPOSAL, CATEGORIES);
        state = gameNoteAnswered(state, 1, PROPOSAL, CATEGORIES);
        state = gameNoteAnswered(state, 2, PROPOSAL, CATEGORIES);
        state = updateGameNoteProposal(state, 1, { include: false });
        const notes = gameNotesToSave(
            state,
            CATEGORIES.map((category, index) => ({ ...category, sortOrder: index })),
        );
        expect(notes?.map((note) => note.analysisKey)).toEqual([
            game(1).analysisKey,
            game(3).analysisKey,
        ]);
        const [first] = notes!;
        expect(first).toMatchObject({
            white: "Me",
            black: "Rival 1",
            mainlineSan: ["e4", "e5"],
            conclusion: "I played too fast.",
            principleMarks: [],
        });
        // The takeaway on 1… e5 keeps its move; the one for a move the game lacks is for the whole game.
        expect(first.takeaways).toEqual([
            {
                movesBefore: 1,
                positionFen: AFTER_E4,
                moveSan: "e5",
                moveLabel: "1… e5",
                categoryId: "cat-time",
                text: "Two minutes left.",
            },
            {
                movesBefore: null,
                positionFen: null,
                moveSan: null,
                moveLabel: null,
                categoryId: null,
                text: "For the whole game.",
            },
        ]);
    });

    test("a proposal outside the game note's bounds stops the save before anything is sent", () => {
        const categories = CATEGORIES.map((category, index) => ({ ...category, sortOrder: index }));
        let state = gameNoteAnswered(run(1), 0, PROPOSAL, CATEGORIES);
        expect(gameNotesToSave(state, categories)).toHaveLength(1);
        state = updateGameNoteProposal(state, 0, {
            conclusion: "c".repeat(GAME_NOTE_MAX_CONCLUSION_BYTES + 1),
        });
        expect(gameNotesToSave(state, categories)).toBeNull();
    });
});

describe("initialGameImportSource (step 8, R2.4)", () => {
    const listed = ["collection:col-1", "collection:col-2"];

    test("the remembered source while it is listed", () => {
        expect(initialGameImportSource(listed, "collection:col-2")).toBe("collection:col-2");
    });

    test("the first source when none is remembered or the remembered one is gone", () => {
        expect(initialGameImportSource(listed, null)).toBe("collection:col-1");
        expect(initialGameImportSource(listed, "collection:gone")).toBe("collection:col-1");
    });

    test("none when nothing is listed", () => {
        expect(initialGameImportSource([], "collection:col-2")).toBeNull();
    });
});

describe("gameImportLastSourceAtom (step 8, R2.4)", () => {
    afterEach(() => localStorage.removeItem(GAME_IMPORT_LAST_SOURCE_KEY));

    /** The atom as a new start of the app reads it: the module loaded again, a new store. */
    async function afterRestart() {
        vi.resetModules();
        const reloaded = await import("./gameNoteImport");
        return createStore().get(reloaded.gameImportLastSourceAtom);
    }

    test("a stored source is written to the storage and read again after a restart", async () => {
        createStore().set(gameImportLastSourceAtom, "collection:col-2");
        expect(JSON.parse(localStorage.getItem(GAME_IMPORT_LAST_SOURCE_KEY) ?? "null")).toBe(
            "collection:col-2",
        );
        // Read without a component subscribed, as the dialog's listing reads it.
        expect(await afterRestart()).toBe("collection:col-2");
    });

    test.each([
        ["not JSON", "{"],
        ["not a string", "42"],
        ["over its bound", JSON.stringify("x".repeat(513))],
    ])("a stored value that is %s reads as none", async (_case, raw) => {
        localStorage.setItem(GAME_IMPORT_LAST_SOURCE_KEY, raw);
        expect(await afterRestart()).toBeNull();
    });
});

describe("the games read without a stored note (f-20261229-26)", () => {
    afterEach(() => localStorage.removeItem(GAME_IMPORT_READ_GAMES_KEY));

    const key = (index: number) => readGameKey(game(index));

    /** Game 1 held nothing, 2 is kept, 3 is switched off, 4 failed, 5 was not read. */
    function mixedRun(): GameNoteRun {
        let state = run(5);
        state = gameNoteAnswered(state, 0, NOTHING, CATEGORIES);
        state = gameNoteAnswered(state, 1, PROPOSAL, CATEGORIES);
        state = gameNoteAnswered(state, 2, PROPOSAL, CATEGORIES);
        state = gameNoteFailed(state, 3, "proposalsUnreadable");
        return updateGameNoteProposal(stopGameNoteRun(state), 2, { include: false });
    }

    test("keeps the empty and the declined games, never a failed or unread one", () => {
        expect(withReadGames([], mixedRun())).toEqual([key(1), key(3)]);
    });

    test("a game whose note is saved now leaves the list", () => {
        expect(withReadGames([key(2), key(9)], mixedRun())).toEqual([key(9), key(1), key(3)]);
    });

    test("the list is bounded, the oldest first out", () => {
        const full = Array.from({ length: MAX_READ_GAMES }, (_, n) =>
            n.toString(16).padStart(16, "0"),
        );
        const next = withReadGames(full, mixedRun());
        expect(next).toHaveLength(MAX_READ_GAMES);
        expect(next[0]).toBe(full[2]);
        expect(next.slice(-2)).toEqual([key(1), key(3)]);
    });

    test("a review is finished once no note is switched on and no editor is open", () => {
        const state = mixedRun();
        expect(gameReviewUnfinished(state)).toBe(true);
        const declined = updateGameNoteProposal(state, 1, { include: false });
        expect(gameReviewUnfinished(declined)).toBe(false);
        expect(gameReviewUnfinished(openGameNoteEdit(declined, 1))).toBe(true);
    });

    test("is read again after a restart, and what is no key is dropped", async () => {
        const afterRestart = async () => {
            vi.resetModules();
            const reloaded = await import("./gameNoteImport");
            return createStore().get(reloaded.gameImportReadGamesAtom);
        };
        createStore().set(gameImportReadGamesAtom, [key(1)]);
        expect(await afterRestart()).toEqual([key(1)]);
        localStorage.setItem(GAME_IMPORT_READ_GAMES_KEY, JSON.stringify([key(2), "x", 3]));
        expect(await afterRestart()).toEqual([key(2)]);
        localStorage.setItem(GAME_IMPORT_READ_GAMES_KEY, "{");
        expect(await afterRestart()).toEqual([]);
    });
});
