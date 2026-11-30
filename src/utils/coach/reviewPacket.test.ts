import { describe, expect, test } from "vitest";
import type {
    KeyMomentItem,
    MainlineJudgementsResult,
    MainlineMoveJudgement,
} from "@/utils/gameReview";
import { buildReviewPacket, type ReviewPacketInput } from "./reviewPacket";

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

    test("a mark the review wrote and the player kept counts as accepted, never as unmarked", () => {
        const text = buildReviewPacket(
            input({ moments: [moment({ engineMark: "?", reviewMarkStands: true })] }),
        )!;
        expect(text).toContain("mark ? (the review's mark, which the player kept)");
        expect(text).not.toContain("set no mark");
        expect(text).not.toContain("removed");
    });

    test("gives both marks where they differ and treats a removal as the player's disagreement", () => {
        const text = buildReviewPacket(
            input({
                moments: [
                    moment({ san: "e4", engineMark: "?", playerMark: "!", override: "changed" }),
                    moment({ san: "d4", engineMark: "??", override: "removed" }),
                    moment({ san: "c4", engineMark: "?!", playerMark: "?" }),
                ],
            }),
        )!;
        expect(text).toContain("engine ?; the player changed the review's mark to !");
        expect(text).toContain("engine ??; the player removed the review's mark");
        expect(text).toContain("engine ?!; the player's own mark ?");
    });

    test("an engine-only moment is not written as a mark the player removed (CR-1)", () => {
        const text = buildReviewPacket(
            input({
                moments: [moment({ engineMark: "?", playerMark: null, override: null })],
            }),
        )!;
        expect(text).toContain("engine ?; the player set no mark");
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
