import { test, expect, databaseLayoutCommands, gameOpeningFixture } from "./fixtures";

// Official FIDE ratings on a database player (feedback sheet row 14, step 1): the dialog lists the
// FIDE candidates for the name, the user picks one, the dialog then shows that record with its
// rating history, and the card shows the linked ratings under the name.

const candidates = [
    {
        id: 4606612,
        name: "White, First",
        federation: "GER",
        year: 1969,
        title: "FM",
        standard: 2309,
        blitz: 2242,
    },
    {
        id: 4611578,
        name: "White, First Junior",
        federation: "AUT",
        year: 2004,
        standard: 1987,
        rapid: 2011,
    },
];

// Lichess packs each monthly rating as YYYYMM followed by the 4-digit rating.
const history = {
    standard: [2023011902, 2023041925, 2023071948, 2023101960, 2024011941, 2024041973, 2024071987],
    rapid: [2023061990, 2024012011],
    blitz: [],
};

const [firstGame] = gameOpeningFixture.games;
const commands = {
    ...databaseLayoutCommands,
    get_games: {
        ...databaseLayoutCommands.get_games,
        result: { data: [{ ...firstGame, result: "1-0" }], count: 1 },
    },
    // In request order: the name search, the picked record by ID, its rating history.
    get_public_lichess_json: {
        results: [
            JSON.stringify(candidates),
            JSON.stringify(candidates[1]),
            JSON.stringify(history),
        ],
    },
};

test("official ratings: pick the FIDE player, then see the record, history and card line", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockScenario({ commands });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const card = players.locator('[data-database-pane="preview"]');
    await expect(card.locator("[data-linked-ratings]")).toHaveCount(0);

    await card.getByRole("button", { name: "FIDE info", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const rows = dialog.locator("[data-rating-candidate]");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("White, First");
    await expect(rows.first()).toContainText("GER · Born 1969 · Standard 2309");
    await expect(dialog).toHaveScreenshot("official-ratings-candidates.png");

    await rows.nth(1).getByRole("button", { name: "This is the player", exact: true }).click();
    const historySection = dialog.locator("[data-rating-history]");
    await expect(historySection.locator(".recharts-line")).toBeVisible();
    await expect(dialog).toContainText("White, First Junior");
    await expect(dialog).toContainText("Linked to First White");
    await expect(historySection.getByText("Standard", { exact: true })).toBeVisible();
    await expect(historySection.getByText("Rapid", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Change", exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Unlink", exact: true })).toBeVisible();
    await expect(dialog).toHaveScreenshot("official-ratings-linked.png");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const line = card.locator("[data-linked-ratings]");
    await expect(line).toHaveText("FIDE 1987 · Rapid 2011");
    await assertNoHorizontalOverflow();
    await expect(card.locator("[data-card-name-line]")).toBeVisible();
    await expect(card).toHaveScreenshot("official-ratings-card-line.png");

    await line.click();
    await expect(page.getByRole("dialog")).toContainText("White, First Junior");
});
