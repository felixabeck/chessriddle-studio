import { describe, expect, test } from "vitest";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import { listOwnGames } from "./sourceListing";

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
