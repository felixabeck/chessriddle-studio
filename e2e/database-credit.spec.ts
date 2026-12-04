import { databaseCommands, expect, test } from "./fixtures";

const lumbraInfo = {
    title: "LumbrasGigaBase",
    description: "",
    player_count: 526_520,
    event_count: 120_000,
    game_count: 9_570_564,
    storage_size: "2789040128",
    indexed: true,
};

test("database-credit: the Lumbra card credits author, website, licence and release", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({
        commands: {
            list_workspace_databases: { result: { entries: [], unread: [] } },
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
        },
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Import or download database", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Database", exact: true });
    const card = dialog
        .locator(".mantine-Paper-root")
        .filter({ hasText: "Lumbra's Gigabase" })
        .first();
    await expect(card.getByText("By Michael Jansen")).toBeVisible();
    await expect(card.getByRole("link", { name: "lumbrasgigabase.com" })).toHaveAttribute(
        "href",
        "https://lumbrasgigabase.com",
    );
    await expect(card.getByRole("link", { name: "CC BY-NC 4.0" })).toHaveAttribute(
        "href",
        "https://creativecommons.org/licenses/by-nc/4.0/",
    );
    await expect(
        card.getByText("December 2026 release, converted by the ChessRiddle Studio project"),
    ).toBeVisible();
    await expect(card.getByText("An older release is installed.")).toHaveCount(0);
    await assertNoHorizontalOverflow();
    await expect(card).toHaveScreenshot("database-credit-card.png");
});

test("database-credit: an installed older Lumbra copy keeps author and licence in the Library", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({
        commands: {
            ...databaseCommands("lumbra", "Lumbra's Gigabase.db3", lumbraInfo),
            verify_signed_bytes: { result: null },
        },
    });
    await page.goto("/library");
    await page.getByText("LumbrasGigaBase", { exact: true }).first().click();
    const credit = page.getByTestId("database-credit");
    await expect(credit.getByText("By Michael Jansen")).toBeVisible();
    await expect(credit.getByRole("link", { name: "CC BY-NC 4.0" })).toBeVisible();
    // The June 2025 copy is not the release the catalog now offers.
    await expect(credit).not.toContainText("release");
    await expect(page.getByText("Source", { exact: true })).toBeVisible();
    await assertNoHorizontalOverflow();
    await expect(credit).toHaveScreenshot("database-credit-installed.png");
});

test("database-credit: the Lumbra card offers an update over an older installed copy", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({
        commands: {
            ...databaseCommands("lumbra", "Lumbra's Gigabase.db3", lumbraInfo),
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
        },
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Import or download database", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add Database", exact: true });
    const card = dialog
        .locator(".mantine-Paper-root")
        .filter({ hasText: "Lumbra's Gigabase" })
        .first();
    await expect(card.getByText("An older release is installed.")).toBeVisible();
    await assertNoHorizontalOverflow();
    await expect(card).toHaveScreenshot("database-credit-card-update.png");
    await card.getByRole("button", { name: "Update", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Update Lumbra's Gigabase?", exact: true });
    await expect(
        confirm.getByText(/first deletes the installed copy, including any games you added to it/),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirm).toHaveCount(0);
});

// WebKitGTK at the desktop app's default 800×696 window: the stats row's uppercase labels once
// pushed the detail pane 9 px wider than itself, and its overlay scrollbar then covered the
// controls along the pane's bottom edge (f-20261203-08).
test("database-credit: the Library detail pane has no horizontal overflow at 800 px", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...databaseCommands("lumbra", "Lumbra's Gigabase.db3", lumbraInfo),
            verify_signed_bytes: { result: null },
        },
    });
    await page.goto("/library");
    await page.getByText("LumbrasGigaBase", { exact: true }).first().click();
    const pane = page
        .locator(".mantine-Paper-root")
        .filter({ has: page.getByTestId("database-credit") });
    await expect(pane.getByText("Tournaments", { exact: true })).toBeVisible();
    const { scrollWidth, clientWidth } = await pane.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
    }));
    expect(
        scrollWidth,
        `detail pane overflow: ${scrollWidth}px > ${clientWidth}px`,
    ).toBeLessThanOrEqual(clientWidth);
});

// Step 18: with the Coach in this build, the Library detail carries the switch that lets the Coach
// look things up in the database. It starts on, switching it off is stored by file name, and the
// detail pane does not overflow with the switch in it.
test("database-credit: the Library detail offers the Coach's look-up switch without overflow", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({
        commands: {
            ...databaseCommands("lumbra", "Lumbra's Gigabase.db3", lumbraInfo),
            verify_signed_bytes: { result: null },
            coach_available: { result: true },
        },
    });
    await page.goto("/library");
    await page.getByText("LumbrasGigaBase", { exact: true }).first().click();
    const lookup = page.getByTestId("database-coach-lookup");
    await expect(lookup).toBeChecked();
    await expect(
        page.getByText("The Coach can look up this database", { exact: true }),
    ).toBeVisible();
    await lookup.uncheck();
    await expect(lookup).not.toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("coach-lookup-off"))).toBe(
        JSON.stringify({ off: [{ kind: "database", fileName: "Lumbra's Gigabase.db3" }] }),
    );
    const pane = page
        .locator(".mantine-Paper-root")
        .filter({ has: page.getByTestId("database-credit") });
    const { scrollWidth, clientWidth } = await pane.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    await assertNoHorizontalOverflow();
    await expect(
        lookup.locator("xpath=ancestor::div[contains(@class,'mantine-Stack-root')][1]"),
    ).toHaveScreenshot("database-coach-lookup-switch.png");
});
