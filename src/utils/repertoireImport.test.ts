import { beforeEach, describe, expect, test, vi } from "vitest";
import { INITIAL_FEN, makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import type { LexedPgnGame, LexPgnGamesOutcome } from "@/bindings";
import { errorUnlessCancelled } from "@/platform/errors";
import { cancellationError } from "@/platform/tauri";
import { MAX_TREE_DEPTH, MAX_TREE_NODES, PGN_TEXT_MAX } from "@/state/store/tabStorage";
import { getPGN } from "./chess";
import { parseSanOrUci, positionFromFen } from "./chessops";
import {
    createRepertoireMerger,
    MAX_REPERTOIRE_IMPORT_GAMES,
    mergeIntoRepertoire,
    readRepertoireSource,
    RepertoireImportError,
    type RepertoireImportSource,
} from "./repertoireImport";
import {
    createNode,
    defaultTree,
    getBoardState,
    rootHalfMoves,
    type TreeNode,
    type TreeState,
} from "./treeReducer";

const mocks = vi.hoisted(() => ({
    lexPgn: vi.fn(),
    lexPgnGames: vi.fn(),
    fileRevision: vi.fn(),
    countPgnGames: vi.fn(),
    readGames: vi.fn(),
}));

vi.mock("@/platform/tauri", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/platform/tauri")>();
    return {
        ...actual,
        tauri: {
            ...actual.tauri,
            lexPgn: mocks.lexPgn,
            lexPgnGames: mocks.lexPgnGames,
            fileRevision: mocks.fileRevision,
            countPgnGames: mocks.countPgnGames,
            readGames: mocks.readGames,
        },
    };
});

beforeEach(() => {
    mocks.lexPgn.mockReset();
    mocks.lexPgnGames.mockReset();
    mocks.fileRevision.mockReset();
    mocks.fileRevision.mockResolvedValue("rev1");
    mocks.countPgnGames.mockReset();
    mocks.readGames.mockReset();
});

const FILE_HANDLE = { root: "workspace", relPath: "repertoire.pgn" } as unknown as Parameters<
    typeof readRepertoireSource
>[0] extends { kind: "file"; file: infer F }
    ? F extends { handle: infer H }
        ? H
        : never
    : never;

function buildGame(moves: string[], fen?: string): TreeState {
    const tree = defaultTree(fen);
    let cur = tree.root;
    const [pos] = positionFromFen(tree.root.fen);
    if (!pos) throw new Error(`Invalid fixture FEN: ${tree.root.fen}`);
    for (const sanOrUci of moves) {
        const move = parseSanOrUci(pos, sanOrUci);
        if (!move)
            throw new Error(`Illegal fixture move ${sanOrUci} from ${makeFen(pos.toSetup())}`);
        const san = makeSan(pos, move);
        pos.play(move);
        const child = createNode({
            fen: makeFen(pos.toSetup()),
            move,
            san,
            halfMoves: cur.halfMoves + 1,
        });
        cur.children.push(child);
        cur = child;
    }
    return tree;
}

function sanTokens(moves: string[], fen?: string) {
    const tokens: Array<
        { type: "Header"; value: { tag: string; value: string } } | { type: "San"; value: string }
    > = [];
    if (fen) {
        tokens.push({ type: "Header", value: { tag: "SetUp", value: "1" } });
        tokens.push({ type: "Header", value: { tag: "FEN", value: fen } });
    }
    for (const san of moves) {
        tokens.push({ type: "San", value: san });
    }
    return tokens;
}

async function collectRepertoireSource(
    source: RepertoireImportSource,
    signal?: AbortSignal,
): Promise<{ games: TreeState[]; read: number; skipped: number }> {
    const games: TreeState[] = [];
    const { read, skipped } = await readRepertoireSource(source, {
        ...(signal ? { signal } : {}),
        onGame: (game) => {
            games.push(game);
            return null;
        },
    });
    return { games, read, skipped };
}

