import { parseUci } from "chessops";
import { INITIAL_FEN, makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { describe, expect, test } from "vitest";
import type { ReportPosition, Score } from "@/bindings";
import {
    ANNOTATION_INFO,
    BASIC_ANNOTATIONS,
    type BasicAnnotation,
    MOMENT_ANNOTATIONS,
    type MomentAnnotation,
} from "../annotation";
import { getMainLine, reportRootFingerprint } from "../chess";
import { positionFromFen } from "../chessops";
import {
    buildReviewFacts,
    classifyMistake,
    classifyOpponentReply,
    computeMaterialSwing,
    deriveReport,
    getMoveTimeUsage,
    getReportMarkState,
    getReportOwnedMark,
    isGameAnnotatedByPlayer,
    isTimeTrouble,
    MATERIAL_SWING_MAX_PLIES,
    MATERIAL_SWING_THRESHOLD,
    MAX_GENERATED_ANALYSIS_VARIATION_PLIES,
    MAX_REVIEW_FACTS,
    MISTAKE_KINDS,
    resolveMainlineJudgements,
    REVIEW_RULES_VERSION,
    type ReviewJudgementEntry,
    summarizeGame,
    TIME_TROUBLE_BASE_FRACTION,
    TIME_TROUBLE_MIN_SECONDS,
    WIN_CHANCE_AHEAD_THRESHOLD,
    WIN_CHANCE_BEHIND_THRESHOLD,
} from "../gameReview";
import { judgeReport, REPORT_JUDGEMENT_THRESHOLDS } from "../score";
import { createNode, defaultTree, type GameHeaders, type TreeNode } from "../treeReducer";

type EngineScore = ReportPosition["best"][number]["score"]["value"];

const cp = (value: number): EngineScore => ({ type: "cp", value });
const mate = (value: number): EngineScore => ({ type: "mate", value });
const score = (value: EngineScore): Score => ({ value, wdl: null });

function reportPos(
    uciMoves: string[],
    value: EngineScore,
    terminal: ReportPosition["terminal"] = null,
): ReportPosition {
    return {
        best:
            uciMoves.length === 0 && terminal !== null
                ? []
                : [
                      {
                          nodes: 1n,
                          depth: 12,
                          score: { value, wdl: null },
                          uciMoves,
                          sanMoves: uciMoves,
                          multipv: 1,
                          nps: 1n,
                      },
                  ],
        terminal,
        isSacrifice: false,
    };
}

function buildMainline(fen: string, ucis: string[]): TreeNode[] {
    const root = defaultTree(fen).root;
    const nodes = [root];
    const [chess] = positionFromFen(fen);
    if (!chess) throw new Error(`Invalid FEN: ${fen}`);
    for (const uci of ucis) {
        const move = parseUci(uci);
        if (!move) throw new Error(`Invalid UCI: ${uci}`);
        const san = makeSan(chess, move);
        chess.play(move);
        const parent = nodes[nodes.length - 1];
        const child = createNode({
            fen: makeFen(chess.toSetup()),
            move,
            san,
            halfMoves: parent.halfMoves + 1,
        });
        parent.children.push(child);
        nodes.push(child);
    }
    return nodes;
}

// ---- O1: Mistake classification & review facts ----

test("classifyMistake detects each of the six kinds of mistake", () => {
    const start = INITIAL_FEN;
    const a2a3 = parseUci("a2a3")!;

    // 1. allowsMate: not being mated before, being mated after.
    expect(
        classifyMistake({
            fenBefore: start,
            playedMove: a2a3,
            color: "white",
            beforeScore: cp(0),
            afterScore: mate(-2),
            betterLineUci: ["e2e4", "e7e5"],
            afterLineUci: ["e7e5"],
        }),
    ).toBe("allowsMate");

    // 2. missesMate: had a mate before, no longer has one after.
    expect(
        classifyMistake({
            fenBefore: start,
            playedMove: a2a3,
            color: "white",
            beforeScore: mate(2),
            afterScore: cp(200),
            betterLineUci: ["e2e4", "e7e5"],
            afterLineUci: ["e7e5"],
        }),
    ).toBe("missesMate");

    // 3. losesMaterial: played line loses a queen (-9) vs better line (0).
    // White has Q on d1 (e-pawn already on e4), Black has N on f6; 1. Qh5 Nxh5 2. a3 (quiet after ply 2) vs 1. Nc3 e5.
    const hangQueenFen = "rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1";
    expect(
        classifyMistake({
            fenBefore: hangQueenFen,
            playedMove: parseUci("d1h5")!,
            color: "white",
            beforeScore: cp(0),
            afterScore: cp(-800),
            betterLineUci: ["b1c3", "e7e5"],
            afterLineUci: ["f6h5", "a2a3"],
        }),
    ).toBe("losesMaterial");

    // 4. missesMaterial: better line wins a queen (+9) vs played line (0).
    // White rook on h1 captures Black queen on h5, followed by a quiet Black move.
    const rookTakesQueenFen = "rnb1kbnr/pppppppp/8/7q/8/8/PPPPPPP1/RNBQKBNR w KQkq - 0 1";
    expect(
        classifyMistake({
            fenBefore: rookTakesQueenFen,
            playedMove: parseUci("a2a3")!,
            color: "white",
            beforeScore: cp(800),
            afterScore: cp(0),
            betterLineUci: ["h1h5", "e7e6"],
            afterLineUci: ["h5g4", "e2e4"],
        }),
    ).toBe("missesMaterial");

    // 5. missesWin: win chance >= 75 before (+400 -> ~81.2), < 75 after (+100 -> ~59.1), no material swing.
    expect(
        classifyMistake({
            fenBefore: start,
            playedMove: a2a3,
            color: "white",
            beforeScore: cp(400),
            afterScore: cp(100),
            betterLineUci: ["e2e4", "e7e5"],
            afterLineUci: ["e7e5", "g1f3"],
        }),
    ).toBe("missesWin");

    // 6. decisive: win chance > 25 before (0 -> 50), <= 25 after (-400 -> ~18.8), no material swing.
    expect(
        classifyMistake({
            fenBefore: start,
            playedMove: a2a3,
            color: "white",
            beforeScore: cp(0),
            afterScore: cp(-400),
            betterLineUci: ["e2e4", "e7e5"],
            afterLineUci: ["e7e5", "g1f3"],
        }),
    ).toBe("decisive");

    // Fallback: drop stays inside balanced band (e.g. +150 -> -50) with no material swing -> null.
    expect(
        classifyMistake({
            fenBefore: start,
            playedMove: a2a3,
            color: "white",
            beforeScore: cp(150),
            afterScore: cp(-50),
            betterLineUci: ["e2e4", "e7e5"],
            afterLineUci: ["e7e5", "g1f3"],
        }),
    ).toBeNull();
});

test("classifyMistake flips White-relative scores for Black and ignores allowsMate when already mated", () => {
    const blackFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const a7a6 = parseUci("a7a6")!;
    const quiet = {
        fenBefore: blackFen,
        playedMove: a7a6,
        color: "black" as const,
        betterLineUci: ["e7e5", "g1f3"],
        afterLineUci: ["d2d4", "e7e5"],
    };

    // Black being mated is a positive White-relative mate score.
    expect(classifyMistake({ ...quiet, beforeScore: cp(0), afterScore: mate(2) })).toBe(
        "allowsMate",
    );
    // Black having mate is a negative White-relative mate score.
    expect(classifyMistake({ ...quiet, beforeScore: mate(-2), afterScore: cp(-200) })).toBe(
        "missesMate",
    );
    // Black win chance >= 75 (-400 cp) dropping below 75 (-100 cp).
    expect(classifyMistake({ ...quiet, beforeScore: cp(-400), afterScore: cp(-100) })).toBe(
        "missesWin",
    );
    // Black win chance > 25 (0 cp) dropping to <= 25 (+400 cp).
    expect(classifyMistake({ ...quiet, beforeScore: cp(0), afterScore: cp(400) })).toBe("decisive");

    // Already being mated before the move does not trigger allowsMate (either side).
    expect(classifyMistake({ ...quiet, beforeScore: mate(4), afterScore: mate(2) })).toBeNull();
    expect(
        classifyMistake({
            fenBefore: INITIAL_FEN,
            playedMove: parseUci("a2a3")!,
            color: "white",
            beforeScore: mate(-4),
            afterScore: mate(-2),
            betterLineUci: ["e2e4", "e7e5"],
            afterLineUci: ["e7e5", "g1f3"],
        }),
    ).toBeNull();
});

test("classifyMistake enforces the 2-pawn threshold and handles non-queen piece swings", () => {
    // 1-pawn swing (-1 vs 0) must NOT match losesMaterial.
    const hangPawnFen = "4k3/8/8/4p3/8/8/3P4/4K3 w - - 0 1";
    expect(
        classifyMistake({
            fenBefore: hangPawnFen,
            playedMove: parseUci("d2d4")!,
            color: "white",
            beforeScore: cp(50),
            afterScore: cp(-50),
            betterLineUci: ["e1e2", "e8e7"],
            afterLineUci: ["e5d4", "e1e2"],
        }),
    ).toBeNull();

    // 1-pawn missed capture (+1 vs 0) must NOT match missesMaterial.
    const winPawnFen = "4k3/8/8/4p3/3P4/8/8/4K3 w - - 0 1";
    expect(
        classifyMistake({
            fenBefore: winPawnFen,
            playedMove: parseUci("e1e2")!,
            color: "white",
            beforeScore: cp(100),
            afterScore: cp(0),
            betterLineUci: ["d4e5", "e8e7"],
            afterLineUci: ["e5d4", "e2d3"],
        }),
    ).toBeNull();

    // Exact 2-pawn boundary via an exchange (Rook=5 for Knight=3 -> -2 swing) MUST match losesMaterial.
    const loseExchangeExact = "7k/8/6n1/8/3P4/8/8/4RK2 w - - 0 1";
    expect(
        classifyMistake({
            fenBefore: loseExchangeExact,
            playedMove: parseUci("e1e5")!,
            color: "white",
            beforeScore: cp(50),
            afterScore: cp(-50),
            betterLineUci: ["f1e2", "h8g8"],
            afterLineUci: ["g6e5", "d4e5", "h8g8"],
        }),
    ).toBe("losesMaterial");

    // Exact +2 boundary via winning an exchange (Knight=3 captures Rook=5, Black recaptures -> +2) MUST match missesMaterial.
    const winExchangeExact = "4k3/3p4/4r3/8/3N4/8/8/4K3 w - - 0 1";
    expect(
        classifyMistake({
            fenBefore: winExchangeExact,
            playedMove: parseUci("e1d2")!,
            color: "white",
            beforeScore: cp(100),
            afterScore: cp(0),
            betterLineUci: ["d4e6", "d7e6", "e1d2"],
            afterLineUci: ["e6e5", "d2d3"],
        }),
    ).toBe("missesMaterial");

    // Non-queen piece swing: winning a free rook (+5) with a bishop matches missesMaterial.
    const winRookFen = "4k3/8/8/4r3/8/8/7B/4K3 w - - 0 1";
    expect(
        classifyMistake({
            fenBefore: winRookFen,
            playedMove: parseUci("e1d2")!,
            color: "white",
            beforeScore: cp(100),
            afterScore: cp(0),
            betterLineUci: ["h2e5", "e8e7"],
            afterLineUci: ["e5e7", "d2d3"],
        }),
    ).toBe("missesMaterial");

    // Relative-guard conjunct for losesMaterial: unavoidable loss (-3 vs -3) must return null.
    const unavoidableLossFen = "4k3/8/8/4r3/8/4N3/8/K7 w - - 0 1";
    const unavoidablePlayed = ["a1b1", "e5e3", "b1c1"];
    const unavoidableBetter = ["a1a2", "e5e3", "a2b2"];
    expect(computeMaterialSwing(unavoidableLossFen, unavoidablePlayed, "white")).toBe(-3);
    expect(computeMaterialSwing(unavoidableLossFen, unavoidableBetter, "white")).toBe(-3);
    expect(
        classifyMistake({
            fenBefore: unavoidableLossFen,
            playedMove: parseUci(unavoidablePlayed[0])!,
            color: "white",
            beforeScore: cp(50),
            afterScore: cp(-50),
            betterLineUci: unavoidableBetter,
            afterLineUci: unavoidablePlayed.slice(1),
        }),
    ).toBeNull();

    // Relative-guard conjunct for missesMaterial: equal win (+3 vs +3) must return null.
    const equalWinFen = "k7/8/8/4n3/8/8/7B/K3R3 w - - 0 1";
    const equalWinPlayed = ["h2e5", "a8a7"];
    const equalWinBetter = ["e1e5", "a8a7"];
    expect(computeMaterialSwing(equalWinFen, equalWinPlayed, "white")).toBe(3);
    expect(computeMaterialSwing(equalWinFen, equalWinBetter, "white")).toBe(3);
    expect(
        classifyMistake({
            fenBefore: equalWinFen,
            playedMove: parseUci(equalWinPlayed[0])!,
            color: "white",
            beforeScore: cp(50),
            afterScore: cp(-50),
            betterLineUci: equalWinBetter,
            afterLineUci: equalWinPlayed.slice(1),
        }),
    ).toBeNull();
});

test("classifyMistake respects the priority order when multiple rules match", () => {
    const hangQueenFen = "rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1";
    const rookTakesQueenFen = "rnb1kbnr/pppppppp/8/7q/8/8/PPPPPPP1/RNBQKBNR w KQkq - 0 1";

    // 1 beats 2: had mate before AND allows mate after -> allowsMate.
    expect(
        classifyMistake({
            fenBefore: hangQueenFen,
            playedMove: parseUci("d1h5")!,
            color: "white",
            beforeScore: mate(2),
            afterScore: mate(-1),
            betterLineUci: ["b1c3", "e7e5"],
            afterLineUci: ["f6h5", "a2a3"],
        }),
    ).toBe("allowsMate");

    // 2 beats 3 and 5: misses mate while also losing material and dropping below 75%.
    expect(
        classifyMistake({
            fenBefore: hangQueenFen,
            playedMove: parseUci("d1h5")!,
            color: "white",
            beforeScore: mate(3),
            afterScore: cp(-800),
            betterLineUci: ["b1c3", "e7e5"],
            afterLineUci: ["f6h5", "a2a3"],
        }),
    ).toBe("missesMate");

    // 3 beats 5 and 6: loses material while also dropping from >= 75% to <= 25%.
    expect(
        classifyMistake({
            fenBefore: hangQueenFen,
            playedMove: parseUci("d1h5")!,
            color: "white",
            beforeScore: cp(400),
            afterScore: cp(-400),
            betterLineUci: ["b1c3", "e7e5"],
            afterLineUci: ["f6h5", "a2a3"],
        }),
    ).toBe("losesMaterial");

    // 4 beats 5: misses material while also dropping below 75%.
    expect(
        classifyMistake({
            fenBefore: rookTakesQueenFen,
            playedMove: parseUci("a2a3")!,
            color: "white",
            beforeScore: cp(500),
            afterScore: cp(0),
            betterLineUci: ["h1h5", "e7e6"],
            afterLineUci: ["h5g4", "e2e4"],
        }),
    ).toBe("missesMaterial");

    // 5 beats 6: win chance drops from >= 75% directly to <= 25% without mate/material.
    expect(
        classifyMistake({
            fenBefore: INITIAL_FEN,
            playedMove: parseUci("a2a3")!,
            color: "white",
            beforeScore: cp(400),
            afterScore: cp(-400),
            betterLineUci: ["e2e4", "e7e5"],
            afterLineUci: ["e7e5", "g1f3"],
        }),
    ).toBe("missesWin");
});

test("computeMaterialSwing handles promotion, en passant, illegal moves and no quiet point", () => {
    // Promotion: pawn (1) promotes to queen (9) -> +8 swing once followed by a quiet move.
    const promoFen = "7k/4P3/8/8/8/8/8/4K3 w - - 0 1";
    expect(computeMaterialSwing(promoFen, ["e7e8q", "h8g7"], "white")).toBe(8);

    // En passant: counts as a capture, so the ply before en passant is NOT a quiet point,
    // and after en passant + quiet reply the captured pawn is reflected in the swing.
    const epFen = "4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1";
    // 1...d5 (followed by capture exd6 e.p. -> ply 1 NOT quiet) 2. exd6 (followed by quiet Ke7 -> ply 2 IS quiet).
    // From Black's perspective, Black lost 1 pawn -> -1.
    expect(computeMaterialSwing(epFen, ["d7d5", "e5d6", "e8d8"], "black")).toBe(-1);
    // If the line ends right after d7d5 -> e5d6 (no quiet follow-up), there is NO quiet point!
    expect(computeMaterialSwing(epFen, ["d7d5", "e5d6"], "black")).toBeNull();

    // Illegal move ends the line: after a capture, an illegal follow-up is not a known quiet move.
    const captureFen = "rnb1kbnr/pppppppp/8/7q/8/8/PPPPPPP1/RNBQKBNR w KQkq - 0 1";
    expect(computeMaterialSwing(captureFen, ["h1h5", "e8e1"], "white")).toBeNull();

    // Checkmate counts as a quiet point even with no next move.
    const mateFen = "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1";
    expect(computeMaterialSwing(mateFen, ["f7g7"], "white")).toBe(0);

    // Stalemate counts as a quiet point even with no next move.
    const stalemateFen = "7k/8/7K/5Q2/8/8/8/8 w - - 0 1";
    expect(computeMaterialSwing(stalemateFen, ["f5f7"], "white")).toBe(0);

    // No quiet point: single non-terminal move has no known next move -> null, so rules 3/4 do not apply.
    expect(computeMaterialSwing(captureFen, ["h1h5"], "white")).toBeNull();
    expect(
        classifyMistake({
            fenBefore: captureFen,
            playedMove: parseUci("a2a3")!,
            color: "white",
            beforeScore: cp(150),
            afterScore: cp(-50),
            betterLineUci: ["h1h5"], // no quiet point -> rules 3/4 skipped
            afterLineUci: ["h5g4", "e2e4"],
        }),
    ).toBeNull();
});

test("computeMaterialSwing uses the latest quiet point and ply-9 lookahead for ply 8", () => {
    // Two quiet points: ply 1 (a1b1, next h8g8 quiet -> swing 0) and ply 3 (d1d8 captures rook, next g8g7 quiet -> swing +5).
    // Must return +5 (latest quiet point), not 0 (first quiet point).
    const twoQuietFen = "3r3k/8/8/8/8/8/8/K2R4 w - - 0 1";
    expect(computeMaterialSwing(twoQuietFen, ["a1b1", "h8g8", "d1d8", "g8g7"], "white")).toBe(5);

    // 8 consecutive captures on d5; ply 8 (d8d5) leaves White down 8 (lost 2P+N+Q=14, won 3P+N=6).
    // Plies 1..7 all have a capture as their next move, so ply 8 is the ONLY quiet point when ply 9 is quiet.
    const eightPlyCaptureFen = "3r3k/2n5/2p1p3/3p4/2P1P3/2N5/3Q4/K2R4 w - - 0 1";
    const eightCaptures = ["c4d5", "c6d5", "e4d5", "e6d5", "c3d5", "c7d5", "d2d5", "d8d5"];
    // Ply 9 quiet (a1b1) -> ply 8 IS quiet (requires MATERIAL_SWING_MAX_PLIES + 1 lookahead).
    expect(computeMaterialSwing(eightPlyCaptureFen, [...eightCaptures, "a1b1"], "white")).toBe(-8);
    // Ply 9 capture (d1d5) -> ply 8 is NOT quiet -> no quiet point within 8 plies -> null.
    expect(
        computeMaterialSwing(eightPlyCaptureFen, [...eightCaptures, "d1d5"], "white"),
    ).toBeNull();
});

test("buildReviewFacts handles Black-to-move start, illegal moves in betterLine and ply cap", () => {
    // Black to move on move 5 (e-pawn already on e5): Black hangs the queen via Qh4? -> Nxh4.
    const blackStart = "rnbqkbnr/pppp1ppp/8/4p3/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 5";
    const nodes = buildMainline(blackStart, ["d8h4"]);
    const positions = [
        reportPos(
            [
                "b8c6",
                "e2e4",
                "g8f6",
                "b1c3",
                "f8b4",
                "a2a3",
                "b4a5",
                "d2d3",
                "d7d6",
                "f1e2",
                "e8g8",
                "e1g1",
            ],
            cp(0),
        ),
        reportPos(["f3h4", "d7d6"], cp(800)),
    ];
    const marks = judgeReport(positions, nodes);
    expect(marks[1]).toBe("??");

    const facts = buildReviewFacts(positions, nodes, marks);
    expect(facts).toHaveLength(1);
    expect(facts[0].mainlineIndex).toBe(1);
    expect(facts[0].kind).toBe("losesMaterial");
    expect(facts[0].betterLine).toHaveLength(MAX_GENERATED_ANALYSIS_VARIATION_PLIES);
    expect(facts[0].betterLine.slice(0, 4)).toEqual(["Nc6", "e4", "Nf6", "Nc3"]);

    // Illegal move truncates betterLine cleanly.
    const withIllegal = [
        reportPos(["b8c6", "e1e8", "g8f6"], cp(0)),
        reportPos(["f3h4", "d7d6"], cp(800)),
    ];
    const truncated = buildReviewFacts(withIllegal, nodes, marks);
    expect(truncated[0].betterLine).toEqual(["Nc6"]);
});

test("buildReviewFacts respects MAX_REVIEW_FACTS cap and keeps kind=null when no rule matches", () => {
    // Build a 1-move inaccuracy where no rule matches (drops +100 -> +20: win chance ~59.1 -> ~51.8).
    const nodes = buildMainline(INITIAL_FEN, ["a2a3"]);
    const positions = [reportPos(["e2e4", "e7e5"], cp(100)), reportPos(["e7e5", "g1f3"], cp(20))];
    const marks = judgeReport(positions, nodes);
    expect(marks[1]).toBe("?!");
    expect(buildReviewFacts(positions, nodes, marks)).toEqual([
        { mainlineIndex: 1, kind: null, betterLine: ["e4", "e5"] },
    ]);

    // Cap test: 260 marked mistakes produce only MAX_REVIEW_FACTS (256) in game order.
    const repeatedMoves: string[] = [];
    for (let i = 0; i < 65; i++) {
        repeatedMoves.push("g1f3", "g8f6", "f3g1", "f6g8");
    }
    const longNodes = buildMainline(INITIAL_FEN, repeatedMoves);
    const longPositions: ReportPosition[] = longNodes.map((_, idx) =>
        reportPos(idx % 2 === 0 ? ["e2e4"] : ["e7e5"], cp(0)),
    );
    const longMarks = longNodes.map((_, idx) => (idx === 0 ? null : ("??" as const)));
    const capped = buildReviewFacts(longPositions, longNodes, longMarks);
    expect(capped).toHaveLength(MAX_REVIEW_FACTS);
    expect(capped[0].mainlineIndex).toBe(1);
    expect(capped[MAX_REVIEW_FACTS - 1].mainlineIndex).toBe(MAX_REVIEW_FACTS);
});

test("buildReviewFacts classifies terminal draw mistakes with draw score and ignores non-mistake marks", () => {
    // Stalemate blunder: White is winning (+500) and plays Qf7 (stalemate -> terminal: "draw", best: []).
    const stalemateNodes = buildMainline("7k/8/7K/5Q2/8/8/8/8 w - - 0 1", ["f5f7"]);
    const stalematePositions = [reportPos(["f5f6"], cp(500)), reportPos([], cp(0), "draw")];
    const stalemateMarks = judgeReport(stalematePositions, stalemateNodes);
    expect(stalemateMarks[1]).toBe("??");
    expect(buildReviewFacts(stalematePositions, stalemateNodes, stalemateMarks)).toEqual([
        { mainlineIndex: 1, kind: "missesWin", betterLine: ["Qf6+"] },
    ]);

    // Non-mistake marks (!!, !, !?) produce no review fact.
    const nonMistakeNodes = buildMainline(INITIAL_FEN, ["e2e4", "e7e5", "g1f3"]);
    const nonMistakePositions = [
        reportPos(["e2e4"], cp(0)),
        reportPos(["e7e5"], cp(0)),
        reportPos(["g1f3"], cp(0)),
        reportPos(["b8c6"], cp(0)),
    ];
    expect(buildReviewFacts(nonMistakePositions, nonMistakeNodes, [null, "!!", "!", "!?"])).toEqual(
        [],
    );
});

// ---- O3: Summary line ----

function scoredLine(fen: string, ucis: string[], scores: (EngineScore | null)[]): TreeNode {
    const nodes = buildMainline(fen, ucis);
    nodes.forEach((node, idx) => {
        const value = scores[idx];
        node.score = value ? score(value) : null;
    });
    return nodes[0];
}

test("summarizeGame returns each of the four sentence shapes and turning points", () => {
    // 1. stayedBalanced
    const balanced = scoredLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3"],
        [cp(15), cp(0), cp(50), cp(-50)],
    );
    expect(summarizeGame(balanced)).toEqual({ kind: "stayedBalanced", turningPoint: null });

    // 2. tookLead (White takes lead at ply 3 and keeps it)
    const whiteLead = scoredLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3", "b8c6"],
        [cp(15), cp(0), cp(100), cp(400), cp(500)],
    );
    expect(summarizeGame(whiteLead)).toEqual({
        kind: "tookLead",
        side: "white",
        move: { mainlineIndex: 3, halfMoves: 3, moveNumber: 2, color: "white", san: "Nf3" },
        turningPoint: 3,
    });

    // 3. turnedGame (White ahead earlier, Black takes the final lead at ply 4)
    const blackTurn = scoredLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3", "b8c6"],
        [cp(15), cp(400), cp(50), cp(0), cp(-400)],
    );
    expect(summarizeGame(blackTurn)).toEqual({
        kind: "turnedGame",
        side: "black",
        move: { mainlineIndex: 4, halfMoves: 4, moveNumber: 2, color: "black", san: "Nc6" },
        turningPoint: 4,
    });

    // 4. balancedAgain (uses the most recent ahead run when multiple occurred)
    const balancedAgain = scoredLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"],
        [cp(15), cp(400), cp(0), cp(-400), cp(-450), cp(0), cp(10)],
    );
    expect(summarizeGame(balancedAgain)).toEqual({
        kind: "balancedAgain",
        side: "black",
        aheadMove: { mainlineIndex: 3, halfMoves: 3, moveNumber: 2, color: "white", san: "Nf3" },
        balancedMove: { mainlineIndex: 5, halfMoves: 5, moveNumber: 3, color: "white", san: "Bb5" },
        turningPoint: null,
    });
});

