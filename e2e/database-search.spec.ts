import { test, expect, databaseLayoutCommands, gameOpeningFixture } from "./fixtures";

// Searching a database's games (feedback sheet row 23): the tournament filter among the extra
// filters, the marker on the collapsed More-options button, "Show in game list" on a tournament
// card, and "Search by position", which opens a board with the database's position search.

const editions = [
    {
        id: 1,
        name: "First event",
        start_date: "2026.10.01",
        end_date: "2026.10.03",
        site: "Berlin",
        player_count: 4,
        game_count: 2,
        avg_elo: 1750,
        year: 2026,
    },
    {
        id: 2,
        name: "First event",
        start_date: "2025.10.02",
        end_date: "2025.10.04",
        site: "Berlin",
        player_count: 6,
        game_count: 9,
        avg_elo: 1700,
        year: 2025,
    },
    {
        id: 3,
        name: "First event blitz",
        start_date: null,
        end_date: null,
        site: null,
        player_count: 8,
        game_count: 20,
        avg_elo: null,
        year: 0,
    },
];

/** The search area above the table: the first child of the table pane. */
function searchArea(games: import("@playwright/test").Locator) {
    return games.locator('[data-database-pane="table"]').locator("xpath=./div[1]");
}

const commands = {
    ...databaseLayoutCommands,
    get_tournaments: { result: { data: editions, count: editions.length } },
};

test("the tournament filter offers each edition by year and marks the collapsed filters", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({ commands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    const moreOptions = games.getByRole("button", { name: "More options", exact: true });
    await moreOptions.click();

    const field = games.getByRole("textbox", { name: "Tournament", exact: true });
    await field.fill("first");
    const options = page.getByRole("option");
    await expect(options).toHaveText([
        "First event (2026)",
        "First event (2025)",
        "First event blitz",
    ]);
    await options.nth(1).click();
    await expect(field).toHaveValue("First event (2025)");
    // The games list asks the backend for that edition's games only.
    await expect
        .poll(async () =>
            (await page.evaluate(() => window.__E2E_TAURI__.invocations()))
                .filter(({ command }) => command === "get_games")
                .some(
                    ({ args }) =>
                        (args as { query?: { tournamentId?: number } }).query?.tournamentId === 2,
                ),
        )
        .toBe(true);
    await assertNoHorizontalOverflow();
    await expect(searchArea(games)).toHaveScreenshot("games-tournament-filter.png");

    // Collapsed, the set filter is out of sight: the button says so and carries a dot.
    await moreOptions.click();
    const marked = games.getByRole("button", { name: "More options (filters set)", exact: true });
    await expect(marked).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(searchArea(games)).toHaveScreenshot("games-hidden-filter-marker.png");
});

test("Show in game list opens the Games tab on the tournament with its filter in view", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Tournaments", exact: true }).click();
    const tournaments = page.getByRole("tabpanel", { name: "Tournaments", exact: true });
    await tournaments.locator('[data-database-pane="table"] tbody tr').nth(1).click();
    const card = tournaments.locator('[data-database-pane="preview"]');
    await expect(card).toHaveScreenshot("tournament-card-show-in-game-list.png");

    await card.getByRole("button", { name: "Show in game list", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Games", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    await expect(games.getByRole("textbox", { name: "Tournament", exact: true })).toHaveValue(
        "First event (2025)",
    );
});

test("Search by position opens a board whose Database panel shows the position search", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    await games.getByRole("button", { name: "Search by position", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Database", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    // The expanded header holds the board-position search control.
    await expect(page.getByRole("button", { name: /position/i }).first()).toBeVisible();
});
