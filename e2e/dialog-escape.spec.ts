import type { Locator, Page } from "@playwright/test";
import {
    expect,
    filesWorkspaceCommands,
    gameOpeningCommands,
    gameOpeningFixture,
    test,
} from "./fixtures";
import { scoresheetPhotoCommands } from "./scoresheetPhotoImport";

// Escape closes only the innermost open layer of a dialog. Every press here is a real key press:
// with a dispatched event React closes the list after the dialog's listener has run, not before,
// so a test that dispatches the event passes with the fault present (f-20261230-47).

/** Longer than the 200 ms in which Mantine's Modal fades out. */
const DIALOG_FADE_MS = 500;

/** Presses Escape once and expects it to close `layer` and to leave the dialog open. */
async function expectEscapeClosesOnlyLayer(page: Page, dialog: Locator, layer: Locator) {
    await expect(layer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(layer).toBeHidden();
    // A closing dialog stays visible until its fade, which starts a few frames later, has ended.
    await page.waitForTimeout(DIALOG_FADE_MS);
    await expect(dialog).toBeVisible();
}

/** The first Escape closes only `layer`, the second closes the dialog. */
async function expectEscapeClosesLayerFirst(page: Page, dialog: Locator, layer: Locator) {
    await expectEscapeClosesOnlyLayer(page, dialog, layer);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
}

async function openAddAccount(page: Page) {
    await page.addInitScript(() => {
        localStorage.setItem(
            "sessions",
            JSON.stringify([
                {
                    updatedAt: Date.UTC(2026, 9, 4),
                    lichess: {
                        username: "alex",
                        account: { id: "alex", username: "alex", perfs: {} },
                    },
                },
            ]),
        );
    });
    await page.goto("/accounts");
    await page.getByRole("button", { name: "Add Account", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Account", exact: true });
    const name = dialog.getByRole("textbox", { name: "Player Name" });
    await name.click();
    return { dialog, name };
}

test("Escape closes an open suggestion list before its dialog", async ({ page, mockScenario }) => {
    await mockScenario({ commands: {} });
    const { dialog } = await openAddAccount(page);
    await expectEscapeClosesLayerFirst(page, dialog, page.getByRole("option", { name: "alex" }));
});

test("the first Escape closes the dialog when the field has no suggestion to show", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: {} });
    const { dialog, name } = await openAddAccount(page);
    await name.fill("nobody by this name");
    await expect(page.getByRole("option")).toHaveCount(0);
    // Mantine still counts the list as open; without this the test would prove nothing.
    await expect(name).toHaveAttribute("data-mantine-stop-propagation", "true");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
});

test("Escape closes the calendar of a Training date before its dialog", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            notebook_get_training_plan: {
                result: {
                    plan: {
                        goal: "Reach 1800",
                        note: "",
                        firstWeekday: 1,
                        areas: [],
                        weeklyQuestions: [],
                        monthlyQuestions: [],
                        createdAt: 1700000001000,
                        updatedAt: 1700000001000,
                    },
                    setupDismissed: false,
                },
            },
        },
    });
    await page.goto("/coach?section=training");
    await page.getByTestId("training-day-add-event").click();
    const dialog = page.getByRole("dialog", { name: "Add date" });
    await page.getByTestId("training-event-start-input").click();
    await expectEscapeClosesLayerFirst(page, dialog, page.locator("[data-dates-dropdown]"));
});

test("Escape closes the list, then its popover, then the dialog", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: scoresheetPhotoCommands() });
    await page.goto("/");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Import Game" });
    await dialog.getByRole("button", { name: "Photo", exact: true }).click();
    await dialog.getByRole("button", { name: /^AI model: / }).click();
    const model = page.getByRole("textbox", { name: "Model" });
    await model.click();
    const option = page.getByRole("option", { name: "Vision Model" });
    await expectEscapeClosesOnlyLayer(page, dialog, option);
    await expect(model).toBeVisible();
    await expectEscapeClosesLayerFirst(page, dialog, model);
});

test("Escape closes each list and the calendar of Edit game data before the dialog", async ({
    page,
    mockScenario,
}) => {
    const [game] = gameOpeningFixture.games;
    await mockScenario({
        commands: filesWorkspaceCommands([[]], {
            ...gameOpeningCommands,
            get_games: { result: { data: [game], count: 1 } },
            get_db_game: { result: { kind: "found", game } },
        }),
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const row = page.getByRole("row").filter({ hasText: game.white });
    const dialog = page.getByRole("dialog", { name: "Edit game data", exact: true });
    const layers = [
        { field: "Result", layer: page.getByRole("option", { name: "1/2-1/2", exact: true }) },
        { field: "Time control", layer: page.getByRole("option", { name: "Custom" }) },
        { field: "Date", layer: page.locator("[data-dates-dropdown]") },
    ];
    for (const { field, layer } of layers) {
        await row.click();
        await page.keyboard.press("F2");
        await dialog.getByLabel(field, { exact: true }).click();
        await expectEscapeClosesLayerFirst(page, dialog, layer);
    }
});

test("Escape closes the licence texts before About", async ({ page, mockScenario, capture }) => {
    await mockScenario({ commands: {} });
    await page.goto("/settings");
    await page.getByRole("button", { name: "Application menu", exact: true }).click();
    await page.getByRole("menuitem", { name: "Help", exact: true }).click();
    await page.getByRole("menuitem", { name: "About", exact: true }).click();
    const about = page.getByRole("dialog", { name: "ChessRiddle Studio", exact: true });
    await about.getByRole("button", { name: "Open-source licenses", exact: true }).click();
    const licenses = page.getByRole("dialog", { name: "Open-source licenses", exact: true });
    await expect(licenses).toContainText("Copyright (c) 2026 the oschess-cb-bridge contributors");
    await expect(licenses).toHaveCSS("opacity", "1");
    await capture("about-licenses");
    await expectEscapeClosesLayerFirst(page, about, licenses);
});
