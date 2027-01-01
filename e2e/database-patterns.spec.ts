import { test, expect, databaseLayoutCommands, gameOpeningFixture, releaseHeld } from "./fixtures";

// Content filters of a database's game list (issue #10): presets from the menu, the custom
// pattern editor, the ECO range, comment text and annotator, each sent to the native list query.

type Invocation = { command: string; args: Record<string, unknown> };

async function gamesQueries(page: import("@playwright/test").Page) {
    const invocations: Invocation[] = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    return invocations
        .filter(({ command }) => command === "get_games")
        .map(({ args }) => args.query as Record<string, unknown>);
}

test("a preset from the menu filters the list, shows a chip and prepares the search", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({ commands: databaseLayoutCommands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    await games.getByRole("button", { name: "Pattern filters", exact: true }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByText("Pawn structure", { exact: true })).toBeVisible();
    await expect(menu.getByText("Castling", { exact: true })).toBeVisible();
    await expect(menu).toHaveScreenshot("pattern-menu.png");

    await menu.getByRole("menuitemcheckbox", { name: "White IQP", exact: true }).click();
    await expect
        .poll(async () =>
            (await gamesQueries(page)).some(
                (query) => JSON.stringify(query.patterns) === JSON.stringify(["whiteIqp"]),
            ),
        )
        .toBe(true);
    await page.keyboard.press("Escape");
    await expect(
        games.getByRole("button", { name: "Remove White IQP", exact: true }),
    ).toBeVisible();
    await expect(
        games.getByRole("button", { name: "Pattern filters (filters set)", exact: true }),
    ).toBeVisible();
    // The first preset starts the one-time preparation of this database.
    await expect
        .poll(
            async () =>
                (
                    (await page.evaluate(() => window.__E2E_TAURI__.invocations())) as Invocation[]
                ).filter(({ command }) => command === "index_game_patterns").length,
        )
        .toBe(1);
    await assertNoHorizontalOverflow();

    await games.getByRole("button", { name: "Remove White IQP", exact: true }).click();
    await expect(games.getByRole("button", { name: "Pattern filters", exact: true })).toBeVisible();
});

test("preparing the search shows its progress and Cancel until it ends", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...databaseLayoutCommands,
            index_game_patterns: { hold: true, result: { indexed: 2, status: "done" } },
        },
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    await games.getByRole("button", { name: "Pattern filters", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "White IQP", exact: true }).click();
    await page.keyboard.press("Escape");
    const progress = games.getByRole("progressbar", { name: "Preparing pattern search…" });
    await expect(progress).toBeVisible();
    await expect(games.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(games.locator('[data-database-pane="table"] > :first-child')).toHaveScreenshot(
        "pattern-search-preparing.png",
    );
    await releaseHeld(page, "index_game_patterns");
    await expect(progress).toHaveCount(0);
});

test("the custom pattern editor sends pawns, material, bishops and duration as a pattern", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: databaseLayoutCommands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    await games.getByRole("button", { name: "Pattern filters", exact: true }).click();
    await page.getByRole("menuitem", { name: "Custom pattern…", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Custom pattern" });
    await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
    await dialog.getByRole("button", { name: "d4: any", exact: true }).click();
    // The brush's radio input is visually hidden; its label is what a user clicks.
    await dialog.getByText("No pawn", { exact: true }).click();
    await expect(dialog.getByRole("radio", { name: "No pawn", exact: true })).toBeChecked();
    await dialog.getByRole("button", { name: "c4: any", exact: true }).click();
    await dialog.getByRole("button", { name: "c5: any", exact: true }).click();
    await dialog.getByRole("textbox", { name: "Holds for at least (moves)" }).fill("5");
    // The dialog is taller than the window, and how far the clicks above scrolled it varies.
    await dialog.evaluate((content) => {
        content.scrollTop = 0;
    });
    // Off the board: which square would show its hover frame depends on that scrolling.
    await page.mouse.move(0, 0);
    await expect(dialog).toHaveScreenshot("custom-pattern-editor.png");
    // One list with the keyboard, one with the mouse.
    const rooks = dialog.getByRole("textbox", { name: "White ♖", exact: true });
    await rooks.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option", { name: "Any", exact: true })).toHaveAttribute(
        "data-combobox-selected",
        "true",
    );
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(rooks).toHaveValue("1");
    await dialog.getByRole("textbox", { name: "Bishops", exact: true }).click();
    await page.getByRole("option", { name: "Opposite-colored", exact: true }).click();
    await dialog.getByRole("button", { name: "Apply", exact: true }).click();
    await expect
        .poll(async () =>
            (await gamesQueries(page)).some((query) => {
                const pattern = query.customPattern as
                    | {
                          whitePawns: { required: string[] };
                          minPlies: number;
                          blackPawns: { forbidden: string[] };
                          white: { rooks?: { min: number; max: number } };
                          bishops: string | null;
                      }
                    | undefined;
                return (
                    pattern?.whitePawns.required.includes("d4") === true &&
                    pattern.blackPawns.forbidden.includes("c4") &&
                    pattern.minPlies === 10 &&
                    pattern.white.rooks?.min === 1 &&
                    pattern.white.rooks.max === 1 &&
                    pattern.bishops === "oppositeColoured"
                );
            }),
        )
        .toBe(true);
    await expect(
        games.getByRole("button", { name: "Remove Custom pattern", exact: true }),
    ).toBeVisible();
});

test("the ECO range sends complete codes in order", async ({ page, mockScenario }) => {
    await mockScenario({ commands: databaseLayoutCommands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    await games.getByRole("button", { name: "More options", exact: true }).click();
    await games.getByRole("textbox", { name: "ECO from", exact: true }).fill("c99");
    await games.getByRole("textbox", { name: "ECO to", exact: true }).fill("b20");
    await games.getByRole("textbox", { name: "ECO to", exact: true }).press("Enter");
    await expect
        .poll(async () =>
            (await gamesQueries(page)).some(
                (query) => query.ecoFrom === "B20" && query.ecoTo === "C99",
            ),
        )
        .toBe(true);
    await expect(games.getByRole("textbox", { name: "ECO from", exact: true })).toHaveValue("B20");
});

test("the comment and annotator filters reach the list and mark the hidden options", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({ commands: databaseLayoutCommands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    await games.getByRole("button", { name: "More options", exact: true }).click();
    const comment = games.getByRole("textbox", { name: "Comment contains", exact: true });
    await comment.fill("minority attack");
    await comment.press("Enter");
    const annotator = games.getByRole("textbox", { name: "Annotator", exact: true });
    await annotator.fill("Nunn");
    await annotator.blur();
    await expect
        .poll(async () =>
            (await gamesQueries(page)).some(
                (query) => query.comment === "minority attack" && query.annotator === "Nunn",
            ),
        )
        .toBe(true);
    await assertNoHorizontalOverflow();
    await page.mouse.move(0, 0);
    await expect(games.locator('[data-database-pane="table"] > :first-child')).toHaveScreenshot(
        "comment-annotator-filters.png",
    );
    await games.getByRole("button", { name: "More options", exact: true }).click();
    await expect(comment).toBeHidden();
    await expect(
        games.getByRole("button", { name: "More options (filters set)", exact: true }),
    ).toBeVisible();
});
