import type { Locator, Page } from "@playwright/test";
import type { NormalizedGame } from "../src/bindings/generated";
import {
    test,
    expect,
    filesWorkspaceCommands,
    gameOpeningCommands,
    gameOpeningFixture,
    selectFilesTreeRow,
    scrollbarFreeScreenshot,
    DATABASE_TAB_URL,
} from "./fixtures";

// Several games of a database at once (friend-feedback row 32) and renumbering a database in the
// list's sort (row 41).

const [template] = gameOpeningFixture.games;
const listGames: NormalizedGame[] = Array.from({ length: 30 }, (_, index) => {
    const n = index + 1;
    return {
        ...template,
        id: n,
        stamp: String(n % 10).repeat(64),
        white: `White ${String(n).padStart(3, "0")}`,
        black: `Black ${String(n).padStart(3, "0")}`,
        date: `2020.01.${String(31 - n).padStart(2, "0")}`,
        event: "Selection Cup",
    };
});

const clubId = "club-db";
const exportGrant = {
    handle: { id: { id: "selection-export" }, kind: "fileWorkspace" },
    displayName: "selection.pgn",
    availability: "available",
};

function scenario() {
    const source = gameOpeningCommands.list_workspace_databases as {
        result: { entries: unknown[]; folders: unknown[]; unread: unknown[] };
    };
    const sourceInfo = (gameOpeningCommands.get_db_info as { result: Record<string, unknown> })
        .result;
    return {
        commands: filesWorkspaceCommands([[]], {
            ...gameOpeningCommands,
            list_workspace_databases: {
                result: {
                    ...source.result,
                    entries: [
                        ...source.result.entries,
                        {
                            handle: { id: { id: clubId }, kind: "database" },
                            filename: "club.db3",
                            availability: "available",
                            parent: null,
                        },
                    ],
                },
            },
            get_db_info: {
                result: sourceInfo,
                byDatabase: {
                    [clubId]: { ...sourceInfo, filename: "club.db3", title: "Club games" },
                },
            },
            get_games: { gameList: listGames },
            get_game_position: { gameList: listGames },
            get_db_game: { databaseGames: listGames },
            issue_pgn_export_destination: { result: exportGrant },
            export_to_pgn: { result: null },
            copy_games_to_database: { result: 2 },
            renumber_games: { result: { games: 30, renumbered: [] } },
        }),
    };
}

function invocations(page: Page, command: string) {
    return page.evaluate(
        (wanted) =>
            window.__E2E_TAURI__
                .invocations()
                .filter((call) => call.command === wanted)
                .map((call) => call.args),
        command,
    );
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

async function openDatabase(page: Page) {
    await page.goto("/library");
    await selectFilesTreeRow(page, gameOpeningFixture.databaseTitle);
    await page
        .getByLabel(gameOpeningFixture.databaseTitle)
        .getByRole("button", { name: "Open database", exact: true })
        .click();
    await expect(page).toHaveURL(DATABASE_TAB_URL);
    await expect(gamesTable(page).locator("[data-database-list-footer]")).toContainText("/ 30");
}

const selectionBar = (page: Page) => page.getByRole("toolbar", { name: "Selected games" });

test("Ctrl- and Shift-click select games, and the bar exports and copies them in list order", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await openDatabase(page);

    await gameRow(page, 2).click();
    await gameRow(page, 5).click({ modifiers: ["Shift"] });
    await gameRow(page, 9).click({ modifiers: ["ControlOrMeta"] });
    await expect(selectionBar(page)).toContainText("5 games selected");
    for (const n of [2, 3, 4, 5, 9])
        await expect(gameRow(page, n)).toHaveAttribute("aria-selected", "true");
    await expect(gameRow(page, 6)).toHaveAttribute("aria-selected", "false");
    await expect(page).toHaveScreenshot("selection-bar.png", {
        fullPage: false,
        stylePath: scrollbarFreeScreenshot,
    });

    await selectionBar(page).getByRole("button", { name: "Export as PGN" }).click();
    await expect
        .poll(() => invocations(page, "export_to_pgn"))
        .toEqual([
            expect.objectContaining({
                destination: exportGrant.handle,
                selection: expect.objectContaining({
                    games: { kind: "only", ids: [2, 3, 4, 5, 9] },
                    query: expect.objectContaining({
                        options: expect.objectContaining({ sort: "id", direction: "asc" }),
                    }),
                }),
            }),
        ]);

    await selectionBar(page).getByRole("button", { name: "Copy to database…" }).click();
    const picker = page.getByRole("dialog", { name: "Copy 5 games to a database" });
    await expect(
        picker.getByRole("button", { name: gameOpeningFixture.databaseTitle }),
    ).toHaveCount(0);
    await picker.getByRole("button", { name: "Club games" }).click();
    await expect
        .poll(() => invocations(page, "copy_games_to_database"))
        .toEqual([
            expect.objectContaining({
                target: { id: { id: clubId }, kind: "database" },
                selection: expect.objectContaining({
                    games: { kind: "only", ids: [2, 3, 4, 5, 9] },
                }),
            }),
        ]);
    await expect(page.getByText("2 games copied to Club games.")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(selectionBar(page)).toHaveCount(0);
});

test("a wheel click opens games behind the list, which keeps its page and selection", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await openDatabase(page);
    const tabs = page.locator("button[data-tab-id]");
    const before = await tabs.count();
    await gameRow(page, 2).click();
    await gameRow(page, 5).click({ button: "middle" });
    await gameRow(page, 6).click({ button: "middle" });
    await expect(tabs).toHaveCount(before + 2);
    const lit = page.locator("[data-opened-in-background]");
    await expect(lit).toHaveCount(0);
    await gameRow(page, 5).click({ button: "middle" });
    await expect(lit).toHaveCount(1);
    await expect(lit).toContainText("White 005");
    await expect(tabs).toHaveCount(before + 2);
    await expect(page).toHaveURL(DATABASE_TAB_URL);
    await expect(gameRow(page, 2)).toHaveAttribute("aria-selected", "true");
    await expect(gameRow(page, 5)).toHaveAttribute("aria-selected", "false");
});

