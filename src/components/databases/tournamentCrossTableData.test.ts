import { expect, test } from "vitest";
import type { CrossTableGame } from "@/bindings";
import { buildCrossTable, type CrossTableRow } from "./tournamentCrossTableData";

let nextId = 1;
const ids = new Map<string, number>();
const idOf = (name: string) => {
    if (!ids.has(name)) ids.set(name, ids.size + 1);
    return ids.get(name)!;
};

function game(
    white: string,
    black: string,
    result: CrossTableGame["result"],
    extra: Partial<CrossTableGame> = {},
): CrossTableGame {
    return {
        id: nextId++,
        white,
        black,
        white_id: idOf(white),
        black_id: idOf(black),
        result,
        ...extra,
    } as CrossTableGame;
}

const draw = "1/2-1/2";
const names = (rows: readonly CrossTableRow[]) => rows.map((row) => row.name);
const cell = (row: CrossTableRow, key: string | number) =>
    (row.cells.get(String(key)) ?? []).map(({ score, white }) => [score, white ? "w" : "b"]);

test("a double round robin is a grid with each result from the row player's side", () => {
    const { layout, columns, rows } = buildCrossTable([
        game("B", "A", draw, { date: "2026.04.05", round: "4" }),
        game("A", "B", "1-0", { date: "2026.04.01", round: "1" }),
        game("B", "C", "1-0", { date: "2026.04.02", round: "2" }),
        game("C", "A", "0-1", { date: "2026.04.03", round: "3" }),
    ]);
    expect(layout).toBe("grid");
    expect(names(rows)).toEqual(["A", "B", "C"]);
    expect(columns).toEqual(
        rows.map(({ playerId }, index) => ({ key: String(playerId), label: String(index + 1) })),
    );
    const [a, b, c] = rows;
    // In playing order, not in database order.
    expect(cell(a, b.playerId)).toEqual([
        [1, "w"],
        [0.5, "b"],
    ]);
    expect(cell(b, a.playerId)).toEqual([
        [0, "b"],
        [0.5, "w"],
    ]);
    expect(cell(c, a.playerId)).toEqual([[0, "w"]]);
    expect(cell(a, a.playerId)).toEqual([]);
    expect([a.points, a.scoredGames, b.points, c.points]).toEqual([2.5, 3, 1.5, 0]);
});

test("equal points in a grid are ranked by Sonneborn-Berger", () => {
    // Al and Zed have 2 points each; Zed beat the stronger opponents.
    const { rows } = buildCrossTable([
        game("Zed", "Al", "1-0"),
        game("Zed", "Mid", "1-0"),
        game("Zed", "Low", "0-1"),
        game("Al", "Mid", "1-0"),
        game("Al", "Low", "1-0"),
        game("Mid", "Low", "1-0"),
    ]);
    expect(names(rows)).toEqual(["Zed", "Al", "Low", "Mid"]);
    expect(rows.map((row) => [row.points, row.sonnebornBerger])).toEqual([
        [2, 3],
        [2, 2],
        [1, 2],
        [1, 1],
    ]);
});

test("an open has one column per round and ranks equal points by performance", () => {
    const rated = (white: number, black: number, round: string) => ({
        white_elo: white,
        black_elo: black,
        round,
    });
    const { layout, columns, rows } = buildCrossTable([
        game("P1", "P2", "1-0", rated(2000, 1500, "1.1")),
        game("P3", "P4", "1-0", rated(2100, 2300, "1.2")),
        game("P5", "P6", draw, rated(1900, 1900, "1.3")),
        game("P7", "P8", draw, rated(1800, 1800, "1.4")),
        game("P3", "P1", draw, rated(2100, 2000, "10.1")),
        game("P5", "P7", draw, rated(1900, 1800, "2.1")),
    ]);
    expect(layout).toBe("rounds");
    // Numeric order: round 10 after round 2. "1.2" is a board of round 1.
    expect(columns.map(({ label }) => label)).toEqual(["1", "2", "10"]);
    expect(names(rows).slice(0, 2)).toEqual(["P3", "P1"]);
    expect(rows[0].performance).toBeGreaterThan(rows[1].performance!);
    expect(rows[1].cells.get("10")![0].opponentId).toBe(rows[0].playerId);
    expect(cell(rows[1], "10")).toEqual([[0.5, "b"]]);
    expect(rows[1].cells.has("2")).toBe(false);
});

test("a game without a round number keeps its own column at the end", () => {
    const { columns, rows } = buildCrossTable([
        game("Q1", "Q2", "1-0", { round: "1" }),
        game("Q3", "Q4", "1-0", { round: "?" }),
        game("Q5", "Q6", "1-0", { round: "1" }),
    ]);
    expect(columns.map(({ label }) => label)).toEqual(["1", "?"]);
    expect(cell(rows.find((row) => row.name === "Q4")!, "?")).toEqual([[0, "b"]]);
});

test("a match has one column per game for both players", () => {
    const { layout, columns, rows } = buildCrossTable([
        game("M1", "M2", draw, { round: "1" }),
        game("M2", "M1", "1-0", { round: "2" }),
        game("M1", "M2", "*", { round: "3" }),
    ]);
    expect(layout).toBe("match");
    expect(columns.map(({ label }) => label)).toEqual(["1", "2", "3"]);
    expect(names(rows)).toEqual(["M2", "M1"]);
    expect(columns.map(({ key }) => cell(rows[0], key)[0])).toEqual([
        [0.5, "b"],
        [1, "w"],
        [null, "b"],
    ]);
    // The unfinished game counts neither as a point nor as a scored game.
    expect([rows[0].points, rows[0].scoredGames]).toEqual([1.5, 2]);
});

