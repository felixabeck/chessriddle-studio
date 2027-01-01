import type { Locator } from "@playwright/test";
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
    await expect(historySection.locator(".recharts-area")).toBeVisible();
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

// Step 2: with the player already linked, the card fills the FIDE rating of each game's month into
// the games without a rating, and Edit game data suggests the rating for the game's month.
test("official ratings: fill missing ratings on the card and the suggestion in Edit game data", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() =>
        localStorage.setItem(
            "player-rating-links",
            JSON.stringify([
                { playerName: "First White", ids: [{ system: "fide", id: "4611578" }] },
            ]),
        ),
    );
    await mockScenario({
        commands: {
            ...commands,
            get_db_game: { databaseGames: gameOpeningFixture.games },
            get_public_lichess_json: {
                byRequestKind: {
                    fide: JSON.stringify(candidates[1]),
                    fide_ratings: JSON.stringify(history),
                },
            },
            get_player_elo_games: {
                result: {
                    entries: [
                        {
                            game_id: 101,
                            side: "white",
                            elo: null,
                            online: false,
                            date: "2026.10.01",
                            time_control: null,
                            event_classes: [],
                        },
                        {
                            game_id: 303,
                            side: "black",
                            elo: null,
                            online: false,
                            date: "2024.02.15",
                            time_control: "5400+30",
                            event_classes: [],
                        },
                        // Blitz: the player has no FIDE blitz rating, so this game stays empty.
                        {
                            game_id: 404,
                            side: "white",
                            elo: null,
                            online: false,
                            date: "2024.03.01",
                            time_control: "180+2",
                            event_classes: [],
                        },
                    ],
                    next_after: null,
                },
            },
            fill_player_elos: { result: 2 },
        },
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const card = players.locator('[data-database-pane="preview"]');
    await expect(card.locator("[data-linked-ratings]")).toHaveText("FIDE 1987 · Rapid 2011");

    await card.getByRole("button", { name: "Fill missing ratings", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Fill missing ratings", exact: true });
    await expect(confirm).toContainText(
        "Fill the FIDE rating into 2 games? Only games without a rating change.",
    );
    await expect(confirm).toContainText(
        "1 game stays empty because FIDE has no rating for its date, time control or event.",
    );
    await expect(confirm).toHaveScreenshot("official-ratings-fill-confirm.png");
    await confirm.getByRole("button", { name: "Fill", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(page.getByText("FIDE rating filled into 2 games.")).toBeVisible();
    const fills = await page.evaluate(() =>
        window.__E2E_TAURI__.invocations().filter((item) => item.command === "fill_player_elos"),
    );
    expect(fills).toHaveLength(1);
    expect(fills[0]?.args).toMatchObject({
        playerId: 1,
        fills: [
            { game_id: 101, side: "white", elo: 1987 },
            { game_id: 303, side: "black", elo: 1941 },
        ],
    });

    await page.getByRole("tab", { name: "Games", exact: true }).click();
    const games = page.getByRole("tabpanel", { name: "Games", exact: true });
    await games.getByRole("row").filter({ hasText: "First White" }).click();
    await page.keyboard.press("F2");
    const edit = page.getByRole("dialog", { name: "Edit game data", exact: true });
    const suggestion = edit.locator('[data-rating-suggestion="fide"]');
    await expect(suggestion).toHaveCount(1);
    await expect(suggestion).toContainText("FIDE 1987 (2024-07)");
    await assertNoHorizontalOverflow();
    await expect(edit).toHaveScreenshot("official-ratings-suggestion.png");
    await suggestion.getByRole("button", { name: "Use FIDE 1987 for White", exact: true }).click();
    await expect(edit.getByRole("textbox", { name: "White Elo", exact: true })).toHaveValue("1987");
    await expect(suggestion).toHaveCount(0);
});

// Feedback sheet row 57: "Replace ratings with FIDE" writes the FIDE rating over DWZ and club
// ratings in the over-the-board games, skips online games, and keeps games FIDE has no rating for.
test("official ratings: replace ratings with FIDE on the card", async ({ page, mockScenario }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() =>
        localStorage.setItem(
            "player-rating-links",
            JSON.stringify([
                { playerName: "First White", ids: [{ system: "fide", id: "4611578" }] },
            ]),
        ),
    );
    await mockScenario({
        commands: {
            ...commands,
            get_public_lichess_json: {
                byRequestKind: {
                    fide: JSON.stringify(candidates[1]),
                    fide_ratings: JSON.stringify(history),
                },
            },
            get_player_elo_games: {
                result: {
                    entries: [
                        // DWZ 1850 in a club game: becomes FIDE 1941 (the 2024-01 list).
                        {
                            game_id: 101,
                            side: "white",
                            elo: 1850,
                            online: false,
                            date: "2024.02.15",
                            time_control: "5400+30",
                            event_classes: [],
                        },
                        // Already FIDE: unchanged and not counted.
                        {
                            game_id: 202,
                            side: "black",
                            elo: 1987,
                            online: false,
                            date: "2024.08.01",
                            time_control: null,
                            event_classes: [],
                        },
                        // A Lichess game keeps its Lichess rating.
                        {
                            game_id: 303,
                            side: "white",
                            elo: 2150,
                            online: true,
                            date: "2024.02.15",
                            time_control: "5400+30",
                            event_classes: [],
                        },
                        // No time control, but a rapid event: already the FIDE rapid rating.
                        {
                            game_id: 505,
                            side: "white",
                            elo: 2011,
                            online: false,
                            date: "2024.02.15",
                            time_control: null,
                            event_classes: ["rapid"],
                        },
                        // A "Rapid & Blitz" event: nothing tells the kind, so the rating stays.
                        {
                            game_id: 606,
                            side: "white",
                            elo: 1990,
                            online: false,
                            date: "2024.02.15",
                            time_control: null,
                            event_classes: ["blitz", "rapid"],
                        },
                        // Blitz without a FIDE blitz rating keeps its rating.
                        {
                            game_id: 404,
                            side: "black",
                            elo: 1700,
                            online: false,
                            date: "2024.03.01",
                            time_control: "180+2",
                            event_classes: [],
                        },
                    ],
                    next_after: null,
                },
            },
            fill_player_elos: { result: 1 },
        },
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const card = players.locator('[data-database-pane="preview"]');
    await expect(card.locator("[data-linked-ratings]")).toHaveText("FIDE 1987 · Rapid 2011");

    await card.getByRole("button", { name: "Replace ratings with FIDE", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Replace ratings with FIDE", exact: true });
    await expect(confirm).toContainText(
        "Write the FIDE rating into 1 game? It replaces any other rating there, DWZ and club ratings too.",
    );
    await expect(confirm).toContainText(
        "2 games keep their rating because FIDE has no rating for their date, time control or event.",
    );
    await expect(confirm).toContainText("1 online game is skipped.");
    await expect(confirm).toHaveScreenshot("official-ratings-replace-confirm.png");
    await confirm.getByRole("button", { name: "Replace", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(page.getByText("FIDE rating written into 1 game.")).toBeVisible();
    const reads = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((item) => item.command === "get_player_elo_games"),
    );
    expect(reads[0]?.args).toMatchObject({ playerId: 1, scope: "all" });
    const fills = await page.evaluate(() =>
        window.__E2E_TAURI__.invocations().filter((item) => item.command === "fill_player_elos"),
    );
    expect(fills).toHaveLength(1);
    expect(fills[0]?.args).toMatchObject({
        playerId: 1,
        fills: [{ game_id: 101, side: "white", expected: 1850, elo: 1941 }],
    });
});

// Database player card, Ratings tab: with the player linked to FIDE, the official standard history
// is the main curve, the standard games are dots on it, and only those games count. The 3+2 game
// is a blitz game and is not counted next to the standard curve.
test("official ratings: the Ratings tab draws the FIDE history with the games as dots", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.clock.setFixedTime(new Date("2024-12-09T12:00:00Z"));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() =>
        localStorage.setItem(
            "player-rating-links",
            JSON.stringify([
                { playerName: "First White", ids: [{ system: "fide", id: "4611578" }] },
            ]),
        ),
    );
    const day = (date: string, time_control: string, elo: number, won: number, lost: number) => ({
        date,
        time_control,
        won,
        drawn: 0,
        lost,
        max_player_elo: elo,
        event_classes: [],
        online: false,
    });
    await mockScenario({
        commands: {
            ...commands,
            get_public_lichess_json: {
                byRequestKind: {
                    fide: JSON.stringify(candidates[1]),
                    fide_ratings: JSON.stringify(history),
                },
            },
            get_players_game_info: {
                result: {
                    fide_id: null,
                    site_stats_data: [
                        {
                            site: "?",
                            player: "First White",
                            daily: [
                                day("2023.03.12", "", 1902, 1, 0),
                                day("2023.08.20", "5400+30", 1925, 0, 1),
                                day("2024.02.15", "5400+30", 1960, 1, 0),
                                day("2024.08.03", "", 1987, 1, 0),
                                day("2024.05.01", "180+2", 1850, 0, 1),
                            ],
                            openings: [],
                            colors: [],
                            latest: [],
                        },
                    ],
                },
            },
        },
    });
    await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
    await page.getByRole("tab", { name: "Players", exact: true }).click();
    const players = page.getByRole("tabpanel", { name: "Players", exact: true });
    await players
        .locator('[data-database-pane="table"] tbody tr')
        .filter({ hasText: "First White" })
        .click();
    const card = players.locator('[data-database-pane="preview"]');
    await card.getByRole("tab", { name: "Ratings", exact: true }).click();
    const ratings = card.getByRole("tabpanel", { name: "Ratings", exact: true });

    await expect(ratings.getByText("Standard", { exact: true })).toBeVisible();
    await expect(ratings.getByText("Rapid", { exact: true })).toBeVisible();
    await expect(ratings).toContainText("4 Games");
    await expect(ratings.locator(".recharts-area")).toBeVisible();
    await expect(ratings.locator(".recharts-line-dot")).toHaveCount(4);
    await expect(ratings).toContainText("FIDE rating");
    await expect(ratings).toContainText("Rating in games");
    await assertNoHorizontalOverflow();
    await expect(card).toHaveScreenshot("official-ratings-ratings-tab.png");

    // The slider stands with the chart on one screen, runs evenly through time and spans the
    // curve: its ends lie under the curve's.
    const dates = ratings.locator("[data-period-dates]");
    await expect(dates).toBeInViewport({ ratio: 1 });
    const plot = (await ratings.locator(".recharts-cartesian-grid").boundingBox())!;
    const from = ratings.getByRole("slider", { name: "Start date", exact: true });
    const to = ratings.getByRole("slider", { name: "End date", exact: true });
    const center = async (thumb: typeof from) => {
        const box = (await thumb.boundingBox())!;
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    expect(Math.abs((await center(from)).x - plot.x)).toBeLessThan(1.5);
    expect(Math.abs((await center(to)).x - (plot.x + plot.width))).toBeLessThan(1.5);
    const allTime = ratings.getByRole("tab", { name: "All time", exact: true });
    await expect(allTime).toHaveAttribute("aria-selected", "true");
    await expect(dates).toHaveText("1/1/202312/9/2024");

    // Half of the track is half of the time: 2023-01-01 to 2024-12-09 has its middle in 2023-12.
    const dragStartTo = async (x: number) => {
        const thumb = await center(from);
        await page.mouse.move(thumb.x, thumb.y);
        await page.mouse.down();
        await page.mouse.move(x, thumb.y, { steps: 5 });
        await page.mouse.up();
        await page.mouse.move(0, 0);
    };
    await dragStartTo(plot.x + plot.width / 2);
    await expect(dates).toContainText(/^12\/\d+\/2023/);
    await expect(ratings).toContainText(/2 Games · 12\/\d+\/2023 – 12\/9\/2024/);
    await expect(allTime).toHaveAttribute("aria-selected", "false");
    await expect(card).toHaveScreenshot("official-ratings-own-period.png");

    await dragStartTo(plot.x - 20);
    await expect(allTime).toHaveAttribute("aria-selected", "true");

    const oneYear = ratings.getByRole("tab", { name: "1 year", exact: true });
    await oneYear.click();
    await expect(oneYear).toHaveAttribute("aria-selected", "true");
    await expect(dates).toHaveText("12/10/202312/9/2024");
    await allTime.click();
    await expect(dates).toHaveText("1/1/202312/9/2024");

    await ratings.getByText("Rapid", { exact: true }).click();
    await expect(ratings).toContainText("0 Games");
    await expect(ratings.locator(".recharts-line-dot")).toHaveCount(0);
});

// The same card without a link. The games name one FIDE ID, so the official history shows at once;
// the blitz event counts as blitz by its name, and the games played online are a kind of their own
// with results only. Without an ID the curve is the games' ratings, with a button to the choice.
test("official ratings: the games' FIDE ID draws the history, and online games stay apart", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.clock.setFixedTime(new Date("2024-12-09T12:00:00Z"));
    await page.setViewportSize({ width: 1440, height: 900 });
    const day = (date: string, elo: number, rest: Record<string, unknown> = {}) => ({
        date,
        time_control: "",
        won: 1,
        drawn: 0,
        lost: 0,
        max_player_elo: elo,
        event_classes: [],
        online: false,
        ...rest,
    });
    const standardDays = [
        day("2023.03.12", 1902),
        day("2024.02.15", 1960, { time_control: "90+30" }),
    ];
    const onlineDays = [
        day("2024.06.01", 2950, { time_control: "60+1", online: true }),
        day("2024.06.02", 2900, { time_control: "60+1", online: true }),
    ];
    const allDays = [
        ...standardDays,
        day("2024.05.01", 1850, { event_classes: ["blitz"] }),
        ...onlineDays,
    ];
    const statistics = (fide_id: number | null, daily: typeof allDays) => ({
        fide_id,
        site_stats_data: [
            {
                site: "?",
                player: "First White",
                daily,
                openings: [],
                colors: [],
                latest: [],
            },
        ],
    });
    const open = async (fideId: number | null, daily = allDays) => {
        await mockScenario({
            commands: {
                ...commands,
                get_public_lichess_json: {
                    byRequestKind: {
                        fide: JSON.stringify(candidates[1]),
                        fide_ratings: JSON.stringify(history),
                    },
                },
                get_players_game_info: { result: statistics(fideId, daily) },
            },
        });
        await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
        await page.getByRole("tab", { name: "Players", exact: true }).click();
        const players = page.getByRole("tabpanel", { name: "Players", exact: true });
        await players
            .locator('[data-database-pane="table"] tbody tr')
            .filter({ hasText: "First White" })
            .click();
        const card = players.locator('[data-database-pane="preview"]');
        await card.getByRole("tab", { name: "Ratings", exact: true }).click();
        return { card, ratings: card.getByRole("tabpanel", { name: "Ratings", exact: true }) };
    };

    const { card, ratings } = await open(4611578);
    await expect(card.locator("[data-linked-ratings]")).toBeVisible();
    await expect(ratings).toContainText("FIDE rating");
    await expect(ratings).toContainText("2 Games");
    await expect(ratings.locator(".recharts-line-dot")).toHaveCount(2);
    await ratings.getByText("Online", { exact: true }).click();
    await expect(ratings).toContainText("2 Games");
    await expect(ratings.locator("[data-online-ratings-note]")).toBeVisible();
    await expect(ratings.locator(".recharts-surface")).toHaveCount(0);
    await assertNoHorizontalOverflow();
    await expect(card).toHaveScreenshot("official-ratings-online-games.png");

    // The dialog opens on the record the games name, not on the search.
    await card.locator("[data-linked-ratings]").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Change", exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Unlink", exact: true })).toHaveCount(0);

    const unnamed = await open(null);
    await expect(unnamed.card.locator("[data-linked-ratings]")).toHaveCount(0);
    await expect(unnamed.ratings).toContainText("2 Games");
    await expect(unnamed.ratings.locator(".recharts-area")).toBeVisible();
    await assertNoHorizontalOverflow();
    await expect(unnamed.card).toHaveScreenshot("official-ratings-without-player.png");
    await unnamed.ratings
        .getByRole("button", { name: "Show official FIDE rating", exact: true })
        .click();
    await expect(page.getByRole("dialog")).toContainText("FIDE Player Info");

    // Whichever row comes first stands 12 px below the card's tabs: the button when one kind of
    // games leaves no switch, and the game count when there is no button either.
    const expectTopGap = async (card: Locator, firstRow: Locator) => {
        await expect(firstRow).toBeVisible();
        const tabs = (await card.getByRole("tablist").first().boundingBox())!;
        const row = (await firstRow.boundingBox())!;
        expect(Math.abs(row.y - (tabs.y + tabs.height) - 12)).toBeLessThan(1.5);
    };
    const oneKind = await open(null, standardDays);
    const choose = oneKind.ratings.getByRole("button", {
        name: "Show official FIDE rating",
        exact: true,
    });
    await expect(oneKind.ratings.getByRole("radiogroup")).toHaveCount(0);
    await expectTopGap(oneKind.card, choose);
    await expect(oneKind.card).toHaveScreenshot("official-ratings-one-kind.png");

    const onlineOnly = await open(null, onlineDays);
    const gameCount = onlineOnly.ratings.getByText(/^2 Games ·/);
    await expect(gameCount).toBeVisible();
    await expect(onlineOnly.ratings.locator("[data-choose-official-player]")).toHaveCount(0);
    await expectTopGap(onlineOnly.card, gameCount);
});

for (const fontSize of [100, 200] as const) {
    test(`official ratings: rating and date axis labels do not overlap at ${fontSize}% text size`, async ({
        page,
        mockScenario,
    }) => {
        await page.setViewportSize({ width: 1440, height: 1200 });
        await page.addInitScript((size) => {
            localStorage.setItem("font-size", String(size));
        }, fontSize);

        const day = (date: string, elo: number, rest: Record<string, unknown> = {}) => ({
            date,
            time_control: "",
            won: 1,
            drawn: 0,
            lost: 0,
            max_player_elo: elo,
            event_classes: [],
            online: false,
            ...rest,
        });
        const standardDays = [
            day("2023.03.12", 1902),
            day("2024.02.15", 1960, { time_control: "90+30" }),
        ];
        const openRatings = async (fideId: number | null) => {
            await mockScenario({
                commands: {
                    ...commands,
                    get_public_lichess_json: {
                        byRequestKind: {
                            fide: JSON.stringify(candidates[1]),
                            fide_ratings: JSON.stringify(history),
                        },
                    },
                    get_players_game_info: {
                        result: {
                            fide_id: fideId,
                            site_stats_data: [
                                {
                                    site: "?",
                                    player: "First White",
                                    daily: standardDays,
                                    openings: [],
                                    colors: [],
                                    latest: [],
                                },
                            ],
                        },
                    },
                },
            });
            await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
            await page.getByRole("tab", { name: "Players", exact: true }).click();
            const players = page.getByRole("tabpanel", { name: "Players", exact: true });
            await players
                .locator('[data-database-pane="table"] tbody tr')
                .filter({ hasText: "First White" })
                .click();
            const card = players.locator('[data-database-pane="preview"]');
            await card.getByRole("tab", { name: "Ratings", exact: true }).click();
            return { card, ratings: card.getByRole("tabpanel", { name: "Ratings", exact: true }) };
        };

        const assertNoAxisLabelOverlap = async (
            container: Locator,
            expectedLowestRating: string,
            expectedFirstDate: string,
        ) => {
            const yLabels = container.locator(
                ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
            );
            const xLabels = container.locator(
                ".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value",
            );
            await expect(yLabels.filter({ hasText: expectedLowestRating }).first()).toBeVisible();
            await expect(xLabels.filter({ hasText: expectedFirstDate }).first()).toBeVisible();

            const check = () =>
                container
                    .locator(".recharts-surface")
                    .first()
                    .evaluate((svg) => {
                        const svgRect = svg.getBoundingClientRect();
                        const yRects = Array.from(
                            svg.querySelectorAll(
                                ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
                            ),
                        ).map((el) => ({
                            text: el.textContent ?? "",
                            r: el.getBoundingClientRect(),
                        }));
                        const xRects = Array.from(
                            svg.querySelectorAll(
                                ".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value",
                            ),
                        ).map((el) => ({
                            text: el.textContent ?? "",
                            r: el.getBoundingClientRect(),
                        }));
                        const overlaps: string[] = [];
                        for (const y of yRects) {
                            for (const x of xRects) {
                                const intersects =
                                    y.r.left < x.r.right &&
                                    y.r.right > x.r.left &&
                                    y.r.top < x.r.bottom &&
                                    y.r.bottom > x.r.top;
                                if (intersects) overlaps.push(`${y.text} x ${x.text}`);
                            }
                        }
                        const clippedBottom = xRects
                            .filter((x) => x.r.bottom > svgRect.bottom + 1)
                            .map((x) => x.text);
                        return { overlaps, clippedBottom };
                    });

            await expect.poll(check).toEqual({ overlaps: [], clippedBottom: [] });
        };

        // 1. Ratings tab RatingHistoryChart (official FIDE + game dots).
        const { card, ratings } = await openRatings(4611578);
        await assertNoAxisLabelOverlap(ratings, "1850", "1/1/2023");

        // 2. Official-ratings dialog RatingHistoryChart.
        await card.locator("[data-linked-ratings]").click();
        const dialog = page.getByRole("dialog");
        await assertNoAxisLabelOverlap(dialog, "1850", "2023");

        // 3. Ratings tab games-only AreaChart.
        const unnamed = await openRatings(null);
        await assertNoAxisLabelOverlap(unnamed.ratings, "1900", "3/12/2023");
    });
}
