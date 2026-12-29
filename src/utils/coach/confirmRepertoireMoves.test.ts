import { createStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ReportPosition } from "@/bindings";
import { activeUserReportsAtom, enginesAtom } from "@/state/atoms";

const mocks = vi.hoisted(() => ({
    prepareAnalysis: vi.fn(),
    analyzeGame: vi.fn(),
    cancelAnalysis: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({
    tauri: { ...mocks, reconcileEngineAttachments: vi.fn().mockResolvedValue(undefined) },
}));

const { confirmRepertoireMoves, LAST_END_MS } = await import("./confirmRepertoireMoves");

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const ENGINE = {
    type: "local" as const,
    id: "sf",
    name: "Stockfish",
    version: "17",
    handle: { kind: "engine" as const, id: { id: "e1" } },
    filename: "stockfish",
    loaded: true,
};

/** A White-relative evaluation, as the native report gives it. */
function searched(cp: number, san = "d4", depth = 22): ReportPosition {
    return {
        best: [{ score: { value: { type: "cp", value: cp }, wdl: null }, sanMoves: [san], depth }],
        terminal: null,
        isSacrifice: false,
    } as unknown as ReportPosition;
}

let atoms: ReturnType<typeof createStore>;
let controller: AbortController;
const confirm = (...moves: { fen: string; san: string }[]) =>
    confirmRepertoireMoves(atoms, { kind: "confirmRepertoireMoves", moves }, controller.signal);
const textOf = async (outcome: ReturnType<typeof confirm>) => {
    const answer = await outcome;
    return answer.kind === "ok" ? answer.text : answer;
};

beforeEach(async () => {
    vi.clearAllMocks();
    atoms = createStore();
    await atoms.set(enginesAtom, [ENGINE]);
    vi.useFakeTimers();
    atoms.set(activeUserReportsAtom, 0);
    controller = new AbortController();
    mocks.prepareAnalysis.mockResolvedValue("op");
    mocks.cancelAnalysis.mockResolvedValue(null);
    mocks.analyzeGame.mockResolvedValue({ positions: [searched(30), searched(-60, "e5", 20)] });
});
afterEach(() => vi.useRealTimers());

test("tells both evaluations from the player's side, White's and Black's", async () => {
    expect(await textOf(confirm({ fen: START, san: "g4" }))).toContain(
        "-0.60; the engine's best move is d4 +0.30; loses 0.90; depth 22 before and 20 after the move",
    );
    expect(mocks.analyzeGame.mock.calls[0][5]).toMatchObject({ fen: START, moves: ["g2g4"] });
    // The same White-relative numbers are good for Black: nothing is lost.
    expect(await textOf(confirm({ fen: AFTER_E4, san: "e5" }))).toContain("+0.60;");
    expect(await textOf(confirm({ fen: AFTER_E4, san: "e5" }))).toContain("loses 0.00");
});

test("counts as the player's analysis while it runs, and never afterwards", async () => {
    mocks.analyzeGame.mockImplementation(async () => {
        expect(atoms.get(activeUserReportsAtom)).toBe(1);
        return { positions: [searched(0), searched(0)] };
    });
    await confirm({ fen: START, san: "e4" });
    expect(mocks.analyzeGame).toHaveBeenCalledOnce();
    expect(atoms.get(activeUserReportsAtom)).toBe(0);
    mocks.analyzeGame.mockRejectedValue(new Error("engine died"));
    expect(await textOf(confirm({ fen: START, san: "e4" }))).toContain("the engine failed");
    expect(atoms.get(activeUserReportsAtom)).toBe(0);
});

test("an engine without an evaluation is told apart from one that failed", async () => {
    const nothing = { best: [], terminal: null, isSacrifice: false } as unknown as ReportPosition;
    for (const positions of [[], [nothing, nothing], [searched(10), nothing]]) {
        mocks.analyzeGame.mockResolvedValue({ positions });
        expect(await textOf(confirm({ fen: START, san: "e4" }))).toContain(
            "the engine gave no evaluation",
        );
    }
});

test("a report of the player and a missing engine refuse without a search", async () => {
    atoms.set(activeUserReportsAtom, 1);
    expect(await textOf(confirm({ fen: START, san: "e4" }))).toContain("report of the player");
    expect(atoms.get(activeUserReportsAtom)).toBe(1);
    atoms.set(activeUserReportsAtom, 0);
    await atoms.set(enginesAtom, []);
    expect(await textOf(confirm({ fen: START, san: "e4" }))).toContain("No chess engine");
    expect(mocks.prepareAnalysis).not.toHaveBeenCalled();
});

test("engines that are not read yet are not called missing", async () => {
    atoms = createStore();
    await expect(confirm({ fen: START, san: "e4" })).resolves.toEqual({
        kind: "error",
        code: "unavailable",
    });
});

/** A search that lasts until it is cancelled, as a native one ends. */
function endless() {
    let cancelled: (cause: Error) => void;
    mocks.analyzeGame.mockImplementation(
        () => new Promise((_resolve, reject) => (cancelled = reject)),
    );
    mocks.cancelAnalysis.mockImplementation(async () => cancelled(new Error("cancelled")));
}

test("the end of the turn cancels the native search", async () => {
    endless();
    const outcome = confirm({ fen: START, san: "e4" });
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await expect(outcome).resolves.toEqual({ kind: "error", code: "tooSlow" });
    expect(mocks.cancelAnalysis).toHaveBeenCalledWith("op");
    expect(atoms.get(activeUserReportsAtom)).toBe(0);
});

test("an abort between the two commands releases the reservation and searches nothing", async () => {
    mocks.prepareAnalysis.mockImplementation(async () => {
        controller.abort();
        return "op";
    });
    await expect(confirm({ fen: START, san: "e4" })).resolves.toEqual({
        kind: "error",
        code: "tooSlow",
    });
    expect(mocks.cancelAnalysis).toHaveBeenCalledWith("op");
    expect(mocks.analyzeGame).not.toHaveBeenCalled();
});

test("a move that overruns ends by itself, and the finished ones are answered", async () => {
    vi.useRealTimers();
    // The overrun is a timeout of the platform, which no fake timer moves.
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const overrun = new AbortController();
    timeout.mockReturnValueOnce(new AbortController().signal).mockReturnValueOnce(overrun.signal);
    endless();
    mocks.analyzeGame.mockResolvedValueOnce({ positions: [searched(10), searched(10)] });
    const outcome = confirm({ fen: START, san: "d4" }, { fen: START, san: "e4" });
    await vi.waitFor(() => expect(mocks.analyzeGame).toHaveBeenCalledTimes(2));
    overrun.abort();
    const text = await textOf(outcome);
    expect(text).toContain("- d4 in");
    expect(text).toContain("loses 0.00");
    expect(text).toMatch(/- e4 in .*not checked: the time for one call was used up/);
    expect(timeout.mock.calls[0][0]).toBeLessThanOrEqual(LAST_END_MS);
    timeout.mockRestore();
});

test("no move is started late in the call", async () => {
    mocks.analyzeGame.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 14_000);
        return { positions: [searched(0), searched(0)] };
    });
    const text = await textOf(confirm({ fen: START, san: "d4" }, { fen: START, san: "e4" }));
    expect(mocks.analyzeGame).toHaveBeenCalledOnce();
    expect(text).toMatch(/- e4: not checked/);
});