describe("readRepertoireSource (O1)", () => {
    test("file paging advances by returned page length across a short page", async () => {
        mocks.countPgnGames.mockResolvedValueOnce(3);
        mocks.readGames
            .mockResolvedValueOnce([
                { pgn: "1. e4 e5 *", stamp: "s0", revision: "rev1", present: true },
            ])
            .mockResolvedValueOnce([
                { pgn: "1. d4 d5 *", stamp: "s1", revision: "rev1", present: true },
                { pgn: "1. c4 e5 *", stamp: "s2", revision: "rev1", present: true },
            ]);
        mocks.lexPgn
            .mockResolvedValueOnce(sanTokens(["e4", "e5"]))
            .mockResolvedValueOnce(sanTokens(["d4", "d5"]))
            .mockResolvedValueOnce(sanTokens(["c4", "e5"]));

        const result = await collectRepertoireSource({
            kind: "file",
            file: { handle: FILE_HANDLE },
        });

        expect(mocks.readGames).toHaveBeenCalledTimes(2);
        expect(mocks.readGames).toHaveBeenNthCalledWith(1, FILE_HANDLE, 0, 2, undefined);
        expect(mocks.readGames).toHaveBeenNthCalledWith(2, FILE_HANDLE, 1, 2, undefined);
        expect(result.read).toBe(3);
        expect(result.skipped).toBe(0);
        expect(result.games.map((g) => g.root.children[0].san)).toEqual(["e4", "d4", "c4"]);
    });

    test("an omission or non-present game counts as skipped without parsing it", async () => {
        mocks.countPgnGames.mockResolvedValueOnce(3);
        mocks.readGames.mockResolvedValueOnce([
            {
                pgn: "",
                stamp: "s0",
                revision: "rev1",
                present: true,
                omission: "tooLarge",
            },
            { pgn: "", stamp: "s1", revision: "rev1", present: false },
            { pgn: "1. e4 e5 *", stamp: "s2", revision: "rev1", present: true },
        ]);
        mocks.lexPgn.mockResolvedValueOnce(sanTokens(["e4", "e5"]));

        const result = await collectRepertoireSource({
            kind: "file",
            file: { handle: FILE_HANDLE },
        });

        expect(mocks.lexPgn).toHaveBeenCalledTimes(1);
        expect(result.skipped).toBe(2);
        expect(result.read).toBe(1);
        expect(result.games).toHaveLength(1);
    });

    test("games left out are named by their index in the source, across pages (f-20261212-08)", async () => {
        mocks.countPgnGames.mockResolvedValueOnce(4);
        mocks.readGames
            .mockResolvedValueOnce([
                { pgn: "1. e4 e5 *", stamp: "s0", revision: "rev1", present: true },
                { pgn: "", stamp: "s1", revision: "rev1", present: false },
            ])
            .mockResolvedValueOnce([
                { pgn: "1. d4 d5 1-0 2. c4 *", stamp: "s2", revision: "rev1", present: true },
                { pgn: "1. c4 e5 *", stamp: "s3", revision: "rev1", present: true },
            ]);
        mocks.lexPgn
            .mockResolvedValueOnce(sanTokens(["e4", "e5"]))
            // A move after the result: saving would lose it.
            .mockResolvedValueOnce([
                { type: "San", value: "d4" },
                { type: "San", value: "d5" },
                { type: "Outcome", value: "1-0" },
                { type: "San", value: "c4" },
            ])
            .mockResolvedValueOnce(sanTokens(["c4", "e5"]));
        const leftOut: number[] = [];
        const games: TreeState[] = [];
        const result = await readRepertoireSource(
            { kind: "file", file: { handle: FILE_HANDLE } },
            {
                lossless: true,
                onSkipped: (index) => leftOut.push(index),
                onGame: (game) => {
                    games.push(game);
                    return null;
                },
            },
        );
        expect(leftOut).toEqual([1, 2]);
        expect(result).toEqual({ read: 2, skipped: 2 });
        expect(games.map((game) => game.root.children[0].san)).toEqual(["e4", "c4"]);
    });

    test("without lossless a game that would lose content is still read", async () => {
        mocks.lexPgnGames.mockResolvedValueOnce({
            status: "games",
            games: [
                {
                    status: "ok",
                    tokens: [
                        { type: "San", value: "d4" },
                        { type: "Outcome", value: "1-0" },
                        { type: "San", value: "d5" },
                    ],
                },
                { status: "failed", message: "bad" },
            ],
        });
        const leftOut: number[] = [];
        const result = await readRepertoireSource(
            { kind: "text", pgn: "x" },
            { onSkipped: (index) => leftOut.push(index), onGame: () => null },
        );
        expect(result).toEqual({ read: 1, skipped: 1 });
        expect(leftOut).toEqual([1]);
    });

    test("an empty page before the count refuses as a changed file (never loops)", async () => {
        mocks.countPgnGames.mockResolvedValueOnce(3);
        mocks.readGames
            .mockResolvedValueOnce([
                { pgn: "1. e4 e5 *", stamp: "s0", revision: "rev1", present: true },
            ])
            .mockResolvedValueOnce([]);
        mocks.lexPgn.mockResolvedValueOnce(sanTokens(["e4", "e5"]));

        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "file-changed",
        });
        expect(mocks.readGames).toHaveBeenCalledTimes(2);
    });

    test("a revision change between pages refuses as a changed file", async () => {
        mocks.countPgnGames.mockResolvedValueOnce(2);
        mocks.readGames
            .mockResolvedValueOnce([
                { pgn: "1. e4 e5 *", stamp: "s0", revision: "rev1", present: true },
            ])
            .mockResolvedValueOnce([
                { pgn: "1. d4 d5 *", stamp: "s1", revision: "rev2", present: true },
            ]);
        mocks.lexPgn.mockResolvedValueOnce(sanTokens(["e4", "e5"]));

        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "file-changed",
        });
    });

    test("reads fileRevision before countPgnGames and refuses append between counting and page 0 as file-changed", async () => {
        const order: string[] = [];
        mocks.fileRevision.mockImplementationOnce(async () => {
            order.push("fileRevision");
            return "rev-before-append";
        });
        mocks.countPgnGames.mockImplementationOnce(async () => {
            order.push("countPgnGames");
            return 1;
        });
        mocks.readGames.mockImplementationOnce(async () => {
            order.push("readGames");
            return [
                { pgn: "1. e4 e5 *", stamp: "s0", revision: "rev-after-append", present: true },
            ];
        });
        mocks.lexPgn.mockResolvedValueOnce(sanTokens(["e4", "e5"]));

        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "file-changed",
        });
        expect(order).toEqual(["fileRevision", "countPgnGames", "readGames"]);
        expect(mocks.lexPgn).not.toHaveBeenCalled();
    });

    test("stops paging and refuses with too-large as soon as onGame returns a refusal reason", async () => {
        let seen = 0;
        mocks.countPgnGames.mockResolvedValueOnce(700);
        const makePage = (start: number, count: number) =>
            Array.from({ length: count }, (_, idx) => ({
                pgn: String(start + idx),
                stamp: `s-${start + idx}`,
                revision: "rev1",
                present: true,
            }));
        mocks.readGames.mockImplementation(async (_handle, start: number, end: number) =>
            makePage(start, end - start + 1),
        );
        mocks.lexPgn.mockResolvedValue(sanTokens(["e4", "e5"]));

        await expect(
            readRepertoireSource(
                { kind: "file", file: { handle: FILE_HANDLE } },
                {
                    onGame: () => (++seen >= 450 ? "max-nodes" : null),
                },
            ),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "too-large",
            reason: "max-nodes",
        });
        // Stopped during page 5 (indices 400..499) before fetching page 6 (indices 500..599).
        expect(mocks.readGames).toHaveBeenCalledTimes(5);

        // Text path also refuses immediately when onGame returns a refusal reason.
        mocks.lexPgnGames.mockResolvedValueOnce({
            status: "games",
            games: Array.from({ length: 10 }, () => ({
                status: "ok",
                tokens: sanTokens(["e4", "e5"]),
            })),
        });
        await expect(
            readRepertoireSource({ kind: "text", pgn: "too deep" }, { onGame: () => "max-depth" }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "too-large",
            reason: "max-depth",
        });
    });

    test("accepts 1,500 games sharing an opening trunk whose unmerged node sum exceeds MAX_TREE_NODES", async () => {
        // 64-ply shared trunk + 2-ply leaf = 66 plies (67 nodes per game).
        // 1,500 * 67 = 100,500 unmerged nodes > MAX_TREE_NODES (100,000), merged < 200 nodes.
        const trunk = Array.from({ length: 16 }, () => ["Nf3", "Nf6", "Ng1", "Ng8"]).flat();
        const whiteReplies = ["e3", "e4", "d3", "d4", "c3", "c4", "g3", "b3", "Nc3", "a3"];
        const blackReplies = ["e6", "e5", "d6", "d5", "c6", "c5", "g6", "b6", "Nc6", "a6"];
        const uniqueEntries: Array<{ status: "ok"; tokens: ReturnType<typeof sanTokens> }> = [];
        for (const w of whiteReplies) {
            for (const b of blackReplies) {
                uniqueEntries.push({ status: "ok", tokens: sanTokens([...trunk, w, b]) });
            }
        }
        const gameCount = 1500;
        const nodesPerGame = trunk.length + 3;
        expect(gameCount * nodesPerGame).toBeGreaterThan(MAX_TREE_NODES);
        const entries = Array.from(
            { length: gameCount },
            (_, i) => uniqueEntries[i % uniqueEntries.length],
        );

        mocks.lexPgnGames.mockResolvedValueOnce({ status: "games", games: entries });
        const merger = createRepertoireMerger(defaultTree());
        const result = await readRepertoireSource(
            { kind: "text", pgn: "course" },
            { onGame: merger.add },
        );
        const merged = merger.finish();

        expect(result.read).toBe(gameCount);
        expect(result.skipped).toBe(0);
        expect(merged.ok).toBe(true);
        // Measured ~3.1 s under local v8 coverage instrumentation (100,500 parsed plies); allow CI headroom.
    }, 15_000);

    test("streaming readRepertoireSource + createRepertoireMerger matches direct mergeIntoRepertoire on order, dedup, unplaced count, and black orientation", async () => {
        const nf3Fen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
        const unrelatedFen = "4k3/8/8/8/8/8/8/4K3 b - - 0 1";
        const rawEntries = [
            // Game 1: custom FEN not yet in target (1. e4 e5 2. Nf3) -> unplaced
            { status: "ok" as const, tokens: sanTokens(["Nc6"], nf3Fen) },
            // Game 2: comment dedup against target ("King pawn" already on target e4) + adds 2. Nf3
            {
                status: "ok" as const,
                tokens: [
                    { type: "San" as const, value: "e4" },
                    { type: "Comment" as const, value: "King pawn" },
                    { type: "San" as const, value: "e5" },
                    { type: "San" as const, value: "Nf3" },
                ],
            },
            // Game 3: adds "Extra note" to e4 and adds Black's 1... c5 beside 1... e5
            {
                status: "ok" as const,
                tokens: [
                    { type: "San" as const, value: "e4" },
                    { type: "Comment" as const, value: "Extra note" },
                    { type: "San" as const, value: "c5" },
                ],
            },
            // Game 4: same custom FEN as Game 1, now placeable after Game 2 added 2. Nf3!
            { status: "ok" as const, tokens: sanTokens(["d6"], nf3Fen) },
            // Five unplaced games sharing one unrelated FEN -> must count all 5
            ...Array.from({ length: 5 }, () => ({
                status: "ok" as const,
                tokens: sanTokens(["Kd7"], unrelatedFen),
            })),
        ];

        const target = buildGame(["e4", "e5"]);
        target.root.children[0].comment = "King pawn";

        // Streamed path: readRepertoireSource -> createRepertoireMerger
        mocks.lexPgnGames.mockResolvedValueOnce({ status: "games", games: rawEntries });
        const merger = createRepertoireMerger(target);
        const readResult = await readRepertoireSource(
            { kind: "text", pgn: "multi" },
            { onGame: merger.add },
        );
        const streamed = merger.finish();

        // Direct path: collect raw games -> mergeIntoRepertoire
        mocks.lexPgnGames.mockResolvedValueOnce({ status: "games", games: rawEntries });
        const collected = await collectRepertoireSource({ kind: "text", pgn: "multi" });
        const direct = mergeIntoRepertoire(target, collected.games);

        expect(readResult.read).toBe(9);
        expect(streamed.ok).toBe(true);
        expect(direct.ok).toBe(true);
        if (!streamed.ok || !direct.ok) throw new Error("Expected both merges to succeed");
        expect(streamed.tree.root).toEqual(direct.tree.root);
        expect(streamed.report).toEqual(direct.report);

        // Explicit assertions on the closure-round counterexamples:
        expect(streamed.report.unplaced).toBe(6); // Game 1 + 5 unrelated
        expect(streamed.tree.root.children[0].comment).toBe("King pawn Extra note");
        // Black's differing reply 1... c5 is added after the existing 1... e5.
        expect(streamed.tree.root.children[0].children.map((c) => c.san)).toEqual(["e5", "c5"]);
        // Game 4 placed 2... d6 under 2. Nf3 (order preserved after Game 2)
        expect(
            streamed.tree.root.children[0].children[0].children[0].children.map((c) => c.san),
        ).toEqual(["d6"]);
    });

    test.each(["invalid-input", "stale-game", "conflict"] as const)(
        "file change causing %s during readGames paging maps to file-changed (while count stays io)",
        async (category) => {
            mocks.fileRevision.mockResolvedValueOnce("rev1");
            mocks.countPgnGames.mockResolvedValueOnce(5);
            mocks.readGames.mockRejectedValueOnce({
                tag: "backend-error",
                category,
                message: "file changed during paging",
            });

            await expect(
                collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
            ).rejects.toMatchObject({
                name: "RepertoireImportError",
                code: "file-changed",
            });

            mocks.fileRevision.mockResolvedValueOnce("rev1");
            mocks.countPgnGames.mockRejectedValueOnce({
                tag: "backend-error",
                category,
                message: "count failed",
            });

            await expect(
                collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
            ).rejects.toMatchObject({
                name: "RepertoireImportError",
                code: "io",
            });
        },
    );

    test("LexedPgnGame rejects unsupported status tags at compile time and at runtime", async () => {
        // @ts-expect-error -- generated LexedPgnGame only permits status "ok" or "failed"
        const invalidTag: LexedPgnGame = { status: "tokens", tokens: sanTokens(["e4"]) };
        const invalidOutcome: LexPgnGamesOutcome = {
            status: "games",
            games: [invalidTag],
        };
        mocks.lexPgnGames.mockResolvedValueOnce(invalidOutcome);

        await expect(collectRepertoireSource({ kind: "text", pgn: "1. e4 *" })).rejects.toThrow(
            /Pattern matching error/,
        );
    });

    test("a file exceeding MAX_REPERTOIRE_IMPORT_GAMES refuses before reading any page", async () => {
        mocks.countPgnGames.mockResolvedValueOnce(MAX_REPERTOIRE_IMPORT_GAMES + 1);

        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "too-many-games",
        });
        expect(mocks.readGames).not.toHaveBeenCalled();
    });

    test("an illegal-move game or invalid root FEN is skipped, not spliced; preservation losses are kept", async () => {
        mocks.lexPgnGames.mockResolvedValueOnce({
            status: "games",
            games: [
                { status: "ok", tokens: sanTokens(["e4", "Ke8", "Nf3"]) },
                { status: "ok", tokens: sanTokens(["e4"], "not-a-valid-fen") },
                { status: "failed", message: "lexer failure" },
                {
                    status: "ok",
                    tokens: [
                        { type: "San", value: "e4" },
                        { type: "Comment", value: "[%clk 0:05:00] [%clk 0:04:00]" },
                        { type: "San", value: "e5" },
                    ],
                },
            ],
        });

        const result = await collectRepertoireSource({ kind: "text", pgn: "..." });
        expect(mocks.lexPgnGames).toHaveBeenCalledWith(
            "...",
            MAX_REPERTOIRE_IMPORT_GAMES,
            undefined,
        );
        expect(result.skipped).toBe(3);
        expect(result.games).toHaveLength(1);
        expect(result.games[0].root.children[0].san).toBe("e4");
        expect(result.games[0].root.children[0].children[0].san).toBe("e5");
    });

    test("an all-skipped source or empty file refuses with no-usable-games", async () => {
        mocks.lexPgnGames.mockResolvedValueOnce({
            status: "games",
            games: [
                { status: "ok", tokens: sanTokens(["Ke8"]) },
                { status: "failed", message: "bad" },
            ],
        });
        await expect(
            collectRepertoireSource({ kind: "text", pgn: "1. Ke8 *" }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "no-usable-games",
        });

        mocks.countPgnGames.mockResolvedValueOnce(0);
        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "no-usable-games",
        });
        expect(mocks.readGames).not.toHaveBeenCalled();
    });

    test("a page longer than the remaining count refuses as a changed file", async () => {
        mocks.countPgnGames.mockResolvedValueOnce(2);
        mocks.readGames.mockResolvedValueOnce([
            { pgn: "1. e4 *", stamp: "s0", revision: "rev1", present: true },
            { pgn: "1. d4 *", stamp: "s1", revision: "rev1", present: true },
            { pgn: "1. c4 *", stamp: "s2", revision: "rev1", present: true },
        ]);

        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "file-changed",
        });
    });

    test("cancellation propagates as cancellation without wrapping in RepertoireImportError", async () => {
        const controller = new AbortController();
        controller.abort();

        let caught: unknown;
        try {
            await collectRepertoireSource({ kind: "text", pgn: "1. e4 *" }, controller.signal);
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeDefined();
        expect(caught instanceof RepertoireImportError).toBe(false);
        expect(errorUnlessCancelled(caught)).toBeNull();

        mocks.lexPgnGames.mockRejectedValueOnce(cancellationError());
        let caughtBackend: unknown;
        try {
            await collectRepertoireSource({ kind: "text", pgn: "1. e4 *" });
        } catch (err) {
            caughtBackend = err;
        }
        expect(caughtBackend instanceof RepertoireImportError).toBe(false);
        expect(errorUnlessCancelled(caughtBackend)).toBeNull();
    });

    test("per-game lexPgn skips only invalid-input/parsing/chess-data backend errors, refuses resource-limit/conflict/io, and propagates cancellation", async () => {
        mocks.countPgnGames.mockResolvedValueOnce(3);
        mocks.readGames.mockResolvedValueOnce([
            { pgn: "1. e4 *", stamp: "s0", revision: "rev1", present: true },
            { pgn: "1. c4 *", stamp: "s1", revision: "rev1", present: true },
            { pgn: "1. d4 *", stamp: "s2", revision: "rev1", present: true },
        ]);
        mocks.lexPgn
            .mockRejectedValueOnce({
                tag: "backend-error",
                category: "parsing",
                message: "malformed comment",
            })
            .mockRejectedValueOnce({
                tag: "backend-error",
                category: "invalid-input",
                message: "more than one game",
            })
            .mockResolvedValueOnce(sanTokens(["d4"]));

        const validated = await collectRepertoireSource({
            kind: "file",
            file: { handle: FILE_HANDLE },
        });
        expect(validated.skipped).toBe(2);
        expect(validated.games).toHaveLength(1);
        expect(validated.games[0].root.children[0].san).toBe("d4");

        // Non-skip backend categories (io, resource-limit, conflict) refuse the whole import as "io".
        for (const category of ["io", "resource-limit", "conflict"] as const) {
            mocks.countPgnGames.mockResolvedValueOnce(2);
            mocks.readGames.mockResolvedValueOnce([
                { pgn: "1. e4 *", stamp: "s0", revision: "rev1", present: true },
                { pgn: "1. d4 *", stamp: "s1", revision: "rev1", present: true },
            ]);
            mocks.lexPgn
                .mockRejectedValueOnce({
                    tag: "backend-error",
                    category,
                    message: `${category} failure`,
                })
                .mockResolvedValueOnce(sanTokens(["d4"]));

            await expect(
                collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
            ).rejects.toMatchObject({
                name: "RepertoireImportError",
                code: "io",
            });
            mocks.lexPgn.mockReset();
        }

        // Cancellation rejection from per-game lexPgn propagates as cancellation.
        mocks.countPgnGames.mockResolvedValueOnce(1);
        mocks.readGames.mockResolvedValueOnce([
            { pgn: "1. e4 *", stamp: "s0", revision: "rev1", present: true },
        ]);
        mocks.lexPgn.mockRejectedValueOnce(cancellationError());

        let caught: unknown;
        try {
            await collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } });
        } catch (err) {
            caught = err;
        }
        expect(caught instanceof RepertoireImportError).toBe(false);
        expect(errorUnlessCancelled(caught)).toBeNull();
    });

    test("pasted-text tooManyGames outcome maps to too-many-games while backend rejections map to io", async () => {
        mocks.lexPgnGames.mockResolvedValueOnce({
            status: "tooManyGames",
            count: MAX_REPERTOIRE_IMPORT_GAMES + 5,
        });
        await expect(
            collectRepertoireSource({ kind: "text", pgn: "1. e4 *" }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "too-many-games",
            message: expect.stringContaining(`${MAX_REPERTOIRE_IMPORT_GAMES + 5}`),
        });

        mocks.lexPgnGames.mockRejectedValueOnce({
            tag: "backend-error",
            category: "resource-limit",
            message: "native read capacity exceeded",
        });
        await expect(
            collectRepertoireSource({ kind: "text", pgn: "1. e4 *" }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "io",
        });

        mocks.lexPgnGames.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "lexer transport failed",
        });
        await expect(
            collectRepertoireSource({ kind: "text", pgn: "1. e4 *" }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "io",
        });

        mocks.countPgnGames.mockRejectedValueOnce({
            tag: "backend-error",
            category: "resource-limit",
            message: "line too long",
        });
        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "io",
        });

        mocks.countPgnGames.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "disk read error",
        });
        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "io",
        });

        mocks.countPgnGames.mockResolvedValueOnce(1);
        mocks.readGames.mockRejectedValueOnce({
            tag: "backend-error",
            category: "resource-limit",
            message: "page byte limit",
        });
        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "io",
        });

        mocks.countPgnGames.mockResolvedValueOnce(1);
        mocks.readGames.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "disk read error",
        });
        await expect(
            collectRepertoireSource({ kind: "file", file: { handle: FILE_HANDLE } }),
        ).rejects.toMatchObject({
            name: "RepertoireImportError",
            code: "io",
        });
    });

    test("variation with an illegal move or Unparsed token is skipped by readRepertoireSource", async () => {
        mocks.lexPgnGames.mockResolvedValueOnce({
            status: "games",
            games: [
                {
                    status: "ok",
                    tokens: [
                        { type: "San", value: "e4" },
                        { type: "ParenOpen" },
                        { type: "San", value: "Ke8" },
                        { type: "ParenClose" },
                        { type: "San", value: "e5" },
                    ],
                },
                {
                    status: "ok",
                    tokens: [
                        { type: "San", value: "e4" },
                        { type: "ParenOpen" },
                        { type: "San", value: "d4" },
                        { type: "Unparsed", value: "???" },
                        { type: "ParenClose" },
                    ],
                },
                { status: "ok", tokens: sanTokens(["d4", "d5"]) },
            ],
        });

        const result = await collectRepertoireSource({ kind: "text", pgn: "..." });
        expect(result.skipped).toBe(2);
        expect(result.games).toHaveLength(1);
        expect(result.games[0].root.children[0].san).toBe("d4");
    });
});

