import { describe, expect, test } from "vitest";
import type { PersonalSegment } from "@/bindings";
import {
    MAX_STARTED_MARK_CHARS,
    stoppedSegments,
    streamedSegments,
    withoutCoachMarks,
} from "./personalCoachMarks";

test("a repertoire mark shows nothing until it is resolved", () => {
    expect(withoutCoachMarks("See chapter 5 [[rep:k3f9:5:17:x7q2]].")).toBe("See chapter 5 .");
    expect(streamedSegments("See chapter 5 [[rep:k3f9:5")).toEqual([
        { type: "text", text: "See chapter 5 " },
    ]);
});

test("a Studio mark shows nothing until it is resolved, also in a stopped answer", () => {
    expect(withoutCoachMarks("Open [[studio:setting:board-image]].")).toBe("Open .");
    expect(streamedSegments("Open [[studio:page:library]], then")).toEqual([
        { type: "text", text: "Open , then" },
    ]);
    const library: PersonalSegment = {
        type: "studio",
        link: { target: "page:library", label: "Library", draft: null },
    };
    const marks = new Map([["studio:page:library", library]]);
    const shown = [{ type: "text", text: "Open " }, library, { type: "text", text: ", then" }];
    expect(streamedSegments("Open [[studio:page:library]], then", marks)).toEqual(shown);
    expect(stoppedSegments("Open [[studio:page:library]], then", marks)).toEqual(shown);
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

describe("streamedSegments", () => {
    const text = (value: string): PersonalSegment => ({ type: "text", text: value });
    const line: PersonalSegment = {
        type: "line",
        san: ["c5", "Nf3"],
        uci: ["c7c5", "g1f3"],
        startFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    };
    const move: PersonalSegment = {
        type: "gameMove",
        halfMoves: 1,
        san: "e4",
        startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    };
    const marks = new Map<string, PersonalSegment>([
        ["at:1... c5 Nf3", line],
        ["move:1.e4", move],
    ]);

    test("a resolved mark is what it became, at every place it stands", () => {
        expect(
            streamedSegments(
                "Try [[at:1... c5 Nf3]] after [[move:1.e4]].\n[[at:1... c5 Nf3]]",
                marks,
            ),
        ).toEqual([text("Try "), line, text(" after "), move, text(".\n"), line]);
    });

    test("a mark that is not resolved is its words, and one still being written is hidden", () => {
        expect(
            streamedSegments(
                "Better [[at:25... Qxd4 Rxd4 | Bxf4  Nxf4]] than [[Nd5]], or [[at:1... c5 N",
                marks,
            ),
        ).toEqual([text("Better 25... Qxd4 Rxd4 Bxf4 Nxf4 than Nd5, or ")]);
        expect(withoutCoachMarks("Try [[at:1. e4]].")).toBe("Try 1. e4.");
    });

    test("the emphasis right around a move goes, as in the finished answer", () => {
        expect(streamedSegments("**[[move:1.e4]]** or *[[move:1.e4]]*!", marks)).toEqual([
            move,
            text(" or "),
            move,
            text("!"),
        ]);
        expect(streamedSegments("**Play [[move:1.e4]]** now", marks)).toEqual([
            text("**Play "),
            move,
            text("** now"),
        ]);
        expect(streamedSegments("**[[at:1... c5 Nf3]]** now", marks)).toEqual([
            text("**"),
            line,
            text("** now"),
        ]);
    });

    test("an answer that ended early keeps its resolved marks, and only its text without any", () => {
        expect(stoppedSegments("Play [[move:1.e4]] and [[at:1", marks)).toEqual([
            text("Play "),
            move,
            text(" and "),
        ]);
        expect(stoppedSegments("Play [[move:1.d4]]", marks)).toBeUndefined();
        expect(stoppedSegments("Play [[move:1.e4]]", undefined)).toBeUndefined();
    });
});
