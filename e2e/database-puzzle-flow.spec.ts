import {
    test,
    expect,
    filesWorkspaceCommands,
    gameOpeningCommands,
    gameOpeningFixture,
} from "./fixtures";

// A calculation-training session from a database: hidden moves with the Database panel as the
// default panel, stepping to the next game in the same tab, and the bookmark on return.
test("a puzzle opened with hidden moves starts on Info, steps in place and is marked on return", async ({
    page,
    mockScenario,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem("hide-preview-moves", "true");
        localStorage.setItem("default-panel-tab", JSON.stringify("database"));
    });
    const [first, second] = gameOpeningFixture.games;
    await mockScenario({
        commands: filesWorkspaceCommands([[]], {
            ...gameOpeningCommands,
            get_adjacent_game: { result: { game: second, position: 1, byGameNumber: false } },
            get_game_position: { result: 2 },
        }),
    });

    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const table = page.getByRole("table");
    // Game-number order by default, with its own column.
    await expect(
        table.getByRole("button", { name: "# Sorted ascending", exact: true }),
    ).toBeVisible();
    await expect(table.getByRole("row").nth(1)).toContainText(first.white);
    await page.getByRole("row").filter({ hasText: first.white }).dblclick();
    await expect(page).toHaveURL("/");
    await expect(page.locator("cg-board").first()).toBeVisible();

    // The Database panel would show this game's continuation, so the board starts on Info.
    await expect(page.getByRole("tab", { name: "Info", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    const place = page.getByTestId("database-game-place");
    await expect(place).toHaveText("Game 1 of 2");
    await expect(page.getByRole("button", { name: "Previous game", exact: true })).toBeDisabled();

    await expect(page.getByRole("tab", { name: /First White/ })).toHaveCount(1);
    // The step works from any side panel, not only from Info.
    await page.getByRole("tab", { name: "Annotate", exact: true }).click();
    await page.keyboard.press("PageDown");
    await expect(page.getByRole("tab", { name: /Second White/ })).toHaveCount(1);
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    await expect(place).toHaveText("Game 2 of 2");
    await expect(page.getByRole("button", { name: "Next game", exact: true })).toBeDisabled();
    // The same tab now holds the second game.
    await expect(page.getByRole("tab", { name: /Second White/ })).toHaveCount(1);
    await expect(page.getByRole("tab", { name: /First White/ })).toHaveCount(0);
    // The next puzzle's moves are hidden again.
    await expect(page.locator("[data-notation-placeholder]")).toBeVisible();
    await expect(page.locator("[data-notation-rows]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "d4", exact: true })).toHaveCount(0);
    const steps = await page.evaluate(() =>
        window.__E2E_TAURI__.invocations().filter((item) => item.command === "get_adjacent_game"),
    );
    expect(steps).toHaveLength(1);
    expect(steps[0]?.args).toMatchObject({
        request: {
            query: { options: { sort: "id", direction: "asc" } },
            gameId: first.id,
            position: 0,
            count: 2,
            direction: "next",
        },
    });
    await expect(place.locator("..")).toHaveScreenshot("database-game-stepper.png");

    // Back in the database, the game reached last is marked without being selected.
    await page.locator("nav").getByRole("link", { name: "Library", exact: true }).click();
    await expect(page).toHaveURL(`/databases/${gameOpeningFixture.databaseId}`);
    const marked = page.getByRole("row").filter({ hasText: second.white });
    await expect(marked.getByRole("img", { name: "Last opened", exact: true })).toBeVisible();
    await expect(marked).toHaveAttribute("aria-selected", "false");
    await page.mouse.move(0, 0);
    await expect(page.locator('[data-database-pane="table"]').first()).toHaveScreenshot(
        "database-last-opened-row.png",
    );
});