test("summarizeGame returns null on unscored positions or unbalanced start, and handles terminal mate", () => {
    // Unscored non-terminal position -> null.
    const unscored = scoredLine(INITIAL_FEN, ["e2e4", "e7e5"], [cp(15), null, cp(0)]);
    expect(summarizeGame(unscored)).toBeNull();

    // Unbalanced start (White ahead at root) -> null (no summary, no turning point).
    const unbalancedStart = scoredLine(INITIAL_FEN, ["e2e4", "e7e5"], [cp(400), cp(400), cp(400)]);
    expect(summarizeGame(unbalancedStart)).toBeNull();

    // Empty game (no moves) -> null.
    const empty = defaultTree().root;
    empty.score = score(cp(0));
    expect(summarizeGame(empty)).toBeNull();

    // Terminal checkmate with score === null counts as decisive for the mating side.
    const mateRoot = scoredLine("7k/5Q2/6K1/8/8/8/8/8 w - - 0 1", ["f7g7"], [cp(0), null]);
    expect(summarizeGame(mateRoot)).toEqual({
        kind: "tookLead",
        side: "white",
        move: { mainlineIndex: 1, halfMoves: 1, moveNumber: 1, color: "white", san: "Qg7#" },
        turningPoint: 1,
    });

    // Terminal stalemate with score === null counts as balanced (50% win chance).
    const stalemateRoot = scoredLine("7k/8/7K/5Q2/8/8/8/8 w - - 0 1", ["f5f7"], [cp(0), null]);
    expect(summarizeGame(stalemateRoot)).toEqual({ kind: "stayedBalanced", turningPoint: null });

    // Black-to-move start anchors move numbers to the root FEN.
    const blackStart = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 10";
    const fromBlack = scoredLine(blackStart, ["e7e5", "g1f3"], [cp(0), cp(-400), cp(-450)]);
    expect(summarizeGame(fromBlack)).toEqual({
        kind: "tookLead",
        side: "black",
        move: { mainlineIndex: 1, halfMoves: 20, moveNumber: 10, color: "black", san: "e5" },
        turningPoint: 1,
    });
});

