import type { Locator, Page } from "@playwright/test";
import {
    chooseBoardMoreAction,
    dragBoard,
    dragMosaicDivider,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    focusByKeyboard,
    openApplicationSubmenu,
    pgnFileCommands,
    preserveStorageForReload,
    recordClipboardWrites,
    seedAnalysisEngines,
    selectFilesTreeRow,
    setSecondWindowFocused,
    test,
} from "./fixtures";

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

    // Without a board the window stays and says that its panels have nothing to show.
    await page.getByRole("button", { name: /^New Tab$/ }).click();
    await expect(second.getByText(/has nothing to show for what is open/).first()).toBeVisible();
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

test("second-window: a panel the open board does not have leaves no blank tile", async ({
    page,
    mockScenario,
}) => {
    const repertoire = {
        ...filesWorkspaceFixture.pgnFile,
        handle: { id: { id: "second-window-repertoire" }, kind: "fileWorkspace" as const },
        name: "White repertoire",
        metadata: { type: "repertoire" as const, tags: [] },
        gameCount: 1,
    };
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoire]], {
            ...pgnFileCommands,
            ...COMMANDS,
            count_pgn_games: { result: 1 },
        }),
    });
    await page.context().unroute("**/*");
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoire.name);
    await page.locator('[data-line-index="0"] [role="button"]').dblclick();
    await expect(page).toHaveURL("/");

    const second = await moveOut(page, "Repertoire");
    await second.setViewportSize({ width: 1000, height: 640 });
    await chooseSecondWindow(page, "Annotate");
    const repertoirePanel = second.locator('[data-panel-area="repertoire"]');
    const annotate = second.locator('[data-panel-area="annotate"]');
    await expect(annotate).toBeVisible();
    await dragMosaicDivider(second, {
        root: second.locator("[data-second-window] .mosaic-root"),
        split: second.locator(".mosaic-split"),
        percentage: 35,
        direction: "row",
    });
    const width = async (panel: typeof repertoirePanel) => (await panel.boundingBox())!.width;
    await expect.poll(() => width(repertoirePanel)).toBeLessThan(400);
    const resized = await width(repertoirePanel);

    // An ordinary game has no Repertoire panel: what it does have fills the window.
    await page.getByRole("button", { name: /^New Tab$/ }).click();
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expect(second.locator('[data-board-area="repertoire"]')).toHaveCount(0);
    await expect.poll(() => width(annotate)).toBeGreaterThan(950);
    const nothing = second.getByText(/has nothing to show for what is open/);
    await expect(nothing).toHaveCount(1);
    await expect(nothing).toBeHidden();

    const repertoireTab = page.getByRole("tab", { name: /Weiss|White repertoire/ }).first();
    await repertoireTab.click();
    await expect(repertoirePanel).toBeVisible();
    expect(Math.abs((await width(repertoirePanel)) - resized)).toBeLessThanOrEqual(1);

    // Alone in the window it keeps its tile, which says why it is empty and offers the way back.
    await annotate.getByRole("button", { name: "Return to the main window" }).click();
    await page
        .getByRole("tab", { name: /Analysis Board/ })
        .first()
        .click();
    await expect(nothing).toBeVisible();
    await expect(second).toHaveScreenshot("second-window-absent-panel.png");
    await second.getByRole("button", { name: "Return to the main window" }).click();
    expect(await invocationCount(page, "close_second_window")).toBe(1);
    await repertoireTab.click();
    await expect(page.getByRole("tab", { name: "Repertoire", exact: true })).toBeVisible();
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

