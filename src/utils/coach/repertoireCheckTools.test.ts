import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ChessDbAnswer, RepertoireCheckPart, RepertoireCheckQuery } from "@/bindings";
import { NotebookCommandError, RepertoireCheckCommandError } from "@/platform/coach";
import {
    chessDbNoticeAcceptedAtom,
    repertoireCheckAtom,
    repertoireCheckProgressAtom,
    repertoireCheckResumeAtom,
    wantedRepertoireCheckAtom,
} from "@/state/atoms/repertoireCheck";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import { indexedChapter, indexedRepertoireFile } from "@/utils/tests/indexedRepertoire";

const mocks = vi.hoisted(() => ({
    settled: vi.fn(),
    answers: vi.fn(),
    kept: vi.fn(),
    statistics: vi.fn(),
    warnSafely: vi.fn(),
}));
vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/errors")>()),
    warnSafely: mocks.warnSafely,
}));
vi.mock("@/state/settledRepertoire", () => ({ settledRepertoire: mocks.settled }));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        coachChessdbAnswers: mocks.answers,
        notebookKeptRepertoireMoves: mocks.kept,
        reconcileEngineAttachments: vi.fn().mockResolvedValue(undefined),
    },
}));
vi.mock("@/utils/repertoire", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    fetchBatchStatistics: mocks.statistics,
}));

const { checkRepertoire, MAX_COUNTED_POSITIONS, repertoireCheckResults, repertoireMoveLosses } =
    await import("./repertoireCheckTools");

const handle = (id: string) => ({ kind: "fileWorkspace", id: { id } }) as never;
const WORKSPACE = handle("library");
const ALL: RepertoireCheckPart = { file: null, chapters: null, color: null };
const white = { orientation: "white" } as const;

function repertoire(rest: Partial<RepertoireSnapshot> = {}): RepertoireSnapshot {
    return {
        files: [
            indexedRepertoireFile("najdorf", [indexedChapter(0, ["e4 c5 Nf3 d6 d4"], white)]),
            indexedRepertoireFile("london", [indexedChapter(0, ["d4 d5 Bf4"], white)]),
        ],
        partial: false,
        partialReason: null,
        signature: "s",
        ...rest,
    };
}

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
const SICILIAN = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";
const SICILIAN_D6 = "rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -";
const QUEENS_PAWN = "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq -";

let stored: Map<string, ChessDbAnswer>;
let atoms: ReturnType<typeof createStore>;
const signal = () => new AbortController().signal;

const store = (position: string, moves: [string, number][], askedAt = Date.now()) =>
    stored.set(position, {
        position,
        askedAt,
        moves: moves.map(([uci, score]) => ({ uci, score })),
    });
const textOf = async (outcome: ReturnType<typeof checkRepertoire>) => {
    const answer = await outcome;
    if (answer.kind !== "ok") throw new Error(JSON.stringify(answer));
    return answer.text;
};
const start = (part: Partial<RepertoireCheckPart> = {}, reuseDays = 30) =>
    checkRepertoire(
        atoms,
        WORKSPACE,
        {
            kind: "checkRepertoire",
            request: { action: "start", part: { ...ALL, ...part }, reuseDays },
        },
        signal(),
    );
const act = (action: "status" | "pause" | "resume" | "stop") =>
    checkRepertoire(atoms, WORKSPACE, { kind: "checkRepertoire", request: { action } }, signal());
const results = (query: Partial<RepertoireCheckQuery> = {}) =>
    repertoireCheckResults(
        atoms,
        WORKSPACE,
        {
            part: ALL,
            list: "worse",
            minLossCp: null,
            games: null,
            sort: "loss",
            limit: 15,
            offset: 0,
            ...query,
        },
        signal(),
    );

beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    stored = new Map();
    mocks.kept.mockResolvedValue([]);
    atoms = createStore();
    atoms.set(chessDbNoticeAcceptedAtom, true);
    atoms.set(repertoireCheckAtom, null);
    atoms.set(wantedRepertoireCheckAtom, null);
    mocks.settled.mockResolvedValue(repertoire());
    mocks.answers.mockImplementation(async (positions: string[]) =>
        positions.flatMap((position) => stored.get(position) ?? []),
    );
});