// ---- O4: Time spent & time trouble ----

function headersWithTc(
    overrides: Partial<
        Pick<GameHeaders, "time_control" | "white_time_control" | "black_time_control">
    >,
) {
    return {
        site: "?",
        time_control: null,
        white_time_control: null,
        black_time_control: null,
        ...overrides,
    };
}

function clockedLine(fen: string, ucis: string[], clocks: (number | undefined)[]): TreeNode {
    const nodes = buildMainline(fen, ucis);
    clocks.forEach((clk, idx) => {
        nodes[idx + 1].clock = clk;
    });
    return nodes[0];
}

test("getMoveTimeUsage computes spent with base time, increment, missing clocks and added time", () => {
    // 5+3 time control (300s base, 3s increment), 6 plies.
    // White clocks: 298 (spent 300-298+3=5), 300 (spent 298-300+3=1), 320 (rose by 20 > 3 -> null).
    // Black clocks: 303 (spent 300-303+3=0), undefined (missing -> null), 290 (predecessor unknown -> null).
    const root = clockedLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"],
        [298, 303, 300, undefined, 320, 290],
    );
    const usage = getMoveTimeUsage(root, headersWithTc({ time_control: "300+3" }));
    expect(usage.showTimeStrip).toBe(true);
    expect(usage.moves.map((m) => m.spent)).toEqual([5, 0, 1, null, null, null]);
    expect(usage.moves.map((m) => m.clock)).toEqual([298, 303, 300, null, 320, 290]);
});

