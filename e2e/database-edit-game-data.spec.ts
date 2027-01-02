import type { Page } from "@playwright/test";
import {
    test,
    expect,
    databaseLayoutCommands,
    filesWorkspaceCommands,
    gameOpeningCommands,
    gameOpeningFixture,
    invocationArgs,
    type MockScenario,
    requestClose,
} from "./fixtures";

test("selecting a game row, pressing F2, editing Event, and pressing Enter updates the list row", async ({
    page,
    mockScenario,
}) => {
    const original = gameOpeningFixture.games[0];
    const updated = {
        ...original,
        event: "Candidates 2026",
        stamp: "d".repeat(64),
    };
    const initialList = { data: gameOpeningFixture.games, count: gameOpeningFixture.games.length };
    const updatedList = {
        data: [updated, ...gameOpeningFixture.games.slice(1)],
        count: gameOpeningFixture.games.length,
    };

    await mockScenario({
        commands: filesWorkspaceCommands([[]], {
            ...gameOpeningCommands,
            get_games: {
                results: [initialList],
                result: updatedList,
            },
            get_db_game: { result: { kind: "found", game: original } },
            write_db_game_headers: { result: updated.stamp },
        }),
    });

    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);

    const firstRow = page.getByRole("row").filter({ hasText: original.white });
    await expect(firstRow).toContainText(original.event);
    await firstRow.click();

    await page.keyboard.press("F2");

    const dialog = page.getByRole("dialog", { name: "Edit game data", exact: true });
    await expect(dialog).toBeVisible();

    const eventField = dialog.getByRole("textbox", { name: "Tournament", exact: true });
    await expect(eventField).toHaveValue(original.event);
    await eventField.fill("Candidates 2026");
    await eventField.press("Enter");

    await expect(dialog).toHaveCount(0);
    await expect(firstRow).toContainText("Candidates 2026");

    const writes = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((item) => item.command === "write_db_game_headers"),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.args).toMatchObject({
        gameId: original.id,
        expectedStamp: original.stamp,
        headers: expect.objectContaining({ event: "Candidates 2026" }),
    });
});

