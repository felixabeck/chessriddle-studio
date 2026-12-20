import type { Page } from "@playwright/test";
import { dragBoard, expect, preserveStorageForReload, test } from "./fixtures";

const COMMANDS = {
    close_second_window: { result: null },
    focus_second_window: { result: null },
    second_window_screen_connected: { result: true },
};

async function openAnalysisBoard(page: Page) {
    // While the fixture's request guard is on, Playwright never answers a popup's own requests, so
    // the second window would get no style sheet.
    await page.context().unroute("**/*");
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
}

/** Moves the strip's `panel` out through the strip's arrange menu. */
async function chooseSecondWindow(page: Page, panel: string) {
    await page.locator('[data-arrange-grip="topRight"]').click();
    await page.getByRole("menuitem", { name: panel, exact: true }).click();
}

async function moveOut(page: Page, panel: string): Promise<Page> {
    const popup = page.waitForEvent("popup");
    await chooseSecondWindow(page, panel);
    return popup;
}

const invocationCount = (page: Page, name: string) =>
    page.evaluate(
        (wanted) =>
            window.__E2E_TAURI__.invocations().filter(({ command }) => command === wanted).length,
        name,
    );

test("second-window: a panel moves out, follows the board both ways and comes back", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: COMMANDS });
    await openAnalysisBoard(page);
    const strip = page.getByRole("tab", { name: "Annotate", exact: true });
    await expect(strip).toBeVisible();

    const second = await moveOut(page, "Annotate");
    await second.setViewportSize({ width: 900, height: 640 });
    const panel = second.locator('[data-panel-area="annotate"]');
    await expect(panel).toBeVisible();
    await expect(strip).toHaveCount(0);
    expect(await second.title()).toContain("Second window");

    // The look is the app's: the same theme and background as the main window.
    const look = (target: Page) =>
        target.evaluate(() => ({
            mode: document.compatMode,
            scheme: document.documentElement.getAttribute("data-mantine-color-scheme"),
            font: getComputedStyle(document.body).fontFamily,
            background: getComputedStyle(document.body).backgroundColor,
        }));
    expect(await look(second)).toEqual(await look(page));

    // From the board to the panel: a move played here is the one annotated there.
    const board = page.locator("[data-board-surface] cg-board").first();
    await dragBoard(page, board, "e2", "e4", "left");
    const good = panel.getByRole("button", { name: "Good", exact: true });
    await expect(good).toBeEnabled();

    // From the panel to the board: a mark set there shows in the notation here.
    const notation = page.locator("[data-board-area='bottomRight']");
    await good.click();
    await expect(notation).toContainText("e4!");

    // Text typed there is a comment, not a shortcut; the move keys work after a click beside it.
    await panel.locator('[contenteditable="true"]').first().click();
    await second.keyboard.type("best by test");
    await expect(notation).toContainText("best by test");
    await panel.locator("[data-panel-header='annotate']").click({ position: { x: 60, y: 10 } });
    await second.keyboard.press("ArrowLeft");
    await expect(good).toBeDisabled();
    await second.keyboard.press("ArrowRight");
    await expect(good).toBeEnabled();

    await expect(second).toHaveScreenshot("second-window-annotate.png");
    await expect(page).toHaveScreenshot("second-window-main.png");

    await panel.getByRole("button", { name: "Return to the main window" }).click();
    await expect(strip).toHaveAttribute("aria-selected", "true");
    expect(await invocationCount(page, "close_second_window")).toBe(1);
});

test("second-window: hints and menus open in the window they belong to", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: COMMANDS });
    await openAnalysisBoard(page);
    const second = await moveOut(page, "Info");
    await second.setViewportSize({ width: 900, height: 640 });
    await second.getByRole("button", { name: "Return to the main window" }).hover();
    await expect(second.getByRole("tooltip")).toHaveText("Return to the main window");
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    // A menu opens there as well, styled and within reach of its field.
    const field = second.getByLabel("Time control").first();
    await field.click();
    const options = second.getByRole("option");
    await expect(options.first()).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
    const [fieldBox, optionBox] = [await field.boundingBox(), await options.first().boundingBox()];
    expect(Math.abs(optionBox!.x - fieldBox!.x)).toBeLessThan(40);
});

test("second-window: two panels share the window and a closed window returns both", async ({
    page,
    mockScenario,
    emitTauriEvent,
}) => {
    await mockScenario({ commands: COMMANDS });
    await openAnalysisBoard(page);
    const second = await moveOut(page, "Info");
    await second.setViewportSize({ width: 1000, height: 640 });
    await expect(second.locator("[data-panel-area]")).toHaveCount(1);
    await chooseSecondWindow(page, "Annotate");
    await expect(second.locator("[data-panel-area]")).toHaveCount(2);
    await expect(second).toHaveScreenshot("second-window-two-panels.png");

    // Without a board the window stays and says what belongs there.
    await page.getByRole("button", { name: /^New Tab$/ }).click();
    await expect(second.getByText(/fills up when a game is open/).first()).toBeVisible();
    await expect(second).toHaveScreenshot("second-window-no-board.png");
    await page
        .getByRole("tab", { name: /Analysis Board/ })
        .first()
        .click();
    await expect(second.locator("[data-panel-area]")).toHaveCount(2);

    await emitTauriEvent({
        event: "second-window-changed",
        payload: { change: { kind: "closed" } },
    });
    await expect(page.getByRole("tab", { name: "Info", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Annotate", exact: true })).toBeVisible();
});

test("second-window: a start reopens it with its panels", async ({ page, mockScenario }) => {
    await mockScenario({ commands: COMMANDS });
    await openAnalysisBoard(page);
    const first = await moveOut(page, "Info");
    await expect(first.locator('[data-panel-area="info"]')).toBeVisible();

    const popup = page.waitForEvent("popup");
    await first.close();
    await preserveStorageForReload(page);
    const reopened = await popup;
    await expect(reopened.locator('[data-panel-area="info"]')).toBeVisible();
    await expect(page.getByRole("tab", { name: "Info", exact: true })).toHaveCount(0);
});
