import type { Token } from "../src/bindings/generated";
import {
    closeSelectedWorkspaceTab,
    dragMosaicDivider,
    expect,
    expectCollapseOpened,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    goToLibrary,
    holdZeroDelayTimers,
    newWorkspaceTabButton,
    openApplicationMenu,
    openWorkspaceTabActions,
    pgnFileCommands,
    seedAnalysisEngines,
    selectFilesTreeRow,
    test,
    type MockScenario,
} from "./fixtures";
import type { Locator, Page } from "@playwright/test";

// After a pointer action anywhere in a board tab, keyboard focus is back on the board, so the move
// keys step the game without a click on the board. Text fields, dialogs and Tab-key navigation
// keep their keyboard.

/**
 * How long a negative check waits for a key or a deferred focus move to show an effect. The app
 * moves focus one macrotask after an event and steps moves synchronously, so this is ample.
 */
const SETTLE_MS = 150;

const board = (page: Page) => page.getByRole("group", { name: /^Chessboard, / });
const fileTab = (page: Page) =>
    page.locator("header [role='tablist'] [role='tab']").filter({ hasText: /Weiss|Najdorf/ });

/** The current move's SAN, or "start" before the first move. */
async function currentMove(page: Page): Promise<string> {
    const current = page.locator('[data-notation-current="true"] button');
    return (await current.count()) === 0 ? "start" : ((await current.first().textContent()) ?? "");
}

/** One move key steps the game (the file game is 1. e4 c5). */
async function expectMoveKeysStep(page: Page) {
    const before = await currentMove(page);
    const key = before === "c5" ? "ArrowLeft" : "ArrowRight";
    await page.keyboard.press(key);
    await expect.poll(() => currentMove(page)).not.toBe(before);
}

/** The board holds focus and one move key steps the game (the file game is 1. e4 c5). */
async function expectMoveKeysOnBoard(page: Page) {
    await expect(board(page)).toBeFocused();
    const before = await currentMove(page);
    const key = before === "c5" ? "ArrowLeft" : "ArrowRight";
    await page.keyboard.press(key);
    await expect.poll(() => currentMove(page)).not.toBe(before);
    await expect(board(page)).toBeFocused();
}

async function expectMoveKeysIgnored(page: Page, key = "ArrowRight") {
    const before = await currentMove(page);
    await page.keyboard.press(key);
    await page.waitForTimeout(SETTLE_MS);
    expect(await currentMove(page)).toBe(before);
}

async function openFileGame(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    commands = pgnFileCommands,
): Promise<void> {
    // These checks change the file tab (Flip Board) without writing it; the mock has no write_game.
    await page.addInitScript(() => localStorage.setItem("auto-save", "false"));
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], commands),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: /choose folder/i }).click();
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await expect(board(page)).toBeVisible();
    await expect(page.getByRole("cell", { name: "e4, empty", exact: true })).toHaveCount(1);
}

// No check here writes the file tab. The mock has no write_game, and an unmocked call surfaces
// only as a short-lived error notification, which the shared fixtures do not fail on.
test.afterEach(async ({ page }) => {
    const writes = await page.evaluate(
        () =>
            window.__E2E_TAURI__.invocations().filter(({ command }) => command === "write_game")
                .length,
    );
    expect(writes).toBe(0);
});

/**
 * Presses Escape once the open menu holds the keyboard. Under load WebKit paints the menu a moment
 * before its focus timer moves focus in, and an Escape in between never reaches it (f-20261207-02).
 */
async function closeMenuWithEscape(page: Page) {
    await expect
        .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="menu"]'))))
        .toBe(true);
    await page.keyboard.press("Escape");
}

async function click(locator: Locator) {
    await expect(locator).toBeVisible();
    await locator.click();
}

test("board-focus: a clicked panel tab, button, grip or divider hands the move keys to the board", async ({
    page,
    mockScenario,
}) => {
    await openFileGame(page, mockScenario);

    await click(page.getByRole("tab", { name: "Annotate", exact: true }));
    await expectMoveKeysOnBoard(page);

    await click(page.getByRole("tab", { name: "Info", exact: true }));
    await expectMoveKeysOnBoard(page);

    await click(page.getByRole("button", { name: /^Flip Board/ }));
    await expectMoveKeysOnBoard(page);

    // The grip opens its menu, which keeps the keyboard; closing it returns focus to the grip,
    // which hands it on to the board.
    const grip = page.locator("[data-arrange-grip]").first();
    await click(grip);
    await expect(page.getByRole("menu")).toBeVisible();
    await closeMenuWithEscape(page);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expectMoveKeysOnBoard(page);

    const root = page.locator(".mosaic-root").first();
    const split = page.locator(".mosaic-split").first();
    await expect(split).toBeVisible();
    const direction = (await split.getAttribute("class"))?.includes("-row") ? "row" : "column";
    await dragMosaicDivider(page, { root, split, percentage: 55, direction });
    await expectMoveKeysOnBoard(page);
});