/** Opens "Edit game data" on the first game and returns its Date field and Save button. */
async function openDateField(page: Page, mockScenario: (scenario: MockScenario) => Promise<void>) {
    const original = gameOpeningFixture.games[0];
    const list = { data: gameOpeningFixture.games, count: gameOpeningFixture.games.length };
    await mockScenario({
        commands: filesWorkspaceCommands([[]], {
            ...gameOpeningCommands,
            get_games: { result: list },
            get_db_game: { result: { kind: "found", game: original } },
            write_db_game_headers: { result: "d".repeat(64) },
        }),
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("row").filter({ hasText: original.white }).click();
    await page.keyboard.press("F2");
    const dialog = page.getByRole("dialog", { name: "Edit game data", exact: true });
    const date = dialog.getByRole("textbox", { name: "Date", exact: true });
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    return { dialog, date, save, calendar: page.locator("[data-dates-dropdown]") };
}

test("a typed partial date is saved by one click on Save, with the calendar still open", async ({
    page,
    mockScenario,
}, testInfo) => {
    const { dialog, date, save, calendar } = await openDateField(page, mockScenario);
    await date.click();
    await date.press("ControlOrMeta+a");
    await date.pressSequentially("1972");
    await expect(calendar).toContainText("1972");
    await expect(date).toHaveValue("1972");
    await expect(save).toBeDisabled();
    await testInfo.attach("typed-partial-date", {
        body: await page.screenshot(),
        contentType: "image/png",
    });

    // A raw press: Save turns on only when the press takes the focus out of the date field.
    const box = (await save.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(dialog).toHaveCount(0);
    const writes = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((item) => item.command === "write_db_game_headers"),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.args).toMatchObject({
        headers: expect.objectContaining({ date: "1972.??.??" }),
    });
});

test("presses in the calendar of the date field keep the typing focus and pick a day", async ({
    page,
    mockScenario,
}) => {
    const { date, save, calendar } = await openDateField(page, mockScenario);
    await date.click();
    await date.press("ControlOrMeta+a");
    await date.pressSequentially("1972.05");
    // The dropdown's own padding: a press there would close the calendar if it took the focus.
    await calendar.click({ position: { x: 3, y: 3 } });
    await expect(calendar).toBeVisible();
    await expect(date).toBeFocused();
    await expect(date).toHaveValue("1972.05");

    await calendar.getByRole("button", { name: "May 17, 1972", exact: true }).click();
    await expect(calendar).toHaveCount(0);
    await expect(date).toBeFocused();
    await expect(date).toHaveValue("1972.05.17");
    await expect(save).toBeEnabled();
});

test("closing the window over a date still being typed asks, and Discard closes it", async ({
    page,
    mockScenario,
}) => {
    const { dialog, date } = await openDateField(page, mockScenario);
    await date.click();
    await date.press("ControlOrMeta+a");
    await date.pressSequentially("1972");

    await requestClose(page);
    const question = page.getByRole("dialog", { name: "Discard changes?", exact: true });
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(date).toHaveValue("1972.??.??");
    expect(await invocationArgs(page, "close_settled_window")).toEqual([]);

    await requestClose(page);
    await question.getByRole("button", { name: "Discard", exact: true }).click();
    await expect.poll(() => invocationArgs(page, "close_settled_window")).toHaveLength(1);
    await expect(dialog).toHaveCount(0);
    expect(await invocationArgs(page, "write_db_game_headers")).toEqual([]);
});

test("closing the window over untouched game data closes at once", async ({
    page,
    mockScenario,
}) => {
    const { date } = await openDateField(page, mockScenario);
    await expect(date).toBeVisible();
    await requestClose(page);
    await expect.poll(() => invocationArgs(page, "close_settled_window")).toHaveLength(1);
});

const tournamentRecord = (name: string, id: number, startDate: string) => ({
    id,
    name,
    start_date: startDate,
    end_date: startDate,
    site: "Berlin",
    player_count: 4,
    game_count: 2,
    avg_elo: 1750,
    year: 2026,
});
const neighbourTournaments = [
    tournamentRecord("Later event", 7, "2026.11.01"),
    tournamentRecord("First event", 1, "2026.10.01"),
    tournamentRecord("Earlier event", 8, "2026.09.01"),
];

test("a tournament's games step with the arrow keys, keep the tournament selected, and edit through the pencil or F2", async ({
    page,
    mockScenario,
}) => {
    const [first, second] = gameOpeningFixture.games;
    await mockScenario({
        commands: {
            ...databaseLayoutCommands,
            // "First event" sits between two neighbours, so a key the card failed to keep would
            // visibly step the tournament list (and swap the card under an open dialog).
            get_tournaments: { result: { data: neighbourTournaments, count: 3 } },
            get_db_game: { result: { kind: "found", game: second } },
            write_db_game_headers: { result: "e".repeat(64) },
        },
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Tournaments", exact: true }).click();
    const tournaments = page.getByRole("tabpanel", { name: "Tournaments", exact: true });
    const tournamentRow = tournaments
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First event" });
    await tournamentRow.click();
    await expect(tournamentRow).toHaveAttribute("aria-selected", "true");

    const card = tournaments.locator('[data-database-pane="preview"]');
    const firstGame = card.getByRole("row").filter({ hasText: first.white });
    const secondGame = card.getByRole("row").filter({ hasText: second.white });
    await firstGame.click();
    await expect(firstGame).toHaveAttribute("aria-selected", "true");

    // The arrow key steps the card's games; the tournament list on the left stays where it is.
    await page.keyboard.press("ArrowDown");
    await expect(secondGame).toHaveAttribute("aria-selected", "true");
    await expect(secondGame).toBeFocused();
    await expect(tournamentRow).toHaveAttribute("aria-selected", "true");

    const dialog = page.getByRole("dialog", { name: "Edit game data", exact: true });
    await page.keyboard.press("F2");
    await expect(dialog).toBeVisible();
    // Arrow keys inside the dialog belong to it: the card and its tournament stay put.
    await dialog.getByRole("button", { name: "Cancel", exact: true }).focus();
    await page.keyboard.press("ArrowUp");
    await expect(dialog).toBeVisible();
    await expect(tournamentRow).toHaveAttribute("aria-selected", "true");

    const eventField = dialog.getByRole("textbox", { name: "Tournament", exact: true });
    await expect(eventField).toHaveValue(second.event);
    await eventField.fill("Second event 2026");
    await eventField.press("Enter");
    await expect(dialog).toHaveCount(0);
    const writes = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((item) => item.command === "write_db_game_headers"),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.args).toMatchObject({
        gameId: second.id,
        headers: expect.objectContaining({ event: "Second event 2026" }),
    });

    await secondGame.getByRole("button", { name: "Edit game data", exact: true }).click();
    await expect(dialog).toBeVisible();
});
