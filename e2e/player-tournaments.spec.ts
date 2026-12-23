import { test, expect, databaseLayoutCommands, gameOpeningFixture } from "./fixtures";

// A player's tournaments from that player's side (feedback sheet row 21): the database player
// card's Tournaments tab with one row expanded, and the database's own Tournaments tab with its
// "You" and "Perf" columns for the user's own database.

const tournaments = [
    {
        id: 1,
        name: "First event",
        start_date: "2026.10.01",
        end_date: "2026.10.03",
        site: "Berlin International Chess Centre, Germany",
        games: 7,
        won: 4,
        drawn: 2,
        lost: 1,
        rated_won: 4,
        rated_drawn: 1,
        rated_lost: 1,
        player_elo: 1500,
        rated_opponent_elos: [1400, 1520, 1610, 1480, 1550, 1700],
    },
    {
        id: 2,
        name: "Rated Blitz tournament https://lichess.org/tournament/abcd1234",
        start_date: "2026.09.12",
        end_date: "2026.09.12",
        site: "https://lichess.org/abcd1234",
        games: 9,
        won: 5,
        drawn: 0,
        lost: 4,
        rated_won: 5,
        rated_drawn: 0,
        rated_lost: 4,
        player_elo: 1720,
        rated_opponent_elos: [1690, 1750, 1810, 1640, 1700, 1735, 1780, 1660, 1705],
    },
    {
        id: 3,
        name: "Club Championship 2025",
        start_date: "2025.03.01",
        end_date: "2025.04.20",
        site: "Berlin",
        games: 9,
        won: 6,
        drawn: 2,
        lost: 1,
        rated_won: 5,
        rated_drawn: 2,
        rated_lost: 1,
        player_elo: 1480,
        rated_opponent_elos: [1420, 1510, 1390, 1455, 1600, 1530, 1470, 1500],
    },
];

const [firstGame] = gameOpeningFixture.games;
const commands = {
    ...databaseLayoutCommands,
    get_games: {
        ...databaseLayoutCommands.get_games,
        result: { data: [{ ...firstGame, result: "1-0" }], count: 1 },
    },
    get_player_tournaments: { result: tournaments },
};