describe("mergeIntoRepertoire (O2)", () => {
    // No "for review" marks on import, create-from-PGN or add-lines (2026-12-02): every own reply
    // counts in practice, so a differing one is simply added after the existing ones.
    test("a differing own reply is appended after the existing move without any mark", () => {
        const target = buildGame(["e4", "e5", "Nf3"]);
        const snapshot = structuredClone(target);
        const imported = buildGame(["e4", "c5", "Nf3"]);
        const differing = buildGame(["d4", "d5"]);

        const result = mergeIntoRepertoire(target, [imported, differing]);
        expect(target).toEqual(snapshot); // input never mutated
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        expect(result.report).toEqual({ added: 4, unplaced: 0 });
        expect(result.tree.root.children.map((c) => c.san)).toEqual(["e4", "d4"]);
        expect(result.tree.root.children[0].children.map((c) => c.san)).toEqual(["e5", "c5"]);
        expect(JSON.stringify(result.tree.root)).not.toMatch(/review|keep/i);
    });

    test('empty commands count as none: a migrated tab\'s "" takes the source\'s, "" adds nothing', () => {
        // A tab migrated from an older build stores "" once a retired mark left the commands.
        const target = buildGame(["e4", "e5"]);
        target.root.children[0].commands = "";
        const source = buildGame(["e4", "e5"]);
        source.root.children[0].commands = "[%evp 0,34]";
        const merged = mergeIntoRepertoire(target, [source]);
        if (!merged.ok) throw new Error(merged.message);
        expect(merged.changed).toBe(true);
        expect(merged.tree.root.children[0].commands).toBe("[%evp 0,34]");

        const emptySource = buildGame(["e4", "e5"]);
        emptySource.root.children[0].commands = "";
        const unchanged = mergeIntoRepertoire(buildGame(["e4", "e5"]), [emptySource]);
        if (!unchanged.ok) throw new Error(unchanged.message);
        expect(unchanged.changed).toBe(false);
        expect(unchanged.tree.root.children[0].commands).toBeUndefined();
    });

    test("names merge: new nodes take the source's and existing names win", () => {
        const target = buildGame(["e4", "e5", "Nf3"]);
        target.root.children[0].positionName = "King's pawn";
        const imported = buildGame(["e4", "e5", "Nf3", "Nc6"]);
        imported.root.children[0].positionName = "Other name";
        imported.root.children[0].children[0].positionName = "Open game";
        imported.root.children[0].children[0].children[0].children[0].positionName = "Two knights";
        const named = buildGame(["d4"]);
        named.root.children[0].positionName = "Queen's pawn";

        const result = mergeIntoRepertoire(target, [imported, named]);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const [e4, d4] = result.tree.root.children;
        expect(e4.positionName).toBe("King's pawn");
        expect(e4.children[0].positionName).toBe("Open game");
        expect(e4.children[0].children[0].children[0].positionName).toBe("Two knights");
        expect(d4.positionName).toBe("Queen's pawn");

        // A name's rank comes with it; an existing name keeps its own rank (or none).
        const rankedTarget = buildGame(["e4", "e5"]);
        rankedTarget.root.children[0].positionName = "King's pawn";
        const ranked = buildGame(["e4", "e5", "Nf3"]);
        ranked.root.children[0].positionName = "Other name";
        ranked.root.children[0].positionOrder = 1;
        ranked.root.children[0].children[0].positionName = "Open game";
        ranked.root.children[0].children[0].positionOrder = 2;
        ranked.root.children[0].children[0].children[0].positionName = "Knight";
        ranked.root.children[0].children[0].children[0].positionOrder = 3;
        const rankedResult = mergeIntoRepertoire(rankedTarget, [ranked]);
        if (!rankedResult.ok) throw new Error(rankedResult.message);
        const rankedE4 = rankedResult.tree.root.children[0];
        expect(rankedE4.positionName).toBe("King's pawn");
        expect(rankedE4.positionOrder).toBeUndefined();
        expect(rankedE4.children[0].positionOrder).toBe(2);
        expect(rankedE4.children[0].children[0].positionOrder).toBe(3);

        // The first folder mark wins; a source marks only a move without one.
        const foldered = buildGame(["e4", "e5"]);
        foldered.root.children[0].folder = "Smith";
        const otherFolders = buildGame(["e4", "e5"]);
        otherFolders.root.children[0].folder = "Jones";
        otherFolders.root.children[0].children[0].folder = "";
        const folderResult = mergeIntoRepertoire(foldered, [otherFolders]);
        if (!folderResult.ok) throw new Error(folderResult.message);
        expect(folderResult.changed).toBe(true);
        expect(folderResult.tree.root.children[0].folder).toBe("Smith");
        expect(folderResult.tree.root.children[0].children[0].folder).toBe("");
        const newMove = buildGame(["d4"]);
        newMove.root.children[0].folder = "Jones";
        const added = mergeIntoRepertoire(buildGame(["e4"]), [newMove]);
        if (!added.ok) throw new Error(added.message);
        expect(added.tree.root.children[1].folder).toBe("Jones");

        // A merge that only adds a name still counts as a change.
        const nameOnly = buildGame(["e4", "e5"]);
        nameOnly.root.children[0].children[0].positionName = "Open";
        const renamed = mergeIntoRepertoire(buildGame(["e4", "e5"]), [nameOnly]);
        expect(renamed.ok && renamed.changed).toBe(true);
    });

    test("the Coach's comments merge like names: new nodes take them, existing ones win", () => {
        const target = buildGame(["e4", "e5"]);
        target.root.children[0].coachComment = "Kept.";
        const imported = buildGame(["e4", "e5", "Nf3"]);
        imported.root.children[0].coachComment = "Other.";
        imported.root.children[0].children[0].coachComment = "Added to e5.";
        imported.root.children[0].children[0].children[0].coachComment = "On a new move.";

        const result = mergeIntoRepertoire(target, [imported]);
        expect(result.ok && result.changed).toBe(true);
        if (!result.ok) return;
        const [e4] = result.tree.root.children;
        expect(e4.coachComment).toBe("Kept.");
        expect(e4.children[0].coachComment).toBe("Added to e5.");
        expect(e4.children[0].children[0].coachComment).toBe("On a new move.");
    });

    test("a game from a Black-to-move start FEN merges its reply beside the existing one", () => {
        const blackToMoveFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const target = buildGame(["e5"], blackToMoveFen);
        const imported = buildGame(["c5"], blackToMoveFen);

        const result = mergeIntoRepertoire(target, [imported]);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.report).toEqual({ added: 1, unplaced: 0 });
        expect(result.tree.root.children.map((c) => c.san)).toEqual(["e5", "c5"]);
        expect(result.tree.root.children[1].halfMoves).toBe(target.root.children[0].halfMoves);
    });

    test("grafted mid-tree game gets replayed FENs and parent.halfMoves + 1", () => {
        // Target reaches 1. e4 e5 2. Nf3 (halfMoves = 3, fullmove = 2, Black to move).
        const target = buildGame(["e4", "e5", "Nf3"]);
        // Imported game starts from the same board state but with a custom fullmove counter (10).
        const customFen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 10";
        const imported = buildGame(["Nc6", "Bb5"], customFen);

        const result = mergeIntoRepertoire(target, [imported]);
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        expect(result.report).toEqual({ added: 2, unplaced: 0 });
        const nc6 = result.tree.root.children[0].children[0].children[0].children[0];
        const bb5 = nc6.children[0];
        expect(nc6.san).toBe("Nc6");
        expect(nc6.halfMoves).toBe(4);
        expect(nc6.fen).toContain(" 2 3"); // replayed from target's fullmove 2 -> 3, NOT 11
        expect(bb5.san).toBe("Bb5");
        expect(bb5.halfMoves).toBe(5);
    });

    test("empty target seeded from a custom Black-to-move FEN numbers its first move correctly", () => {
        const emptyTarget = defaultTree();
        const customFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 10";
        const imported = buildGame(["c5", "Nf3"], customFen);

        const result = mergeIntoRepertoire(emptyTarget, [imported]);
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        expect(result.tree.root.fen).toBe(customFen);
        expect(result.tree.headers.fen).toBe(customFen);
        expect(result.tree.root.halfMoves).toBe(rootHalfMoves(customFen));
        expect(result.tree.root.children[0].halfMoves).toBe(rootHalfMoves(customFen) + 1);

        const pgn = getPGN(result.tree.root, {
            headers: result.tree.headers,
            glyphs: true,
            comments: true,
            variations: true,
            extraMarkups: true,
        });
        expect(pgn).toContain("10... c5 11. Nf3");
    });

    test("annotations (comments, startingComment, NAGs, shapes, score+depth, diagram) are kept and merged; clocks and gameEnd are dropped", () => {
        const target = buildGame(["e4", "e5"]);
        const targetE4 = target.root.children[0];
        targetE4.comment = "Main move";
        targetE4.nags = [1];
        targetE4.shapes = [{ orig: "e2", dest: "e4", brush: "green" }];

        const imported = buildGame(["e4", "c5"]);
        const impE4 = imported.root.children[0];
        impE4.comment = "Strong center";
        impE4.nags = [1, 3];
        impE4.shapes = [
            { orig: "e2", dest: "e4", brush: "green" },
            { orig: "d2", dest: "d4", brush: "red" },
        ];
        impE4.score = { value: { type: "cp", value: 35 }, wdl: null };
        impE4.depth = 18;
        impE4.diagram = true;
        impE4.clock = 300;
        impE4.gameEnd = { termination: "Normal" };

        const impC5 = impE4.children[0];
        impC5.comment = "Sicilian";
        impC5.startingComment = "Leading note";
        impC5.nags = [6];
        impC5.shapes = [{ orig: "c7", dest: "c5", brush: "blue" }];
        impC5.commands = "[%evp 0,12]";
        impC5.score = { value: { type: "cp", value: 20 }, wdl: null };
        impC5.depth = 22;
        impC5.diagram = true;
        impC5.clock = 295;
        impC5.gameEnd = { termination: "Abandoned" };

        const result = mergeIntoRepertoire(target, [imported]);
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        const mergedE4 = result.tree.root.children[0];
        expect(mergedE4.comment).toBe("Main move Strong center");
        expect(mergedE4.nags).toEqual([1, 3]);
        expect(mergedE4.shapes).toEqual([
            { orig: "e2", dest: "e4", brush: "green" },
            { orig: "d2", dest: "d4", brush: "red" },
        ]);
        expect(mergedE4.score).toEqual({ value: { type: "cp", value: 35 }, wdl: null });
        expect(mergedE4.depth).toBe(18);
        expect(mergedE4.diagram).toBe(true);
        expect(mergedE4.clock).toBeUndefined();
        expect(mergedE4.gameEnd).toBeUndefined();

        const mergedC5 = mergedE4.children[1];
        expect(mergedC5.comment).toBe("Sicilian");
        expect(mergedC5.startingComment).toBe("Leading note");
        expect(mergedC5.nags).toEqual([6]);
        expect(mergedC5.shapes).toEqual([{ orig: "c7", dest: "c5", brush: "blue" }]);
        expect(mergedC5.commands).toBe("[%evp 0,12]");
        expect(mergedC5.score).toEqual({ value: { type: "cp", value: 20 }, wdl: null });
        expect(mergedC5.depth).toBe(22);
        expect(mergedC5.diagram).toBe(true);
        expect(mergedC5.clock).toBeUndefined();
        expect(mergedC5.gameEnd).toBeUndefined();

        // Re-importing the same comment does not duplicate it.
        const second = mergeIntoRepertoire(result.tree, [imported]);
        expect(second.ok).toBe(true);
        if (!second.ok) return;
        expect(second.tree.root.children[0].comment).toBe("Main move Strong center");
    });

    test("unplaced games are counted without modifying the target", () => {
        const target = buildGame(["e4", "e5"]);
        const unrelated = buildGame(["Kd7"], "4k3/8/8/8/8/8/8/4K3 b - - 0 1");

        const result = mergeIntoRepertoire(target, [unrelated]);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.report).toEqual({ added: 0, unplaced: 1 });
        expect(result.changed).toBe(false);
    });

    test("depth, node, and byte limits refuse with nothing applied", () => {
        // Depth limit: target has a chain of MAX_TREE_DEPTH moves, importing 1 more move refuses.
        const deepTarget = defaultTree();
        let cur: TreeNode = deepTarget.root;
        const [pos] = positionFromFen(INITIAL_FEN);
        if (!pos) throw new Error("Invalid start");
        const cycle = ["Nf3", "Nf6", "Ng1", "Ng8"];
        for (let i = 0; i < MAX_TREE_DEPTH - 1; i++) {
            const san = cycle[i % cycle.length];
            const move = parseSanOrUci(pos, san)!;
            pos.play(move);
            const next = createNode({
                fen: makeFen(pos.toSetup()),
                move,
                san,
                halfMoves: i + 1,
            });
            cur.children.push(next);
            cur = next;
        }
        // Final ply at MAX_TREE_DEPTH reaches a unique position not seen earlier in the cycle.
        const uniqueSan = pos.turn === "white" ? "e4" : "e5";
        const uniqueMove = parseSanOrUci(pos, uniqueSan)!;
        pos.play(uniqueMove);
        const leaf = createNode({
            fen: makeFen(pos.toSetup()),
            move: uniqueMove,
            san: uniqueSan,
            halfMoves: MAX_TREE_DEPTH,
        });
        cur.children.push(leaf);
        cur = leaf;

        const deepExtra = buildGame([pos.turn === "white" ? "d4" : "d5"], cur.fen);
        const deepResult = mergeIntoRepertoire(deepTarget, [deepExtra]);
        expect(deepResult).toMatchObject({ ok: false, reason: "max-depth" });
        expect(cur.children).toHaveLength(0);

        // Node limit: target already has MAX_TREE_NODES nodes (root + children), importing 1 more refuses.
        const wideTarget = defaultTree();
        const [e4Pos] = positionFromFen(INITIAL_FEN);
        const e4Move = parseSanOrUci(e4Pos!, "e4")!;
        e4Pos!.play(e4Move);
        const e4Fen = makeFen(e4Pos!.toSetup());
        const d4Pos = positionFromFen(INITIAL_FEN)[0]!;
        const d4Move = parseSanOrUci(d4Pos, "d4")!;
        d4Pos.play(d4Move);
        const d4Fen = makeFen(d4Pos.toSetup());
        // Build a synthetic tree of exactly MAX_TREE_NODES nodes (1 root + MAX_TREE_NODES - 1 children).
        const e4Node = createNode({ fen: e4Fen, move: e4Move, san: "e4", halfMoves: 1 });
        wideTarget.root.children.push(e4Node);
        for (let i = 2; i < MAX_TREE_NODES; i++) {
            e4Node.children.push(
                createNode({ fen: d4Fen, move: d4Move, san: `x${i}`, halfMoves: 2 }),
            );
        }
        const oneMore = buildGame(["d4"]);
        const nodeResult = mergeIntoRepertoire(wideTarget, [oneMore]);
        expect(nodeResult).toMatchObject({ ok: false, reason: "max-nodes" });
        expect(wideTarget.root.children).toHaveLength(1);

        // Byte limit: merged serialized PGN > PGN_TEXT_MAX refuses.
        const byteTarget = buildGame(["e4"]);
        const hugeGame = buildGame(["e4", "c5"]);
        hugeGame.root.children[0].children[0].comment = "a".repeat(PGN_TEXT_MAX + 128);
        const byteResult = mergeIntoRepertoire(byteTarget, [hugeGame]);
        expect(byteResult).toMatchObject({ ok: false, reason: "max-bytes" });
        expect(byteTarget.root.children[0].children).toHaveLength(0);
    });

    test("empty target preserves existing root annotations when FEN is unchanged and when root is replaced", () => {
        const makeAnnotatedEmpty = () => {
            const target = defaultTree();
            target.root.comment = "Opening plan";
            target.root.startingComment = "Lead";
            target.root.nags = [10];
            target.root.shapes = [{ orig: "e2", dest: "e4", brush: "green" }];
            target.root.commands = "[%evp 0,1]";
            target.root.score = { value: { type: "cp", value: 15 }, wdl: null };
            target.root.depth = 12;
            target.root.diagram = true;
            return target;
        };

        // Case A: same start FEN (INITIAL_FEN)
        const sameFenResult = mergeIntoRepertoire(makeAnnotatedEmpty(), [buildGame(["e4"])]);
        expect(sameFenResult.ok).toBe(true);
        if (!sameFenResult.ok) throw new Error("Expected same-FEN merge to succeed");
        expect(sameFenResult.tree.root.comment).toBe("Opening plan");
        expect(sameFenResult.tree.root.startingComment).toBe("Lead");
        expect(sameFenResult.tree.root.nags).toEqual([10]);
        expect(sameFenResult.tree.root.shapes).toEqual([
            { orig: "e2", dest: "e4", brush: "green" },
        ]);
        expect(sameFenResult.tree.root.commands).toBe("[%evp 0,1]");
        expect(sameFenResult.tree.root.score).toEqual({
            value: { type: "cp", value: 15 },
            wdl: null,
        });
        expect(sameFenResult.tree.root.depth).toBe(12);
        expect(sameFenResult.tree.root.diagram).toBe(true);

        // Case B: custom start FEN replaces root and carries existing root annotations
        const customFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 10";
        const replacedResult = mergeIntoRepertoire(makeAnnotatedEmpty(), [
            buildGame(["c5"], customFen),
        ]);
        expect(replacedResult.ok).toBe(true);
        if (!replacedResult.ok) throw new Error("Expected custom-FEN merge to succeed");
        expect(replacedResult.tree.root.fen).toBe(customFen);
        expect(replacedResult.tree.root.halfMoves).toBe(rootHalfMoves(customFen));
        expect(replacedResult.tree.root.comment).toBe("Opening plan");
        expect(replacedResult.tree.root.startingComment).toBe("Lead");
        expect(replacedResult.tree.root.nags).toEqual([10]);
        expect(replacedResult.tree.root.shapes).toEqual([
            { orig: "e2", dest: "e4", brush: "green" },
        ]);
        expect(replacedResult.tree.root.commands).toBe("[%evp 0,1]");
        expect(replacedResult.tree.root.score).toEqual({
            value: { type: "cp", value: 15 },
            wdl: null,
        });
        expect(replacedResult.tree.root.depth).toBe(12);
        expect(replacedResult.tree.root.diagram).toBe(true);
    });

    test("merged comments forming a physical line >= 1 MiB refuse with max-line-bytes", () => {
        const target = defaultTree();
        const game1 = buildGame(["e4"]);
        game1.root.children[0].comment = "a".repeat(600 * 1024);
        const game2 = buildGame(["e4"]);
        game2.root.children[0].comment = "b".repeat(600 * 1024);

        const result = mergeIntoRepertoire(target, [game1, game2]);
        expect(result).toMatchObject({ ok: false, reason: "max-line-bytes" });
    });

    test("existing score/depth, startingComment, and commands win on an existing node", () => {
        const target = buildGame(["e4"]);
        const targetE4 = target.root.children[0];
        targetE4.score = { value: { type: "cp", value: 40 }, wdl: null };
        targetE4.depth = 20;
        targetE4.startingComment = "Existing start";
        targetE4.commands = "[%evp 0,40]";

        const imported = buildGame(["e4"]);
        const impE4 = imported.root.children[0];
        impE4.score = { value: { type: "cp", value: -90 }, wdl: null };
        impE4.depth = 30;
        impE4.startingComment = "Imported start";
        impE4.commands = "[%evp 0,99]";

        const result = mergeIntoRepertoire(target, [imported]);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error("Expected merge to succeed");
        const mergedE4 = result.tree.root.children[0];
        expect(mergedE4.score).toEqual({ value: { type: "cp", value: 40 }, wdl: null });
        expect(mergedE4.depth).toBe(20);
        expect(mergedE4.startingComment).toBe("Existing start");
        expect(mergedE4.commands).toBe("[%evp 0,40]");
    });

    test("new nodes clone source move objects instead of aliasing input moves", () => {
        const target = defaultTree();
        const imported = buildGame(["e4"]);
        const result = mergeIntoRepertoire(target, [imported]);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error("Expected merge to succeed");
        expect(result.tree.root.children[0].move).toEqual(imported.root.children[0].move);
        expect(result.tree.root.children[0].move).not.toBe(imported.root.children[0].move);
    });

    test("Chess960 Shredder-FEN castling falls back to SAN when source move encoding is not legal as-is", () => {
        // White king on d1 (sq 3), White rook on h1 (sq 7), Shredder-FEN castling right "H".
        // Legal Chess960 O-O is king-to-rook { from: 3, to: 7 }; king-to-destination { from: 3, to: 6 } is illegal as-is.
        const fen960 = "4k3/8/8/8/8/8/8/3K3R w H - 0 1";
        const target = defaultTree(fen960);
        const imported = defaultTree(fen960);
        const [pos] = positionFromFen(fen960);
        expect(pos).not.toBeNull();
        expect(pos!.isLegal({ from: 3, to: 6 })).toBe(false);
        imported.root.children.push(
            createNode({
                fen: "4k3/8/8/8/8/8/8/5RK1 b - - 1 1",
                move: { from: 3, to: 6 },
                san: "O-O",
                halfMoves: 1,
            }),
        );

        const result = mergeIntoRepertoire(target, [imported]);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error("Expected Chess960 merge to succeed");
        expect(result.report.added).toBe(1);
        expect(result.tree.root.children[0].san).toBe("O-O");
        expect(result.tree.root.children[0].move).toEqual({ from: 3, to: 7 });
        expect(result.tree.root.children[0].fen).toBe("4k3/8/8/8/8/8/8/5RK1 b - - 1 1");
    });

    test("promotion fast path distinguishes e8=N from e8=Q and follows matching e8=Q", () => {
        const promoFen = "7k/4P3/8/8/8/8/8/4K3 w - - 0 1";
        const target = buildGame(["e8=Q"], promoFen);

        const underpromo = buildGame(["e8=N"], promoFen);
        const res1 = mergeIntoRepertoire(target, [underpromo]);
        expect(res1.ok).toBe(true);
        if (!res1.ok) throw new Error("Expected underpromotion merge to succeed");
        expect(res1.report).toEqual({ added: 1, unplaced: 0 });
        expect(res1.tree.root.children.map((c) => c.san)).toEqual(["e8=Q+", "e8=N"]);

        const repeatQueen = buildGame(["e8=Q"], promoFen);
        repeatQueen.root.children[0].comment = "Queen promo";
        const res2 = mergeIntoRepertoire(res1.tree, [repeatQueen]);
        expect(res2.ok).toBe(true);
        if (!res2.ok) throw new Error("Expected repeat promotion merge to succeed");
        expect(res2.report).toEqual({ added: 0, unplaced: 0 });
        expect(res2.tree.root.children).toHaveLength(2);
        expect(res2.tree.root.children[0].comment).toBe("Queen promo");
    });

    test("variation order inside one game preserves main line then side lines in order (empty and non-empty target)", () => {
        // Build one game with 1. e4 followed by 3 variations: 1... e5, 1... c5, 1... d5
        // plus duplicate-prefix variations on 1... e5 (2. Nf3, 2. Bc4, 2. d4) to pin stack frame reversal.
        const game = buildGame(["e4", "e5", "Nf3"]);
        const gE4 = game.root.children[0];
        const varC5 = buildGame(["c5"], gE4.fen).root.children[0];
        const varD5 = buildGame(["d5"], gE4.fen).root.children[0];
        const varE5Bc4 = buildGame(["e5", "Bc4"], gE4.fen).root.children[0];
        const varE5D4 = buildGame(["e5", "d4"], gE4.fen).root.children[0];
        gE4.children.push(varC5, varD5, varE5Bc4, varE5D4);

        const intoEmpty = mergeIntoRepertoire(defaultTree(), [game]);
        expect(intoEmpty.ok).toBe(true);
        if (!intoEmpty.ok) throw new Error("Expected empty-target merge to succeed");
        expect(intoEmpty.tree.root.children[0].children.map((c) => c.san)).toEqual([
            "e5",
            "c5",
            "d5",
        ]);
        expect(intoEmpty.tree.root.children[0].children[0].children.map((c) => c.san)).toEqual([
            "Nf3",
            "Bc4",
            "d4",
        ]);

        const nonEmpty = buildGame(["e4", "e6"]);
        const intoNonEmpty = mergeIntoRepertoire(nonEmpty, [game]);
        expect(intoNonEmpty.ok).toBe(true);
        if (!intoNonEmpty.ok) throw new Error("Expected non-empty-target merge to succeed");
        expect(intoNonEmpty.tree.root.children[0].children.map((c) => c.san)).toEqual([
            "e6",
            "e5",
            "c5",
            "d5",
        ]);
        expect(intoNonEmpty.tree.root.children[0].children[1].children.map((c) => c.san)).toEqual([
            "Nf3",
            "Bc4",
            "d4",
        ]);
    });

    test("empty target seeded from a custom FEN anchors a second game from that FEN and marks an INITIAL_FEN game unplaced", () => {
        const customFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 10";
        const game1 = buildGame(["e5"], customFen);
        const game2 = buildGame(["c5"], customFen);
        const initialFenGame = buildGame(["d4"]);

        const result = mergeIntoRepertoire(defaultTree(), [game1, game2, initialFenGame]);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error("Expected custom-FEN multi-game merge to succeed");
        expect(result.tree.root.fen).toBe(customFen);
        expect(result.tree.root.children.map((c) => c.san)).toEqual(["e5", "c5"]);
        expect(result.report).toEqual({ added: 2, unplaced: 1 });
    });

    test.each([
        {
            label: "startingComment",
            apply: (node: TreeNode) => {
                node.startingComment = "Lead";
            },
            expected: { startingComment: "Lead" },
        },
        {
            label: "commands",
            apply: (node: TreeNode) => {
                node.commands = "[%evp 0,1]";
            },
            expected: { commands: "[%evp 0,1]" },
        },
        {
            label: "nags",
            apply: (node: TreeNode) => {
                node.nags = [1];
            },
            expected: { nags: [1] },
        },
        {
            label: "shapes",
            apply: (node: TreeNode) => {
                node.shapes = [{ orig: "e2", dest: "e4", brush: "green" }];
            },
            expected: { shapes: [{ orig: "e2", dest: "e4", brush: "green" }] },
        },
        {
            label: "score and depth",
            apply: (node: TreeNode) => {
                node.score = { value: { type: "cp", value: 25 }, wdl: null };
                node.depth = 15;
            },
            expected: { score: { value: { type: "cp", value: 25 }, wdl: null }, depth: 15 },
        },
        {
            label: "diagram",
            apply: (node: TreeNode) => {
                node.diagram = true;
            },
            expected: { diagram: true },
        },
        {
            label: "comment",
            apply: (node: TreeNode) => {
                node.comment = "Note";
            },
            expected: { comment: "Note" },
        },
    ])(
        "mergeAnnotationsOntoExistingNode merges when imported node carries only $label",
        ({ apply, expected }) => {
            const target = buildGame(["e4"]);
            const imported = buildGame(["e4"]);
            apply(imported.root.children[0]);

            const result = mergeIntoRepertoire(target, [imported]);
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error("Expected merge to succeed");
            expect(result.changed).toBe(true);
            expect(result.tree.root.children[0]).toMatchObject(expected);
        },
    );

    test("SAN-only node and Chess960 castling follow an existing child in a non-empty target and recurse into continuations", () => {
        // SAN-only (move: null, san: "e4") with continuation 1... e5 into target that already has 1. e4.
        const target = buildGame(["e4"]);
        const sanOnly = defaultTree();
        const e5Cont = buildGame(["e5"], target.root.children[0].fen).root.children[0];
        sanOnly.root.children.push({
            ...target.root.children[0],
            move: null,
            san: "e4",
            comment: "From SAN",
            children: [e5Cont],
        });

        const sanResult = mergeIntoRepertoire(target, [sanOnly]);
        expect(sanResult.ok).toBe(true);
        if (!sanResult.ok) throw new Error("Expected SAN-only merge to succeed");
        expect(sanResult.changed).toBe(true);
        expect(sanResult.report.added).toBe(1);
        expect(sanResult.tree.root.children).toHaveLength(1);
        expect(sanResult.tree.root.children[0].comment).toBe("From SAN");
        expect(sanResult.tree.root.children[0].children.map((c) => c.san)).toEqual(["e5"]);

        // Chess960 castling encoded as king-to-destination { from: 3, to: 6 } with continuation 1... Kd7 into target with { from: 3, to: 7 }.
        const fen960 = "4k3/8/8/8/8/8/8/3K3R w H - 0 1";
        const afterCastleFen = "4k3/8/8/8/8/8/8/5RK1 b - - 1 1";
        const target960 = buildGame(["O-O"], fen960);
        const imported960 = defaultTree(fen960);
        const node960 = createNode({
            fen: afterCastleFen,
            move: { from: 3, to: 6 },
            san: "O-O",
            halfMoves: 1,
        });
        node960.comment = "Castled";
        node960.children.push(buildGame(["Kd7"], afterCastleFen).root.children[0]);
        imported960.root.children.push(node960);

        const frcResult = mergeIntoRepertoire(target960, [imported960]);
        expect(frcResult.ok).toBe(true);
        if (!frcResult.ok) throw new Error("Expected Chess960 merge to succeed");
        expect(frcResult.changed).toBe(true);
        expect(frcResult.report.added).toBe(1);
        expect(frcResult.tree.root.children).toHaveLength(1);
        expect(frcResult.tree.root.children[0].comment).toBe("Castled");
        expect(frcResult.tree.root.children[0].children.map((c) => c.san)).toEqual(["Kd7"]);
    });

    test("createRepertoireMerger counts games unplaced and changes nothing when target or added game has an illegal root FEN", () => {
        // Target with illegal root FEN receiving a game with the same illegal root FEN -> unplaced, nothing changed.
        const illegalTarget = defaultTree();
        illegalTarget.root.fen = "not-a-legal-fen";
        illegalTarget.headers.fen = "not-a-legal-fen";

        const sameIllegalGame = defaultTree();
        sameIllegalGame.root.fen = "not-a-legal-fen";
        sameIllegalGame.headers.fen = "not-a-legal-fen";

        const resIllegalTarget = mergeIntoRepertoire(illegalTarget, [sameIllegalGame]);
        expect(resIllegalTarget.ok).toBe(true);
        if (!resIllegalTarget.ok) throw new Error("Expected merge result");
        expect(resIllegalTarget.changed).toBe(false);
        expect(resIllegalTarget.report).toEqual({ added: 0, unplaced: 1 });
        expect(resIllegalTarget.tree.root.fen).toBe("not-a-legal-fen");

        // Valid empty target receiving a game with an illegal root FEN -> unplaced, not re-rooted, nothing changed.
        const emptyTarget = defaultTree();
        const resIllegalIntoEmpty = mergeIntoRepertoire(emptyTarget, [sameIllegalGame]);
        expect(resIllegalIntoEmpty.ok).toBe(true);
        if (!resIllegalIntoEmpty.ok) throw new Error("Expected merge result");
        expect(resIllegalIntoEmpty.changed).toBe(false);
        expect(resIllegalIntoEmpty.report).toEqual({ added: 0, unplaced: 1 });
        expect(resIllegalIntoEmpty.tree.root.fen).toBe(emptyTarget.root.fen);

        // Valid non-empty target receiving a game with an illegal root FEN -> unplaced, nothing changed.
        const validTarget = buildGame(["e4"]);
        const resIllegalGame = mergeIntoRepertoire(validTarget, [sameIllegalGame]);
        expect(resIllegalGame.ok).toBe(true);
        if (!resIllegalGame.ok) throw new Error("Expected merge result");
        expect(resIllegalGame.changed).toBe(false);
        expect(resIllegalGame.report).toEqual({ added: 0, unplaced: 1 });
        expect(resIllegalGame.tree.root.children).toHaveLength(1);
    });
});

