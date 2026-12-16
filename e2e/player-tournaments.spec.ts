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
