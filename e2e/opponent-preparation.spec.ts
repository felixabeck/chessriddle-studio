import {
    activeWorkspaceTab,
    expect,
    gameOpeningFixture,
    gotoPreservingStorage,
    seedBoardLayouts,
    test,
    toggleNotationViewOption,
    waitForFontsSettled,
} from "./fixtures";
import { dutchPreparationCommands, preparationCommands } from "./opponentPreparationFixtures";

test("opponent-preparation: lists lines and gaps and opens a line at its position", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("font-size", "100");
        localStorage.setItem("auto-save", "false");
    });
    await page.clock.setFixedTime(new Date("2026-11-08T12:00:00Z"));

    await mockScenario({ commands: preparationCommands() });

    // Establish the library workspace through the normal Library flow.
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect(page.getByText("Black vs e4")).toBeVisible();

    // Open the database player card and switch to the Preparation tab.
    await gotoPreservingStorage(page, `/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const preview = players.locator('[data-database-pane="preview"]');
    await preview.getByRole("tab", { name: "Preparation", exact: true }).click();

    const prep = preview.locator("[data-player-preparation]");
    await expect(prep.locator("[data-preparation-summary]")).toContainText("26 games");
    await expect(prep.locator("[data-preparation-lines]")).toContainText("Sicilian Najdorf");
    await expect(prep.locator("[data-preparation-lines]")).toContainText("6 of 26 games");
    await expect(prep.locator("[data-preparation-gaps]")).toContainText("♗b5+");
    await expect(prep.locator("[data-preparation-gaps]")).toContainText("♘c3");

    await assertNoHorizontalOverflow();
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
    await expect(preview).toHaveScreenshot("opponent-preparation-tab.png");

    // Unticking his first move takes its positions out of the training; ticking brings them back.
    const start = prep.locator("[data-preparation-train-start]");
    await expect(start).toContainText("Train 5 positions");
    const firstMove = prep.getByRole("checkbox", { name: "Train 1. e4", exact: true });
    await firstMove.click();
    await expect(start).not.toContainText("5 positions");
    await firstMove.click();
    await expect(start).toContainText("Train 5 positions");

    // The period names the window it took, and its list explains the rule.
    const period = prep.locator("[data-preparation-period]");
    await expect(period).toHaveValue("Automatic (3 years)");
    await period.click();
    await expect(page.getByRole("option", { name: /^Automatic \(3 years\)/ })).toContainText(
        "Last 3 years, or further back if there are fewer than 20 games",
    );
    await expect(preview).toHaveScreenshot("opponent-preparation-period-list.png");
    await page.keyboard.press("Escape");

    const chance = prep.getByRole("button", { name: "Chance", exact: true }).first();
    const chanceFits = await chance.evaluate(
        (heading) =>
            heading.querySelector("svg")!.getBoundingClientRect().right <=
            heading.closest("table")!.getBoundingClientRect().right,
    );
    expect(chanceFits).toBe(true);
    await chance.hover();
    await expect(page.getByRole("tooltip")).toContainText("Newer games count more.");
    await expect(preview).toHaveScreenshot("opponent-preparation-chance-hint.png");
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    // Raising the minimum drops the gap played in only 4 games, without a new search.
    const minGames = prep.getByRole("textbox", { name: "Minimum games", exact: true });
    await minGames.click();
    // The open list is as wide as its options, so the checked row (check icon + digit) is not
    // clipped by a list squeezed to the narrow trigger.
    const fit = await page.getByRole("option", { name: "1", exact: true }).evaluate((row) => {
        const icon = row.querySelector("svg")!.getBoundingClientRect();
        const label = row.querySelector("span")!.getBoundingClientRect();
        const box = row.getBoundingClientRect();
        const list = row.closest('[role="listbox"]')!.getBoundingClientRect();
        return { gap: label.left - icon.right, overflow: box.right - list.right };
    });
    expect(fit.gap).toBeGreaterThanOrEqual(0);
    expect(fit.overflow).toBeLessThanOrEqual(0.5);
    await page.getByRole("option", { name: "5", exact: true }).click();
    await expect(prep.locator("[data-preparation-gaps]")).not.toContainText("♘c3");
    await expect(prep.locator("[data-preparation-gaps]")).toContainText("♗b5+");
    await expect(prep.locator("[data-preparation-lines]")).toContainText("6 of 26 games");
    await minGames.click();
    await page.getByRole("option", { name: "1", exact: true }).click();
    await expect(prep.locator("[data-preparation-gaps]")).toContainText("♘c3");

    // Activating a line opens the repertoire's tree at the matched position (2...d6): the tree
    // holds it for the repertoire's colour (f-20261212-08).
    await prep.locator("[data-preparation-line-row]").first().click();
    await expect(page).toHaveURL("/");
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({
        kind: "repertoireTree",
    });
    const notation = page.locator("#bottomRight");
    await expect(notation.getByRole("button", { name: "d6", exact: true })).toHaveAttribute(
        "aria-current",
        "true",
    );
    await expect(notation.locator("[data-notation-preparation-header]")).toContainText(
        "Preparing for First White",
    );
    await expect(notation.getByRole("button", { name: "c4", exact: true })).toHaveCount(0);
    await expect(notation.getByRole("button", { name: "b3", exact: true })).toHaveCount(0);
    await expect(notation.getByRole("button", { name: /Be2|♗e2/ })).toHaveCount(0);
    await expect(notation.locator('[data-notation-reveal-variations="2"]')).toContainText(
        "2 hidden lines",
    );
    await expect(notation.locator('[data-notation-reveal-variations="1"]')).toContainText(
        "1 hidden line",
    );
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
    await expect(notation).toHaveScreenshot("opponent-preparation-opened-line.png");

    // Revealing by toggle opens only that parent's hidden side lines.
    await notation.locator('[data-notation-reveal-variations="2"]').click();
    await expect(notation.getByRole("button", { name: "c4", exact: true })).toBeVisible();
    await expect(notation.getByRole("button", { name: "b3", exact: true })).toBeVisible();
    await expect(notation.getByRole("button", { name: /Be2|♗e2/ })).toHaveCount(0);

    // Switching to "All lines" shows the remaining side lines; switching back restores the filter.
    await notation.getByText("All lines", { exact: true }).click();
    await expect(notation.getByRole("button", { name: /Be2|♗e2/ })).toBeVisible();
    await notation.getByText("Opponent's lines", { exact: true }).click();
    await expect(notation.getByRole("button", { name: /Be2|♗e2/ })).toHaveCount(0);

    // Table view also follows the filter.
    await toggleNotationViewOption(page, "Table view");
    await expect(notation.getByRole("button", { name: /Be2|♗e2/ })).toHaveCount(0);
    const hidden = notation.locator('[data-notation-reveal-variations="1"]');
    await expect(hidden).toBeVisible();
    // The "+" of a hidden-lines row stands in the column of the move numbers, like a fold arrow.
    const centre = (element: Element) => {
        const box = element.getBoundingClientRect();
        return box.left + box.width / 2;
    };
    const plus = await hidden.locator("svg").evaluate(centre);
    const number = await notation.locator("td:nth-child(1)").first().evaluate(centre);
    expect(Math.abs(plus - number)).toBeLessThan(4);
    await notation.getByText("All lines", { exact: true }).click();
    await expect(notation.getByRole("button", { name: /Be2|♗e2/ })).toBeVisible();

    await expect(page.getByText(/Unexpected Tauri IPC command:/)).toHaveCount(0);
});

test("opponent-preparation: narrow card stacks Since and Minimum games controls and compacts list cells without overflow", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("font-size", "100");
        localStorage.setItem("auto-save", "false");
    });
    await page.setViewportSize({ width: 320, height: 720 });
    await page.clock.setFixedTime(new Date("2026-11-08T12:00:00Z"));
    await mockScenario({ commands: preparationCommands() });

    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect(page.getByText("Black vs e4")).toBeVisible();

    await gotoPreservingStorage(page, `/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const preview = players.locator('[data-database-pane="preview"]');
    await preview.getByRole("tab", { name: "Preparation", exact: true }).click();

    const prep = preview.locator("[data-player-preparation]");
    await expect(prep.locator("[data-preparation-lines]")).toContainText("Sicilian Najdorf");

    for (const name of ["Since", "Minimum games"]) {
        const layout = await prep.getByRole("textbox", { name, exact: true }).evaluate((select) => {
            const root = select.closest(".mantine-Select-root")!;
            const label = root.querySelector("label")!;
            const style = getComputedStyle(root);
            return {
                flexDirection: style.flexDirection,
                alignItems: style.alignItems,
                labelLeft: label.getBoundingClientRect().left,
                selectLeft: select.getBoundingClientRect().left,
            };
        });
        expect(layout.flexDirection, name).toBe("column");
        expect(layout.alignItems, name).toBe("start");
        expect(Math.abs(layout.labelLeft - layout.selectLeft), name).toBeLessThanOrEqual(1);
    }

    const cellStyle = await prep
        .locator("[data-preparation-lines] tbody td")
        .first()
        .evaluate((td) => {
            const style = getComputedStyle(td);
            return {
                paddingTop: style.paddingTop,
                paddingBottom: style.paddingBottom,
                borderBottomStyle: style.borderBottomStyle,
            };
        });
    expect(cellStyle).toEqual({
        paddingTop: "0px",
        paddingBottom: "0px",
        borderBottomStyle: "none",
    });

    await assertNoHorizontalOverflow();
});