test("getMoveTimeUsage uses side-specific time controls and falls back cleanly when base is unknown", () => {
    const root = clockedLine(INITIAL_FEN, ["e2e4", "e7e5", "g1f3", "b8c6"], [170, 50, 160, 40]);
    const sideSpecific = getMoveTimeUsage(
        root,
        headersWithTc({ white_time_control: "180+0", black_time_control: "60+2" }),
    );
    expect(sideSpecific.moves.map((m) => m.spent)).toEqual([10, 12, 10, 12]);

    // Unknown time control: first move of each side has no predecessor -> spent null; second move uses first clock.
    const noTc = getMoveTimeUsage(root, headersWithTc({}));
    expect(noTc.moves.map((m) => m.spent)).toEqual([null, null, 10, 10]);
});

test("getMoveTimeUsage fills a side's untimed opening moves before its first recorded clock", () => {
    // 90+30, nothing written until Black's 2... Nc6 (5340 s) and White's 3. Bb5 (5470 s); then a
    // mid-game gap on Black's 3... a6 stays empty. Each filled move is the start plus one
    // increment per move, with 0 s spent, marked estimated.
    const root = clockedLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "e1g1"],
        [undefined, undefined, undefined, 5340, 5470, undefined, 5450],
    );
    const usage = getMoveTimeUsage(root, headersWithTc({ time_control: "5400+30" }));
    expect(usage.moves.map((m) => m.clock)).toEqual([5430, 5430, 5460, 5340, 5470, null, 5450]);
    expect(usage.moves.map((m) => m.spent)).toEqual([0, 0, 0, 120, 20, null, 50]);
    expect(usage.moves.map((m) => m.estimated ?? false)).toEqual([
        true,
        true,
        true,
        false,
        false,
        false,
        false,
    ]);
    // Filled clocks do not count toward the time strip: 3 of 7 recorded.
    expect(usage.showTimeStrip).toBe(false);
});

test("getMoveTimeUsage fills nothing without a time control or for a side that never records", () => {
    const root = clockedLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3", "b8c6"],
        [undefined, undefined, 5400, undefined],
    );
    const noControl = getMoveTimeUsage(root, headersWithTc({}));
    expect(noControl.moves.map((m) => m.clock)).toEqual([null, null, 5400, null]);
    const control = getMoveTimeUsage(root, headersWithTc({ time_control: "5400+30" }));
    // White records on move 2, so its move 1 is filled; Black never records and stays empty.
    expect(control.moves.map((m) => m.clock)).toEqual([5430, null, 5400, null]);
    expect(control.moves.map((m) => m.estimated ?? false)).toEqual([true, false, false, false]);
});

test("getMoveTimeUsage fills from a later start move and adds the period bonus to fill and time spent", () => {
    // Black to move at move 39 under 40/90+30, then 30 min + 10 s. Nothing written until 40... Nf6g8
    // and 41. Ng1: Black's move 39 and White's move 40 are filled, move 40 earns the 30-minute bonus.
    const root = clockedLine(
        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 39",
        ["g8f6", "g1f3", "f6g8", "f3g1"],
        [undefined, undefined, 2750, 2950],
    );
    const usage = getMoveTimeUsage(root, headersWithTc({ time_control: "40/5400+30:1800+10" }));
    expect(usage.moves.map((m) => m.clock)).toEqual([5430, 7230, 2750, 2950]);
    // 5430 + 30 + 1800 - 2750 for Black's move 40; 7230 + 10 - 2950 for White's move 41.
    expect(usage.moves.map((m) => m.spent)).toEqual([0, 0, 4510, 4290]);
});

test("getMoveTimeUsage treats a non-finite clock as no recorded clock for the opening fill", () => {
    const root = clockedLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3"],
        [undefined, undefined, Number.NaN],
    );
    const usage = getMoveTimeUsage(root, headersWithTc({ time_control: "5400+30" }));
    expect(usage.moves.map((m) => m.clock)).toEqual([null, null, null]);
});

test("getMoveTimeUsage never marks a filled opening move as time trouble", () => {
    // 15+1: the filled 1. e4 reads 16 s, under the 30 s floor, but it is an assumption.
    const root = clockedLine(INITIAL_FEN, ["e2e4", "e7e5", "g1f3"], [undefined, 14, 14]);
    const usage = getMoveTimeUsage(root, headersWithTc({ time_control: "15+1" }));
    expect(usage.moves[0]).toMatchObject({ clock: 16, estimated: true, inTimeTrouble: false });
    expect(usage.moves[2].inTimeTrouble).toBe(true);
});

test("getMoveTimeUsage reads a base in minutes for time trouble", () => {
    const root = clockedLine(INITIAL_FEN, ["e2e4", "e7e5", "g1f3"], [5420, 5420, 240]);
    const usage = getMoveTimeUsage(root, headersWithTc({ time_control: "90+30" }));
    expect(usage.moves.map((m) => m.inTimeTrouble)).toEqual([false, false, true]);
    expect(usage.moves.map((m) => m.spent)).toEqual([10, 10, 5210]);
});

test("getMoveTimeUsage gives every move of a daily game its own time and no time trouble", () => {
    const ucis = ["e2e4", "e7e5", "g1f3"];
    const daily = clockedLine(INITIAL_FEN, ucis, [82_800, 72_000, 81_000]);
    const usage = getMoveTimeUsage(daily, headersWithTc({ time_control: "1/86400" }));
    expect(usage.moves.map((m) => m.spent)).toEqual([3600, 14_400, 5400]);

    // Chess.com records a tenth of the time used; past the limit nothing is left.
    const chesscom = getMoveTimeUsage(clockedLine(INITIAL_FEN, ucis, [8.7, 0, 9000]), {
        ...headersWithTc({ time_control: "1/86400" }),
        site: "https://www.chess.com/game/daily/1",
    });
    expect(chesscom.moves.map((m) => m.spent)).toEqual([87, 0, 90_000]);
    expect(chesscom.moves.map((m) => m.clock)).toEqual([86_313, 86_400, 0]);
    expect(chesscom.moves.some((m) => m.inTimeTrouble)).toBe(false);
});

test("getMoveTimeUsage counts nothing for a side's first move on Lichess", () => {
    const root = clockedLine(INITIAL_FEN, ["e2e4", "e7e5", "g1f3", "b8c6"], [900, 900, 905, 908]);
    const headers = headersWithTc({ time_control: "900+10" });
    const spent = (site: string) =>
        getMoveTimeUsage(root, { ...headers, site }).moves.map((m) => m.spent);
    expect(spent("https://lichess.org/AbCdEfGh")).toEqual([0, 0, 5, 2]);
    expect(spent("Berlin GER")).toEqual([10, 10, 5, 2]);
});