test("second-window: the Coach moves there from its dock and stays with and without a board", async ({
    page,
    mockScenario,
    emitTauriEvent,
}) => {
    await seedAnalysisEngines(page, [
        { id: "coach-engine", name: "Coach Stockfish", handleId: "coach-engine-handle" },
    ]);
    const answer = "Your last games show that you lose most points in rook endgames.";
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    await mockScenario({
        commands: {
            ...COMMANDS,
            coach_available: { result: true },
            coach_connection_handles: { result: ["conn-1"] },
            coach_connections: {
                result: [
                    {
                        handle: "conn-1",
                        kind: "api",
                        label: "OpenAI",
                        address: "https://api.openai.com/v1",
                        hasKey: true,
                        status: "ready",
                    },
                ],
            },
            coach_models: {
                result: {
                    models: [
                        {
                            id: "gpt-test",
                            name: "GPT Test",
                            effortLevels: [],
                            defaultEffort: null,
                        },
                    ],
                    truncated: false,
                },
            },
            review_cache_query_reviewed_window: { result: { rows: [], cut: false } },
            personal_turn: {
                result: {
                    type: "completed",
                    text: answer,
                    segments: [{ type: "text", text: answer }],
                },
            },
            notebook_list_coach_changes: { result: [] },
        },
    });
    await page.context().unroute("**/*");
    await page.goto("/");
    const ask = page.getByRole("button", { name: "Ask the Coach", exact: true });
    await ask.click();
    const dock = page.getByTestId("coach-dock");
    const popup = page.waitForEvent("popup");
    await dock.getByRole("button", { name: "Move to second window" }).click();
    const second = await popup;
    await second.setViewportSize({ width: 700, height: 640 });
    const coach = second.locator('[data-panel-area="coach"]');
    await expect(coach).toBeVisible();
    await expect(dock).toHaveCount(0);

    const question = coach.getByRole("textbox", { name: /Ask your Coach/ });
    await question.fill("What should I work on?");
    await question.press("Enter");
    await expect(coach.getByTestId("personal-coach-answer")).toContainText("rook endgames");

    // A picture dragged over the chat shows there where it would go.
    const box = (await coach.getByTestId("personal-coach-body").boundingBox())!;
    const position = { window: "second", x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await emitTauriEvent({
        event: "pgn-file-drag",
        payload: { kind: "enter", carriesPgn: false, carriesPictures: true, position },
    });
    await expect(coach.getByText("Drop pictures here")).toBeVisible();
    await emitTauriEvent({ event: "pgn-file-drag", payload: { kind: "leave" } });
    await expect(coach.getByText("Drop pictures here")).toHaveCount(0);
    await expect(second).toHaveScreenshot("second-window-coach.png");

    // The header button brings the window forward instead of opening the dock.
    await ask.click();
    expect(await invocationCount(page, "focus_second_window")).toBe(1);
    await expect(dock).toHaveCount(0);
    // So does the Help menu.
    await openApplicationSubmenu(page, "Help");
    await page.getByRole("menuitem", { name: "Ask the Coach", exact: true }).click();
    expect(await invocationCount(page, "focus_second_window")).toBe(2);
    await expect(dock).toHaveCount(0);

    // With a board the same conversation goes on, now about its position.
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expect(page.locator("[data-board-surface] cg-board").first()).toBeVisible();
    await expect(coach.getByTestId("personal-coach-answer")).toContainText("rook endgames");
    await coach.getByRole("button", { name: "Return to the main window" }).click();
    await expect(page.getByRole("tab", { name: "Coach", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
});

test("second-window: an engine and the notation move there, and editing a position stays here", async ({
    page,
    mockScenario,
}) => {
    await seedAnalysisEngines(page, [
        { id: "one", name: "Engine One", handleId: "one-handle" },
        { id: "two", name: "Engine Two", handleId: "two-handle" },
    ]);
    await mockScenario({ commands: COMMANDS });
    await openAnalysisBoard(page);
    await page.getByRole("tab", { name: "Analysis", exact: true }).click();
    const listed = page.locator('[data-engine-card-id="one"]');
    await listed.locator("[data-arrange-grip]").click();
    const popup = page.waitForEvent("popup");
    await page.getByRole("menuitem", { name: "Move to second window" }).click();
    const second = await popup;
    await second.setViewportSize({ width: 1100, height: 700 });
    const engine = second.locator("[data-engine-window]");
    await expect(engine).toHaveAttribute("data-engine-window", "one");
    await expect(listed).toHaveCount(0);

    const here = page.locator("[data-board-area='bottomRight']");
    const there = second.locator("[data-board-area='bottomRight']");
    await here.getByRole("button", { name: "Move to second window" }).click();
    await expect(there.getByText("Notation", { exact: true })).toBeVisible();
    const board = page.locator("[data-board-surface] cg-board").first();
    await dragBoard(page, board, "e2", "e4", "left");
    await expect(there).toContainText("e4");
    await expect(second).toHaveScreenshot("second-window-engine-notation.png");
    await expect(page).toHaveScreenshot("second-window-main-without-notation.png");

    // The card's name puts another engine in its place, there as well as here.
    await engine.locator("[data-engine-switch]").click();
    await second.getByRole("menuitem", { name: "Engine Two" }).click();
    await expect(engine).toHaveAttribute("data-engine-window", "two");
    await expect(listed).toBeVisible();

    // Pieces are dragged from the editing card onto the board, so it opens beside it.
    await there.getByRole("button", { name: "Return to the main window" }).click();
    await expect(here).toContainText("e4");
    await expect(here.locator("[data-arrange-grip]")).toHaveCount(1);
    await here.getByRole("button", { name: "Move to second window" }).click();
    await expect(there).toContainText("e4");
    await expect(there.locator("[data-arrange-grip]")).toHaveCount(0);
    await chooseBoardMoreAction(page, /^Edit Position/);
    await expect(here.getByPlaceholder("Enter FEN", { exact: true })).toBeVisible();
    await expect(there).toBeEmpty();

    await second
        .locator("[data-engine-window]")
        .getByRole("button", { name: "Return to the main window" })
        .click();
    await expect(page.locator('[data-engine-card-id="two"]')).toBeVisible();
});

test("second-window: Copy there writes through that window's own clipboard", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: COMMANDS });
    await openAnalysisBoard(page);
    const second = await moveOut(page, "Info");
    // Chromium refuses a write through the clipboard of a window the user did not click in.
    const copiedHere = await recordClipboardWrites(page);
    const copiedThere = await recordClipboardWrites(second);

    await second.getByRole("button", { name: "Copy", exact: true }).click();
    await expect.poll(copiedThere).toEqual([expect.stringContaining("[Event ")]);
    expect(await copiedHere()).toEqual([]);
});

test("second-window: dialogs, popovers and menus there hold the keyboard and give it back", async ({
    page,
    mockScenario,
}) => {
    await seedAnalysisEngines(page, [
        { id: "one", name: "Engine One", handleId: "one-handle" },
        { id: "two", name: "Engine Two", handleId: "two-handle" },
    ]);
    await mockScenario({ commands: COMMANDS });
    await openAnalysisBoard(page);
    const second = await moveOut(page, "Report");
    await second.setViewportSize({ width: 1100, height: 700 });
    const board = page.locator("[data-board-surface] cg-board").first();
    await dragBoard(page, board, "e2", "e4", "left");
    const holdsFocus = (layer: Locator) =>
        layer.evaluate((element) => element.contains(element.ownerDocument.activeElement));

    // A dialog.
    const generate = second.getByRole("button", { name: "Generate report" });
    await focusByKeyboard(generate);
    await second.keyboard.press("Enter");
    const dialog = second.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Close dialog" })).toBeFocused();
    // More presses than the dialog has controls, so the Tab key goes round at least once.
    for (let press = 0; press < 14; press += 1) {
        await second.keyboard.press("Tab");
        expect(await holdsFocus(dialog)).toBe(true);
    }
    // A Tab in the main window belongs to the main window, also from the dialog's last control.
    await dialog.getByRole("button", { name: "Close dialog" }).focus();
    await second.keyboard.press("Shift+Tab");
    expect(await holdsFocus(dialog)).toBe(true);
    const last = await dialog.evaluateHandle((element) => element.ownerDocument.activeElement);
    const feedback = page.getByRole("button", { name: "Feedback", exact: true });
    await feedback.focus();
    await page.keyboard.press("Tab");
    await expect(feedback).not.toBeFocused();
    expect(await last.evaluate((element) => element === element?.ownerDocument.activeElement)).toBe(
        true,
    );
    await second.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(generate).toBeFocused();

    // A popover and a menu.
    await chooseSecondWindow(page, "Analysis");
    const engines = second.getByRole("button", { name: "Select engines" });
    await focusByKeyboard(engines);
    await second.keyboard.press("Enter");
    await expect(second.getByRole("checkbox").first()).toBeFocused();
    await second.keyboard.press("Escape");
    await expect(engines).toBeFocused();

    await page
        .locator("[data-board-area='bottomRight']")
        .getByRole("button", { name: "Move to second window" })
        .click();
    const options = second.getByRole("button", { name: "View options", exact: true });
    await focusByKeyboard(options);
    await second.keyboard.press("Enter");
    const menu = second.getByRole("menu");
    await expect.poll(() => menu.isVisible().then((shown) => shown && holdsFocus(menu))).toBe(true);
    await second.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(options).toBeFocused();
});

test("second-window: a dialog the board or the app opens comes up where the player works", async ({
    page,
    mockScenario,
    emitTauriEvent,
}) => {
    await mockScenario({ commands: COMMANDS });
    await openAnalysisBoard(page);
    const board = page.locator("[data-board-surface] cg-board").first();
    await dragBoard(page, board, "e2", "e4", "left");
    const popup = page.waitForEvent("popup");
    await page
        .locator("[data-board-area='bottomRight']")
        .getByRole("button", { name: "Move to second window" })
        .click();
    const second = await popup;
    await second.setViewportSize({ width: 1100, height: 800 });
    const move = second.getByRole("button", { name: "e4", exact: true });
    await expect(move).toBeVisible();

    // By shortcut, from either window.
    for (const [here, other] of [
        [second, page],
        [page, second],
    ]) {
        await setSecondWindowFocused(second, here === second);
        await here.keyboard.press("Control+p");
        await expect(here.getByRole("dialog")).toContainText("Print");
        await expect(other.getByRole("dialog")).toHaveCount(0);
        await expect(here.locator("[data-print-page-count]")).toBeVisible();
        await here.keyboard.press("Escape");
        await expect(here.getByRole("dialog")).toHaveCount(0);
    }

    // From the notation's move menu. Text typed there reaches the note.
    await setSecondWindowFocused(second, true);
    await move.click({ button: "right" });
    await second.getByRole("menuitem", { name: "Add takeaway", exact: true }).click();
    const note = second.getByTestId("game-note-dialog");
    await expect(note).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect
        .poll(() =>
            second
                .getByRole("dialog")
                .evaluate((element) => element.contains(element.ownerDocument.activeElement)),
        )
        .toBe(true);
    await note.getByTestId("game-note-takeaway-text-0").click();
    await second.keyboard.type("Take the centre");
    await expect(note.getByTestId("game-note-takeaway-text-0")).toHaveValue("Take the centre");
    await second.screenshot({ path: test.info().outputPath("note-in-second-window.png") });

    // The window closes under the dialog: the note goes on in the main window.
    await emitTauriEvent({
        event: "second-window-changed",
        payload: { change: { kind: "closed" } },
    });
    await expect(
        page.getByTestId("game-note-dialog").getByTestId("game-note-takeaway-text-0"),
    ).toHaveValue("Take the centre");
});
