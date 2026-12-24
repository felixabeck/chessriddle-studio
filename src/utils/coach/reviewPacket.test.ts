import { describe, expect, test } from "vitest";
import { lex } from "@/state/tests/lexPgn";
import { getMainLine, parsePgnTokens, reportRootFingerprint } from "@/utils/chess";
import type {
    KeyMomentItem,
    MainlineJudgementsResult,
    MainlineMoveJudgement,
} from "@/utils/gameReview";
import { buildReviewPacket, type ReviewPacketInput, reviewPacketFromGame } from "./reviewPacket";

function moment(over: Partial<KeyMomentItem>): KeyMomentItem {
    return {
        path: [0],
        mainlineIndex: 1,
        halfMoves: 1,
        san: "e4",
        color: "white",
        before: { value: { type: "cp", value: 0 }, wdl: null } as KeyMomentItem["before"],
        after: { value: { type: "cp", value: 0 }, wdl: null } as KeyMomentItem["after"],
        engineMark: null,
        playerMark: null,
        reviewMarkStands: false,
        override: null,
        isOpponent: false,
        replyOutcome: null,
        beforePath: [],
        beforeFen: "",
        mistakeKind: null,
        betterLine: [],
        betterChildPath: null,
        isTurningPoint: false,
        inTimeTrouble: false,
        onlyThroughInaccuracy: false,
        ...over,
    };
}

function cp(value: number): KeyMomentItem["before"] {
    return { value: { type: "cp", value }, wdl: null } as KeyMomentItem["before"];
}

function judgements(moves: Partial<MainlineMoveJudgement>[] = []): MainlineJudgementsResult {
    return {
        summaryCurrent: true,
        hasCurrentJudgement: true,
        hasPlayerMarks: false,
        moves: moves as MainlineMoveJudgement[],
    };
}

const phases = { opening: 90, middlegame: 70, endgame: null };

function input(over: Partial<ReviewPacketInput>): ReviewPacketInput {
    return {
        headers: { white: "Me", black: "Them", result: "1-0", date: "2026.11.20", event: "Club" },
        userSide: "white",
        judgements: judgements(),
        moments: [],
        stats: {
            white: { accuracy: 81 },
            black: { accuracy: 64 },
            phaseAccuracy: { white: phases, black: phases },
        } as unknown as ReviewPacketInput["stats"],
        timeUsage: { moves: [], showTimeStrip: false },
        repertoire: null,
        ...over,
    };
}

