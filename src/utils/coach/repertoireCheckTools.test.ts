import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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
import { CHESSDB_FRESH_MS } from "@/utils/chessdb/api";
import { indexedChapter, indexedRepertoireFile } from "@/utils/tests/indexedRepertoire";

const mocks = vi.hoisted(() => ({
    settled: vi.fn(),
    answers: vi.fn(),
    kept: vi.fn(),
    statistics: vi.fn(),
    query: vi.fn(),
    save: vi.fn(),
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
        coachChessdbAnswerSave: mocks.save,
        notebookKeptRepertoireMoves: mocks.kept,
        reconcileEngineAttachments: vi.fn().mockResolvedValue(undefined),
    },
}));
vi.mock("@/utils/chessdb/api", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    queryKnownMoves: mocks.query,
}));
vi.mock("@/utils/repertoire", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    fetchBatchStatistics: mocks.statistics,
}));

const { checkRepertoire, MAX_COUNTED_POSITIONS, repertoireCheckResults, repertoireMoveLosses } =
    await import("./repertoireCheckTools");

const { appAnswerDeps } = await import("./repertoireChecker");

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

/** A repertoire of `count` positions in which it plays 1. e4. */
function manyPositions(count: number) {
    const chapter = indexedChapter(0, ["e4"], white);
    // Distinct positions: each takes other pawns off the board.
    const without = (row: string, index: number, bits: number) =>
        row.replace(/./g, (piece, at) => ((index >> (bits + at)) & 1 ? "1" : piece));
    const nodes = Array.from({ length: count }, (_, index) => [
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
}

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
            /^- 1\. ?e4: -0\.20; best d4 \+0\.30; loses 0\.50; asked \d{4}-\d\d-\d\d \d\d:\d\d; "najdorf", Chapter 1 \[\[rep:/,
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
        manyPositions(MAX_COUNTED_POSITIONS + 1);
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

    describe("older answers", () => {
        const T0 = new Date(2026, 11, 30, 19, 26).getTime();
        const YESTERDAY = new Date(2026, 11, 29, 22, 45).getTime();
        const known = (moves: [string, number][]) => ({
            kind: "known",
            moves: moves.map(([uci, score]) => ({ uci, score })),
        });
        /** The answer of a call whose waits pass at once. */
        const settledText = async (query: Partial<RepertoireCheckQuery>) => {
            const text = textOf(results(query));
            await vi.advanceTimersByTimeAsync(20_000);
            return text;
        };

        beforeEach(async () => {
            vi.useFakeTimers({ now: T0 });
            mocks.save.mockResolvedValue(null);
            mocks.query.mockReset();
            appAnswerDeps.pace.nextAt = 0;
            stored.clear();
            await start();
            atoms.set(repertoireCheckAtom, {
                ...atoms.get(repertoireCheckAtom)!,
                status: "finished",
            });
            store(
                START,
                [
                    ["d2d4", 54],
                    ["e2e4", 33],
                ],
                YESTERDAY,
            );
        });
        afterEach(() => vi.useRealTimers());

        test("a flagged move is asked again before it is named", async () => {
            mocks.query.mockResolvedValue(
                known([
                    ["d2d4", 36],
                    ["e2e4", 32],
                ]),
            );
            const text = await settledText({ minLossCp: 20 });
            expect(mocks.query).toHaveBeenCalledExactlyOnceWith(START, expect.anything());
            expect(mocks.save).toHaveBeenCalledExactlyOnceWith({
                position: START,
                askedAt: T0,
                moves: [
                    { uci: "d2d4", score: 36 },
                    { uci: "e2e4", score: 32 },
                ],
            });
            expect(text).toContain("about 1 position(s) with an older answer: 1 move(s) left");
            expect(text).toContain("0 move(s) match");
        });

        test("a move just below the limit can join the list, one further below is not asked", async () => {
            store(
                START,
                [
                    ["d2d4", 50],
                    ["e2e4", 33],
                ],
                YESTERDAY,
            );
            store(
                SICILIAN,
                [
                    ["b1c3", 50],
                    ["g1f3", 36],
                ],
                YESTERDAY,
            );
            mocks.query.mockResolvedValue(
                known([
                    ["d2d4", 60],
                    ["e2e4", 33],
                ]),
            );
            const text = await settledText({ minLossCp: 20 });
            expect(mocks.query.mock.calls.map(([position]) => position)).toEqual([START]);
            expect(text).toContain("0 move(s) left the list, 1 joined it");
            expect(text).toMatch(/loses 0\.27; asked 2026-12-30 19:26;/);
        });

        test("an answer younger than an hour is not asked again", async () => {
            store(
                START,
                [
                    ["d2d4", 54],
                    ["e2e4", 33],
                ],
                T0 - CHESSDB_FRESH_MS + 1,
            );
            const text = await settledText({ minLossCp: 20 });
            expect(mocks.query).not.toHaveBeenCalled();
            expect(text).toContain("asked 2026-12-30 18:26");
            expect(text).not.toContain("older than an hour");
        });

        test.each([
            [
                "paused",
                () =>
                    atoms.set(
                        repertoireCheckAtom,
                        (check) => check && { ...check, status: "paused" as const },
                    ),
                "paused",
            ],
            ["gone", () => atoms.set(repertoireCheckAtom, null), "there is no check"],
            ["without the notice", () => atoms.set(chessDbNoticeAcceptedAtom, false), "notice"],
            [
                "waiting out a limit",
                () => {
                    const check = atoms.get(repertoireCheckAtom)!;
                    atoms.set(repertoireCheckAtom, { ...check, status: "running" });
                    atoms.set(repertoireCheckProgressAtom, {
                        id: check.id,
                        phase: "limited",
                        done: 1,
                        total: 4,
                    });
                },
                "waits",
            ],
        ])("nothing is sent for a check that is %s", async (_name, change, reason) => {
            change();
            const text = await settledText({ minLossCp: 20 });
            expect(mocks.query).not.toHaveBeenCalled();
            expect(text).toContain("They are not asked again");
            expect(text.split("They are not asked again")[1]).toContain(reason);
            expect(text).toContain("asked 2026-12-29 22:45");
        });

        test("a failure keeps the older figures and says so", async () => {
            mocks.query.mockResolvedValue({ kind: "rateLimited" });
            const text = await settledText({ minLossCp: 20 });
            expect(mocks.save).not.toHaveBeenCalled();
            expect(text).toContain("could not be asked again in this call");
            expect(text).toContain("loses 0.21; asked 2026-12-29 22:45");
        });

        test("the page is asked first, then near moves, and the next call goes on", async () => {
            const old = (position: string, moves: [string, number][]) =>
                store(position, moves, YESTERDAY);
            old(START, [
                ["d2d4", 90],
                ["e2e4", 0],
            ]);
            old(SICILIAN, [
                ["b1c3", 80],
                ["g1f3", 0],
            ]);
            old(SICILIAN_D6, [
                ["f1b5", 65],
                ["d2d4", 0],
            ]);
            old(QUEENS_PAWN, [
                ["g1f3", 57],
                ["c1f4", 0],
            ]);
            const asked: string[] = [];
            mocks.query.mockImplementation(async (position: string, ends: AbortSignal) => {
                asked.push(position);
                await new Promise((resolve, reject) => {
                    setTimeout(resolve, 5_000);
                    ends.addEventListener("abort", () => reject(new Error("ended")));
                });
                const { moves } = stored.get(position)!;
                return { kind: "known", moves };
            });
            const text = await settledText({ minLossCp: 60, offset: 1, limit: 1 });
            expect(asked).toEqual([SICILIAN, QUEENS_PAWN, START]);
            expect(text).toContain("about 2 position(s)");
            expect(text).toContain("2 position(s) at or just below the limit");
            expect(text).toContain("Call again with the same arguments");
        });

        test("with games, near moves are counted too and rare ones are not asked", async () => {
            store(
                START,
                [
                    ["d2d4", 50],
                    ["e2e4", 33],
                ],
                YESTERDAY,
            );
            store(
                SICILIAN,
                [
                    ["b1c3", 50],
                    ["g1f3", 33],
                ],
                YESTERDAY,
            );
            mocks.statistics.mockImplementation(
                async (positions: string[]) =>
                    new Map(
                        positions.map((position) => [
                            position,
                            [{ move: "x", white: position === START ? 50 : 1, draw: 0, black: 0 }],
                        ]),
                    ),
            );
            mocks.query.mockResolvedValue(
                known([
                    ["d2d4", 60],
                    ["e2e4", 33],
                ]),
            );
            const text = await settledText({
                minLossCp: 20,
                games: { database: handle("mega"), startDate: null, minGames: 10 },
            });
            expect(mocks.query.mock.calls.map(([position]) => position)).toEqual([START]);
            expect(text).toContain("50 games reach the position");
        });

        test("a move five centipawns below the limit is near, one further is not", async () => {
            store(
                START,
                [
                    ["d2d4", 15],
                    ["e2e4", 0],
                ],
                YESTERDAY,
            );
            mocks.query.mockResolvedValue(
                known([
                    ["d2d4", 15],
                    ["e2e4", 0],
                ]),
            );
            await settledText({ minLossCp: 21 });
            expect(mocks.query).not.toHaveBeenCalled();
            await settledText({ minLossCp: 20 });
            expect(mocks.query).toHaveBeenCalledOnce();
        });

        test("near moves too many to count their games are named", async () => {
            manyPositions(MAX_COUNTED_POSITIONS + 1);
            mocks.answers.mockImplementation(async (positions: string[]) =>
                positions.map((position) => ({
                    position,
                    askedAt: YESTERDAY,
                    moves: [
                        { uci: "d2d4", score: 18 },
                        { uci: "e2e4", score: 0 },
                    ],
                })),
            );
            mocks.statistics.mockResolvedValue(new Map());
            const text = await settledText({
                minLossCp: 20,
                games: { database: handle("mega"), startDate: null, minGames: 1 },
            });
            expect(mocks.statistics.mock.calls[0][0]).toHaveLength(MAX_COUNTED_POSITIONS);
            expect(text).toContain("1 more position(s) just below the limit are not looked at");
        });

        test("a kept move well within its agreed loss is not asked again", async () => {
            store(
                START,
                [
                    ["d2d4", 50],
                    ["e2e4", 0],
                ],
                YESTERDAY,
            );
            const keptUpTo = (lossCp: number) =>
                mocks.kept.mockResolvedValue([
                    {
                        position: START,
                        after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
                        san: "e4",
                        lossCp,
                        againIfWorseByCp: 0,
                    },
                ]);
            mocks.query.mockResolvedValue(
                known([
                    ["d2d4", 50],
                    ["e2e4", 0],
                ]),
            );
            keptUpTo(55);
            await settledText({ minLossCp: 20 });
            expect(mocks.query).not.toHaveBeenCalled();
            keptUpTo(54);
            await settledText({ minLossCp: 20 });
            expect(mocks.query).toHaveBeenCalledOnce();
        });

        test("once only unusable positions are open, no further call is asked for", async () => {
            store(
                SICILIAN,
                [
                    ["b1c3", 80],
                    ["g1f3", 0],
                ],
                YESTERDAY,
            );
            mocks.query
                .mockResolvedValueOnce({ kind: "refused", status: "x" })
                .mockResolvedValueOnce(
                    known([
                        ["d2d4", 54],
                        ["e2e4", 33],
                    ]),
                );
            const text = await settledText({ minLossCp: 20 });
            expect(text).toContain("1 position(s) at or just below the limit");
            expect(text).toContain("could not be asked again in this call");
            expect(text).not.toContain("Call again");
        });

        test("a call that was stopped answers no list", async () => {
            const controller = new AbortController();
            mocks.query.mockImplementation(async () => {
                controller.abort();
                throw new Error("ended");
            });
            const query = {
                part: ALL,
                list: "worse" as const,
                minLossCp: 20,
                games: null,
                sort: "loss" as const,
                limit: 15,
                offset: 0,
            };
            await expect(
                repertoireCheckResults(atoms, WORKSPACE, query, controller.signal),
            ).resolves.toEqual({ kind: "error", code: "tooSlow" });
        });

        test("a kept move close to its agreed loss is asked again and can come back", async () => {
            store(
                START,
                [
                    ["d2d4", 50],
                    ["e2e4", 0],
                ],
                YESTERDAY,
            );
            mocks.kept.mockResolvedValue([
                {
                    position: START,
                    after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
                    san: "e4",
                    lossCp: 40,
                    againIfWorseByCp: 12,
                },
            ]);
            mocks.query.mockResolvedValue(
                known([
                    ["d2d4", 60],
                    ["e2e4", 0],
                ]),
            );
            const text = await settledText({ minLossCp: 20 });
            expect(text).toContain("1 joined it");
            expect(text).not.toContain("are left out of worse");
        });

        test("the counts are those after asking again", async () => {
            mocks.query.mockResolvedValue({ kind: "unknown" });
            const text = await settledText({ minLossCp: 20 });
            expect(text).toContain("0 moves are compared");
            expect(text).toContain("1 positions are unknown to ChessDB");
        });

        test("the lists without a limit ask nothing", async () => {
            await settledText({});
            await settledText({ list: "unknownMove" });
            expect(mocks.query).not.toHaveBeenCalled();
        });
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
