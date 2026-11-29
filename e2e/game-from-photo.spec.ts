import {
    activeWorkspaceTab,
    assertNothingClipped,
    expect,
    filesWorkspaceCommands,
    gameOpeningCommands,
    gameOpeningFixture,
    scrollbarFreeScreenshot,
    selectFilesTreeRow,
    test,
    waitForTransitionsSettled,
} from "./fixtures";
import { readScoresheetInDialog, scoresheetPhotoCommands } from "./scoresheetPhotoImport";

test("Game from photo in a database opens the read game as a new game of that database", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[]], {
            ...gameOpeningCommands,
            ...scoresheetPhotoCommands(),
        }),
    });
    await page.goto("/library");
    await selectFilesTreeRow(page, gameOpeningFixture.databaseTitle);
    const newGame = page.getByRole("button", { name: "New game", exact: true });
    const fromPhoto = page.getByRole("button", { name: "Game from photo", exact: true });
    await expect(fromPhoto).toBeEnabled();
    await fromPhoto.scrollIntoViewIfNeeded();
    // The photo entry sits right after New game in the Actions row.
    const [newGameBox, fromPhotoBox] = await Promise.all([
        newGame.boundingBox(),
        fromPhoto.boundingBox(),
    ]);
    expect(fromPhotoBox!.x).toBeGreaterThan(newGameBox!.x + newGameBox!.width - 1);
    await assertNothingClipped(page.locator("main"));
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("database-game-from-photo.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await fromPhoto.click();
    const dialog = page.getByRole("dialog", { name: "Game from photo" });
    await readScoresheetInDialog(page, dialog, "Game from photo", {
        onBeforeRead: async () => {
            await waitForTransitionsSettled(page);
            await expect(dialog).toHaveScreenshot("game-from-photo-dialog.png");
        },
    });

    await expect(page).toHaveURL("/");
    expect((await activeWorkspaceTab(page))?.gameOrigin).toEqual({
        kind: "databaseDraft",
        database: { id: { id: gameOpeningFixture.databaseId }, kind: "database" },
    });
    await expect(page.getByRole("tab", { name: "Photo", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.locator("[data-notation-unsure]")).toHaveCount(1);
});

test("the File menu and its shortcut start an unsaved game from a photo", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: scoresheetPhotoCommands() });
    await page.goto("/");
    await page.getByRole("button", { name: "Application menu", exact: true }).click();
    const entry = page.getByRole("menuitem", { name: /^Game from Photo…/ });
    await expect(entry).toContainText(/ctrl\+shift\+p/i);
    await entry.click();
    const dialog = page.getByRole("dialog", { name: "Game from photo" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close dialog", exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await page.keyboard.press("Control+Shift+P");
    await expect(dialog).toBeVisible();
    await readScoresheetInDialog(page, dialog, "Game from photo");
    expect((await activeWorkspaceTab(page))?.gameOrigin).toEqual({ kind: "none" });
});

test("without AI features there is no photo entry in the database or the File menu", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: filesWorkspaceCommands([[]], gameOpeningCommands) });
    await page.goto("/library");
    await selectFilesTreeRow(page, gameOpeningFixture.databaseTitle);
    await expect(page.getByRole("button", { name: "New game", exact: true })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Game from photo", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Application menu", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "New Analysis Board" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /^Game from Photo/ })).toHaveCount(0);
});
