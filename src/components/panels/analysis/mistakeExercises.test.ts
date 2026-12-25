import { parseUci } from "chessops";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { MistakeExercise } from "@/state/atoms";
import { createTreeStore } from "@/state/store/tree";
import type { LocalEngine } from "@/utils/engines";
import type { KeyMomentItem } from "@/utils/gameReview";
import {
    buildMistakeExercises,
    checkAttempt,
    describeAttempt,
    knownVerdict,
    nextExercise,
    startMistakePractice,
} from "./mistakeExercises";

const native = vi.hoisted(() => ({
    prepareAnalysis: vi.fn(),
    analyzeGame: vi.fn(),
    cancelAnalysis: vi.fn(),
    warnSafely: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({ tauri: native }));
vi.mock("@/platform/errors", async (original) => ({
    ...(await original<typeof import("@/platform/errors")>()),
    warnSafely: native.warnSafely,
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

const AFTER_BC4 = "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3";
const exercise: MistakeExercise = {
    fen: AFTER_BC4,
    previousMove: ["f1", "c4"],
    halfMoves: 6,
    playedSan: "Nf6",
    betterLine: ["g6", "Qf3"],
};
const engine = {
    type: "local",
    id: "engine",
    name: "Stockfish",
    handle: { id: { id: "handle" }, kind: "engine" },
    settings: [{ type: "spin", name: "Hash", value: 64 }],
} as unknown as LocalEngine;

function item(overrides: Partial<KeyMomentItem>): KeyMomentItem {
    return {
        path: [0, 0],
        beforePath: [0],
        beforeFen: "before",
        halfMoves: 2,
        san: "f6",
        color: "black",
        engineMark: "??",
        playerMark: null,
        override: null,
        betterLine: ["e5"],
        ...overrides,
    } as KeyMomentItem;
}

const score = (value: number, uci: string, type = "cp") => ({
    score: { value: { type, value }, wdl: null },
    uciMoves: [uci],
});
const position = (...best: ReturnType<typeof score>[]) => ({
    best,
    terminal: null as string | null,
    isSacrifice: false,
});

beforeEach(() => {
    native.prepareAnalysis.mockReset().mockResolvedValue("ticket");
    native.analyzeGame.mockReset();
    native.cancelAnalysis.mockReset().mockResolvedValue(null);
    native.warnSafely.mockReset();
});

describe("buildMistakeExercises", () => {
    test("takes the engine's mistakes and blunders per side with the move before", () => {
        const store = createTreeStore();
        store.getState().makeMoves({ payload: ["e4", "f6"], mainline: true });
        const { root } = store.getState();
        const built = buildMistakeExercises(
            [
                item({}),
                item({ color: "white", path: [0], beforePath: [], engineMark: "?", san: "e4" }),
                item({ engineMark: "?!" }),
                item({ engineMark: "!" }),
                item({ engineMark: null, playerMark: "??" }),
                item({ override: "removed" }),
                item({ override: "changed", playerMark: "?" }),
                item({ betterLine: [] }),
            ],
            root,
        );
        expect(built.black).toEqual([
            {
                fen: "before",
                previousMove: ["e2", "e4"],
                halfMoves: 2,
                playedSan: "f6",
                betterLine: ["e5"],
            },
        ]);
        expect(built.white).toHaveLength(1);
        expect(built.white[0].previousMove).toBeNull();
    });
});

describe("verdicts without the engine", () => {
    test("the better move and mate are good, the game's move is the mistake, the rest is open", () => {
        expect(knownVerdict(exercise, { uci: "g7g6", san: "g6" })).toBe("good");
        expect(knownVerdict(exercise, { uci: "h5f7", san: "Qxf7#" })).toBe("good");
        expect(knownVerdict(exercise, { uci: "g8f6", san: "Nf6" })).toBe("mistake");
        expect(knownVerdict(exercise, { uci: "d8e7", san: "Qe7" })).toBeNull();
    });

    test("describes a legal move and refuses an illegal one", () => {
        expect(describeAttempt(AFTER_BC4, parseUci("d8e7")!)).toEqual({ uci: "d8e7", san: "Qe7" });
        expect(describeAttempt(AFTER_BC4, parseUci("d8d5")!)).toBeNull();
    });
});

describe("checkAttempt", () => {
    const check = (signal = new AbortController().signal) =>
        checkAttempt({
            tab: "tab",
            engine,
            goMode: { t: "Depth", c: 12 },
            exercise,
            move: parseUci("d8e7")!,
            attempt: { uci: "d8e7", san: "Qe7" },
            signal,
        });

    test("searches the position before and after the move to the review's limit", async () => {
        native.analyzeGame.mockResolvedValue({
            positions: [position(score(-50, "g7g6")), position(score(-40, "g1f3"))],
        });
        await expect(check()).resolves.toBe("good");
        expect(native.prepareAnalysis).toHaveBeenCalledWith("tab", { signal: expect.anything() });
        const [id, tab, handle, engineId, goMode, options, uciOptions] =
            native.analyzeGame.mock.calls[0];
        expect([id, tab, handle, engineId]).toEqual(["ticket", "tab", engine.handle, "engine"]);
        expect(goMode).toEqual({ t: "Depth", c: 12 });
        expect(options).toEqual({
            annotateNovelties: false,
            fen: AFTER_BC4,
            referenceDb: null,
            moves: ["d8e7"],
        });
        expect(uciOptions.map((option: { name: string }) => option.name)).toContain("Hash");
        expect(native.cancelAnalysis).not.toHaveBeenCalled();
    });

    // Black moves, so a White-relative rise is Black's loss.
    test.each([
        ["an inaccuracy", 30, "mistake"],
        ["a blunder", 400, "mistake"],
        ["a better result", -300, "good"],
    ])("judges %s from the mover's side", async (_name, after, verdict) => {
        native.analyzeGame.mockResolvedValue({
            positions: [position(score(-50, "g7g6")), position(score(after, "g1f3"))],
        });
        await expect(check()).resolves.toBe(verdict);
    });

    // White moves, so the same White-relative rise is White's gain.
    test.each([
        [400, "good"],
        [-400, "mistake"],
    ])("judges White's move reaching %i from White's side", async (after, verdict) => {
        native.analyzeGame.mockResolvedValue({
            positions: [position(score(20, "g1f3")), position(score(after, "b8c6"))],
        });
        await expect(
            checkAttempt({
                tab: "tab",
                engine,
                goMode: { t: "Depth", c: 12 },
                exercise: {
                    fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
                    previousMove: null,
                    halfMoves: 3,
                    playedSan: "Qh5",
                    betterLine: ["Nf3"],
                },
                move: parseUci("b1c3")!,
                attempt: { uci: "b1c3", san: "Nc3" },
                signal: new AbortController().signal,
            }),
        ).resolves.toBe(verdict);
    });

    test("a drawn end position is judged, a missing evaluation is not", async () => {
        native.analyzeGame.mockResolvedValueOnce({
            positions: [position(score(0, "g7g6")), { ...position(), terminal: "draw" }],
        });
        await expect(check()).resolves.toBe("good");
        native.analyzeGame.mockResolvedValueOnce({
            positions: [position(), position(score(0, "g1f3"))],
        });
        await expect(check()).resolves.toBe("unknown");
        native.analyzeGame.mockResolvedValueOnce({
            positions: [position(score(0, "g7g6")), position()],
        });
        await expect(check()).resolves.toBe("unknown");
    });

    test("an abort before the search cancels the ticket and starts nothing", async () => {
        const controller = new AbortController();
        native.prepareAnalysis.mockImplementation(async () => {
            controller.abort();
            return "ticket";
        });
        await expect(check(controller.signal)).resolves.toBe("unknown");
        expect(native.cancelAnalysis).toHaveBeenCalledWith("ticket");
        expect(native.analyzeGame).not.toHaveBeenCalled();
    });

    test("an abort during the search cancels it once; a failed cancel is only logged", async () => {
        const controller = new AbortController();
        native.cancelAnalysis.mockRejectedValue(new Error("gone"));
        let fail!: (error: Error) => void;
        native.analyzeGame.mockReturnValue(new Promise((_, reject) => (fail = reject)));
        const checking = check(controller.signal);
        await vi.waitFor(() => expect(native.analyzeGame).toHaveBeenCalled());
        controller.abort();
        fail(new Error("cancelled"));
        await expect(checking).rejects.toThrow("cancelled");
        expect(native.cancelAnalysis).toHaveBeenCalledTimes(1);
        await vi.waitFor(() => expect(native.warnSafely).toHaveBeenCalledTimes(1));
        expect(native.warnSafely.mock.calls[0][0]).toContain("ticket");
    });
});

test("an exercise follows the next, and the last one finishes", () => {
    const first = startMistakePractice(
        {
            documentId: 1,
            goMode: { t: "Depth", c: 12 },
            exercises: { white: [], black: [exercise, exercise] },
        },
        "black",
    );
    const second = nextExercise({ ...first, phase: { kind: "shown" } });
    expect(second).toMatchObject({ index: 1, phase: { kind: "solving" } });
    expect(nextExercise(second)).toMatchObject({ index: 1, phase: { kind: "finished" } });
});

test("castling before the mistake is marked on the king's squares", () => {
    const store = createTreeStore();
    store.getState().setFen("4k3/8/8/8/8/8/8/4K2R w K - 0 1");
    store.getState().makeMoves({ payload: ["O-O", "Kd7"], mainline: true });
    const { root } = store.getState();
    expect(root.children[0].move).toEqual(parseUci("e1h1"));
    const built = buildMistakeExercises([item({})], root);
    expect(built.black[0].previousMove).toEqual(["e1", "g1"]);
});