describe("a merger with a fixed root", () => {
    test("keeps the standard root: a game from another position attaches where it occurs or is unplaced", async () => {
        const { lex } = await import("@/state/tests/lexPgn");
        const { parseValidGameTokens } = await import("./chess");
        const game = (pgn: string) => parseValidGameTokens(lex(pgn))!;
        const afterE4E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
        const merger = createRepertoireMerger(defaultTree(), { fixedRoot: true });
        const anchors: TreeNode[] = [];
        // Listed first, into an empty tree: without the fixed root it would become the root.
        merger.add(game(`[FEN "${afterE4E5}"]\n\n2. Nf3 *`), (anchor) => anchors.push(anchor));
        merger.add(game("1. e4 e5 2. Bc4 *"), (anchor) => anchors.push(anchor));
        merger.add(game(`[FEN "${afterE4E5}"]\n\n2. Nc3 *`), (anchor) => anchors.push(anchor));
        const merged = merger.finish();
        if (!merged.ok) throw new Error(merged.message);
        expect(merged.tree.root.fen).toBe(defaultTree().root.fen);
        expect(merged.report.unplaced).toBe(1);
        // The standard game anchors at the root, the later one where 1. e4 e5 occurs.
        expect(anchors).toHaveLength(2);
        expect(anchors[0]).toBe(merged.tree.root);
        expect(getBoardState(anchors[1].fen)).toBe(getBoardState(afterE4E5));
        expect(anchors[1].children.map((child) => child.san)).toEqual(["Bc4", "Nc3"]);
    });
});