test("isTimeTrouble enforces both the 30 s floor and the 5% of base threshold", () => {
    // Unknown base -> 30 s threshold.
    expect(isTimeTrouble(30, null)).toBe(true);
    expect(isTimeTrouble(30.1, null)).toBe(false);
    expect(isTimeTrouble(null, null)).toBe(false);

    // 5+0 (300 s base): 5% = 15 s < 30 s -> 30 s threshold wins.
    expect(isTimeTrouble(30, 300)).toBe(true);
    expect(isTimeTrouble(31, 300)).toBe(false);

    // 90+30 (5400 s base): 5% = 270 s > 30 s -> 270 s threshold wins.
    expect(isTimeTrouble(270, 5400)).toBe(true);
    expect(isTimeTrouble(271, 5400)).toBe(false);

    // Integrated check via getMoveTimeUsage with 90+30.
    const root = clockedLine(INITIAL_FEN, ["e2e4", "e7e5"], [270, 271]);
    const usage = getMoveTimeUsage(root, headersWithTc({ time_control: "5400+30" }));
    expect(usage.moves.map((m) => m.inTimeTrouble)).toEqual([true, false]);
});

test("getMoveTimeUsage warrants the time strip from half the mainline moves onward", () => {
    // 0 moves -> false.
    expect(getMoveTimeUsage(defaultTree().root, headersWithTc({})).showTimeStrip).toBe(false);

    // 1 of 3 moves clocked -> false (< 50%).
    const belowHalf = clockedLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3"],
        [100, undefined, undefined],
    );
    expect(getMoveTimeUsage(belowHalf, headersWithTc({})).showTimeStrip).toBe(false);

    // 2 of 4 moves clocked -> true (== 50%).
    const exactHalf = clockedLine(
        INITIAL_FEN,
        ["e2e4", "e7e5", "g1f3", "b8c6"],
        [100, undefined, 90, undefined],
    );
    expect(getMoveTimeUsage(exactHalf, headersWithTc({})).showTimeStrip).toBe(true);
});

test("getMoveTimeUsage attributes clocks by halfMoves on a Black-to-move start FEN", () => {
    const blackStart = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const root = clockedLine(blackStart, ["e7e5", "g1f3"], [55, 175]);
    const usage = getMoveTimeUsage(
        root,
        headersWithTc({ white_time_control: "180+0", black_time_control: "60+0" }),
    );
    expect(usage.moves.map((m) => [m.color, m.spent])).toEqual([
        ["black", 5],
        ["white", 5],
    ]);
});

test("deriveReport computes evaluations, terminal draw rule, missing count, marks, and facts", () => {
    const nodes = buildMainline(INITIAL_FEN, ["f2f3", "e7e5", "g2g4", "d8h4"]);
    const positions: ReportPosition[] = [
        // 0: evaluated root
        reportPos(["e2e4"], cp(30)),
        // 1: missing evaluation (no best, not terminal) -> score null, depth null, missing += 1
        { best: [], terminal: null, isSacrifice: false },
        // 2: evaluated position before blunder
        reportPos(["d2d4", "d7d5"], cp(0)),
        // 3: blunder allowing mate
        reportPos(["d8h4"], mate(-1)),
        // 4: terminal checkmate -> score null, depth null, not counted as missing
        { best: [], terminal: "checkmate", isSacrifice: false },
    ];

    const derived = deriveReport(positions, nodes);
    expect(derived.evaluations).toEqual([
        { score: score(cp(30)), depth: 12 },
        { score: null, depth: null },
        { score: score(cp(0)), depth: 12 },
        { score: score(mate(-1)), depth: 12 },
        { score: null, depth: null },
    ]);
    expect(derived.missingEvaluations).toBe(1);
    expect(derived.marks).toEqual([null, null, null, "??", null]);
    expect(derived.facts).toEqual([
        {
            mainlineIndex: 3,
            kind: "allowsMate",
            betterLine: ["d4", "d5"],
        },
    ]);

    // Terminal draw rule: only the first terminal draw position writes a 0 cp score, neither counts as missing.
    const drawNodes = buildMainline(INITIAL_FEN, ["e2e4", "e7e5"]);
    const drawPositions: ReportPosition[] = [
        reportPos(["e2e4"], cp(20)),
        { best: [], terminal: "draw", isSacrifice: false },
        { best: [], terminal: "draw", isSacrifice: false },
    ];
    const drawDerived = deriveReport(drawPositions, drawNodes);
    expect(drawDerived.evaluations).toEqual([
        { score: score(cp(20)), depth: 12 },
        // A finished draw is certain: no win for either side.
        { score: { value: cp(0), wdl: [0, 1000, 0] }, depth: null },
        { score: null, depth: null },
    ]);
    expect(drawDerived.missingEvaluations).toBe(0);
});

test("REVIEW_RULES_VERSION pins every threshold, kind, and missing-evaluation rule affecting stored reviews", () => {
    expect(REVIEW_RULES_VERSION).toBe(1);
    expect(REPORT_JUDGEMENT_THRESHOLDS).toEqual({
        cpCeiling: 1000,
        blunderDrop: 20,
        mistakeDrop: 10,
        inaccuracyDrop: 5,
        mateRuleInaccuracyCp: 999,
        mateRuleMistakeCp: 700,
        onlyMoveGap: 10,
        punishesErrorGap: 5,
        interestingSacrificeFloorCp: -200,
    });
    expect(MISTAKE_KINDS).toEqual([
        "allowsMate",
        "missesMate",
        "losesMaterial",
        "missesMaterial",
        "missesWin",
        "decisive",
    ]);
    expect({
        WIN_CHANCE_AHEAD_THRESHOLD,
        WIN_CHANCE_BEHIND_THRESHOLD,
        MATERIAL_SWING_THRESHOLD,
        MATERIAL_SWING_MAX_PLIES,
        TIME_TROUBLE_MIN_SECONDS,
        TIME_TROUBLE_BASE_FRACTION,
        MAX_REVIEW_FACTS,
        MAX_GENERATED_ANALYSIS_VARIATION_PLIES,
    }).toEqual({
        WIN_CHANCE_AHEAD_THRESHOLD: 75,
        WIN_CHANCE_BEHIND_THRESHOLD: 25,
        MATERIAL_SWING_THRESHOLD: 2,
        MATERIAL_SWING_MAX_PLIES: 8,
        TIME_TROUBLE_MIN_SECONDS: 30,
        TIME_TROUBLE_BASE_FRACTION: 0.05,
        MAX_REVIEW_FACTS: 256,
        MAX_GENERATED_ANALYSIS_VARIATION_PLIES: 10,
    });

    // Pin missing-evaluation rule: only non-terminal positions without a line count as missing.
    const nodes = buildMainline(INITIAL_FEN, ["e2e4", "e7e5", "g1f3"]);
    const derived = deriveReport(
        [
            reportPos(["e2e4"], cp(15)),
            { best: [], terminal: null, isSacrifice: false },
            { best: [], terminal: "draw", isSacrifice: false },
            { best: [], terminal: "checkmate", isSacrifice: false },
        ],
        nodes,
    );
    expect(derived.missingEvaluations).toBe(1);
    expect(derived.evaluations.map((entry) => entry.score)).toEqual([
        score(cp(15)),
        null,
        { value: cp(0), wdl: [0, 1000, 0] },
        null,
    ]);
});

// ---- F2 & F3: Per-move judgements and key-moment rule ----

