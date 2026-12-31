import databaseCatalog from "../src/catalogs/databases.json" with { type: "json" };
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

async function openAddDatabase(page: import("@playwright/test").Page) {
    await page.goto("/library");
    await page.getByRole("button", { name: "Import or download database", exact: true }).click();
    return page.getByRole("dialog", { name: "Add Database", exact: true });
}

const noDatabases = {
    list_workspace_databases: { result: { entries: [], unread: [] } },
    verify_signed_bytes: { result: null },
    get_progress: { result: null },
};

/** The catalog card whose title is `title` (each card's text starts with its kind and title). */
function catalogCard(dialog: import("@playwright/test").Locator, title: string) {
    const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return dialog
        .locator(".mantine-Paper-root")
        .filter({ hasText: new RegExp(`^Database${escaped}`) });
}

/** The Library detail pane is no wider than itself (f-20261203-08). */
async function assertDetailPaneFits(page: import("@playwright/test").Page) {
    const pane = page
        .locator(".mantine-Paper-root")
        .filter({ has: page.getByTestId("database-credit").first() });
    const { scrollWidth, clientWidth } = await pane.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
    }));
    expect(
        scrollWidth,
        `detail pane overflow: ${scrollWidth}px > ${clientWidth}px`,
    ).toBeLessThanOrEqual(clientWidth);
}

test("database-credit: the Lumbra card credits author, website, licence and release", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({ commands: noDatabases });
    const card = catalogCard(await openAddDatabase(page), "Lumbra's Gigabase");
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
        card.getByText(
            "December 2026 release, converted and cleaned by the ChessRiddle Studio project (duplicates and unusable games removed)",
        ),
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
    const card = catalogCard(await openAddDatabase(page), "Lumbra's Gigabase");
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
    await expect(page.getByText("Tournaments", { exact: true })).toBeVisible();
    await assertDetailPaneFits(page);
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
    await assertDetailPaneFits(page);
    await assertNoHorizontalOverflow();
    await expect(
        lookup.locator("xpath=ancestor::div[contains(@class,'mantine-Stack-root')][1]"),
    ).toHaveScreenshot("database-coach-lookup-switch.png");
});

// Felix, 2026-12-05: five cards in this order; the reference database is built on the user's
// computer from Lumbra and Lichess, never hosted, and credits both.
test("database-credit: the catalog offers the Lichess, reference, correspondence and TCEC cards", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({ commands: noDatabases });
    const dialog = await openAddDatabase(page);
    await expect(dialog.getByText("TCEC Engine Games", { exact: true })).toBeVisible();
    // Each card starts with its kind label and then its title.
    const cards = await dialog
        .locator(".mantine-Paper-root")
        .evaluateAll((elements) => elements.map((element) => element.textContent ?? ""));
    const order = [
        "Lumbra's Gigabase",
        "Lichess Broadcasts",
        "Lumbra + Lichess",
        "Ajedrez Data Correspondence",
        "TCEC Engine Games",
    ];
    expect(
        order.map((title) => cards.findIndex((text) => text.startsWith(`Database${title}`))),
    ).toEqual([0, 1, 2, 3, 4]);

    const lichess = catalogCard(dialog, "Lichess Broadcasts");
    await expect(lichess.getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute(
        "href",
        "https://creativecommons.org/licenses/by-sa/4.0/",
    );
    const correspondence = catalogCard(dialog, "Ajedrez Data Correspondence");
    await expect(correspondence.getByText("Used with the author's permission")).toBeVisible();
    await expect(
        correspondence.getByText(
            "August 2024 release, converted and cleaned by the ChessRiddle Studio project (duplicates and unusable games removed)",
        ),
    ).toBeVisible();
    await expect(correspondence.getByRole("link", { name: "ajedrezdata.com" })).toHaveAttribute(
        "href",
        "https://ajedrezdata.com",
    );
    const tcec = catalogCard(dialog, "TCEC Engine Games");
    await expect(tcec.getByRole("link", { name: "CC BY-SA 3.0" })).toHaveAttribute(
        "href",
        "https://creativecommons.org/licenses/by-sa/3.0/",
    );
    await assertNoHorizontalOverflow();
    await expect(correspondence).toHaveScreenshot("database-credit-permission-card.png");
});

test("database-credit: the catalog list fills the window and the dialog itself never scrolls", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: noDatabases });
    await page.setViewportSize({ width: 1920, height: 1200 });
    const dialog = await openAddDatabase(page);
    await expect(dialog.getByText("TCEC Engine Games", { exact: true })).toBeVisible();
    const content = page.locator(".mantine-Modal-content");
    const list = dialog.locator(".mantine-ScrollArea-root").first();
    const sizes = await content.evaluate((element) => ({
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
    }));
    // Only the card list scrolls, never the dialog around it.
    expect(sizes.scrollHeight).toBeLessThanOrEqual(sizes.clientHeight);
    const box = await list.boundingBox();
    // The list grows with the window instead of stopping at the old fixed 500 px.
    expect(box!.height).toBeGreaterThan(800);
    const reference = catalogCard(dialog, "Lumbra + Lichess");
    await expect(reference.getByRole("button", { name: "Install", exact: true })).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath("add-database-1200.png") });
});

