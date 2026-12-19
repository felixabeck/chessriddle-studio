import type { Locator, Page } from "@playwright/test";
import type { NormalizedGame } from "../src/bindings/generated";
import {
    test,
    expect,
    filesWorkspaceCommands,
    gameOpeningCommands,
    gameOpeningFixture,
    selectFilesTreeRow,
    DATABASE_TAB_URL,
    goToDatabaseTab,
} from "./fixtures";

// The database game list keeps its place (friend-feedback rows 31, 42, 49, 56): its sort per
// database, the row of a game the user comes back from, and the row above a deleted game.

const [template] = gameOpeningFixture.games;
/** 150 games with distinct dates in an order unrelated to their numbers (37 is prime to 150). */
const listGames: NormalizedGame[] = Array.from({ length: 150 }, (_, index) => {
    const n = index + 1;
    const day = new Date(Date.UTC(2020, 0, 1 + ((n * 37) % 150)));
    return {
        ...template,
        id: n,
        stamp: String(n % 10).repeat(64),
        white: `White ${String(n).padStart(3, "0")}`,
        black: `Black ${String(n).padStart(3, "0")}`,
        date: day.toISOString().slice(0, 10).replaceAll("-", "."),
        event: "List Cup",
    };
});

/** The game numbers newest first, as the list shows them sorted by date descending. */
const newestFirst = [...listGames]
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.id - a.id)
    .map((game) => game.id);

function scenario() {
    return {
        commands: filesWorkspaceCommands([[]], {
            ...gameOpeningCommands,
            get_games: { gameList: listGames },
            get_game_position: { gameList: listGames },
            get_db_game: { databaseGames: listGames },
            delete_db_game: { result: null },
        }),
    };
}

function gamesTable(page: Page) {
    return page
        .getByRole("tabpanel", { name: "Games", exact: true })
        .locator('[data-database-pane="table"]');
}

function gameRow(page: Page, n: number): Locator {
    return gamesTable(page)
        .locator("tbody tr")
        .filter({ hasText: `White ${String(n).padStart(3, "0")}` });
}

/** Opens the database from the Library list; a page load only the first time (it clears storage). */
async function openDatabaseFromLibrary(page: Page, { load = true } = {}) {
    if (load) await page.goto("/library");
    else await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL("/library");
    await selectFilesTreeRow(page, gameOpeningFixture.databaseTitle);
    await page
        .locator("[data-library-detail]")
        .getByRole("button", { name: "Open database", exact: true })
        .click();
    await expect(page).toHaveURL(DATABASE_TAB_URL);
}

async function backToDatabase(page: Page) {
    await goToDatabaseTab(page);
    await expect(page).toHaveURL(DATABASE_TAB_URL);
}

test("a database keeps its sort, and the list comes back to the game the user opened", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await mockScenario(scenario());
    await openDatabaseFromLibrary(page);
    const table = gamesTable(page);
    const footer = table.locator("[data-database-list-footer]");
    await expect(footer).toContainText("1 - 25 / 150");

    // Sort newest first: the date order is the reverse of the game numbers.
    const dateHeader = table.getByRole("button", { name: /^Date/ });
    await dateHeader.click();
    await dateHeader.click();
    await expect(table.getByRole("button", { name: "Date Sorted descending" })).toBeVisible();
    await expect(table.locator("tbody tr").first()).toContainText(
        `White ${String(newestFirst[0]).padStart(3, "0")}`,
    );

    // Page 3 holds places 51-75; open the game near its bottom, then come back.
    const opened = newestFirst[73];
    await footer.getByRole("button", { name: "3", exact: true }).click();
    await expect(footer).toContainText("51 - 75 / 150");
    await gameRow(page, opened).scrollIntoViewIfNeeded();
    await gameRow(page, opened).dblclick();
    await expect(page).toHaveURL("/");
    await backToDatabase(page);
    await expect(footer).toContainText("51 - 75 / 150");
    await expect(gameRow(page, opened)).toBeInViewport();
    await expect(
        gameRow(page, opened).getByRole("img", { name: "Last opened", exact: true }),
    ).toBeVisible();

    // A later open of the database starts in its remembered sort and lands on that game's page,
    // found in the date order (its place by game number would be page 2 or 4).
    // Every open is a new tab: the first keeps its own place.
    await openDatabaseFromLibrary(page, { load: false });
    await expect(page.locator("nav [data-database-tab]")).toHaveCount(2);
    await expect(table.getByRole("button", { name: "Date Sorted descending" })).toBeVisible();
    await expect(footer).toContainText("51 - 75 / 150");
    await expect(gameRow(page, opened)).toBeInViewport();
    const positions = await page.evaluate(() =>
        window.__E2E_TAURI__.invocations().filter((item) => item.command === "get_game_position"),
    );
    expect(positions.at(-1)?.args).toMatchObject({
        gameId: opened,
        query: { options: { sort: "date", direction: "desc" } },
    });
});