describe("resolveMainlineJudgements (F2, F3)", () => {
    const summaryFor = (root: TreeNode, judgement?: ReviewJudgementEntry[]) => ({
        fingerprint: reportRootFingerprint(root.fen, getMainLine(root)),
        ...(judgement !== undefined ? { judgement } : {}),
    });

    const nagFor = (mark: MomentAnnotation) => ANNOTATION_INFO[mark].nag;

    test.each([
        {
            label: "user (white plays, user is white)",
            userSide: "white" as const,
            expectOpponent: false,
        },
        {
            label: "opponent (white plays, user is black)",
            userSide: "black" as const,
            expectOpponent: true,
        },
        { label: "side not known (userSide is null)", userSide: null, expectOpponent: false },
    ])(
        "F3 table covers every engineMark x playerMark combination for $label",
        ({ userSide, expectOpponent }) => {
            const engineOptions: (BasicAnnotation | null)[] = [null, ...BASIC_ANNOTATIONS];
            const playerOptions: (MomentAnnotation | null)[] = [null, ...MOMENT_ANNOTATIONS];

            const opponentEngine = new Set<BasicAnnotation>(["?", "??"]);
            const opponentPlayer = new Set<MomentAnnotation>(["?", "??", "!", "!!", "□"]);
            // `!?` makes no key moment from either source, on either side.
            const ownEngine = new Set<BasicAnnotation>(["!", "!!", "?", "??", "?!"]);
            const ownPlayer = new Set<MomentAnnotation>(["!", "!!", "?", "??", "?!", "□"]);
            const engineSet = expectOpponent ? opponentEngine : ownEngine;
            const playerSet = expectOpponent ? opponentPlayer : ownPlayer;

            for (const engineMark of engineOptions) {
                for (const playerMark of playerOptions) {
                    const [root, move1] = buildMainline(INITIAL_FEN, ["e2e4"]);
                    if (playerMark !== null) move1.nags = [nagFor(playerMark)];

                    const judgement: ReviewJudgementEntry[] =
                        engineMark !== null ? [{ mainlineIndex: 1, mark: engineMark }] : [];
                    const result = resolveMainlineJudgements({
                        root,
                        summary: summaryFor(root, judgement),
                        userSide,
                    });

                    expect(result.summaryCurrent).toBe(true);
                    expect(result.hasCurrentJudgement).toBe(true);
                    expect(result.hasPlayerMarks).toBe(playerMark !== null);
                    expect(result.moves).toHaveLength(1);

                    const expectedReasons = [
                        ...(engineMark !== null && engineSet.has(engineMark)
                            ? [{ source: "engine", mark: engineMark }]
                            : []),
                        ...(playerMark !== null && playerSet.has(playerMark)
                            ? [{ source: "player", mark: playerMark }]
                            : []),
                    ];

                    expect(result.moves[0]).toEqual({
                        mainlineIndex: 1,
                        path: [0],
                        halfMoves: 1,
                        color: "white",
                        isOpponent: expectOpponent,
                        engineMark,
                        playerMark,
                        // The tree's mark was not set through the player's edit: its author is unknown.
                        markOrigin: playerMark === null ? null : "unknown",
                        override: null,
                        reviewMarkStands: false,
                        keyMomentReasons: expectedReasons,
                        isKeyMoment: expectedReasons.length > 0,
                    });
                }
            }
        },
    );

    // Cases A to G of d-20261129-71: what a move whose mark the review wrote, or the player set,
    // makes of the key moments. `nags` is what the move carries; `marker` is the tree's memory of
    // the review's mark; `engine` is the review's judgement. Expected: [own, opponent, unknown].
    const SIDES = [
        { label: "own side", userSide: "white" as const, index: 0 },
        { label: "opponent", userSide: "black" as const, index: 1 },
        { label: "side unknown", userSide: null, index: 2 },
    ];
    const CASES: {
        label: string;
        nags: MomentAnnotation[];
        marker: "report" | "overridden" | null;
        engine: BasicAnnotation | null;
        override: "changed" | "removed" | null;
        keyMoment: [boolean, boolean, boolean];
    }[] = [
        {
            label: "A: the review's ?! left",
            nags: ["?!"],
            marker: "report",
            engine: "?!",
            override: null,
            keyMoment: [true, false, true],
        },
        {
            label: "A: the review's ?? left",
            nags: ["??"],
            marker: "report",
            engine: "??",
            override: null,
            keyMoment: [true, true, true],
        },
        {
            label: "A: the review's !? left",
            nags: ["!?"],
            marker: "report",
            engine: "!?",
            override: null,
            keyMoment: [false, false, false],
        },
        {
            label: "B: ?? changed to ?!",
            nags: ["?!"],
            marker: "overridden",
            engine: "??",
            override: "changed",
            keyMoment: [true, false, true],
        },
        {
            label: "B: ? changed to !?",
            nags: ["!?"],
            marker: "overridden",
            engine: "?",
            override: "changed",
            keyMoment: [false, false, false],
        },
        {
            label: "B: ?! changed to ??",
            nags: ["??"],
            marker: "overridden",
            engine: "?!",
            override: "changed",
            keyMoment: [true, true, true],
        },
        {
            label: "B: ! changed to !?",
            nags: ["!?"],
            marker: "overridden",
            engine: "!",
            override: "changed",
            keyMoment: [false, false, false],
        },
        {
            label: "C: ?? removed",
            nags: [],
            marker: "overridden",
            engine: "??",
            override: "removed",
            keyMoment: [false, false, false],
        },
        {
            label: "C: ?? removed, the player's □ stays",
            nags: ["□"],
            marker: "overridden",
            engine: "??",
            override: "removed",
            keyMoment: [true, true, true],
        },
        {
            label: "D: the game's own !? on the engine's ??",
            nags: ["!?"],
            marker: null,
            engine: "??",
            override: null,
            keyMoment: [true, true, true],
        },
        {
            label: "D: the game's own ?! on the engine's !",
            nags: ["?!"],
            marker: null,
            engine: "!",
            override: null,
            keyMoment: [true, false, true],
        },
        {
            label: "E: the player's ! where the review wrote nothing",
            nags: ["!"],
            marker: null,
            engine: null,
            override: null,
            keyMoment: [true, true, true],
        },
        {
            label: "E: the player's !? where the review wrote nothing",
            nags: ["!?"],
            marker: null,
            engine: null,
            override: null,
            keyMoment: [false, false, false],
        },
        {
            label: "G: the review's ? beside the player's □",
            nags: ["?", "□"],
            marker: "report",
            engine: "?",
            override: null,
            keyMoment: [true, true, true],
        },
    ];

    test.each(CASES.flatMap((row) => SIDES.map((side) => ({ ...row, side }))))(
        "$label ($side.label)",
        ({ nags, marker, engine, override, keyMoment, side }) => {
            const [root, move1] = buildMainline(INITIAL_FEN, ["e2e4"]);
            move1.nags = nags.map(nagFor);
            if (marker === "report") move1.reportMark = nagFor(engine!);
            if (marker === "overridden") move1.reportMarkOverridden = true;
            const result = resolveMainlineJudgements({
                root,
                summary: summaryFor(root, engine ? [{ mainlineIndex: 1, mark: engine }] : []),
                userSide: side.userSide,
            });
            const [move] = result.moves;
            expect(move.override).toBe(override);
            // Only case A and G (the review's mark left standing) are accepted review marks.
            expect(move.reviewMarkStands).toBe(marker === "report");
            // The engine's judgement stays visible on the row in every case.
            expect(move.engineMark).toBe(engine);
            expect(move.isKeyMoment).toBe(keyMoment[side.index]);
            expect(move.keyMomentReasons.length > 0).toBe(move.isKeyMoment);
            // Where the player changed or removed the review's mark, only the player's mark counts.
            expect(
                override === null ||
                    move.keyMomentReasons.every((reason) => reason.source === "player"),
            ).toBe(true);
        },
    );

    test("the marker's four states; a move without the marker (as in an older tab) has no override", () => {
        const [root, move1] = buildMainline(INITIAL_FEN, ["e2e4"]);
        move1.nags = [nagFor("?")];
        expect(getReportMarkState(move1)).toBeNull();
        move1.reportMark = nagFor("?");
        expect(getReportMarkState(move1)).toBe("report");
        move1.reportMark = undefined;
        move1.reportMarkOverridden = true;
        expect(getReportMarkState(move1)).toBe("changed");
        move1.nags = [];
        expect(getReportMarkState(move1)).toBe("removed");
        expect(
            resolveMainlineJudgements({ root, summary: summaryFor(root, []), userSide: null })
                .moves[0].override,
        ).toBe("removed");
    });

    test("an inaccuracy that qualifies beside another mark carries both reasons", () => {
        const [root, move1] = buildMainline(INITIAL_FEN, ["e2e4"]);
        move1.nags = [nagFor("?!")];
        const result = resolveMainlineJudgements({
            root,
            summary: summaryFor(root, [{ mainlineIndex: 1, mark: "??" }]),
            userSide: "white",
        });
        expect(result.moves[0].keyMomentReasons).toEqual([
            { source: "engine", mark: "??" },
            { source: "player", mark: "?!" },
        ]);
    });

    test("in stand-in mode (no judgement), a removed review mark makes no key moment", () => {
        const [root, m1, m2] = buildMainline(INITIAL_FEN, ["e2e4", "e7e5"]);
        m1.nags = [nagFor("??")];
        m1.reportMark = nagFor("??");
        m2.nags = [];
        m2.reportMarkOverridden = true;
        const result = resolveMainlineJudgements({
            root,
            summary: summaryFor(root),
            userSide: null,
        });
        expect(result.hasCurrentJudgement).toBe(false);
        expect(result.moves.map((m) => [m.engineMark, m.override, m.isKeyMoment])).toEqual([
            ["??", null, true],
            [null, "removed", false],
        ]);
    });

    test("NAG 8 is read as the only-move mark □ just like NAG 7", () => {
        const [root, move1] = buildMainline(INITIAL_FEN, ["e2e4"]);
        move1.nags = [8];

        const result = resolveMainlineJudgements({
            root,
            summary: summaryFor(root, []),
            userSide: "black",
        });

        expect(result.moves[0].playerMark).toBe("□");
        expect(result.moves[0].isKeyMoment).toBe(true);
    });

    test("report-owned marks, multiple marks, non-moment symbols, and comment-only moves", () => {
        const [root, m1, m2, m3, m4, m5, m6] = buildMainline(INITIAL_FEN, [
            "e2e4",
            "e7e5",
            "g1f3",
            "b8c6",
            "f1b5",
            "a7a6",
        ]);

        // m1: report wrote ??, no player mark.
        m1.nags = [ANNOTATION_INFO["??"].nag];
        m1.reportMark = ANNOTATION_INFO["??"].nag;
        expect(getReportOwnedMark(m1)).toBe("??");

        // m2: report wrote !, player also added □ (NAG 7).
        m2.nags = [ANNOTATION_INFO["!"].nag, 7];
        m2.reportMark = ANNOTATION_INFO["!"].nag;
        expect(getReportOwnedMark(m2)).toBe("!");

        // m3: player put □ before ? — move-quality mark wins over □.
        m3.nags = [7, ANNOTATION_INFO["?"].nag];

        // m4: several move-quality marks (?? then !), even with reportMark naming one of them —
        // not the node's single move-quality mark, so it is the player's and the first wins.
        m4.nags = [ANNOTATION_INFO["??"].nag, ANNOTATION_INFO["!"].nag];
        m4.reportMark = ANNOTATION_INFO["??"].nag;
        expect(getReportOwnedMark(m4)).toBeNull();

        // m5: stale reportMark naming another NAG — mark belongs to the player.
        m5.nags = [ANNOTATION_INFO["?"].nag];
        m5.reportMark = ANNOTATION_INFO["!"].nag;
        expect(getReportOwnedMark(m5)).toBeNull();

        // m6: comment + advantage symbol (+-) + novelty (N), no move-quality mark and no □.
        m6.comment = "Interesting sideline";
        m6.nags = [ANNOTATION_INFO["+-"].nag, ANNOTATION_INFO.N.nag];

        const result = resolveMainlineJudgements({
            root,
            summary: summaryFor(root, [{ mainlineIndex: 1, mark: "??" }]),
            userSide: null,
        });

        expect(result.hasPlayerMarks).toBe(true);
        expect(result.moves.map((m) => m.playerMark)).toEqual([null, "□", "?", "??", "?", null]);
        expect(result.moves.map((m) => m.engineMark)).toEqual(["??", null, null, null, null, null]);
        expect(result.moves.map((m) => m.isKeyMoment)).toEqual([
            true,
            true,
            true,
            true,
            true,
            false,
        ]);
    });

    test("game starting from a Black-to-move FEN derives mover colour from root-anchored halfMoves", () => {
        const blackToMoveFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        const [root] = buildMainline(blackToMoveFen, ["e7e5", "g1f3", "b8c6"]);

        const result = resolveMainlineJudgements({
            root,
            summary: summaryFor(root, [
                { mainlineIndex: 1, mark: "?!" }, // Black (opponent) -> not a key moment
                { mainlineIndex: 2, mark: "?!" }, // White (user) -> key moment
                { mainlineIndex: 3, mark: "?" }, // Black (opponent) -> key moment
            ]),
            userSide: "white",
        });

        expect(
            result.moves.map((m) => ({
                color: m.color,
                isOpponent: m.isOpponent,
                isKeyMoment: m.isKeyMoment,
            })),
        ).toEqual([
            { color: "black", isOpponent: true, isKeyMoment: false },
            { color: "white", isOpponent: false, isKeyMoment: true },
            { color: "black", isOpponent: true, isKeyMoment: true },
        ]);
    });

    test("a judgement with an index at or beyond the main line's length makes the whole judgement unused", () => {
        const [root, m1] = buildMainline(INITIAL_FEN, ["e2e4", "e7e5"]);
        // Even if a node has reportMark, an out-of-range judgement is damaged storage, not an older build.
        m1.nags = [ANNOTATION_INFO["!"].nag];
        m1.reportMark = ANNOTATION_INFO["!"].nag;

        const result = resolveMainlineJudgements({
            root,
            summary: summaryFor(root, [
                { mainlineIndex: 1, mark: "??" },
                { mainlineIndex: 3, mark: "!" }, // mainline has 2 moves (indices 1..2); 3 is out of range
            ]),
            userSide: null,
        });

        expect(result.summaryCurrent).toBe(true);
        expect(result.hasCurrentJudgement).toBe(false);
        expect(result.moves.map((m) => m.engineMark)).toEqual([null, null]);
        expect(result.moves.map((m) => m.isKeyMoment)).toEqual([false, false]);
    });

    test("a main-line edit invalidates the fingerprint and makes the judgement unused", () => {
        const [root, m1] = buildMainline(INITIAL_FEN, ["e2e4", "e7e5"]);
        const oldSummary = summaryFor(root, [{ mainlineIndex: 1, mark: "??" }]);
        m1.nags = [ANNOTATION_INFO["??"].nag];
        m1.reportMark = ANNOTATION_INFO["??"].nag;

        // Mutate the mainline (replace 1...e5 with 1...c5).
        const [editedRoot, editedM1] = buildMainline(INITIAL_FEN, ["e2e4", "c7c5"]);
        editedM1.nags = [ANNOTATION_INFO["??"].nag];
        editedM1.reportMark = ANNOTATION_INFO["??"].nag;

        const result = resolveMainlineJudgements({
            root: editedRoot,
            summary: oldSummary,
            userSide: null,
        });

        expect(result.summaryCurrent).toBe(false);
        expect(result.hasCurrentJudgement).toBe(false);
        expect(result.moves.map((m) => m.engineMark)).toEqual([null, null]);
    });

    test("a current summary without judgement uses reportMark as a stand-in", () => {
        const [root, m1, m2] = buildMainline(INITIAL_FEN, ["e2e4", "e7e5"]);
        // m1: mark written by report -> becomes stand-in engineMark, no playerMark.
        m1.nags = [ANNOTATION_INFO["??"].nag];
        m1.reportMark = ANNOTATION_INFO["??"].nag;
        // m2: mark written by user -> stays playerMark, no engineMark.
        m2.nags = [ANNOTATION_INFO["!"].nag];

        const result = resolveMainlineJudgements({
            root,
            summary: summaryFor(root), // judgement field absent (earlier build)
            userSide: "white",
        });

        expect(result.summaryCurrent).toBe(true);
        expect(result.hasCurrentJudgement).toBe(false);
        expect(result.hasPlayerMarks).toBe(true);
        expect(result.moves[0]).toMatchObject({
            engineMark: "??",
            playerMark: null,
            isKeyMoment: true,
        });
        expect(result.moves[1]).toMatchObject({
            engineMark: null,
            playerMark: "!",
            isKeyMoment: true, // opponent's player-marked ! is a key moment
        });
    });

    test("a current summary with empty judgement [] is a current judgement (never uses stand-in)", () => {
        const [root, m1] = buildMainline(INITIAL_FEN, ["e2e4"]);
        m1.nags = [ANNOTATION_INFO["?"].nag];
        m1.reportMark = ANNOTATION_INFO["?"].nag;

        const result = resolveMainlineJudgements({
            root,
            summary: summaryFor(root, []),
            userSide: null,
        });

        expect(result.summaryCurrent).toBe(true);
        expect(result.hasCurrentJudgement).toBe(true);
        expect(result.moves[0].engineMark).toBeNull();
    });

    test.each([
        { label: "null summary", summary: null },
        { label: "undefined summary", summary: undefined },
    ])(
        "with $label, summary/judgement flags are false, engineMark is null, and player key moments still resolve",
        ({ summary }) => {
            const [root, m1, m2] = buildMainline(INITIAL_FEN, ["e2e4", "e7e5"]);
            m1.nags = [ANNOTATION_INFO["?"].nag];
            // Even a stray reportMark is not treated as an engine stand-in without a current summary.
            m2.nags = [ANNOTATION_INFO["??"].nag];
            m2.reportMark = ANNOTATION_INFO["??"].nag;

            const result = resolveMainlineJudgements({
                root,
                summary,
                userSide: "white",
            });

            expect(result.summaryCurrent).toBe(false);
            expect(result.hasCurrentJudgement).toBe(false);
            expect(result.hasPlayerMarks).toBe(true);
            expect(result.moves[0]).toMatchObject({
                engineMark: null,
                playerMark: "?",
                isKeyMoment: true,
            });
            expect(result.moves[1]).toMatchObject({
                engineMark: null,
                playerMark: null,
                isKeyMoment: false,
            });
        },
    );

    test.each([
        {
            label: "non-integer index",
            judgement: [{ mainlineIndex: 1.5, mark: "?" }],
        },
        {
            label: "repeated index",
            judgement: [
                { mainlineIndex: 1, mark: "?" },
                { mainlineIndex: 1, mark: "!" },
            ],
        },
        {
            label: "decreasing index",
            judgement: [
                { mainlineIndex: 2, mark: "?" },
                { mainlineIndex: 1, mark: "!" },
            ],
        },
        {
            label: "unknown mark",
            judgement: [
                { mainlineIndex: 1, mark: "??" },
                { mainlineIndex: 2, mark: "□" as unknown as BasicAnnotation },
            ],
        },
    ])(
        "rejects a malformed judgement ($label): hasCurrentJudgement is false and every engineMark is null",
        ({ judgement }) => {
            const [root] = buildMainline(INITIAL_FEN, ["e2e4", "e7e5"]);
            const result = resolveMainlineJudgements({
                root,
                summary: summaryFor(root, judgement as ReviewJudgementEntry[]),
                userSide: null,
            });

            expect(result.summaryCurrent).toBe(true);
            expect(result.hasCurrentJudgement).toBe(false);
            expect(result.moves.map((m) => m.engineMark)).toEqual([null, null]);
        },
    );

    test("the review packet takes the player's changed and removed marks from this join (step 4, K2)", async () => {
        const { reviewPacketFromGame } = await import("../coach/reviewPacket");
        const { buildKeyMomentItems } = await import("../gameReview");
        const [root, m1, m2] = buildMainline(INITIAL_FEN, ["e2e4", "e7e5", "g1f3"]);
        // The review marked 1. e4 ? and 1... e5 ??; the player changed the first to ! and removed
        // the second.
        m1.nags = [nagFor("!")];
        m1.reportMarkOverridden = true;
        m2.nags = [];
        m2.reportMarkOverridden = true;
        const summary = summaryFor(root, [
            { mainlineIndex: 1, mark: "?" },
            { mainlineIndex: 2, mark: "??" },
        ]);
        const judgements = resolveMainlineJudgements({ root, summary, userSide: "white" });
        const items = buildKeyMomentItems({
            root,
            judgements,
            facts: undefined,
            gameSummary: summarizeGame(root),
            timeUsage: getMoveTimeUsage(root, {} as GameHeaders),
        });
        expect(items.map((item) => [item.san, item.override])).toEqual([["e4", "changed"]]);

        const packet = reviewPacketFromGame({
            root,
            headers: { white: "Me", black: "Them", result: "*" } as GameHeaders,
            summary: { ...summary, engine: "Stockfish", goMode: { t: "Depth", c: 20 } } as never,
            userSide: "white",
            repertoire: null,
        });
        // What made the review and the evaluations follow the findings.
        expect(packet).toContain("The review was made by Stockfish, to depth 20 per position");
        expect(packet).toContain(
            "1. e4 (White, the player); engine ?; the player changed the review's mark to !",
        );
        expect(packet).toContain(
            "Moves where the player removed the review's mark (the player disagrees with the engine there): 1... (Black, engine ??).",
        );
    });
});