describe("buildReviewPacket (step 4, K2)", () => {
    test("a move the repertoire only holds as a mistake is not told as a repertoire move", () => {
        const move = {
            mainlineIndex: 5,
            path: [0, 0, 0, 0, 0],
            beforePath: [0, 0, 0, 0],
            beforeFen: "",
            halfMoves: 5,
            san: "Qh5",
        };
        const text = buildReviewPacket(
            input({
                repertoire: {
                    kind: "deviation",
                    move,
                    repertoireMoves: [],
                    fileName: "Open Games",
                },
            }),
        );
        expect(text).toContain(
            "Repertoire: the game left the player's repertoire with 3. Qh5, which the repertoire marks as a mistake (Open Games).",
        );
    });

    test("there is no packet while the review is not current", () => {
        const stale = { ...judgements(), summaryCurrent: false };
        expect(buildReviewPacket(input({ judgements: stale }))).toBeNull();
    });

    test("names the game, the side and the accuracy by phase", () => {
        const text = buildReviewPacket(input({}))!;
        expect(text).toContain("Game: Me vs Them, 1-0, 2026.11.20, Club.");
        expect(text).toContain("The player's side: White.");
        expect(text).toContain("White 81% (opening 90%, middlegame 70%, endgame –)");
        expect(text).toContain("No key moments.");
        expect(buildReviewPacket(input({ userSide: null }))).toContain(
            "The player's side: not known.",
        );
    });

    test("a mark the review wrote and nobody changed is the review's, never the player's agreement", () => {
        const text = buildReviewPacket(
            input({ moments: [moment({ engineMark: "?", reviewMarkStands: true })] }),
        )!;
        expect(text).toContain(
            "e4 (White, the player); mark ? (written by the review, unchanged);",
        );
        expect(text).not.toMatch(/no mark in the game|kept|agree|removed|origin unknown/);
    });

    test("gives both marks where they differ and treats a removal as the player's disagreement", () => {
        const text = buildReviewPacket(
            input({
                moments: [
                    moment({ san: "e4", engineMark: "?", playerMark: "!", override: "changed" }),
                    moment({ san: "d4", engineMark: "??", override: "removed" }),
                    moment({ san: "c4", engineMark: "?!", playerMark: "?", markOrigin: "player" }),
                ],
            }),
        )!;
        expect(text).toContain("engine ?; the player changed the review's mark to !");
        expect(text).toContain("engine ??; the player removed the review's mark");
        expect(text).toContain("engine ?!; the player's own mark ?");
        expect(text).not.toContain("origin unknown");
    });

    test("a mark in the game of unknown origin is never the player's view (25.Na5 report)", () => {
        const text = buildReviewPacket(
            input({
                moments: [
                    moment({ san: "c4", engineMark: "?!", playerMark: "?" }),
                    moment({ san: "d4", engineMark: "?", playerMark: "?", markOrigin: "unknown" }),
                    moment({ san: "Nf3", engineMark: "?", playerMark: "?", markOrigin: "player" }),
                ],
            }),
        )!;
        expect(text).toContain(
            "c4 (White, the player); engine ?!; the game's mark ? (origin unknown)",
        );
        expect(text).toContain(
            "d4 (White, the player); mark ? (the engine matches the game's mark, origin unknown)",
        );
        expect(text).toContain(
            "Nf3 (White, the player); mark ? (the player's own mark matches the engine)",
        );
        expect(text).toContain(
            "A mark of unknown origin may come from an import or an earlier review: it is not the player's view.",
        );
        expect(text).not.toMatch(/engine and player agree|the player's own mark \?;/);
    });

    test("the note on unknown origin stays out when every mark has a known author", () => {
        const text = buildReviewPacket(
            input({
                moments: [
                    moment({ engineMark: "?", reviewMarkStands: true }),
                    moment({ engineMark: "?", playerMark: "!", override: "changed" }),
                    moment({ engineMark: "?" }),
                ],
            }),
        )!;
        expect(text).not.toContain("unknown");
    });

    test("an engine-only moment is not written as a mark the player removed (CR-1)", () => {
        const text = buildReviewPacket(
            input({
                moments: [moment({ engineMark: "?", playerMark: null, override: null })],
            }),
        )!;
        expect(text).toContain("engine ?; no mark in the game");
        expect(text).not.toContain("removed");
    });

    test("lists removed marks off the key moments as disagreement", () => {
        const text = buildReviewPacket(
            input({
                judgements: judgements([
                    {
                        halfMoves: 5,
                        color: "white",
                        override: "removed",
                        isKeyMoment: false,
                        engineMark: "?",
                    },
                    {
                        halfMoves: 6,
                        color: "black",
                        override: "removed",
                        isKeyMoment: true,
                        engineMark: "??",
                    },
                ]),
            }),
        )!;
        expect(text).toContain(
            "Moves where the player removed the review's mark (the player disagrees with the engine there): 3. (White, engine ?).",
        );
        expect(text).not.toContain("Black, engine ??");
    });

    test("tags an opponent's moment with the reply outcome, never the opponent's thinking", () => {
        const text = buildReviewPacket(
            input({
                moments: [
                    moment({
                        san: "Qh4",
                        halfMoves: 2,
                        color: "black",
                        isOpponent: true,
                        engineMark: "??",
                        replyOutcome: "missed",
                    }),
                ],
            }),
        )!;
        expect(text).toContain("1... Qh4 (Black, the opponent)");
        expect(text).toContain("the player's reply missed it");
    });

    test("over the bound keeps the user's largest losses and says how many were left out", () => {
        const moments = Array.from({ length: 40 }, (_, i) =>
            moment({
                san: `m${i}`,
                halfMoves: i + 1,
                color: i % 2 === 0 ? "white" : "black",
                engineMark: "?",
                before: cp(0),
                after: cp(i % 2 === 0 ? -10 * i : 10 * i),
                betterLine: ["Nf3", "Nc6", "Bb5", "a6", "Ba4"],
            }),
        );
        const text = buildReviewPacket(input({ moments }), 1200)!;
        expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(1200);
        expect(text).toMatch(/\d+ more key moments were left out to keep this short\./);
        // The largest White loss is kept; Black's moments are the first to go.
        expect(text).toContain(" m38 (White, the player)");
        expect(text).not.toContain("(Black, the opponent)");
    });

    test("never exceeds a caller-given bound, even when the head alone does not fit (4b)", () => {
        const text = buildReviewPacket(input({}), 40)!;
        expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(40);
    });

    test("with the side not known, the cut keeps the largest losses of both sides", () => {
        // Both sides' losses grow with i, so the largest of both sides are the latest moments.
        const moments = Array.from({ length: 40 }, (_, i) =>
            moment({
                san: `m${i}`,
                halfMoves: i + 1,
                color: i % 2 === 0 ? "white" : "black",
                engineMark: "?",
                before: cp(0),
                after: cp(i % 2 === 0 ? -10 * i : 10 * i),
                betterLine: ["Nf3", "Nc6", "Bb5", "a6", "Ba4"],
            }),
        );
        const text = buildReviewPacket(input({ moments, userSide: null }), 1200)!;
        expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(1200);
        expect(text).toMatch(/\d+ more key moments were left out/);
        // The largest losses overall are Black's and White's last moments, side by side.
        expect(text).toContain(" m39 (Black)");
        expect(text).toContain(" m38 (White)");
        // The smallest losses of either side are the ones left out.
        expect(text).not.toContain(" m0 (White)");
        expect(text).not.toContain(" m1 (Black)");
    });
});

describe("reviewPacketFromGame on an imported game", () => {
    /**
     * lord-palpatine66 – GGalileo, Lichess rapid, 2026.11.23, to move 25, with the `?` and `??`
     * that Lichess's own analysis wrote into the downloaded game. The player (Black) set none of
     * them; Studio's review finds only 20...Qb4 a blunder.
     */
    const IMPORTED = `[White "lord-palpatine66"]
[Black "GGalileo"]
[Result "1-0"]
[Date "2026.11.23"]

1. b3 d5 2. Bb2 Nf6 3. Nf3 Bf5 4. g3 e6 5. Bg2 h6 6. O-O Be7 7. d3 O-O 8. Nbd2 c6 9. Re1 Nbd7
10. e4 dxe4 11. Nxe4 Qc7 12. Qe2 Rad8 13. Rad1 Bh7 14. a4 Nxe4 15. dxe4 Nf6 16. Ne5 Rxd1
17. Rxd1 Rd8 18. Rxd8+ Qxd8 19. Qd3 Qd6 20. Nc4 Qb4?? 21. Bc3 Qc5 22. b4 Qg5 23. Bd2? Qg4
24. f3 Qh5 25. Na5? c5? *`;

    test("the existing ? on White's 25.Na5 is never the player's judgement", () => {
        const { tree, moveLegalityFailures } = parsePgnTokens(lex(IMPORTED));
        expect(moveLegalityFailures).toEqual([]);
        const root = tree.root;
        const text = reviewPacketFromGame({
            root,
            headers: tree.headers,
            summary: {
                engine: "Stockfish",
                goMode: { t: "Time", c: 500 },
                createdAt: 1,
                missingEvaluations: 0,
                novelty: "notRequested",
                fingerprint: reportRootFingerprint(root.fen, getMainLine(root)),
                judgement: [{ mainlineIndex: 40, mark: "??" }],
            },
            userSide: "black",
            repertoire: null,
        })!;
        expect(text).toContain(
            "25. Na5 (White, the opponent); engine none; the game's mark ? (origin unknown)",
        );
        expect(text).toContain(
            "25... c5 (Black, the player); engine none; the game's mark ? (origin unknown)",
        );
        expect(text).toContain("mark ?? (the engine matches the game's mark, origin unknown)");
        expect(text).toContain("it is not the player's view.");
        expect(text).not.toMatch(/the player's own mark|engine and player agree|player kept/);
    });
});