test("opponent-preparation: follows his games through another move order into the file", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("font-size", "100");
        localStorage.setItem("auto-save", "false");
    });
    await page.clock.setFixedTime(new Date("2026-11-08T12:00:00Z"));

    await mockScenario({ commands: dutchPreparationCommands() });

    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect(page.getByText("Dutch vs c4")).toBeVisible();

    await gotoPreservingStorage(page, `/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const preview = players.locator('[data-database-pane="preview"]');
    await preview.getByRole("tab", { name: "Preparation", exact: true }).click();

    const prep = preview.locator("[data-player-preparation]");
    const lines = prep.locator("[data-preparation-lines]");
    // The line follows his order, 2. g3 ... 5. d3, and says that it transposes into the file.
    await expect(lines.locator("[data-preparation-line-row]")).toHaveCount(1);
    await expect(lines.locator("[data-preparation-line-row]")).toContainText("2.\u00a0g3");
    await expect(lines.locator("[data-preparation-transposes]")).toHaveText(
        "transposes into your line",
    );
    // Only the 2024 game, which never came back, is left as a gap.
    const gaps = prep.locator("[data-preparation-gap-row]");
    await expect(gaps).toHaveCount(1);
    await expect(gaps).toContainText("1 of 2 games");
    // His positions in the file are trained, 1... f5 and 5... O-O, then the file's replies to
    // the order he does not play: 2. Nc3, 3. d3 and 4. g3.
    await expect(prep.locator("[data-preparation-train-start]")).toContainText("Train 5 positions");

    await assertNoHorizontalOverflow();
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
    await lines.scrollIntoViewIfNeeded();
    await expect(lines).toHaveScreenshot("opponent-preparation-transposition.png");
});

test("opponent-preparation: names a repertoire without a color and opens its color choice", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("font-size", "100");
        localStorage.setItem("auto-save", "false");
    });
    await page.clock.setFixedTime(new Date("2026-11-08T12:00:00Z"));

    await mockScenario({
        commands: preparationCommands("e2e-opponent-prep-rev-1", { uncolored: true }),
    });

    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect(page.getByText("Black vs e4")).toBeVisible();

    await gotoPreservingStorage(page, `/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const preview = players.locator('[data-database-pane="preview"]');
    await preview.getByRole("tab", { name: "Preparation", exact: true }).click();

    // The only Black chapter has no color, so it counts as White: no Black chapters, and the
    // file is named with a way to set its color.
    const prep = preview.locator("[data-player-preparation]");
    await expect(
        prep.locator('[data-preparation-empty-repertoire="no-color-chapters"]'),
    ).toBeVisible();
    const notice = prep.locator("[data-repertoire-color-notice]");
    await expect(notice).toContainText(
        "1 chapter in Black vs e4 has no color and counts as White.",
    );

    await assertNoHorizontalOverflow();
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
    await expect(preview).toHaveScreenshot("opponent-preparation-color-notice.png");

    await notice.getByRole("button", { name: "Set color…", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Set the color of Black vs e4" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("radio", { name: /^white$/i })).toBeChecked();
    await waitForFontsSettled(page);
    await expect(dialog).toHaveScreenshot("opponent-preparation-color-dialog.png");
});

test("opponent-preparation: the defence chosen under You play is the one the training teaches", async ({
    page,
    mockScenario,
}, testInfo) => {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("font-size", "100");
        localStorage.setItem("auto-save", "false");
    });
    await page.clock.setFixedTime(new Date("2026-11-08T12:00:00Z"));
    await mockScenario({
        commands: preparationCommands("e2e-opponent-prep-defences", { secondDefence: true }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect(page.getByText("Black vs e4")).toBeVisible();
    await gotoPreservingStorage(page, `/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const preview = players.locator('[data-database-pane="preview"]');
    await preview.getByRole("tab", { name: "Preparation", exact: true }).click();
    const prep = preview.locator("[data-player-preparation]");

    // The file holds 1...c5 first; the player prepares with 1...e5.
    await prep.getByRole("textbox", { name: "You play", exact: true }).first().click();
    await page.getByRole("option", { name: /1.*e5/ }).click();
    await prep.locator("[data-preparation-train-start]").click();
    await expect(page.getByText(/New move: 1.*e5/)).toBeVisible();
    await expect(page.getByText(/New move: 1.*c5/)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("chosen-defence-training.png") });
});

test("opponent-preparation: a name on the New Tab page leads to the training and is kept for next time", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("font-size", "100");
        localStorage.setItem("auto-save", "false");
    });
    await page.clock.setFixedTime(new Date("2026-11-08T12:00:00Z"));
    await mockScenario({ commands: preparationCommands() });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect(page.getByText("Black vs e4")).toBeVisible();

    await gotoPreservingStorage(page, "/");
    const newTab = page.getByRole("button", { name: /^New tab/i }).first();
    const trainOpenings = page.getByRole("button", { name: /Train openings/ });
    if (!(await trainOpenings.isVisible())) await newTab.click();
    await trainOpenings.click();
    await page.getByRole("button", { name: "Prepare for an opponent", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Prepare for an opponent", exact: true });
    await expect(dialog).toBeVisible();
    const start = dialog.locator("[data-prepare-start]");
    await expect(start).toBeDisabled();
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
    await expect(dialog).toHaveScreenshot("opponent-preparation-quick-start.png");

    await dialog.getByRole("textbox", { name: "Player name", exact: true }).fill("First");
    await page.getByRole("option", { name: "First White", exact: true }).click();
    await dialog.getByText("10 min", { exact: true }).click();
    await start.click();

    // The training opens on the first position of his line: the answer to 1. e4.
    await expect(dialog).toHaveCount(0);
    await expect
        .poll(async () => (await activeWorkspaceTab(page))?.gameOrigin)
        .toMatchObject({ kind: "repertoireTree" });
    await expect(page.getByText(/New move: 1.*c5/)).toBeVisible();

    await page
        .getByRole("button", { name: /^New tab/i })
        .first()
        .click();
    await trainOpenings.click();
    const saved = page.locator("[data-saved-preparations]");
    await expect(saved.getByRole("listitem")).toHaveCount(1);
    await expect(saved).toContainText("First White");
    await expect(saved).toContainText("Plays White");
    await assertNoHorizontalOverflow();
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
    await expect(page.locator("[data-train-openings]")).toHaveScreenshot(
        "opponent-preparation-saved-list.png",
    );
    await saved.getByRole("button", { name: "Open preparation", exact: true }).click();
    const prep = page.locator("[data-player-preparation]");
    await expect(prep.locator("[data-preparation-summary]")).toContainText("26 games");
    await expect(prep.locator("[data-preparation-train] input:checked")).toHaveValue("10");
    await expect(page.getByText(/Unexpected Tauri IPC command:/)).toHaveCount(0);
});
