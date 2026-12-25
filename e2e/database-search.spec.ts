import {
    test,
    expect,
    boardBox,
    databaseLayoutCommands,
    dragBoard,
    gameOpeningFixture,
    pieceOn,
    playBoardMove,
    squarePosition,
} from "./fixtures";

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

test("setting up the searched position never castles, and a chosen piece moves no other", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    await games.getByRole("button", { name: "Search by position", exact: true }).click();
    await page
        .getByRole("button", { name: /position/i })
        .first()
        .click();
    const board = page.getByRole("dialog").locator("cg-board");
    const click = async (square: string) =>
        board.click({ position: squarePosition(square, await boardBox(board)) });
    const piece = (square: string) => pieceOn(board, square);

    // Dragged off the board the knight is gone; the king then steps past the bishop, which stays.
    const { width, height } = await boardBox(board);
    await dragBoard(page, board, "g1", { x: width / 2, y: height + 30 }, "left");
    await expect.poll(() => piece("g1")).toBeNull();
    await dragBoard(page, board, "e1", "g1", "left");
    await expect.poll(() => piece("g1")).toBe("white king");
    expect(await piece("f1")).toBe("white bishop");
    expect(await piece("h1")).toBe("white rook");

    // With nothing chosen a click moves the pawn selected before it.
    await playBoardMove(page, board, "e2", "e4");
    await expect.poll(() => piece("e4")).toBe("white pawn");
    // A pawn is selected, then a queen is chosen: the click puts the queen and moves nothing.
    await click("d2");
    await page.getByRole("dialog").locator(".react-draggable.white.queen").click();
    await click("d4");
    await expect.poll(() => piece("d4")).toBe("white queen");
    expect(await piece("d2")).toBe("white pawn");
});

test("the games list shows each game's time control and sorts by it", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    const [first, second] = gameOpeningFixture.games;
    const listed = ["180+2", "300+3", "40/5400+30:1800+30", "?"].map((time_control, index) => ({
        ...(index % 2 ? second : first),
        id: 101 + index,
        event: index < 2 ? "rated blitz game" : "Club championship",
        time_control,
    }));
    await page.setViewportSize({ width: 1600, height: 900 });
    await mockScenario({
        commands: { ...commands, get_games: { result: { data: listed, count: listed.length } } },
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const pane = page
        .getByRole("tabpanel", { name: "Games", exact: true })
        .locator('[data-database-pane="table"]');
    const header = pane.locator("thead").getByRole("button", { name: /^Time(\s|$)/ });
    await expect(header).toBeVisible();
    await expect(pane.locator("tbody tr").nth(0)).toContainText("3+2");
    await expect(pane.locator("tbody tr").nth(1)).toContainText("5+3");
    await page.mouse.move(0, 0);
    await expect(pane).toHaveScreenshot("games-time-column.png");

    await pane.getByText("5+3", { exact: true }).hover();
    await expect(page.getByRole("tooltip")).toHaveText("5 min + 3 s per move");

    await header.click();
    await expect
        .poll(async () =>
            (await page.evaluate(() => window.__E2E_TAURI__.invocations())).some(
                ({ command, args }) =>
                    command === "get_games" &&
                    (args as { query?: { options?: { sort?: string } } }).query?.options?.sort ===
                        "timeControl",
            ),
        )
        .toBe(true);
    await assertNoHorizontalOverflow();
});

test("the games list has no Time column when no listed game states a time control", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const head = page
        .getByRole("tabpanel", { name: "Games", exact: true })
        .locator('[data-database-pane="table"] thead');
    await expect(head.getByRole("button", { name: /^Result(\s|$)/ })).toBeVisible();
    await expect(head.getByRole("button", { name: /^Time(\s|$)/ })).toHaveCount(0);
});
