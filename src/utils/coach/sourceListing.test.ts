import { describe, expect, test } from "vitest";
import type { DatabaseHandle, GameListQuery, NormalizedGame } from "@/bindings";
import { isCertainlyGone, listOwnGames, walkSourceListing } from "./sourceListing";

const DATABASE: DatabaseHandle = { id: { id: "db" }, kind: "database" };

/** Lists games with these dates, two at a time; a `null` in `rows` cannot be read. */
async function coverageOf(rows: (string | null)[], maxGames = 5_000) {
    const games = rows.map((date, index) =>
        date === null
            ? null
            : ({ id: index + 1, white: "A", black: "B", date, moves: "" } as NormalizedGame),
    );
    const listing = await listOwnGames(
        DATABASE,
        {
            getGames: async (_database, { options }) => {
                const start = (options!.page! - 1) * options!.pageSize!;
                const data = games.slice(start, start + options!.pageSize!);
                if (data.includes(null)) throw new Error("unreadable row");
                return { data: data as NormalizedGame[], count: null };
            },
        },
        new Set(["felix"]),
        { pageSize: 2, maxGames },
    );
    return listing.status === "ok" ? listing.coverage : listing.status;
}

describe("what a listing says about the games it does not hold", () => {
    test("a game is certainly gone after a full listing, or when it is newer than the reached date", () => {
        const day = "20261101";
        expect(isCertainlyGone({ kind: "full" }, day)).toBe(true);
        expect(isCertainlyGone({ kind: "newerThan", dateKey: "20261031" }, day)).toBe(true);
        expect(isCertainlyGone({ kind: "newerThan", dateKey: day }, day)).toBe(false);
        expect(isCertainlyGone({ kind: "newerThan", dateKey: "20261102" }, day)).toBe(false);
        expect(isCertainlyGone({ kind: "unknown" }, day)).toBe(false);
    });

    test.each([
        [
            "every game was read",
            ["2026.11.02", "2026.11.01", "????.??.??"],
            5_000,
            { kind: "full" },
        ],
        [
            "it stopped at a date, of any player's game",
            ["2026.11.02", "2026.11.01", "2026.10.01"],
            2,
            { kind: "newerThan", dateKey: "20261101" },
        ],
        [
            "an undated game moves no bound",
            ["2026.11.02", "????.??.??", "????.??.??"],
            2,
            { kind: "newerThan", dateKey: "20261102" },
        ],
        ["no date was reached", ["????.??.??", "", ""], 2, { kind: "unknown" }],
        [
            "a game could not be read",
            ["2026.11.02", null, "2026.10.01"],
            5_000,
            { kind: "unknown" },
        ],
        [
            "a game could not be read before the bound",
            ["2026.11.02", null, "2026.10.01", "2026.09.01"],
            2,
            { kind: "unknown" },
        ],
    ] as const)("%s", async (_label, rows, maxGames, coverage) => {
        expect(await coverageOf([...rows], maxGames)).toEqual(coverage);
    });
});

test("a day limits the pages and the reading game by game after a page that fails", async () => {
    const queries: GameListQuery[] = [];
    const outcome = await walkSourceListing(
        DATABASE,
        {
            getGames: async (_database, query) => {
                queries.push(query);
                if (query.options?.page === 1) throw new Error("unreadable row");
                return { data: [], count: null };
            },
        },
        () => "continue",
        { day: "2026.11.01" },
    );
    // The source answered to its end: only the game cannot be read.
    expect(outcome).toMatchObject({ status: "failed", unreadableRows: 1, reachedEnd: true });
    expect(queries.map(({ options }) => options?.pageSize)).toEqual([100, 1, 1]);
    for (const { startDate, endDate } of queries) {
        expect([startDate, endDate]).toEqual(["2026.11.01", "2026.11.01"]);
    }
});