test("in All mode the list loads down to the game the user comes back from", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await mockScenario(scenario());
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const table = gamesTable(page);
    const footer = table.locator("[data-database-list-footer]");
    await footer.getByRole("button", { name: "25", exact: true }).click();
    await page.getByRole("menuitem", { name: "All", exact: true }).click();
    await expect(footer).toContainText("Showing 100 of 150");

    // Scroll to the end so the second chunk loads, then open game 121.
    const viewport = table.locator(".mantine-ScrollArea-viewport").first();
    await viewport.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
    });
    await expect(footer).toContainText("Showing 150 of 150");
    await viewport.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
    });
    // Scroll game 121 (row index 120) into the middle of the list, measured from a rendered row,
    // and double-click it in the same attempt: the windowed list can re-render between a
    // separate visibility check and the click (f-20261210-07). A dropped chunk or a jump back to
    // the top is a list defect, not a retry case: the assertions below name either one when the
    // retry runs out.
    const target = gameRow(page, 121);
    await expect(async () => {
        if (new URL(page.url()).pathname === "/") return;
        await expect(footer).toContainText("Showing 150 of 150", { timeout: 100 });
        if (!(await target.isVisible())) {
            const scrollTop = await viewport.evaluate((node) => node.scrollTop);
            expect(scrollTop, "the list jumped back to its top").toBeGreaterThan(0);
            await viewport.evaluate((node, targetIndex) => {
                const row = node.querySelector<HTMLElement>("tbody tr[data-index]");
                if (!row) return;
                const { top, height } = row.getBoundingClientRect();
                const offset = top - node.getBoundingClientRect().top;
                const rowsAway = targetIndex - Number(row.dataset.index);
                node.scrollTop += offset + rowsAway * height - node.clientHeight / 2;
            }, 120);
        }
        await target.dblclick({ timeout: 2_000 });
        await expect(page).toHaveURL("/", { timeout: 1_000 });
    }).toPass();

    // Back in the list only the first chunk is loaded; it loads on down to game 121.
    await backToDatabase(page);
    await expect(target).toBeInViewport();
    await expect(target.getByRole("img", { name: "Last opened", exact: true })).toBeVisible();
});

test("a deleted game's row passes the selection to the game above it", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const table = gamesTable(page);
    await gameRow(page, 3).click();
    await expect(gameRow(page, 3)).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "Delete game", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(gameRow(page, 3)).toHaveCount(0);
    await expect(gameRow(page, 2)).toHaveAttribute("aria-selected", "true");
    await expect(table.locator("[data-database-list-footer]")).toContainText("1 - 25 / 149");
});

test("a tournament's games can be deleted from the Tournaments tab", async ({
    page,
    mockScenario,
}) => {
    const cup = {
        id: 1,
        name: "List Cup",
        start_date: "2020.01.01",
        end_date: "2020.05.29",
        site: "?",
        player_count: 300,
        game_count: 150,
        avg_elo: 1550,
        year: 2020,
    };
    const base = scenario();
    await mockScenario({
        commands: { ...base.commands, get_tournaments: { result: { data: [cup], count: 1 } } },
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Tournaments", exact: true }).click();
    const tournaments = page.getByRole("tabpanel", { name: "Tournaments", exact: true });
    await tournaments
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "List Cup" })
        .click();
    const card = tournaments.locator('[data-database-pane="preview"]');
    const row = (n: number) =>
        card.getByRole("row").filter({ hasText: `White ${String(n).padStart(3, "0")}` });
    // The card lists the games by date, oldest first.
    const oldestFirst = [...newestFirst].reverse();
    const [above, deleted] = [oldestFirst[9], oldestFirst[10]];
    await expect(row(deleted)).toBeVisible();
    await row(deleted).getByRole("button", { name: "Delete game", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row(deleted)).toHaveCount(0);
    await expect(row(above)).toHaveAttribute("aria-selected", "true");
    const deletions = await page.evaluate(() =>
        window.__E2E_TAURI__.invocations().filter((item) => item.command === "delete_db_game"),
    );
    expect(deletions.map((item) => (item.args as { gameId: number }).gameId)).toEqual([deleted]);
});

test("a game whose saved data moves it to another page is followed there and stays selected", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    const base = scenario();
    await mockScenario({
        commands: {
            ...base.commands,
            get_db_game: { result: { kind: "found", game: listGames[47] } },
            write_db_game_headers: { result: "e".repeat(64) },
        },
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const table = gamesTable(page);
    const footer = table.locator("[data-database-list-footer]");
    // Sorted by tournament every game ties ("List Cup"), so game 48 is on page 2.
    await table.getByRole("button", { name: /^Tournament/ }).click();
    await expect(table.getByRole("button", { name: "Tournament Sorted ascending" })).toBeVisible();
    await footer.getByRole("button", { name: "2", exact: true }).click();
    await expect(footer).toContainText("26 - 50 / 150");
    const edited = gameRow(page, 48);
    await edited.scrollIntoViewIfNeeded();
    await edited.click();
    await page.keyboard.press("F2");
    const dialog = page.getByRole("dialog", { name: "Edit game data", exact: true });
    const eventField = dialog.getByRole("textbox", { name: "Tournament", exact: true });
    await eventField.fill("AAA Cup");
    await eventField.press("Enter");
    await expect(dialog).toHaveCount(0);
    // "AAA Cup" sorts first: the list follows the game to page 1 and keeps it selected.
    await expect(footer).toContainText("1 - 25 / 150");
    await expect(edited).toHaveAttribute("aria-selected", "true");
    await expect(edited).toBeInViewport();
});