test("a pool without rounds, or with too many games, shows standings only", () => {
    const pool = ["R1", "R2", "R3", "R4", "R5"].map((opponent) => game("Me", opponent, "1-0"));
    expect(buildCrossTable(pool)).toMatchObject({ layout: "standings", columns: [] });
    const longMatch = Array.from({ length: 61 }, () => game("L1", "L2", draw));
    const { layout, rows } = buildCrossTable(longMatch);
    expect(layout).toBe("standings");
    expect(rows[0].points).toBe(30.5);
    // Nine games of one round do not fit a cell.
    const arena = Array.from({ length: 9 }, (_, i) => game("Me", `S${i}`, "1-0", { round: "1" }));
    expect(buildCrossTable(arena).layout).toBe("standings");
    expect(buildCrossTable(arena.slice(1)).layout).toBe("rounds");
});

test("ratings: 0 is unrated, the first known one is shown, performance uses rated opponents", () => {
    const { rows } = buildCrossTable([
        game("E1", "E2", "1-0", { white_elo: 0, black_elo: 0, date: "2026.01.01" }),
        game("E1", "E2", draw, { white_elo: 2400, black_elo: 2500, date: "2026.01.02" }),
        game("E1", "E2", draw, { white_elo: 2450, black_elo: 2500, date: "2026.01.03" }),
    ]);
    expect(rows[0]).toMatchObject({ name: "E1", elo: 2400, performance: 2500 });
});

test("a game between two unnamed players counts once", () => {
    const { rows } = buildCrossTable([game("?", "?", "1-0")]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ points: 1, scoredGames: 1, sonnebornBerger: 0 });
});

test("no games give an empty table", () => {
    expect(buildCrossTable([])).toEqual({ layout: "standings", columns: [], rows: [] });
});

test("a match keeps both players' results in one column when a game has no opponent", () => {
    const { columns, rows } = buildCrossTable([
        game("?", "?", draw, { round: "1" }),
        game("N1", "?", "1-0", { round: "2" }),
    ]);
    const named = rows.find((row) => row.name === "N1")!;
    const unnamed = rows.find((row) => row.name === "?")!;
    expect(columns.map(({ key }) => [cell(named, key), cell(unnamed, key)])).toEqual([
        [[], [[0.5, "w"]]],
        [[[1, "w"]], [[0, "b"]]],
    ]);
});

test("a grid needs half of all pairings", () => {
    // Four players have six pairings.
    const three = [game("G1", "G2", draw), game("G1", "G3", draw), game("G1", "G4", draw)];
    expect(buildCrossTable(three).layout).toBe("grid");
    const withFifth = [...three, game("G1", "G5", draw)].map((entry) => ({ ...entry, round: "1" }));
    expect(buildCrossTable(withFifth).layout).toBe("rounds");
});

test("a round robin with more than 60 players has no grid", () => {
    const roundRobin = (players: number) =>
        Array.from({ length: players }, (_, i) =>
            Array.from({ length: i }, (_v, j) => game(`T${i}`, `T${j}`, draw)),
        ).flat();
    expect(buildCrossTable(roundRobin(60)).layout).toBe("grid");
    expect(buildCrossTable(roundRobin(61)).layout).toBe("standings");
});

test("a round robin that does not fit a grid ranks ties by the performance it shows", () => {
    // U1 and U2 have equal points. U1 has the higher Sonneborn-Berger score, U2 the higher
    // performance. Nine games of one pairing do not fit a cell, so the rounds are shown.
    const games = Array.from({ length: 9 }, (_, index) => [
        game("U1", "U3", index < 5 ? "1-0" : "0-1", {
            white_elo: 2000,
            black_elo: 1500,
            round: String(index + 1),
        }),
        game("U2", "U4", index < 5 ? "1-0" : "0-1", {
            white_elo: 2000,
            black_elo: 2500,
            round: String(index + 1),
        }),
    ]).flat();
    games.push(game("U3", "U4", "1-0", { white_elo: 1500, black_elo: 2500, round: "10" }));
    const { layout, rows } = buildCrossTable(games);
    const [u1, u2] = ["U1", "U2"].map((name) => rows.find((row) => row.name === name)!);
    expect(layout).toBe("rounds");
    expect(u1.points).toBe(u2.points);
    expect(u1.sonnebornBerger).toBeGreaterThan(u2.sonnebornBerger);
    expect(u2.rank).toBeLessThan(u1.rank);
});

test("more than 60 rounds show standings only", () => {
    const rounds = (count: number) =>
        Array.from({ length: count }, (_, i) =>
            game(`V${i % 8}`, `V${(i % 8) + 8}`, draw, { round: String(i + 1) }),
        );
    expect(buildCrossTable(rounds(60)).layout).toBe("rounds");
    expect(buildCrossTable(rounds(61)).layout).toBe("standings");
});

test("games of one day are ordered by round, then by their place in the database", () => {
    const date = "2026.02.01";
    const late = game("W1", "W2", "1-0", { date, round: "10" });
    const early = game("W1", "W2", draw, { date, round: "2" });
    const first = game("W1", "W2", "0-1", { date, round: "1" });
    const second = game("W1", "W2", "*", { date, round: "1" });
    expect(buildCrossTable([late, second, early, first]).columns.map(({ key }) => key)).toEqual(
        [first, second, early, late].map(({ id }) => String(id)),
    );
});

test("outside a grid an unrated player follows a rated one on equal points, then the name counts", () => {
    const { rows } = buildCrossTable([
        game("Yan", "Z1", "1-0", { round: "1" }),
        game("Abe", "Z2", "1-0", { round: "1" }),
        game("Zoe", "Z3", "1-0", { round: "1", white_elo: 1500, black_elo: 1500 }),
    ]);
    expect(names(rows).slice(0, 3)).toEqual(["Zoe", "Abe", "Yan"]);
});
