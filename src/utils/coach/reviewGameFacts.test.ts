import { describe, expect, test } from "vitest";
import { MAX_GAME_RATING, reviewGameFacts } from "./reviewGameFacts";

const platformOf = (site: string) => reviewGameFacts({ site }, "white").platform;

describe("reviewGameFacts", () => {
    test("keeps integer ratings from 1 to MAX_GAME_RATING and maps everything else to null", () => {
        const facts = (
            white_elo: number | null | undefined,
            black_elo: number | null | undefined,
        ) => reviewGameFacts({ white_elo, black_elo, site: "" }, "white");
        expect(facts(1, MAX_GAME_RATING)).toMatchObject({ userRating: 1, opponentRating: 4000 });
        expect(facts(0, MAX_GAME_RATING + 1)).toMatchObject({
            userRating: null,
            opponentRating: null,
        });
        expect(facts(-5, 1850.5)).toMatchObject({ userRating: null, opponentRating: null });
        expect(facts(null, undefined)).toMatchObject({ userRating: null, opponentRating: null });
        expect(facts(Number.NaN, Number.POSITIVE_INFINITY)).toMatchObject({
            userRating: null,
            opponentRating: null,
        });
    });

    test("assigns the ratings by the player's side", () => {
        const game = { white_elo: 1850, black_elo: 2010, site: "" };
        expect(reviewGameFacts(game, "white")).toMatchObject({
            userRating: 1850,
            opponentRating: 2010,
        });
        expect(reviewGameFacts(game, "black")).toMatchObject({
            userRating: 2010,
            opponentRating: 1850,
        });
    });

    test("derives one of three closed platforms from Site", () => {
        expect(platformOf("https://lichess.org/abcd1234")).toBe("lichess");
        expect(platformOf("  HTTPS://LICHESS.ORG/abcd  ")).toBe("lichess");
        expect(platformOf("Chess.com")).toBe("chesscom");
        expect(platformOf("Chess.com INT blitz")).toBe("chesscom");
        expect(platformOf("https://www.chess.com/game/live/123")).toBe("chesscom");
        expect(platformOf("")).toBe("other");
        expect(platformOf("Berlin GER")).toBe("other");
        expect(platformOf("notchess.com")).toBe("other");
    });

    test("an over-the-board tournament relayed by Lichess or Chess.com is not an online game", () => {
        expect(platformOf("https://lichess.org/broadcast/open/round-1/e9EUk35H/Hr1e4YLg")).toBe(
            "other",
        );
        expect(platformOf("https://lichess.org/study/AbCdEfGh/HgFeDcBa")).toBe("other");
        expect(platformOf("https://lichess.org")).toBe("other");
        expect(platformOf("https://www.chess.com/events/open/03-02-04/A-B")).toBe("other");
    });
});
