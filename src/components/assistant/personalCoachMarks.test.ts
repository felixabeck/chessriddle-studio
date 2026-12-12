import { describe, expect, test } from "vitest";
import { MAX_ALIAS_AND_ROW_CHARS, withoutCoachMarks } from "./personalCoachMarks";

describe("withoutCoachMarks (game marks: step 9; move marks)", () => {
    test("removes complete game marks and keeps every other bracket", () => {
        expect(
            withoutCoachMarks("Lost to Elena [[game:0123456789ab]] and [[game:x]], play [[Nf3]]."),
        ).toBe("Lost to Elena  and , play [[Nf3]].");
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

    test("keeps what can no longer become a game mark", () => {
        expect(withoutCoachMarks("Play [[Nf")).toBe("Play [[Nf");
        expect(withoutCoachMarks("A [[gap]] here")).toBe("A [[gap]] here");
        const tooLong = `[[game:${"x".repeat(MAX_ALIAS_AND_ROW_CHARS + 1)}`;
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
        expect(withoutCoachMarks("A [[mate]] here")).toBe("A [[mate]] here");
    });
});