test("board-focus: a move key pressed before the focus is back on the board steps the game", async ({
    page,
    mockScenario,
}) => {
    await openFileGame(page, mockScenario);
    await holdZeroDelayTimers(page);
    const annotate = page.getByRole("tab", { name: "Annotate", exact: true });
    await click(annotate);
    await expect(annotate).toBeFocused();
    await expectMoveKeysStep(page);
    await expect(board(page)).toBeFocused();
});

test("board-focus: an expanded game-list accordion header gives the move keys back", async ({
    page,
    mockScenario,
}) => {
    await openFileGame(page, mockScenario);
    await click(page.getByRole("tab", { name: "Info", exact: true }));
    const header = page.locator(".mantine-Accordion-control").first();
    await click(header);
    await expect(header).toHaveAttribute("aria-expanded", "true");
    await expectMoveKeysOnBoard(page);
});

test("board-focus: a Mantine slider gives the move keys back after a click and a drag", async ({
    page,
    mockScenario,
}) => {
    await seedAnalysisEngines(page, [
        {
            id: "focus-engine",
            name: "Focus Stockfish",
            handleId: "focus-handle",
            settings: [
                { type: "string", name: "Threads", value: "1" },
                { type: "string", name: "Hash", value: "16" },
            ],
        },
    ]);
    await openFileGame(page, mockScenario);
    await click(page.getByRole("tab", { name: "Analysis", exact: true }));
    const card = page.locator('[data-engine-card-id="focus-engine"]');
    await click(card.getByRole("button", { name: "Settings", exact: true }));
    const slider = page.getByRole("slider", { name: "Size of Hash" });
    await expectCollapseOpened(slider);
    const value = await slider.getAttribute("aria-valuenow");

    await slider.click();
    await expectMoveKeysOnBoard(page);
    expect(await slider.getAttribute("aria-valuenow")).toBe(value);

    const box = (await slider.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await expectMoveKeysOnBoard(page);
});

test("board-focus: switching or closing workspace tabs leaves the move keys on the board", async ({
    page,
    mockScenario,
}) => {
    await openFileGame(page, mockScenario);

    // From another board tab.
    await newWorkspaceTabButton(page).click();
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expect(board(page)).toBeVisible();
    await click(fileTab(page));
    await expect(fileTab(page)).toHaveAttribute("aria-selected", "true");
    await expectMoveKeysOnBoard(page);

    // From the new-tab home.
    await newWorkspaceTabButton(page).click();
    await expect(board(page)).toHaveCount(0);
    await click(fileTab(page));
    await expectMoveKeysOnBoard(page);

    // From another page.
    await goToLibrary(page);
    await expect(board(page)).toHaveCount(0);
    await click(fileTab(page));
    await expectMoveKeysOnBoard(page);

    // Closing the selected new-tab home with its × activates a board tab, whose board takes focus.
    const homeTab = page
        .locator("header [role='tablist'] [role='tab']")
        .filter({ hasText: /^New Tab$/ });
    await click(homeTab);
    await expect(board(page)).toHaveCount(0);
    await closeSelectedWorkspaceTab(page);
    await expect(homeTab).toHaveCount(0);
    await expect(board(page)).toBeFocused();
    await click(fileTab(page));
    await expectMoveKeysOnBoard(page);
});

test("board-focus: closing the application menu returns the move keys to the board", async ({
    page,
    mockScenario,
}) => {
    await openFileGame(page, mockScenario);
    await openApplicationMenu(page);
    await expect(page.getByRole("menu")).toBeVisible();
    await closeMenuWithEscape(page);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expectMoveKeysOnBoard(page);
});

test("board-focus: the comment editor and the move input keep their arrow keys", async ({
    page,
    mockScenario,
}) => {
    await page.addInitScript(() => localStorage.setItem("move-input", "true"));
    await openFileGame(page, mockScenario);

    // The comment editor (TipTap contenteditable).
    await click(page.getByRole("tab", { name: "Annotate", exact: true }));
    const editor = page.locator(".tiptap");
    await click(editor);
    await page.waitForTimeout(SETTLE_MS);
    await expect(editor).toBeFocused();
    await expectMoveKeysIgnored(page);
    await page.keyboard.press("Escape");

    // The typed move input.
    const moveInput = page.getByPlaceholder("Enter move");
    await click(moveInput);
    await page.waitForTimeout(SETTLE_MS);
    await expect(moveInput).toBeFocused();
    await expectMoveKeysIgnored(page);
});

// WebKit keeps the caret in a comment that lost the focus, and keys then still edit the comment.
test("board-focus: after leaving a comment no key edits it and the move keys step past comments", async ({
    page,
    mockScenario,
}) => {
    const tokens: Token[] = [
        { type: "Header", value: { tag: "Result", value: "*" } },
        { type: "San", value: "e4" },
        { type: "Comment", value: "First comment" },
        { type: "San", value: "c5" },
        { type: "Comment", value: "Second comment" },
        { type: "Outcome", value: "*" },
    ];
    await openFileGame(page, mockScenario, { ...pgnFileCommands, lex_pgn: { result: tokens } });
    await click(page.getByRole("tab", { name: "Annotate", exact: true }));
    const editor = page.locator(".tiptap");
    const move = (san: string) =>
        page.locator("#bottomRight").getByRole("button", { name: san, exact: true });

    for (const leave of ["Escape", "click"] as const) {
        await click(move("c5"));
        await expect(editor).toHaveText("Second comment");
        await click(editor);
        await expect(editor).toBeFocused();
        if (leave === "Escape") await page.keyboard.press("Escape");
        else await click(move("c5"));
        await expect(editor).not.toBeFocused();

        for (const key of ["x", "Backspace"]) {
            await page.keyboard.press(key);
            await page.waitForTimeout(SETTLE_MS);
            await expect(editor).toHaveText("Second comment");
            await expect(editor).not.toBeFocused();
        }

        for (const [san, comment] of [
            ["e4", "First comment"],
            ["start", ""],
        ]) {
            await page.keyboard.press("ArrowLeft");
            await expect.poll(() => currentMove(page)).toBe(san);
            await expect(editor).toHaveText(comment);
            await page.waitForTimeout(SETTLE_MS);
            await expect(editor).not.toBeFocused();
        }
    }

    // The focus brings the caret back without a click, and the arrow keys move it in the text.
    await click(move("c5"));
    await editor.focus();
    await page.waitForTimeout(SETTLE_MS);
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("!");
    await expect(editor).toHaveText("Second commen!t");
    expect(await currentMove(page)).toBe("c5");
});

// The comment gives up its selection to the address field; the link still goes on the marked text.
test("board-focus: text marked in a comment takes the link entered in the toolbar", async ({
    page,
    mockScenario,
}) => {
    await openFileGame(page, mockScenario);
    await click(page.getByRole("tab", { name: "Annotate", exact: true }));
    const editor = page.locator(".tiptap");
    await click(editor);
    await page.keyboard.type("Read this");
    await page.keyboard.press("Shift+Home");
    await click(page.getByRole("button", { name: "Link", exact: true }));
    const address = page.getByRole("textbox", { name: /url/i });
    await expect(address).toBeFocused();
    await page.keyboard.type("https://example.com");
    await page.keyboard.press("Enter");
    await expect(editor.locator("a")).toHaveText("Read this");
});

test("board-focus: a dialog keeps its keys and Tab navigation keeps its focus", async ({
    page,
    mockScenario,
}) => {
    await openFileGame(page, mockScenario);

    // An open dialog owns the keyboard, also after a click on its non-field content.
    await click(page.getByRole("tab", { name: "Info", exact: true }));
    await expectMoveKeysOnBoard(page);
    const actions = await openWorkspaceTabActions(page, fileTab(page));
    await actions.getByRole("menuitem", { name: /rename/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("heading").first().click();
    await page.waitForTimeout(SETTLE_MS);
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await expectMoveKeysIgnored(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    // After the dialog's exit transition the move keys work again.
    await page.waitForTimeout(SETTLE_MS);
    await expectMoveKeysStep(page);

    // Focus reached by the Tab key stays on the control Tab put it on (no text field here).
    await click(page.getByRole("tab", { name: "Annotate", exact: true }));
    await expect(board(page)).toBeFocused();
    await page.keyboard.press("Tab");
    const tabbed = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        active?.setAttribute("data-tabbed-to", "");
        return {
            tag: active?.tagName ?? null,
            editable: active?.isContentEditable ?? false,
            onBody: active === document.body,
        };
    });
    expect(tabbed.onBody).toBe(false);
    expect(tabbed.editable).toBe(false);
    expect(["INPUT", "TEXTAREA", "SELECT"]).not.toContain(tabbed.tag);
    await page.waitForTimeout(SETTLE_MS);
    await expect(page.locator("[data-tabbed-to]")).toBeFocused();
    await expect(board(page)).not.toBeFocused();
});