describe("check_repertoire", () => {
    test("without the accepted notice a start only asks for it", async () => {
        atoms.set(chessDbNoticeAcceptedAtom, false);
        const text = await textOf(start());
        expect(text).toContain("nothing is sent before they accept it");
        expect(atoms.get(repertoireCheckAtom)).toBeNull();
        expect(atoms.get(wantedRepertoireCheckAtom)).toMatchObject({
            workspace: "library",
            scope: { files: null, chapters: null, color: null },
            status: "running",
        });
        expect(atoms.get(chessDbNoticeAcceptedAtom)).toBe(false);
    });

    test("a start names the positions, the answers it reuses and the time", async () => {
        store(START, [["e2e4", 0]], Date.now() - 10 * 24 * 60 * 60 * 1000);
        const text = await textOf(start({ file: handle("najdorf") }));
        expect(text).toContain('"najdorf"');
        expect(text).toContain(
            "3 positions in which the player is to move; 1 have an answer that is reused, 2 are asked, about 1 minute(s)",
        );
        expect(atoms.get(repertoireCheckAtom)).toMatchObject({
            status: "running",
            scope: { files: ["najdorf"] },
        });
        atoms.set(repertoireCheckAtom, null);
        expect(await textOf(start({ file: handle("najdorf") }, 5))).toContain("3 are asked");
    });

    test("another part is not started over a check that is not finished", async () => {
        await start({ file: handle("najdorf") });
        const first = atoms.get(repertoireCheckAtom);
        expect(await textOf(start({ file: handle("london") }))).toContain("Not started");
        expect(atoms.get(repertoireCheckAtom)).toBe(first);
        atoms.set(repertoireCheckAtom, { ...first!, status: "finished" });
        await start({ file: handle("london") });
        expect(atoms.get(repertoireCheckAtom)?.scope.files).toEqual(["london"]);
    });

    test("the same part again goes on with a paused check", async () => {
        await start();
        const { id } = atoms.get(repertoireCheckAtom)!;
        expect(await textOf(act("pause"))).toContain("It is paused.");
        expect(atoms.get(repertoireCheckAtom)?.status).toBe("paused");
        expect(await textOf(start())).toContain("This check is there already.");
        expect(atoms.get(repertoireCheckAtom)).toMatchObject({ id, status: "running" });
    });

    test("resume starts a stopped run again, stop forgets the check and a waiting notice", async () => {
        await start();
        const { id } = atoms.get(repertoireCheckAtom)!;
        atoms.set(repertoireCheckProgressAtom, { id, phase: "storeFailed", done: 1, total: 4 });
        expect(await textOf(act("status"))).toContain("could not be read or saved");
        const before = atoms.get(repertoireCheckResumeAtom);
        await act("resume");
        expect(atoms.get(repertoireCheckResumeAtom)).toBe(before + 1);
        atoms.set(wantedRepertoireCheckAtom, atoms.get(repertoireCheckAtom));
        await act("stop");
        expect(atoms.get(repertoireCheckAtom)).toBeNull();
        expect(atoms.get(wantedRepertoireCheckAtom)).toBeNull();
        expect(await textOf(act("status"))).toBe("There is no check.");
    });

    test("nothing starts when the answers, the repertoire or the file cannot be read", async () => {
        mocks.answers.mockRejectedValueOnce(new RepertoireCheckCommandError("unavailable"));
        await expect(start()).resolves.toEqual({
            kind: "error",
            code: "checkAnswersUnavailable",
        });
        await expect(start({ file: handle("gone") })).resolves.toEqual({
            kind: "error",
            code: "notFound",
        });
        mocks.settled.mockResolvedValueOnce(null);
        await expect(start()).resolves.toEqual({ kind: "error", code: "unavailable" });
        expect(atoms.get(repertoireCheckAtom)).toBeNull();
    });
});

