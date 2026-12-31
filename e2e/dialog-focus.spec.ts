import type { Locator, Page } from "@playwright/test";
import {
    applicationMenuButton,
    chooseApplicationSubmenuItem,
    chooseLibraryDetailAction,
    DATABASE_TAB_URL,
    expect,
    filesWorkspaceCommands,
    gameOpeningCommands,
    gameOpeningFixture,
    pgnFileCommands,
    filesWorkspaceFixture,
    selectFilesTreeRow,
    test,
} from "./fixtures";

// A dialog takes the keyboard, whatever opened it, and gives it back on closing (f-20261230-36).
// Real key presses and clicks only: WebKit does not focus a clicked button, Chromium does.

/** Longer than a dialog's fade and every deferred focus move. */
const SETTLE_MS = 400;
/** Which of the menu's and the dialog's timers runs first changes from one opening to the next. */
const OPENINGS = 4;

/** Expects the keyboard in `dialog`, closes it with Escape and expects the focus on `opener`. */
async function expectFocusInsideAndBack(page: Page, dialog: Locator, opener: Locator) {
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(SETTLE_MS);
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(SETTLE_MS);
    await expect(opener).toBeFocused();
}

test("About opened from the Help menu holds the focus and returns it to the menu button", async ({
    page,
}) => {
    await page.goto("/");
    for (let opening = 0; opening < OPENINGS; opening += 1) {
        await chooseApplicationSubmenuItem(page, "Help", "About");
        await expectFocusInsideAndBack(page, page.getByRole("dialog"), applicationMenuButton(page));
    }
});

test("Feedback returns the focus to its button and to the menu button", async ({ page }) => {
    await page.goto("/");
    const button = page.getByRole("button", { name: "Feedback", exact: true });
    await button.focus();
    await page.keyboard.press("Enter");
    await expectFocusInsideAndBack(page, page.getByRole("dialog"), button);
    await chooseApplicationSubmenuItem(page, "Help", /feedback/i);
    await expectFocusInsideAndBack(page, page.getByRole("dialog"), applicationMenuButton(page));
});

test("Renumber games holds the focus and returns it to the database menu", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: filesWorkspaceCommands([[]], gameOpeningCommands) });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await expect(page).toHaveURL(DATABASE_TAB_URL);
    const menu = page.getByRole("button", { name: "Database actions" });
    for (let opening = 0; opening < OPENINGS; opening += 1) {
        await menu.click();
        await page.getByRole("menuitem", { name: "Renumber games…" }).click();
        const dialog = page.getByRole("dialog", { name: "Renumber games" });
        await expectFocusInsideAndBack(page, dialog, menu);
    }
});

test("Rename in the Library menu returns the focus to the menu button", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], pgnFileCommands),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
    const menu = page.locator("[data-library-detail-header]").getByRole("button");
    await chooseLibraryDetailAction(page, "Rename");
    await expectFocusInsideAndBack(page, page.getByRole("dialog"), menu);

    // Closed without a choice, the menu returns the focus itself.
    await menu.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.waitForTimeout(SETTLE_MS);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(menu).toBeFocused();
});

test("on a board tab a dialog from the menu gives the keyboard to the board", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const board = page.getByRole("group", { name: /^Chessboard, / });
    await expect(board).toBeVisible();
    await chooseApplicationSubmenuItem(page, "Help", "About");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Close dialog" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(board).toBeFocused();
});
