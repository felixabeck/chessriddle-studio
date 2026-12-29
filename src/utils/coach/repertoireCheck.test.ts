import { describe, expect, test } from "vitest";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import { indexedChapter, indexedRepertoireFile } from "@/utils/tests/indexedRepertoire";
import { getBoardState } from "@/utils/treeReducer";
import { checkedRepertoire, filesInScope, positionVerdict } from "./repertoireCheck";

const ALL = { chapters: null, color: null };
const white = { orientation: "white" } as const;
const black = { orientation: "black" } as const;

function check(...chapters: ReturnType<typeof indexedChapter>[]) {
    return checkedRepertoire([indexedRepertoireFile("rep", chapters)], ALL);
}

describe("what a check covers", () => {
    test("only the player's turns, each move of the repertoire once per position", () => {
        const { positions } = check(indexedChapter(0, ["e4 e5 Nf3", "e4 c5 Nf3", "d4"], white));
        expect(positions.map(({ moves }) => moves.map(({ san }) => san))).toEqual([
            ["e4", "d4"],
            ["Nf3"],
            ["Nf3"],
        ]);
        expect(
            check(indexedChapter(0, ["e4 e5 Nf3 Nc6"], black)).positions.map(({ moves }) => [
                moves[0].san,
            ]),
        ).toEqual([["e5"], ["Nc6"]]);
    });

    test("a transposition is one position with every place it is reached at", () => {
        const { positions } = check(
            indexedChapter(0, ["d4 Nf6 c4 e6 Nc3"], white),
            indexedChapter(1, ["c4 e6 d4 Nf6 Nc3"], white),
        );
        const shared = positions.filter(({ moves }) => moves[0].san === "Nc3");
        expect(shared).toHaveLength(1);
        expect(
            shared[0].moves[0].places.map(({ chapter, nodeIndex }) => [chapter.chapter, nodeIndex]),
        ).toEqual([
            [0, 5],
            [1, 5],
        ]);
    });

    test("a marked mistake of the player's own is no repertoire move, an opponent's stays", () => {
        const own = indexedChapter(0, ["e4 e5 Nf3", "f3 e5 g4"], white);
        own.nodes[4].mistake = true;
        expect(check(own).positions.flatMap(({ moves }) => moves.map(({ san }) => san))).toEqual([
            "e4",
            "Nf3",
        ]);
        const theirs = indexedChapter(0, ["e4 f6 d4"], white);
        theirs.nodes[2].mistake = true;
        expect(check(theirs).positions).toHaveLength(2);
    });

    test("paused lines and chapters are covered and told as paused", () => {
        const line = indexedChapter(0, ["e4 e5 Nf3", "d4"], white);
        line.nodes[2].paused = true;
        const chapter = { ...indexedChapter(1, ["c4"], white), trainingPaused: true as const };
        expect(
            check(line, chapter)
                .positions.flatMap(({ moves }) => moves)
                .map(({ san, places }) => [san, places.map(({ paused }) => paused)]),
        ).toEqual([
            ["e4", [false]],
            ["d4", [false]],
            ["c4", [true]],
            ["Nf3", [true]],
        ]);
    });

    test("chapters, colour, unusable chapters and an unread part are respected and counted", () => {
        const file = indexedRepertoireFile("rep", [
            indexedChapter(0, ["e4"], white),
            indexedChapter(1, ["e4 c5"], black),
            { ...indexedChapter(2, ["d4"], white), usable: false },
        ]);
        const sans = (scope: Parameters<typeof checkedRepertoire>[1]) =>
            checkedRepertoire([file], scope).positions.map(({ moves }) => moves[0].san);
        expect(sans({ chapters: [2], color: null })).toEqual(["c5"]);
        expect(sans({ chapters: null, color: "white" })).toEqual(["e4"]);
        expect(checkedRepertoire([file], ALL)).toMatchObject({
            unusableChapters: 1,
            partial: false,
        });
        expect(checkedRepertoire([{ ...file, partial: true }], ALL).partial).toBe(true);
    });

    test("a file of the scope that is gone leaves no scope, not a smaller one", () => {
        const snapshot = {
            files: [indexedRepertoireFile("a", []), indexedRepertoireFile("b", [])],
        } as unknown as RepertoireSnapshot;
        const scope = (files: string[] | null) => ({ files, chapters: null, color: null });
        expect(filesInScope(snapshot, scope(["b"]))?.map(({ path }) => path)).toEqual(["b"]);
        expect(filesInScope(snapshot, scope(null))).toHaveLength(2);
        expect(filesInScope(snapshot, scope(["b", "gone"]))).toBeNull();
        expect(filesInScope({ ...snapshot, files: [] }, scope(null))).toBeNull();
    });
});

describe("the comparison with ChessDB", () => {
    const START = getBoardState("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
    const own = (san: string) => ({ after: san, san, places: [] });
    const lossOf = (position: string, san: string, moves: { uci: string; score: number }[]) =>
        positionVerdict({ position, moves: [own(san)] }, moves)?.moves[0].known?.lossCp;

    test("names the best move and what the own move gives up, from the side to move", () => {
        const verdict = positionVerdict({ position: START, moves: [own("g4"), own("a3")] }, [
            { uci: "g2g4", score: -110 },
            { uci: "e2e4", score: 25 },
        ]);
        expect(verdict).toMatchObject({
            best: { san: "e4", score: { cp: 25, decisive: false } },
            moves: [
                { known: { score: { cp: -110, decisive: false }, lossCp: 135 } },
                // ChessDB does not know the move: no loss is made up.
                { known: null },
            ],
        });
        expect(positionVerdict({ position: START, moves: [own("e4")] }, [])).toBeNull();
    });

    test("a mate counts as decided and the higher number is the better move", () => {
        const verdictOf = (first: number, second: number) =>
            positionVerdict({ position: START, moves: [own("a3")] }, [
                { uci: "a2a3", score: first },
                { uci: "e2e4", score: second },
            ]);
        // Both are won, so only ChessDB's own numbers tell which mate is quicker.
        expect(verdictOf(16_000, 29_990)?.best).toEqual({
            san: "e4",
            score: { cp: 1000, decisive: true },
        });
        expect(verdictOf(15_000, 0)?.best.score).toEqual({ cp: 1000, decisive: false });
        expect(verdictOf(15_001, 0)?.best.score).toEqual({ cp: 1000, decisive: true });
    });

    test("castling matches however the two sides write it", () => {
        const italian = getBoardState(
            "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 5",
        );
        for (const uci of ["e1g1", "e1h1"]) {
            expect(
                lossOf(italian, "O-O", [
                    { uci: "d2d3", score: 20 },
                    { uci, score: 12 },
                ]),
            ).toBe(8);
        }
    });

    test("an en passant capture matches", () => {
        const position = getBoardState(
            "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3",
        );
        expect(position.endsWith("f6")).toBe(true);
        expect(
            lossOf(position, "exf6", [
                { uci: "d2d4", score: 90 },
                { uci: "e5f6", score: 60 },
            ]),
        ).toBe(30);
    });

    test.each([
        ["a win against an equal move", 25_000, 0, 1000],
        ["an equal move against a lost one", 0, -20_000, 1000],
        ["two won positions", 29_990, 16_000, 0],
        ["two evaluations far beyond the ceiling", 1_500, 1_200, 0],
    ])("mate and tablebase numbers decide and never add up: %s", (_name, best, score, loss) => {
        expect(
            lossOf(START, "a3", [
                { uci: "e2e4", score: best },
                { uci: "a2a3", score },
            ]),
        ).toBe(loss);
    });
});