describe("repertoire_check_results", () => {
    beforeEach(() => {
        // 1. e4 loses 0.50, 1. d4 nothing, 2. Nf3 loses 0.49; 3. d4 has no evaluation.
        store(START, [
            ["d2d4", 30],
            ["e2e4", -20],
        ]);
        store(SICILIAN, [
            ["b1c3", 60],
            ["g1f3", 11],
        ]);
        store(SICILIAN_D6, [["f1b5", 20]]);
        store(QUEENS_PAWN, []);
    });

    test("without min_loss it counts the losses and names no move", async () => {
        const text = await textOf(results());
        expect(text).toContain("4 of 4 positions have an answer");
        expect(text).toContain("- 0.00 to below 0.10: 1");
        expect(text).toContain("- 0.30 to below 0.50: 1");
        expect(text).toContain("- 0.50 to below 1.00: 1");
        expect(text).not.toContain("[[rep:");
        expect(text).toContain("Ask the player");
    });

    test("min_loss is centipawns; largest loss first, both evaluations and the place", async () => {
        const lines = (await textOf(results({ minLossCp: 49 })))
            .split("\n")
            .filter((line) => line.startsWith("- "));
        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatch(
            /^- 1\. ?e4: -0\.20; best d4 \+0\.30; loses 0\.50; asked today; "najdorf", Chapter 1 \[\[rep:/,
        );
        expect(lines[1]).toContain("loses 0.49");
        expect(await textOf(results({ minLossCp: 50 }))).toContain("1 move(s) match");
    });

    test("unknown positions and moves have lists of their own and are never worse moves", async () => {
        const worse = await textOf(results({ minLossCp: 1 }));
        expect(worse).toContain("2 move(s) match");
        expect(worse).not.toContain("Bf4");
        const moves = await textOf(results({ list: "unknownMove" }));
        expect(moves).toContain("no evaluation of this move; best Bb5+ +0.20");
        const positions = await textOf(results({ list: "unknownPosition" }));
        expect(positions).toContain("1 move(s) match");
        expect(positions).toContain("Bf4");
    });

    test("a position not asked yet is counted, not judged", async () => {
        stored.delete(SICILIAN);
        const text = await textOf(results({ minLossCp: 1 }));
        expect(text).toContain("3 of 4 positions have an answer, 1 were not asked yet");
        expect(text).toContain("1 move(s) match");
    });

    test("games are counted for the matching moves only, filter them and can sort them", async () => {
        const games = { database: handle("mega"), startDate: "2024.01.01", minGames: 0 };
        mocks.statistics.mockImplementation(
            async (positions: string[]) =>
                new Map(
                    positions.map((position) => [
                        position,
                        [{ move: "x", white: position === START ? 5 : 900, draw: 1, black: 1 }],
                    ]),
                ),
        );
        const text = await textOf(results({ minLossCp: 1, games, sort: "games" }));
        expect(mocks.statistics).toHaveBeenCalledOnce();
        const [asked, , filter, , , readOnly] = mocks.statistics.mock.calls[0];
        expect([...asked].sort()).toEqual([SICILIAN, START].sort());
        expect(filter).toMatchObject({ startDate: "2024.01.01" });
        expect(readOnly).toBe(true);
        expect(text.indexOf("902 games")).toBeLessThan(text.indexOf("7 games"));
        const filtered = await textOf(
            results({ minLossCp: 1, games: { ...games, minGames: 100 } }),
        );
        expect(filtered).toContain("1 move(s) match");
        expect(filtered).not.toContain("7 games");
    });

    test("an answer that cannot be read is an error, never a list without it", async () => {
        const games = { database: handle("mega"), startDate: null, minGames: 1 };
        mocks.statistics.mockRejectedValueOnce(
            Object.assign(new Error("x"), {
                details: {
                    category: "unexpected",
                    message: "x",
                    backendCategory: "not-indexed",
                },
            }),
        );
        await expect(results({ minLossCp: 1, games })).resolves.toEqual({
            kind: "error",
            code: "notIndexed",
        });
        expect(mocks.warnSafely).not.toHaveBeenCalled();
        mocks.statistics.mockRejectedValueOnce(new Error("the disk is gone"));
        await expect(results({ minLossCp: 1, games })).resolves.toEqual({
            kind: "error",
            code: "unavailable",
        });
        expect(mocks.warnSafely).toHaveBeenCalledWith(expect.stringContaining("were not counted"));
        mocks.answers.mockRejectedValueOnce(new RepertoireCheckCommandError("storage"));
        await expect(results()).resolves.toEqual({
            kind: "error",
            code: "checkAnswersUnavailable",
        });
    });

    test("too many matches are not counted at once", async () => {
        const chapter = indexedChapter(0, ["e4"], white);
        // Distinct positions: each takes other pawns off the board.
        const without = (row: string, index: number, bits: number) =>
            row.replace(/./g, (piece, at) => ((index >> (bits + at)) & 1 ? "1" : piece));
        const nodes = Array.from({ length: MAX_COUNTED_POSITIONS + 1 }, (_, index) => [
            {
                ...chapter.nodes[0],
                boardState: `rnbqkbnr/${without("pppppppp", index, 3)}/8/8/8/8/${without("PPP", index, 0)}PPPPP/RNBQKBNR w KQkq -`,
                path: [index],
            },
            { ...chapter.nodes[1], parent: index * 2, path: [index, 0] },
        ]).flat();
        mocks.settled.mockResolvedValue(
            repertoire({ files: [indexedRepertoireFile("big", [{ ...chapter, nodes }])] }),
        );
        mocks.answers.mockImplementation(async (positions: string[]) =>
            positions.map((position) => ({
                position,
                askedAt: Date.now(),
                moves: [
                    { uci: "d2d4", score: 100 },
                    { uci: "e2e4", score: 0 },
                ],
            })),
        );
        const text = await textOf(
            results({
                minLossCp: 1,
                games: { database: handle("mega"), startDate: null, minGames: 1 },
            }),
        );
        expect(text).toContain("too many to count their games at once");
        expect(mocks.statistics).not.toHaveBeenCalled();
    });

    describe("moves kept on purpose", () => {
        const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
        // 1. e4 loses 0.50 today.
        const keep = (lossCp: number, againIfWorseByCp: number) =>
            mocks.kept.mockResolvedValue([
                { position: START, after: AFTER_E4, san: "e4", lossCp, againIfWorseByCp },
            ]);

        test("one is left out up to the agreed loss and listed beyond it", async () => {
            keep(30, 20);
            const hidden = await textOf(results({ minLossCp: 1 }));
            expect(hidden).toContain("1 move(s) match");
            expect(hidden).toContain("1 move(s) the player keeps on purpose are left out");
            expect(await textOf(results())).toContain("- 0.50 to below 1.00: 0");
            keep(30, 19);
            const again = await textOf(results({ minLossCp: 1 }));
            expect(again).toContain("2 move(s) match");
            expect(again).toContain(
                "kept on purpose when it lost 0.30, to be listed again beyond 0.49",
            );
            expect(again).not.toContain("are left out");
        });

        test("they have a list of their own", async () => {
            keep(50, 10);
            const text = await textOf(results({ list: "kept" }));
            expect(text).toContain("1 move(s) match");
            expect(text).toMatch(/- 1\. ?e4: -0\.20/);
        });

        test("moves that cannot be read are an error of their own, never a list without the filter", async () => {
            mocks.kept.mockRejectedValue(new NotebookCommandError("storage"));
            for (const query of [{}, { minLossCp: 1 }, { list: "kept" as const }]) {
                await expect(results(query)).resolves.toEqual({
                    kind: "error",
                    code: "keptMovesUnavailable",
                });
            }
            // Unknown positions need no such filter.
            await expect(results({ list: "unknownPosition" })).resolves.toMatchObject({
                kind: "ok",
            });
        });

        test("a move is named by its positions and loses what the stored answer says", async () => {
            const fen = (position: string) => `${position} 0 1`;
            const ask = (moves: { fen: string; san: string }[]) =>
                repertoireMoveLosses({ kind: "repertoireMoveLosses", moves });
            await expect(
                ask([
                    { fen: fen(START), san: "e4" },
                    { fen: fen(START), san: "a3" },
                    { fen: fen(AFTER_E4), san: "e5" },
                ]),
            ).resolves.toMatchObject({
                kind: "repertoireMoveLosses",
                moves: [
                    { position: START, after: AFTER_E4, san: "e4", lossCp: 50 },
                    { san: "a3", lossCp: null },
                    { position: AFTER_E4, san: "e5", lossCp: null },
                ],
            });
            mocks.answers.mockRejectedValueOnce(new RepertoireCheckCommandError("storage"));
            await expect(ask([{ fen: fen(START), san: "e4" }])).resolves.toEqual({
                kind: "error",
                code: "checkAnswersUnavailable",
            });
        });
    });

    test("a repertoire read in part says so", async () => {
        mocks.settled.mockResolvedValue(
            repertoire({ partial: true, partialReason: "bound-reached" }),
        );
        expect(await textOf(results())).toContain("Partial:");
    });
});