test("database-credit: the reference card credits both sources and keeps the opt-ins unticked", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({ commands: noDatabases });
    const dialog = await openAddDatabase(page);
    const card = catalogCard(dialog, "Lumbra + Lichess");
    await expect(
        card.getByText("Built on your computer from these sources, for your own use."),
    ).toBeVisible();
    await expect(card.getByText("By Michael Jansen")).toBeVisible();
    await expect(card.getByText("By Lichess.org")).toBeVisible();
    const correspondence = card.getByRole("checkbox", { name: /^Add Ajedrez Data Correspondence/ });
    const engines = card.getByRole("checkbox", { name: /^Add TCEC Engine Games/ });
    await expect(correspondence).not.toBeChecked();
    await expect(engines).not.toBeChecked();
    await expect(
        card.getByRole("checkbox", { name: "Remove the source databases after building" }),
    ).not.toBeChecked();
    await assertNoHorizontalOverflow();
    // The card is taller than the dialog's scroll area: its credits and its options separately.
    await expect(card.getByTestId("combined-database-credit")).toHaveScreenshot(
        "database-credit-reference-credits.png",
    );
    const options = card.getByTestId("reference-database-options");
    await options.scrollIntoViewIfNeeded();
    await expect(options).toHaveScreenshot("database-credit-reference-options.png");

    // Ticking an opt-in adds its credit to the card.
    await correspondence.check();
    await expect(card.getByText("By Mario Lacunza (Ajedrez Data)")).toBeVisible();

    await card.getByRole("button", { name: "Install", exact: true }).click();
    const confirm = page.getByRole("dialog", {
        name: "Build Lumbra + Lichess",
        exact: true,
    });
    await expect(
        confirm.getByText(
            /It first downloads Lumbra's Gigabase, Lichess Broadcasts, Ajedrez Data Correspondence\./,
        ),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirm).toHaveCount(0);
});

// An installed copy of the same sources is offered again when Studio's merge itself got better.
test("database-credit: the reference card offers a rebuild of a copy an older Studio built", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    // The sources are the catalog's current builds, so only the merge rule is older.
    const build = (title: string) => {
        const credit = databaseCatalog.find((entry) => entry.title === title)!.credit!;
        return "edition" in credit ? `${credit.release}.${credit.edition}` : credit.release;
    };
    await mockScenario({
        commands: {
            ...databaseCommands("reference", "Lumbra + Lichess.db3", {
                ...lumbraInfo,
                title: "Lumbra + Lichess",
                catalog_sources: {
                    "Lumbra's Gigabase": build("Lumbra's Gigabase"),
                    "Lichess Broadcasts": build("Lichess Broadcasts"),
                },
                merge_outdated: true,
            }),
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
        },
    });
    const card = catalogCard(await openAddDatabase(page), "Lumbra + Lichess");
    const note = card.getByText("The installed copy was built by an older version of Studio.");
    await note.scrollIntoViewIfNeeded();
    await expect(note).toBeVisible();
    await assertNoHorizontalOverflow();
    await page.screenshot({ path: test.info().outputPath("reference-rebuild-offer.png") });
    const update = card.getByRole("button", { name: "Update", exact: true });
    const label = await update
        .locator(".mantine-Button-label")
        .evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    // The long note beside it once cut the button's label to "Up".
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    await update.click();
    const confirm = page.getByRole("dialog", { name: "Build Lumbra + Lichess", exact: true });
    await expect(
        confirm.getByText(/The installed Lumbra \+ Lichess is deleted and built again\./),
    ).toBeVisible();
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirm).toHaveCount(0);
});

test("database-credit: an installed reference database credits the sources it was built from", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({
        commands: {
            ...databaseCommands("reference", "Reference Database (Lumbra + Lichess).db3", {
                ...lumbraInfo,
                title: "Reference Database (Lumbra + Lichess)",
                catalog_sources: {
                    "Lumbra's Gigabase": "2026-12",
                    "Lichess Broadcasts": "2026-11",
                },
            }),
            verify_signed_bytes: { result: null },
        },
    });
    await page.goto("/library");
    await page.getByText("Lumbra + Lichess", { exact: true }).first().click();
    const credits = page.getByTestId("database-credit");
    await expect(credits).toHaveCount(2);
    await expect(credits.first()).toContainText("By Michael Jansen");
    await expect(credits.last()).toContainText("By Lichess.org");
    await expect(
        page.getByText("Built on your computer from these sources, for your own use."),
    ).toBeVisible();
    await assertDetailPaneFits(page);
    await assertNoHorizontalOverflow();
});