test("Ctrl+A selects every result of the search, also rows that are not loaded", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await openDatabase(page);
    await gameRow(page, 1).click();
    await page.keyboard.press("ControlOrMeta+a");
    await expect(selectionBar(page)).toContainText("30 games selected");
    await gameRow(page, 3).click({ modifiers: ["ControlOrMeta"] });
    await expect(selectionBar(page)).toContainText("29 games selected");
    await selectionBar(page).getByRole("button", { name: "Export as PGN" }).click();
    await expect
        .poll(() => invocations(page, "export_to_pgn"))
        .toEqual([
            expect.objectContaining({
                selection: expect.objectContaining({ games: { kind: "all", except: [3] } }),
            }),
        ]);
});

test("dragging the selection onto a database of the drop panel copies it; Escape copies nothing", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await openDatabase(page);
    await gameRow(page, 4).click();
    await gameRow(page, 6).click({ modifiers: ["Shift"] });

    const drag = async (finish: (target: Locator) => Promise<void>) => {
        const box = (await gameRow(page, 5).boundingBox())!;
        await page.mouse.move(box.x + 40, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 60, box.y + box.height / 2, { steps: 4 });
        const panel = page.locator("[data-games-drop-panel]");
        await expect(panel).toContainText("Drop on a database to copy 3 games");
        const target = panel.getByRole("button", { name: "Club games" });
        const targetBox = (await target.boundingBox())!;
        await page.mouse.move(targetBox.x + 20, targetBox.y + targetBox.height / 2, { steps: 6 });
        await expect(target).toHaveAttribute("data-drop-highlight", "");
        await finish(target);
        await expect(panel).toHaveCount(0);
    };

    await drag(async () => {
        await page.keyboard.press("Escape");
        await page.mouse.up();
    });
    expect(await invocations(page, "copy_games_to_database")).toEqual([]);

    await drag(async (target) => {
        await expect(page).toHaveScreenshot("selection-drop-panel.png", {
            fullPage: false,
            stylePath: scrollbarFreeScreenshot,
        });
        await page.mouse.up();
        void target;
    });
    await expect
        .poll(() => invocations(page, "copy_games_to_database"))
        .toEqual([
            expect.objectContaining({
                target: { id: { id: clubId }, kind: "database" },
                selection: expect.objectContaining({ games: { kind: "only", ids: [4, 5, 6] } }),
            }),
        ]);
});

test("Renumber is confirmed in the database menu and uses the list's sort", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await openDatabase(page);
    const dateHeader = gamesTable(page).getByRole("button", { name: /^Date/ });
    await dateHeader.click();
    await dateHeader.click();
    await page.getByRole("button", { name: "Database actions" }).click();
    await page.getByRole("menuitem", { name: "Renumber games…" }).click();
    const dialog = page.getByRole("dialog", { name: "Renumber games" });
    await expect(dialog).toContainText(
        "All 2 games get the numbers 1 to 2 in the order Date (descending). Search filters do not apply.",
    );
    await expect(dialog).not.toContainText("cannot be undone");
    await dialog.getByRole("button", { name: "Renumber", exact: true }).click();
    await expect
        .poll(() => invocations(page, "renumber_games"))
        .toEqual([
            expect.objectContaining({
                file: { id: { id: gameOpeningFixture.databaseId }, kind: "database" },
                order: { sort: "date", direction: "desc" },
            }),
        ]);
    await expect(page.getByText("30 games renumbered")).toBeVisible();
});