describe("classifyOpponentReply (F4, D4)", () => {
    const scoredBefore = {
        score: { value: { type: "cp" as const, value: 250 }, wdl: null },
        fen: INITIAL_FEN,
    };
    const scoredAfter = {
        score: { value: { type: "cp" as const, value: 300 }, wdl: null },
        fen: INITIAL_FEN,
    };

    test("returns punished when engine gives the reply no mistake mark, missed for ?/??, and null for ?!", () => {
        for (const replyEngineMark of [null, "!", "!!", "!?"] as const) {
            expect(
                classifyOpponentReply({
                    hasCurrentJudgement: true,
                    isOpponent: true,
                    engineMark: "??",
                    beforeReply: scoredBefore,
                    afterReply: scoredAfter,
                    replyEngineMark,
                }),
            ).toBe("punished");
        }
        for (const replyEngineMark of ["?", "??"] as const) {
            expect(
                classifyOpponentReply({
                    hasCurrentJudgement: true,
                    isOpponent: true,
                    engineMark: "?",
                    beforeReply: scoredBefore,
                    afterReply: scoredAfter,
                    replyEngineMark,
                }),
            ).toBe("missed");
        }
        expect(
            classifyOpponentReply({
                hasCurrentJudgement: true,
                isOpponent: true,
                engineMark: "??",
                beforeReply: scoredBefore,
                afterReply: scoredAfter,
                replyEngineMark: "?!",
            }),
        ).toBeNull();
    });

    test("returns punished on a checkmating reply with null score (3...Nf6?? 4.Qxf7#)", () => {
        const nodes = buildMainline(INITIAL_FEN, [
            "e2e4",
            "e7e5",
            "d1h5",
            "b8c6",
            "f1c4",
            "g8f6",
            "h5f7",
        ]);
        const afterNf6 = nodes[6];
        const afterQxf7 = nodes[7];
        afterNf6.score = { value: { type: "mate", value: 1 }, wdl: null };
        afterQxf7.score = null;

        expect(
            classifyOpponentReply({
                hasCurrentJudgement: true,
                isOpponent: true,
                engineMark: "??",
                beforeReply: afterNf6,
                afterReply: afterQxf7,
                replyEngineMark: null,
            }),
        ).toBe("punished");
    });

    test("returns null without a current judgement, for user moves, non-? / ?? opponent marks, missing reply, or missing judgement basis", () => {
        expect(
            classifyOpponentReply({
                hasCurrentJudgement: false,
                isOpponent: true,
                engineMark: "??",
                beforeReply: scoredBefore,
                afterReply: scoredAfter,
                replyEngineMark: null,
            }),
        ).toBeNull();
        expect(
            classifyOpponentReply({
                hasCurrentJudgement: true,
                isOpponent: false,
                engineMark: "??",
                beforeReply: scoredBefore,
                afterReply: scoredAfter,
                replyEngineMark: null,
            }),
        ).toBeNull();
        expect(
            classifyOpponentReply({
                hasCurrentJudgement: true,
                isOpponent: true,
                engineMark: "?!",
                beforeReply: scoredBefore,
                afterReply: scoredAfter,
                replyEngineMark: null,
            }),
        ).toBeNull();
        expect(
            classifyOpponentReply({
                hasCurrentJudgement: true,
                isOpponent: true,
                engineMark: "??",
                beforeReply: scoredBefore,
                afterReply: null,
                replyEngineMark: null,
            }),
        ).toBeNull();
        expect(
            classifyOpponentReply({
                hasCurrentJudgement: true,
                isOpponent: true,
                engineMark: "??",
                beforeReply: { score: null, fen: INITIAL_FEN },
                afterReply: scoredAfter,
                replyEngineMark: null,
            }),
        ).toBeNull();
        expect(
            classifyOpponentReply({
                hasCurrentJudgement: true,
                isOpponent: true,
                engineMark: "??",
                beforeReply: scoredBefore,
                afterReply: { score: null, fen: INITIAL_FEN },
                replyEngineMark: null,
            }),
        ).toBeNull();
    });
});

