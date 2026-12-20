import { describe, expect, test } from "vitest";
import { MAX_STARTED_MARK_CHARS, streamedSegments, withoutCoachMarks } from "./personalCoachMarks";

test("a repertoire mark shows nothing until the answer is finished", () => {
    expect(withoutCoachMarks("See chapter 5 [[rep:k3f9:5:17:x7q2]].")).toBe("See chapter 5 .");
    expect(streamedSegments("See chapter 5 [[rep:k3f9:5")).toEqual([
        { type: "text", text: "See chapter 5 " },
    ]);
});

describe("withoutCoachMarks (game marks: step 9; move marks)", () => {
    test("removes complete game marks and the brackets around everything else", () => {
        expect(
            withoutCoachMarks("Lost to Elena [[game:0123456789ab]] and [[game:x]], play [[Nf3]]."),
        ).toBe("Lost to Elena  and , play Nf3.");
    });

    test("removes a mark that is still being written at the very end", () => {
        for (const started of [
            "[[",
            "[[g",
            "[[ga",
            "[[gam",
            "[[game",
            "[[game:",
            "[[game:0123",
            "[[game:0123456789ab",
            "[[game:0123456789ab]",
        ]) {
            expect(withoutCoachMarks(`Lost to Elena ${started}`)).toBe("Lost to Elena ");
        }
    });

    test("hides a started alias-and-row game mark at the very end", () => {
        const alias = `d${"a".repeat(64)}`;
        for (const started of [
            "[[game:d",
            `[[game:${alias}`,
            `[[game:${alias}:`,
            `[[game:${alias}:57216`,
            `[[game:${alias}:57216]`,
        ]) {
            expect(withoutCoachMarks(`Open ${started}`)).toBe("Open ");
        }
        expect(withoutCoachMarks(`See [[game:${alias}:57216]] now`)).toBe("See  now");
    });

    test("hides a puzzle mark, complete or started", () => {
        expect(withoutCoachMarks("Look at #7 [[puzzle:run-1:4]] again")).toBe("Look at #7  again");
        expect(withoutCoachMarks("Look at #7 [[puzzle:run-1")).toBe("Look at #7 ");
    });

    test("keeps what can no longer become a mark", () => {
        expect(withoutCoachMarks("Play [[Nf")).toBe("Play ");
        expect(withoutCoachMarks("Play [")).toBe("Play ");
        expect(withoutCoachMarks("Play [[Nf3\nand more")).toBe("Play [[Nf3\nand more");
        expect(withoutCoachMarks("First [[open\nThen [[e4")).toBe("First [[open\nThen ");
        const tooLong = `[[${"x".repeat(MAX_STARTED_MARK_CHARS)}`;
        expect(withoutCoachMarks(tooLong)).toBe(tooLong);
        expect(withoutCoachMarks("Open [ bracket")).toBe("Open [ bracket");
    });

    test("leaves a web address and a Markdown link as they are written", () => {
        const text = "See https://lichess.org/abc and [game](https://lichess.org/abc).";
        expect(withoutCoachMarks(text)).toBe(text);
    });

    test("shows a complete move mark as the move it names", () => {
        expect(
            withoutCoachMarks("Your [[move:19...hxg5]] and [[move: 36.Rh7+ ]] decided it."),
        ).toBe("Your 19...hxg5 and 36.Rh7+ decided it.");
    });

    test("a move or line of another game shows without that game's identifier", () => {
        expect(
            withoutCoachMarks(
                "There [[move:0123456789ab:19...hxg5]], [[move:d98bbfc:57216:24.Qe2]], " +
                    "[[at:123456789012:25... Qxd4 | Bxf4]] and [[move:19...e:d5]].",
            ),
        ).toBe("There 19...hxg5, 24.Qe2, 25... Qxd4 Bxf4 and 19...e:d5.");
    });

    test("hides a move mark that is still being written at the very end", () => {
        for (const started of [
            "[[m",
            "[[mo",
            "[[mov",
            "[[move",
            "[[move:",
            "[[move:19...h",
            "[[move:19...hxg5]",
        ]) {
            expect(withoutCoachMarks(`Then ${started}`)).toBe("Then ");
        }
        expect(withoutCoachMarks("A [[mate]] here")).toBe("A mate here");
    });
});

describe("streamedSegments (f-20261215-16)", () => {
    const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const line = (...san: string[]) => ({ type: "line", san, uci: [], startFen: null });
    const text = (value: string) => ({ type: "text", text: value });

    test("a closed legal line is a line, read as the native check reads it", () => {
        expect(
            streamedSegments("Play [[1. e4 e5 2.Nf3! Nc6 3. Bc4 Nf6 4.0-0]] now.\nOr [[d4", START),
        ).toEqual([
            text("Play "),
            line("e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "O-O"),
            text(" now.\nOr "),
        ]);
    });

    test("an illegal line, a bracket without moves and a line without a board are words", () => {
        expect(streamedSegments("Try [[e4 e4]] or [[1.]].", START)).toEqual([
            text("Try e4 e4 or 1.."),
        ]);
        expect(streamedSegments("Play [[e4]].")).toEqual([text("Play e4.")]);
    });

    test("a line longer than the native check takes is words", () => {
        const shuffle = "Nf3 Nf6 Ng1 Ng8 ".repeat(10).trim();
        expect(streamedSegments(`[[${shuffle}]]`, START)[0].type).toBe("line");
        expect(streamedSegments(`[[${shuffle} Nf3]]`, START)).toEqual([text(`${shuffle} Nf3`)]);
    });

    test("a line from another moment of the game is its words until the answer is checked", () => {
        expect(
            streamedSegments(
                "Better [[at:25... Qxd4 Rxd4 | Bxf4  Nxf4]] than [[at:12. Nd5]], or [[at:13... Q",
                START,
            ),
        ).toEqual([text("Better 25... Qxd4 Rxd4 Bxf4 Nxf4 than 12. Nd5, or ")]);
        expect(withoutCoachMarks("Try [[at:1. e4]].")).toBe("Try 1. e4.");
    });

    test("lines beyond an answer's bound are words", () => {
        const segments = streamedSegments("[[e4]] ".repeat(82), START);
        expect(segments.filter((segment) => segment.type === "line")).toHaveLength(80);
        expect(segments.at(-1)).toEqual(text(" e4 e4 "));
    });
});
