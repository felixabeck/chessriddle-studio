import { describe, expect, test } from "vitest";
import type { BackgroundReviewSourceStatus } from "@/state/atoms/backgroundReviewState";
import { MAX_OWN_NAME_LENGTH } from "@/state/ownGamesIdentity";
import {
    collectNameSuggestions,
    MAX_OFFERED_SUGGESTIONS,
    MAX_TALLIED_NAMES,
    SUGGESTION_MIN_GAMES,
    UnmatchedNameTally,
} from "./nameSuggestion";

function tallyOf(games: readonly (readonly [string | null, string | null])[]): UnmatchedNameTally {
    const tally = new UnmatchedNameTally();
    for (const [white, black] of games) tally.addGame(white, black);
    return tally;
}

describe("UnmatchedNameTally", () => {
    test("a personal database names its owner, in the spelling seen first", () => {
        const tally = tallyOf([
            ["Beck, Felix", "Linseisen, Stefan"],
            ["Mayer, Anna", "Felix Beck"],
            ["  BECK ,Felix ", "Huber, Jonas"],
            ["Koch, Lena", "Wolf, Max"],
        ]);
        expect(tally.games).toBe(4);
        expect(tally.suggestion()).toEqual({ name: "Beck, Felix", games: 3 });
    });

    test("names the most frequent player wherever in the listing that player first appears", () => {
        // The first game is between two other players, tied at one game each until the owner's
        // games follow.
        const tally = tallyOf([
            ["Mayer, Anna", "Huber, Jonas"],
            ["Koch, Lena", "Beck, Felix"],
            ["Beck, Felix", "Wolf, Max"],
            ["Schmidt, Eva", "Beck, Felix"],
        ]);
        expect(tally.suggestion()).toEqual({ name: "Beck, Felix", games: 3 });
    });

    test("names nobody below the minimum number of games", () => {
        expect(SUGGESTION_MIN_GAMES).toBe(3);
        const games: [string, string][] = [
            ["Beck, Felix", "Linseisen, Stefan"],
            ["Beck, Felix", "Mayer, Anna"],
        ];
        expect(tallyOf(games).suggestion()).toBeNull();
        expect(tallyOf([...games, ["Huber, Jonas", "Beck, Felix"]]).suggestion()).toEqual({
            name: "Beck, Felix",
            games: 3,
        });
    });

    test("names nobody when the most frequent player is in fewer than half of the games", () => {
        const others = (count: number): [string, string][] =>
            Array.from({ length: count }, (_, index) => [`White ${index}`, `Black ${index}`]);
        const owner: [string, string][] = [
            ["Beck, Felix", "A"],
            ["Beck, Felix", "B"],
            ["Beck, Felix", "C"],
        ];
        // 3 of 6 is half: named. 3 of 7 is less: a reference database names nobody.
        expect(tallyOf([...owner, ...others(3)]).suggestion()).toEqual({
            name: "Beck, Felix",
            games: 3,
        });
        expect(tallyOf([...owner, ...others(4)]).suggestion()).toBeNull();
    });

    test("names nobody when two players are equally frequent", () => {
        expect(
            tallyOf([
                ["Beck, Felix", "Linseisen, Stefan"],
                ["Linseisen, Stefan", "Beck, Felix"],
                ["Beck, Felix", "Linseisen, Stefan"],
            ]).suggestion(),
        ).toBeNull();
    });

    test("counts a player once per game, whichever spelling each side carries", () => {
        const tally = tallyOf([
            ["Beck, Felix", "Felix Beck"],
            ["Felix Beck", "Mayer, Anna"],
            ["Huber, Jonas", "Beck, Felix"],
        ]);
        expect(tally.suggestion()).toEqual({ name: "Beck, Felix", games: 3 });
    });

    test.each([["?"], ["Unknown"], [""], [null], ["x".repeat(MAX_OWN_NAME_LENGTH + 1)]])(
        "never names a placeholder or a name too long to add (%j)",
        (name) => {
            const tally = tallyOf([
                [name, "Mayer, Anna"],
                [name, "Huber, Jonas"],
                ["Koch, Lena", name],
            ]);
            expect(tally.games).toBe(3);
            expect(tally.suggestion()).toBeNull();
        },
    );

    test("holds a bounded number of names: once full, only names already held keep counting", () => {
        const tally = new UnmatchedNameTally();
        tally.addGame("Beck, Felix", "First Opponent");
        for (let index = 0; tally.games < MAX_TALLIED_NAMES / 2; index++) {
            tally.addGame(`White ${index}`, `Black ${index}`);
        }
        // The tally is full now (2 + 510 names). A newcomer is not held, however often it plays.
        for (let index = 0; index < MAX_TALLIED_NAMES; index++) {
            tally.addGame("Late Comer", `Late Opponent ${index}`);
        }
        expect(tally.suggestion()).toBeNull();

        // The owner was held from the first game and keeps counting.
        const before = tally.games;
        for (let index = 0; index < before; index++) {
            tally.addGame("Felix Beck", `Later Opponent ${index}`);
        }
        expect(tally.games).toBe(before * 2);
        expect(tally.suggestion()).toEqual({ name: "Beck, Felix", games: before + 1 });
    });
});

describe("collectNameSuggestions", () => {
    const ok = (
        unmatchedGames: number,
        name?: string,
        games = 0,
    ): BackgroundReviewSourceStatus => ({
        kind: "ok",
        unreadableRows: 0,
        unmatchedGames,
        ...(name === undefined ? {} : { nameSuggestion: { name, games } }),
    });

    test("offers one entry per player, the most frequent first, at most two", () => {
        expect(MAX_OFFERED_SUGGESTIONS).toBe(2);
        const suggestions = collectNameSuggestions(
            {
                "database:a.db3": ok(10, "Mayer, Anna", 6),
                "database:b.db3": ok(120, "Beck, Felix", 120),
                "database:c.db3": ok(8, "Felix Beck", 5),
                "database:d.db3": ok(4, "Huber, Jonas", 3),
                "database:e.db3": ok(900),
                "database:f.db3": { kind: "failed", code: "storage", unreadableRows: 0 },
                "database:g.db3": { kind: "missing" },
            },
            new Set(),
        );
        expect(suggestions).toEqual([
            { name: "Beck, Felix", games: 125 },
            { name: "Mayer, Anna", games: 6 },
        ]);
    });

    test("leaves out a name the user already has, in either spelling", () => {
        const statuses = { "database:b.db3": ok(120, "Beck, Felix", 120) };
        expect(collectNameSuggestions(statuses, new Set(["felix beck"]))).toEqual([]);
        expect(collectNameSuggestions(statuses, new Set(["someone else"]))).toHaveLength(1);
    });
});
