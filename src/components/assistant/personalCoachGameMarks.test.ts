import { describe, expect, test } from "vitest";
import { withoutGameMarks } from "./personalCoachGameMarks";

describe("withoutGameMarks (step 9)", () => {
    test("removes complete game marks and keeps every other bracket", () => {
        expect(
            withoutGameMarks("Lost to Elena [[game:0123456789ab]] and [[game:x]], play [[Nf3]]."),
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
            expect(withoutGameMarks(`Lost to Elena ${started}`)).toBe("Lost to Elena ");
        }
    });

    test("keeps what can no longer become a game mark", () => {
        expect(withoutGameMarks("Play [[Nf")).toBe("Play [[Nf");
        expect(withoutGameMarks("A [[gap]] here")).toBe("A [[gap]] here");
        expect(withoutGameMarks("[[game:0123456789abc")).toBe("[[game:0123456789abc");
        expect(withoutGameMarks("Open [ bracket")).toBe("Open [ bracket");
    });

    test("leaves a web address and a Markdown link as they are written", () => {
        const text = "See https://lichess.org/abc and [game](https://lichess.org/abc).";
        expect(withoutGameMarks(text)).toBe(text);
    });
});
