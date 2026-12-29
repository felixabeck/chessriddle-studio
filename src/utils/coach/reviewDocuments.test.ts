import { INITIAL_FEN, makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { describe, expect, test } from "vitest";
import type { NormalizedGame, ReportPosition } from "@/bindings";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import { getGameStats } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { deriveReport, REVIEW_RULES_VERSION } from "@/utils/gameReview";
import {
    createNode,
    defaultTree,
    getBoardState,
    treeIteratorMainLine,
    type TreeState,
} from "@/utils/treeReducer";
import {
    buildFailedGameSummary,
    buildReviewedGameSummary,
    buildSkippedGameSummary,
    buildStoredAnalysisDocument,
    computeAnalysisKeyFromRoot,
    computeGameContentId,
    computeReviewDateKey,
    newestGamesFirst,
    isWithinReviewWindow,
    MAX_STORED_GAME_TIME_BYTES,
    MAX_STORED_TEXT_LENGTH,
    MAX_STORED_TIME_CONTROL_LENGTH,
    parseStoredAnalysisDocument,
    parseStoredGameSummaryDocument,
    parseUsableStoredAnalysis,
    truncateUtf8CodePoints,
} from "./reviewDocuments";

function buildTreeFromSan(
    moves: readonly { san: string; clock?: number }[],
    fen = INITIAL_FEN,
): TreeState {
    const tree = defaultTree(fen);
    const [pos] = positionFromFen(fen);
    if (!pos) throw new Error(`Invalid FEN: ${fen}`);
    let current = tree.root;
    for (const step of moves) {
        const move = parseSan(pos, step.san);
        if (!move) throw new Error(`Illegal SAN: ${step.san}`);
        pos.play(move);
        const child = createNode({
            fen: makeFen(pos.toSetup()),
            move,
            san: step.san,
            halfMoves: current.halfMoves + 1,
            clock: step.clock,
        });
        current.children.push(child);
        current = child;
    }
    return tree;
}

function cpPos(value: number, uciMoves: string[] = ["e2e4"]): ReportPosition {
    return {
        best: [
            {
                nodes: 1000n,
                depth: 16,
                score: { value: { type: "cp", value }, wdl: null },
                uciMoves,
                sanMoves: [],
                multipv: 1,
                nps: 1000n,
            },
        ],
        terminal: null,
        isSacrifice: false,
    };
}

function makeNormalizedGame(overrides: Partial<NormalizedGame> = {}): NormalizedGame {
    return {
        id: 1,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        event: "Rated Blitz",
        event_id: 1,
        site: "https://lichess.org/abc",
        site_id: 1,
        date: "2026.11.20",
        time: "18:30:00",
        round: "-",
        white: "Alice",
        white_id: 1,
        white_elo: 1800,
        black: "Bob",
        black_id: 2,
        black_elo: 1790,
        result: "1-0",
        time_control: "300+0",
        eco: "C50",
        ply_count: 10,
        moves: "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 1-0",
        ...overrides,
    };
}

describe("reviewDocuments (O6)", () => {
    test("a game without moves has a key, the one game_note_game.rs pins", async () => {
        expect(await computeAnalysisKeyFromRoot(defaultTree().root)).toBe(
            "47f10bf6f726852c09c119b1fa849ab3d69f30d4f4061d3475e822895c094a51",
        );
    });

    test("analysis document round-trips and rejects malformed JSON or schema violations", async () => {
        const tree = buildTreeFromSan([
            { san: "e4" },
            { san: "e5" },
            { san: "Nf3" },
            { san: "Nc6" },
            { san: "Bb5" },
            { san: "a6" },
        ]);
        const mainline = Array.from(treeIteratorMainLine(tree.root)).map((e) => e.node);
        const positions = mainline.map((_, idx) => cpPos(idx === 3 ? -350 : 20));
        const derived = deriveReport(positions, mainline);

        const doc = buildStoredAnalysisDocument({
            derived,
            engine: "Stockfish",
            goMode: { t: "Time", c: 500 },
            analyzedAt: 1_700_000_000_000,
        });
        expect(doc.rulesVersion).toBe(REVIEW_RULES_VERSION);

        const parsed = parseStoredAnalysisDocument(JSON.stringify(doc));
        expect(parsed).toEqual(doc);

        expect(parseStoredAnalysisDocument("{not json")).toBeNull();
        expect(parseStoredAnalysisDocument(JSON.stringify({ ...doc, extra: true }))).toBeNull();
        expect(
            parseStoredAnalysisDocument(
                JSON.stringify({
                    ...doc,
                    derived: { ...doc.derived, marks: [] },
                }),
            ),
        ).toBeNull();
    });

    test("game summary documents (reviewed, skipped, failed) round-trip and reject malformed inputs", async () => {
        const skipped = buildSkippedGameSummary({ plyCount: 6 });
        expect(skipped.reason).toBe("tooShort");
        expect(parseStoredGameSummaryDocument(JSON.stringify(skipped))).toEqual(skipped);

        const skippedLong = buildSkippedGameSummary({ plyCount: 450 });
        expect(skippedLong.reason).toBe("tooLong");

        const failed = buildFailedGameSummary({ code: "engineFailure", attempts: 1 });
        expect(parseStoredGameSummaryDocument(JSON.stringify(failed))).toEqual(failed);

        expect(parseStoredGameSummaryDocument("not-json")).toBeNull();
        expect(
            parseStoredGameSummaryDocument(
                JSON.stringify({ state: "failed", rulesVersion: 1, code: "x", attempts: 0 }),
            ),
        ).toBeNull();
        expect(
            parseStoredGameSummaryDocument(JSON.stringify({ state: "unknown", rulesVersion: 1 })),
        ).toBeNull();
    });

    test("handles a game starting with Black to move and assigns mistakes to the right side and phase", async () => {
        // Endgame-like sparse position with Black to move first.
        const fen = "4k3/8/8/8/8/8/4P3/4K2R b - - 0 40";
        const tree = buildTreeFromSan(
            [
                { san: "Kd7", clock: 15_000 },
                { san: "Rh6", clock: 300_000 },
                { san: "Ke7", clock: 10_000 },
            ],
            fen,
        );
        const mainline = Array.from(treeIteratorMainLine(tree.root)).map((e) => e.node);
        // Root (Black to move) = 0 cp; after 40...Kd7 (Black move) = +450 cp (huge blunder for Black);
        // after 41. Rh6 (White move) = +450 cp; after 41...Ke7 (Black move) = +450 cp.
        const positions: ReportPosition[] = [
            cpPos(0, ["e8e7"]),
            cpPos(450, ["h1h6"]),
            cpPos(450, ["d7e7"]),
            cpPos(450, ["h6h7"]),
        ];
        const derived = deriveReport(positions, mainline);
        const analysisKey = await computeAnalysisKeyFromRoot(tree.root);
        const game = makeNormalizedGame({
            fen,
            white: "Opponent",
            black: "Felix",
            time_control: "300+0",
            moves: "40... Kd7 41. Rh6 Ke7 *",
        });

        const summary = buildReviewedGameSummary({
            game,
            root: tree.root,
            headers: {
                site: "?",
                time_control: "300+0",
                white_time_control: undefined,
                black_time_control: undefined,
            },
            userSide: "black",
            analysisKey,
            derived,
            repertoireSnapshot: null,
        });

        expect(summary.userSide).toBe("black");
        expect(summary.timeClass).toBe("blitz");
        expect(summary.repertoire).toEqual({ status: "unknown" });
        // Black made 2 clocked moves, both in time trouble (<= 30s), and blundered on ply 1 (endgame).
        expect(summary.clockedMoves).toBe(2);
        expect(summary.timeTroubleMoves).toBe(2);
        expect(summary.timeTroubleMistakes).toBe(1);
        expect(summary.mistakesByPhase.endgame).toBe(1);
        expect(summary.mistakesByPhase.opening).toBe(0);
        expect(summary.mistakesByPhase.middlegame).toBe(0);
        // Check mistakesByKind, accuracy, and phaseAccuracy are populated and bounded.
        const totalByKind = Object.values(summary.mistakesByKind).reduce((a, b) => a + b, 0);
        expect(totalByKind).toBe(1);
        expect(summary.accuracy).not.toBeNull();
        expect(summary.accuracy!).toBeGreaterThanOrEqual(0);
        expect(summary.accuracy!).toBeLessThanOrEqual(100);
        expect(summary.phaseAccuracy.endgame).not.toBeNull();
        expect(summary.phaseAccuracy.opening).toBeNull();
        expect(summary.phaseAccuracy.middlegame).toBeNull();
        expect(parseStoredGameSummaryDocument(JSON.stringify(summary))).toEqual(summary);

        // Same analysis from White's perspective counts zero mistakes for White.
        const whiteSummary = buildReviewedGameSummary({
            game,
            root: tree.root,
            headers: {
                site: "?",
                time_control: "300+0",
                white_time_control: undefined,
                black_time_control: undefined,
            },
            userSide: "white",
            analysisKey,
            derived,
            repertoireSnapshot: null,
        });
        expect(whiteSummary.mistakesByPhase).toEqual({ opening: 0, middlegame: 0, endgame: 0 });
        expect(whiteSummary.clockedMoves).toBe(1);
        expect(whiteSummary.timeTroubleMoves).toBe(0);
    });

    test("counts only recorded clocks, never the opening fill, as clocked moves", async () => {
        // Black's first move carries no time and its second does: 40... Kd7 is the opening fill.
        const fen = "4k3/8/8/8/8/8/4P3/4K2R b - - 0 40";
        const tree = buildTreeFromSan(
            [{ san: "Kd7" }, { san: "Rh6", clock: 300_000 }, { san: "Ke7", clock: 250_000 }],
            fen,
        );
        const mainline = Array.from(treeIteratorMainLine(tree.root)).map((e) => e.node);
        const derived = deriveReport(
            [cpPos(0, ["e8e7"]), cpPos(0, ["h1h6"]), cpPos(0, ["d7e7"]), cpPos(0, ["h6h7"])],
            mainline,
        );
        const summary = buildReviewedGameSummary({
            game: makeNormalizedGame({ fen, black: "Felix", time_control: "300+0" }),
            root: tree.root,
            headers: {
                site: "?",
                time_control: "300+0",
                white_time_control: undefined,
                black_time_control: undefined,
            },
            userSide: "black",
            analysisKey: await computeAnalysisKeyFromRoot(tree.root),
            derived,
            repertoireSnapshot: null,
        });
        expect(summary.clockedMoves).toBe(1);
    });

    test("content id is independent of row number, equal for listed and loaded games, and changes with time control", async () => {
        const listed = makeNormalizedGame({ id: 42, stamp: "stamp-1" });
        const loadedSameRow = makeNormalizedGame({ id: 42, stamp: "stamp-1" });
        const rebuiltDifferentRow = makeNormalizedGame({ id: 999, stamp: "stamp-2" });
        const editedTimeControl = makeNormalizedGame({ id: 42, time_control: "600+5" });

        const idListed = await computeGameContentId(listed);
        const idLoaded = await computeGameContentId(loadedSameRow);
        const idRebuilt = await computeGameContentId(rebuiltDifferentRow);
        const idEditedTc = await computeGameContentId(editedTimeControl);

        expect(idListed).toMatch(/^[0-9a-f]{64}$/);
        expect(idListed).toBe(idLoaded);
        expect(idListed).toBe(idRebuilt);
        expect(idListed).not.toBe(idEditedTc);
    });

    test("shared content-id fixture matches the native SHA-256 of JSON.stringify", async () => {
        const digest = await computeGameContentId({
            white: 'O\'Brien "quote" \u0001 café\u2028\u2029',
            black: "backslash\\end",
            date: "2024.12.12",
            time: null,
            result: "1-0",
            time_control: null,
            fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            moves: "1. e4 e5",
        });
        expect(digest).toBe("b8073d7eac01d94bb5b6176949b4e18ef9f9ceb1c8a81e670da4580d1341d7d2");
    });

    test("fingerprint hash (analysis key) is equal for the same game loaded from a database and from a PGN file", async () => {
        const moves = [
            { san: "e4" },
            { san: "e5" },
            { san: "Nf3" },
            { san: "Nc6" },
            { san: "Bb5" },
            { san: "a6" },
            { san: "Ba4" },
            { san: "Nf6" },
            { san: "O-O" },
            { san: "Be7" },
        ];
        const fromDb = buildTreeFromSan(moves);
        const fromFile = buildTreeFromSan(moves);
        fromFile.headers = {
            ...fromFile.headers,
            event: "Club",
            site: "Berlin",
            date: "2026.11.20",
            white: "Alice",
            black: "Bob",
            result: "1-0",
        };
        fromFile.root.children[0].comment = "A comment in the PGN file";

        const keyDb = await computeAnalysisKeyFromRoot(fromDb.root);
        const keyFile = await computeAnalysisKeyFromRoot(fromFile.root);
        expect(keyDb).toBe(keyFile);
    });

    test("newestGamesFirst sorts by date, then time, undated last, and keeps the order of equals", () => {
        const game = (id: string, date: string | null, time: string | null) => ({ id, date, time });
        const games = [
            game("undated", null, "23:00:00"),
            game("morning", "2026.12.29", "09:00:00"),
            game("older", "2026.12.28", "23:00:00"),
            game("no time 1", "2026.12.29", null),
            game("evening", "2026.12.29", "22:00:00"),
            game("no time 2", "2026.12.29", null),
        ];
        expect(newestGamesFirst(games, (item) => item).map(({ id }) => id)).toEqual([
            "evening",
            "morning",
            "no time 1",
            "no time 2",
            "older",
            "undated",
        ]);
    });

    test("computeReviewDateKey and isWithinReviewWindow handle full, partial, unknown and malformed dates", () => {
        expect(computeReviewDateKey("2026.11.28")).toBe("20261128");
        expect(computeReviewDateKey("2026.3.7")).toBe("20260307");
        expect(computeReviewDateKey("2026.11.??")).toBe("20261100");
        expect(computeReviewDateKey("2026.??.??")).toBe("20260000");
        expect(computeReviewDateKey("2026.??.15")).toBe("20260000");
        expect(computeReviewDateKey("????.??.??")).toBeNull();
        expect(computeReviewDateKey("202?.11.28")).toBeNull();
        expect(computeReviewDateKey("2026-11-28")).toBeNull();
        expect(computeReviewDateKey(null)).toBeNull();

        const now = new Date(2026, 10, 28); // 2026-11-28
        // Cutoff is 2025-11-28
        expect(isWithinReviewWindow("20251128", false, now)).toBe(true);
        expect(isWithinReviewWindow("20251127", false, now)).toBe(false);
        // Partial date: unknown day read as 1 -> 2025-11-01 < 2025-11-28
        expect(isWithinReviewWindow("20251100", false, now)).toBe(false);
        // Partial date: 2025-12-01 >= 2025-11-28
        expect(isWithinReviewWindow("20251200", false, now)).toBe(true);
        // Unknown date excluded when includeOlder is false, included when true
        expect(isWithinReviewWindow(null, false, now)).toBe(false);
        expect(isWithinReviewWindow(null, true, now)).toBe(true);
        expect(isWithinReviewWindow("20200101", true, now)).toBe(true);
    });

    test("maps repertoire snapshot outcomes (followed, left, none, partial) accurately", async () => {
        const tree = buildTreeFromSan([
            { san: "e4" },
            { san: "e5" },
            { san: "Nf3" },
            { san: "Nc6" },
        ]);
        const mainline = Array.from(treeIteratorMainLine(tree.root)).map((e) => e.node);
        const derived = deriveReport(
            mainline.map(() => cpPos(20)),
            mainline,
        );
        const analysisKey = await computeAnalysisKeyFromRoot(tree.root);
        const baseParams = {
            game: makeNormalizedGame({ white: "Felix", black: "Opp" }),
            root: tree.root,
            headers: {
                site: "?",
                time_control: "300+0",
                white_time_control: undefined,
                black_time_control: undefined,
            },
            userSide: "white" as const,
            analysisKey,
            derived,
        };

        const rootBoard = getBoardState(mainline[0].fen);
        const afterE4Board = getBoardState(mainline[1].fen);
        const afterE5Board = getBoardState(mainline[2].fen);
        const makeSnapshot = (
            nodes: { parent: number; san: string | null; boardState: string }[],
            partial = false,
        ): RepertoireSnapshot => ({
            partial,
            partialReason: partial ? "read-failed" : null,
            signature: "read-1",
            files: [
                {
                    workspaceKey: "ws:white.pgn",
                    label: "White Repertoire",
                    path: "White Repertoire",
                    file: {
                        type: "file",
                        name: "White Repertoire",
                        path: "white.pgn",
                        numGames: 1,
                        metadata: { type: "repertoire", tags: [] },
                        lastModified: 1,
                    } as unknown as RepertoireSnapshot["files"][number]["file"],
                    partial: false,
                    chapters: [
                        {
                            chapter: 0,
                            headers: {
                                orientation: "white",
                                event: "",
                                site: "",
                                date: "",
                                round: "",
                                white: "",
                                black: "",
                                result: "*",
                                fen: INITIAL_FEN,
                            } as unknown as RepertoireSnapshot["files"][number]["chapters"][number]["headers"],
                            nodes: nodes.map((n, i) => ({
                                ...n,
                                path: i === 0 ? [] : Array.from({ length: i }, () => 0),
                                halfMoves: i,
                                hasContinuation: i < nodes.length - 1,
                            })),
                        },
                    ],
                },
            ],
        });

        // 1. Followed (both 1. e4 and 2. Nf3 are in repertoire)
        const followedSnap = makeSnapshot([
            { parent: -1, san: null, boardState: rootBoard },
            { parent: 0, san: "e4", boardState: afterE4Board },
            { parent: 1, san: "e5", boardState: afterE5Board },
            { parent: 2, san: "Nf3", boardState: getBoardState(mainline[3].fen) },
        ]);
        expect(
            buildReviewedGameSummary({ ...baseParams, repertoireSnapshot: followedSnap })
                .repertoire,
        ).toEqual({ status: "followed", lastPly: 3 });

        // 2. Left repertoire at move 2 (expected Bc4 instead of Nf3)
        const leftSnap = makeSnapshot([
            { parent: -1, san: null, boardState: rootBoard },
            { parent: 0, san: "e4", boardState: afterE4Board },
            { parent: 1, san: "e5", boardState: afterE5Board },
            { parent: 2, san: "Bc4", boardState: "unused" },
        ]);
        expect(
            buildReviewedGameSummary({ ...baseParams, repertoireSnapshot: leftSnap }).repertoire,
        ).toEqual({
            status: "left",
            ply: 3,
            moveNumber: 2,
            played: "Nf3",
            expected: ["Bc4"],
            fileName: "White Repertoire",
        });

        // 3. No matching repertoire
        const noneSnap = makeSnapshot([]);
        expect(
            buildReviewedGameSummary({ ...baseParams, repertoireSnapshot: noneSnap }).repertoire,
        ).toEqual({ status: "none" });

        // 4. Partial repertoire -> unknown
        const partialSnap = makeSnapshot([], true);
        expect(
            buildReviewedGameSummary({ ...baseParams, repertoireSnapshot: partialSnap }).repertoire,
        ).toEqual({ status: "unknown" });
    });

    test("truncates oversized untrusted header fields on code-point boundaries without throwing", async () => {
        const tree = buildTreeFromSan([{ san: "e4" }, { san: "e5" }]);
        const mainline = Array.from(treeIteratorMainLine(tree.root)).map((e) => e.node);
        const derived = deriveReport(
            mainline.map(() => cpPos(10)),
            mainline,
        );
        const analysisKey = await computeAnalysisKeyFromRoot(tree.root);

        // Multi-byte emoji string truncated cleanly without splitting surrogate pairs
        const emojiTruncated = truncateUtf8CodePoints("♟️".repeat(20), MAX_STORED_GAME_TIME_BYTES);
        expect(new TextEncoder().encode(emojiTruncated).length).toBeLessThanOrEqual(
            MAX_STORED_GAME_TIME_BYTES,
        );

        const oversizedGame = makeNormalizedGame({
            white: "W".repeat(700),
            black: "B".repeat(700),
            date: "2026.11.20" + " ".repeat(80),
            time: "12:34:56 (imported from club archive)",
            result: "1-0",
            time_control: "300+0" + " ".repeat(200),
        });
        const summary = buildReviewedGameSummary({
            game: oversizedGame,
            root: tree.root,
            headers: {
                site: "?",
                time_control: oversizedGame.time_control ?? undefined,
                white_time_control: undefined,
                black_time_control: undefined,
            },
            userSide: "white",
            analysisKey,
            derived,
            repertoireSnapshot: null,
        });
        expect(summary.white.length).toBe(MAX_STORED_TEXT_LENGTH);
        expect(summary.black.length).toBe(MAX_STORED_TEXT_LENGTH);
        expect(summary.time!.length).toBeLessThanOrEqual(MAX_STORED_GAME_TIME_BYTES);
        expect(summary.timeControl!.length).toBeLessThanOrEqual(MAX_STORED_TIME_CONTROL_LENGTH);
        // Computed from full values before truncation!
        expect(summary.dateKey).toBe("20261120");
        expect(summary.timeClass).toBe("blitz");
        expect(parseStoredGameSummaryDocument(JSON.stringify(summary))).toEqual(summary);
    });

    test("storedAnalysisSchema rejects out-of-range analyzedAt timestamps and parseUsableStoredAnalysis checks rulesVersion and position count", () => {
        const tree = buildTreeFromSan([{ san: "e4" }]);
        const mainline = Array.from(treeIteratorMainLine(tree.root)).map((e) => e.node);
        const derived = deriveReport(
            mainline.map(() => cpPos(10)),
            mainline,
        );
        const valid = buildStoredAnalysisDocument({
            derived,
            engine: "Stockfish 17",
            goMode: { t: "Time", c: 500 },
            analyzedAt: Date.UTC(2026, 10, 20),
        });

        expect(parseUsableStoredAnalysis(JSON.stringify(valid), 2)).toEqual(valid);
        expect(parseUsableStoredAnalysis(JSON.stringify(valid), 3)).toBeNull();
        expect(
            parseUsableStoredAnalysis(
                JSON.stringify({ ...valid, rulesVersion: valid.rulesVersion + 1 }),
                2,
            ),
        ).toBeNull();
        expect(
            parseStoredAnalysisDocument(JSON.stringify({ ...valid, analyzedAt: 1e20 })),
        ).toBeNull();
        expect(
            parseStoredAnalysisDocument(JSON.stringify({ ...valid, analyzedAt: -1e20 })),
        ).toBeNull();
    });

    test("clamps IEEE-754 accuracy drift above 100 so valid games never fail schema validation", async () => {
        // 15 full moves (30 plies): White plays 15 consecutive 100%-accurate moves while Black
        // drifts by +14 cp per move. In IEEE-754 floating point, aggregateAccuracy yields
        // 100.00000000000001 for White (overall and opening).
        const moves = [
            "Nf3",
            "Nf6",
            "Ng1",
            "Ng8",
            "Nf3",
            "Nf6",
            "Ng1",
            "Ng8",
            "Nf3",
            "Nf6",
            "Ng1",
            "Ng8",
            "Nf3",
            "Nf6",
            "Ng1",
            "Ng8",
            "Nf3",
            "Nf6",
            "Ng1",
            "Ng8",
            "Nf3",
            "Nf6",
            "Ng1",
            "Ng8",
            "Nf3",
            "Nf6",
            "Ng1",
            "Ng8",
            "Nf3",
            "Nf6",
        ].map((san) => ({ san }));
        const tree = buildTreeFromSan(moves);
        const mainline = Array.from(treeIteratorMainLine(tree.root)).map((e) => e.node);
        // Position 0: 0 cp; after White's move k (odd index 2k-1): same cp as before (100% accuracy);
        // after Black's move k (even index 2k): +14 cp in White's favour.
        const positions: ReportPosition[] = mainline.map((_, index) => {
            const blackMovesSoFar = Math.floor(index / 2);
            return cpPos(blackMovesSoFar * 14);
        });
        const derived = deriveReport(positions, mainline);
        const analysisKey = await computeAnalysisKeyFromRoot(tree.root);

        // Confirm the raw stats indeed exhibit >100 IEEE-754 drift.
        for (let i = 0; i < mainline.length; i++) {
            mainline[i].score = derived.evaluations[i]?.score ?? null;
        }
        const rawStats = getGameStats(tree.root);
        expect(rawStats.white.accuracy).toBeGreaterThan(100);

        const summary = buildReviewedGameSummary({
            game: makeNormalizedGame(),
            root: tree.root,
            headers: {
                site: "?",
                time_control: "600+0",
                white_time_control: undefined,
                black_time_control: undefined,
            },
            userSide: "white",
            analysisKey,
            derived,
            repertoireSnapshot: null,
        });
        expect(summary.accuracy).toBe(100);
        expect(summary.phaseAccuracy.opening).toBe(100);
        expect(parseStoredGameSummaryDocument(JSON.stringify(summary))).toEqual(summary);
    });
});