// ---- F6: isGameAnnotatedByPlayer ----

describe("isGameAnnotatedByPlayer (F6)", () => {
    function buildTree(moves: string[]): TreeNode {
        return buildMainline(INITIAL_FEN, moves)[0];
    }

    test("unannotated games: bare moves, clocks, commands, command-only startingComment, novelty, report marks, and report lines", () => {
        const root = buildTree(["e2e4", "e7e5", "g1f3"]);
        const e4 = root.children[0];
        const e5 = e4.children[0];
        const nf3 = e5.children[0];

        // Clocks and unmodeled commands do not count.
        e4.clock = 298;
        e4.commands = "[%emt 0:00:02]";
        // Novelty mark (NAG 146) does not count.
        e5.nags = [ANNOTATION_INFO.N.nag];
        // A report-owned move-quality mark does not count.
        nf3.nags = [ANNOTATION_INFO["?!"].nag];
        nf3.reportMark = ANNOTATION_INFO["?!"].nag;

        // A player variation with only a command-only startingComment does not count.
        const sideMove = createNode({
            fen: e5.fen,
            move: parseUci("c7c5")!,
            san: "c5",
            halfMoves: 2,
        });
        sideMove.startingComment = "[%clk 0:04:50] [%emt 0:00:05]";
        e4.children.push(sideMove);

        // A report line (children[i] with i > 0 and reportLine === true) and its subtree are ignored,
        // even if nodes inside it carry comments or marks.
        const reportLine = createNode({
            fen: nf3.fen,
            move: parseUci("b1c3")!,
            san: "Nc3",
            halfMoves: 3,
        });
        reportLine.reportLine = true;
        reportLine.comment = "engine line note";
        reportLine.nags = [ANNOTATION_INFO["!"].nag];
        const reportChild = createNode({
            fen: nf3.fen,
            move: parseUci("g8f6")!,
            san: "Nf6",
            halfMoves: 4,
        });
        reportChild.comment = "nested report line note";
        reportChild.nags = [ANNOTATION_INFO["?"].nag];
        reportLine.children.push(reportChild);
        e5.children.push(reportLine);

        expect(isGameAnnotatedByPlayer(root)).toBe(false);
    });

    test("counts a move whose review mark the player removed as annotated, a changed one too", () => {
        const removed = buildTree(["e2e4", "e7e5"]);
        removed.children[0].reportMarkOverridden = true;
        expect(isGameAnnotatedByPlayer(removed)).toBe(true);

        const changed = buildTree(["e2e4", "e7e5"]);
        changed.children[0].nags = [ANNOTATION_INFO["!"].nag];
        changed.children[0].reportMarkOverridden = true;
        expect(isGameAnnotatedByPlayer(changed)).toBe(true);
    });

    test("counts a root comment (game comment before the first move) as annotated", () => {
        const root = buildTree(["e2e4", "e7e5"]);
        root.comment = "Played at the club";
        expect(isGameAnnotatedByPlayer(root)).toBe(true);
    });

    test("counts a comment on a promoted report line (children[0] with reportLine) as annotated", () => {
        const root = buildTree(["e2e4", "e7e5"]);
        root.children[0].reportLine = true;
        root.children[0].comment = "promoted line note";
        expect(isGameAnnotatedByPlayer(root)).toBe(true);
    });

    test("counts a prose startingComment on a variation as annotated", () => {
        const root = buildTree(["e2e4", "e7e5"]);
        const sideMove = createNode({
            fen: root.children[0].fen,
            move: parseUci("c7c5")!,
            san: "c5",
            halfMoves: 2,
        });
        sideMove.startingComment = "[%clk 0:04:50] Better was the Sicilian";
        root.children[0].children.push(sideMove);
        expect(isGameAnnotatedByPlayer(root)).toBe(true);
    });

    test("counts any non-novelty, non-report-owned NAG (mainline or variation) as annotated", () => {
        const withPositional = buildTree(["e2e4", "e7e5"]);
        withPositional.children[0].nags = [ANNOTATION_INFO["⩲"].nag];
        expect(isGameAnnotatedByPlayer(withPositional)).toBe(true);

        const withReportPlusUser = buildTree(["e2e4", "e7e5"]);
        withReportPlusUser.children[0].nags = [ANNOTATION_INFO["!"].nag, ANNOTATION_INFO["+-"].nag];
        withReportPlusUser.children[0].reportMark = ANNOTATION_INFO["!"].nag;
        expect(isGameAnnotatedByPlayer(withReportPlusUser)).toBe(true);

        const withVariationMark = buildTree(["e2e4", "e7e5"]);
        const sideMove = createNode({
            fen: withVariationMark.children[0].fen,
            move: parseUci("c7c5")!,
            san: "c5",
            halfMoves: 2,
        });
        sideMove.nags = [ANNOTATION_INFO["□"].nag];
        withVariationMark.children[0].children.push(sideMove);
        expect(isGameAnnotatedByPlayer(withVariationMark)).toBe(true);
    });
});