test("the player card's Tournaments tab lists the player's tournaments and expands one", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockScenario({ commands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const card = players.locator('[data-database-pane="preview"]');
    await card.getByRole("tab", { name: "Tournaments", exact: true }).click();

    const table = card.locator("[data-player-tournaments]");
    const rows = table.locator("tbody > tr");
    await expect(rows.first()).toContainText("First event");
    await expect(rows.first()).toContainText("5/7");
    await expect(rows.nth(1)).toContainText("Rated Blitz tournament");
    await expect(rows.nth(2)).toContainText("Club Championship 2025");
    // Names, sites and the date span are cut to one line; the full text is the tooltip.
    await expect(rows.first().locator('[data-tooltip="First event"]')).toBeVisible();
    await expect(
        rows.first().locator('[data-tooltip="Berlin International Chess Centre, Germany"]'),
    ).toBeVisible();
    const span = rows.first().locator('[data-tooltip="2026.10.01 – 10.03"]');
    await expect(span).toHaveText("2026.10.01");
    await expect(span).toHaveAttribute("aria-description", "2026.10.01 – 10.03");

    await rows.first().click();
    const games = table.locator("[data-player-tournament-games]");
    await expect(games).toContainText("First Black (1400)");
    await assertNoHorizontalOverflow();
    await expect(card).toHaveScreenshot("player-card-tournaments-expanded.png");
});

test("the database's Tournaments tab adds the user's own points and performance", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((fileName) => {
        localStorage.setItem(
            "own-games-identity",
            JSON.stringify({
                names: ["First White"],
                sources: [{ kind: "database", fileName }],
                excluded: [],
            }),
        );
    }, "opening.db3");
    await mockScenario({ commands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Tournaments", exact: true }).click();
    const tournaments = page.getByRole("tabpanel", { name: "Tournaments", exact: true });
    const table = tournaments.locator('[data-database-pane="table"]');
    await expect(table.getByRole("columnheader", { name: "You", exact: true })).toBeVisible();
    await expect(table.locator("tbody tr").first()).toContainText("5/7");
    // The added columns sit at the table's right end; the half-width pane scrolls to them.
    await table
        .locator(".mantine-ScrollArea-viewport")
        .first()
        .evaluate((viewport) => {
            viewport.scrollLeft = viewport.scrollWidth;
        });
    await expect(table).toHaveScreenshot("events-own-results.png");
});

// The cross table of a selected tournament: a player-by-player grid for a double round robin and
// one column per round for an open.

const candidates = [
    "Sindarov, Javokhir",
    "Giri, Anish",
    "Caruana, Fabiano",
    "Wei, Yi",
    "Nakamura, Hikaru",
    "Praggnanandhaa, Rameshbabu",
    "Bluebaum, Matthias",
    "Esipenko, Andrey",
];
const RESULTS = ["1-0", "1/2-1/2", "1/2-1/2", "0-1", "1/2-1/2"] as const;

function tournamentGame(
    id: number,
    players: readonly string[],
    white: number,
    black: number,
    round: number,
) {
    return {
        ...firstGame,
        id,
        white: players[white],
        white_id: white + 1,
        white_elo: 2800 - 10 * white,
        black: players[black],
        black_id: black + 1,
        black_elo: 2800 - 10 * black,
        date: `2026.10.${String(round).padStart(2, "0")}`,
        round: String(round),
        result: RESULTS[(id * 7 + white) % RESULTS.length],
    };
}

/** Circle method: in each of the `rounds`, every player meets one new opponent. */
function pairings(players: readonly string[], rounds: number) {
    const size = players.length;
    return Array.from({ length: rounds }, (_, index) => {
        const round = index % (size - 1);
        const order = [
            0,
            ...Array.from({ length: size - 1 }, (_v, i) => 1 + ((i + round) % (size - 1))),
        ];
        return Array.from({ length: size / 2 }, (_v, board) => {
            const pair = [order[board], order[size - 1 - board]];
            const [white, black] =
                (index + board + (index >= size - 1 ? 1 : 0)) % 2 ? pair : pair.reverse();
            return tournamentGame(1000 + index * size + board, players, white, black, index + 1);
        });
    }).flat();
}

const openPlayers = Array.from({ length: 40 }, (_, i) => `Player, Number ${i + 1}`);

for (const { name, games, columns, snapshot } of [
    {
        name: "a double round robin as a grid",
        games: pairings(candidates, 14),
        columns: ["Player", "Points", "1", "2", "3", "4", "5", "6", "7", "8", "SB", "Perf."],
        snapshot: "cross-table-round-robin.png",
    },
    {
        name: "an open by rounds",
        games: pairings(openPlayers, 9),
        columns: ["Player", "Points", "1", "2", "3", "4", "5", "6", "7", "8", "9", "Perf."],
        snapshot: "cross-table-open.png",
    },
]) {
    test(`the cross table shows ${name}`, async ({
        page,
        mockScenario,
        assertAccessible,
        assertNoHorizontalOverflow,
    }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await mockScenario({
            commands: {
                ...commands,
                get_games: { result: { data: games, count: games.length } },
                get_tournament_cross_table_games: { result: games },
                get_db_game: { databaseGames: games },
            },
        });
        await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
        await page.getByRole("tab", { name: "Tournaments", exact: true }).click();
        const panel = page.getByRole("tabpanel", { name: "Tournaments", exact: true });
        await panel.locator('[data-database-pane="table"] tbody tr').first().click();
        const card = panel.locator('[data-database-pane="preview"]');
        await card.getByRole("tab", { name: "Cross table", exact: true }).click();
        const table = card.getByRole("tabpanel", { name: "Cross table", exact: true });
        await expect(table.locator("thead th")).toHaveText(columns);
        await assertNoHorizontalOverflow();
        await assertAccessible();
        await expect(card).toHaveScreenshot(snapshot);

        // The player column stays in view while the results scroll under it.
        const player = table.locator("tbody tr").first().locator("td").first();
        const before = await player.boundingBox();
        const scrolled = await table
            .locator(".mantine-ScrollArea-viewport")
            .evaluate((viewport) => {
                viewport.scrollTo({ left: viewport.scrollWidth });
                return viewport.scrollLeft;
            });
        expect(scrolled).toBeGreaterThan(0);
        expect((await player.boundingBox())!.x).toBeCloseTo(before!.x, 0);
        await expect(card).toHaveScreenshot(snapshot.replace(".png", "-scrolled.png"));

        // A result opens its own game.
        const last = games.at(-1)!;
        await table
            .getByRole("button", { name: `${last.white} – ${last.black} · ${last.result}` })
            .first()
            .click();
        await expect(
            page.getByRole("tab", { name: `${last.white} - ${last.black}` }),
        ).toBeVisible();
    });
}
