import { describe, expect, test } from "vitest";
import { getBoardState } from "@/utils/treeReducer";
import { getTranspositionChoices } from "./transpositionChoices";
import type { FileChapterOccurrence, OpenMoveLine } from "./transpositionTarget";

const START_KEY = getBoardState("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");

describe("getTranspositionChoices", () => {
    const move: OpenMoveLine = {
        path: [0, 0, 0],
        rootKey: START_KEY,
        moveOrder: "e4 e5 Nf3",
        chapter: 1,
    };
    const game = (
        chapter: number,
        moveOrder: string,
        overrides?: Partial<FileChapterOccurrence>,
    ): FileChapterOccurrence => ({
        chapter,
        chapterName: `Game ${chapter}`,
        path: [0, 0, 0],
        hasContinuation: true,
        rootKey: START_KEY,
        moveOrder,
        color: "white",
        ...overrides,
    });
    const OTHER = "Nf3 e5 e4";
    const SAME = "e4 e5 Nf3";
    const chapters = (games?: { chapter: number }[]) => games?.map(({ chapter }) => chapter);

    test("lists every other game once, transpositions apart from the same moves, by game number", () => {
        const choices = getTranspositionChoices(
            move,
            [],
            [game(5, OTHER), game(4, SAME), game(1, OTHER), game(0, SAME), game(2, OTHER)],
        );
        expect(chapters(choices?.otherOrder)).toEqual([2, 5]);
        expect(chapters(choices?.sameMoves)).toEqual([0, 4]);
        expect(choices?.openPath).toBeUndefined();
    });

    test("a game holding the position twice shows once: a transposition first, then one that goes on", () => {
        const choices = getTranspositionChoices(
            move,
            [],
            [
                game(2, SAME, { path: [0] }),
                game(2, OTHER, { path: [1], hasContinuation: false }),
                game(2, OTHER, { path: [2] }),
                game(3, SAME),
            ],
        );
        expect(choices?.otherOrder.map(({ chapter, path }) => [chapter, path])).toEqual([[2, [2]]]);
        expect(chapters(choices?.sameMoves)).toEqual([3]);
    });

    test("a single place to go needs no list, one more in the open game does", () => {
        expect(getTranspositionChoices(move, [], [game(2, OTHER)])).toBeUndefined();
        const choices = getTranspositionChoices(
            move,
            [
                { path: [0, 0, 0], hasContinuation: true },
                { path: [1, 0, 0], hasContinuation: false },
            ],
            [game(2, OTHER)],
        );
        expect(choices?.openPath).toEqual([1, 0, 0]);
        expect(chapters(choices?.otherOrder)).toEqual([2]);
    });

    test("a transposition only within the open game stays a jump, whatever games share its moves", () => {
        expect(
            getTranspositionChoices(
                move,
                [{ path: [1, 0, 0], hasContinuation: true }],
                [game(2, SAME), game(3, SAME)],
            ),
        ).toBeUndefined();
        expect(
            getTranspositionChoices({ ...move, path: [] }, [], [game(2, OTHER), game(3, OTHER)]),
        ).toBeUndefined();
    });
});
