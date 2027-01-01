import { assertButtonGlyphsUnclipped, test, expect, filesWorkspaceCommands } from "./fixtures";
import type { Page } from "@playwright/test";

test.beforeEach(async ({ mockScenario }) => {
    await mockScenario({
        commands: filesWorkspaceCommands([[]], {
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
            issue_import_workspace: {
                error: {
                    tag: "backend-error",
                    category: "invalid-input",
                    message: "Export the ChessBase database as PGN first",
                    chessBaseDatabase: true,
                },
            },
        }),
    });
});

test("empty Library opens the migration guide with reachable content", async ({
    page,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await expect(page.getByText("Your library is empty.", { exact: false })).toBeVisible();
    const link = page.getByRole("button", { name: "Coming from ChessBase?", exact: true });
    await assertButtonGlyphsUnclipped(link);
    await expect(link).toHaveScreenshot("guide-entry.png");
    await link.click();
    const modal = page.getByRole("dialog", { name: "Coming from ChessBase?" });
    await expect(modal).toBeVisible();
    if (testInfo.project.name === "chessbase-guide-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }
    const title = modal.getByRole("heading", { name: "Coming from ChessBase?" });
    await title.scrollIntoViewIfNeeded();
    await expect(title).toBeInViewport();
    await expect(
        modal.getByText("Studio cannot import this ChessBase file directly.", { exact: false }),
    ).toHaveCount(0);
    await assertNoHorizontalOverflow();
    await expect(modal).toHaveScreenshot("guide-top.png");
    const lastTip = modal.getByText("For a .cbone or .cbf database", { exact: false });
    await lastTip.scrollIntoViewIfNeeded();
    await expect(lastTip).toBeInViewport();
    await assertNoHorizontalOverflow();
    await expect(modal).toHaveScreenshot("guide-tips.png");
    const close = modal.getByRole("button", { name: "Close dialog" });
    await close.scrollIntoViewIfNeeded();
    await expect(close).toBeInViewport();
    await close.click();
    await expect(modal).toHaveCount(0);
});

test("the Local import names every format it reads, SCID included", async ({
    page,
    assertNoHorizontalOverflow,
}) => {
    await page.goto("/library");
    await page.getByRole("button", { name: "Import or download database", exact: true }).click();
    const add = page.getByRole("dialog");
    await add.getByRole("tab", { name: "Local", exact: true }).click();
    const file = add.getByRole("button", { name: "PGN, ChessBase or SCID file", exact: true });
    await expect(file).toBeVisible();
    await expect(add.getByText("or a SCID database (.si4, .si5)", { exact: false })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await assertNoHorizontalOverflow();
    await expect(add).toHaveScreenshot("import-local-formats.png");
});

test("an unreadable pick and an unreadable drop open selected-file guidance", async ({
    page,
    emitTauriEvent,
}) => {
    await page.goto("/library");
    await page.getByRole("button", { name: "Import or download database", exact: true }).click();
    const add = page.getByRole("dialog");
    await add.getByRole("tab", { name: "Local", exact: true }).click();
    await add.getByRole("button", { name: "Coming from ChessBase?", exact: true }).click();
    let guide = page.getByRole("dialog", { name: "Coming from ChessBase?" });
    await expect(guide).toBeVisible();
    const selected = "Studio cannot import this ChessBase file directly.";
    await expect(guide.getByText(selected, { exact: false })).toHaveCount(0);
    await guide.getByRole("button", { name: "Close dialog" }).click();
    await add.getByRole("button", { name: "PGN, ChessBase or SCID file", exact: true }).click();
    guide = page.getByRole("dialog", { name: "Coming from ChessBase?" });
    await expect(guide.getByText(selected, { exact: false })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await guide.getByRole("button", { name: "Close dialog" }).click();
    await emitTauriEvent({ event: "native-database-selected", payload: { kind: "unsupported" } });
    await expect(guide.getByText(selected, { exact: false })).toBeVisible();
    expect(
        await page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => ["count_pgn_games", "convert_pgn"].includes(command)),
        ),
    ).toEqual([]);
});

/** Waits until the app listens for dropped database files; an event sent before is lost. */
async function waitForChessBaseListener(page: Page) {
    await expect
        .poll(async () =>
            page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .some(
                        (entry) =>
                            entry.command === "plugin:event|listen" &&
                            (entry.args as { event?: string } | undefined)?.event ===
                                "native-database-selected",
                    ),
            ),
        )
        .toBe(true);
}

test("a dropped ChessBase archive opens the import on Local with its password and counts the databases left out", async ({
    page,
    emitTauriEvent,
}) => {
    await page.goto("/");
    await waitForChessBaseListener(page);
    await emitTauriEvent({
        event: "native-database-selected",
        payload: {
            kind: "import",
            file: {
                handle: { id: { id: "dropped-archive" }, kind: "fileWorkspace" },
                displayName: "Weiß_Königsgambit.cbz",
                availability: "available",
            },
            skipped: 2,
        },
    });
    await expect(page).toHaveURL(/\/library/);
    await expect(
        page.getByText("2 more were left out. Drop them after this one.", { exact: false }),
    ).toBeInViewport();
    const add = page.getByRole("dialog", { name: "Add Database" });
    await expect(add).toBeVisible();
    await expect(add.getByRole("tab", { name: "Local", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(add.getByRole("textbox", { name: "Name" })).toHaveValue("Weiß Königsgambit");
    await expect(add.getByText("Weiß_Königsgambit.cbz")).toBeVisible();
    const password = add.getByLabel("Archive password");
    await expect(password).toBeVisible();
    await add.getByRole("button", { name: "Convert", exact: true }).click();
    await expect(add.getByText("Enter the archive’s password")).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Coming from ChessBase?" })).toHaveCount(0);
    expect(
        await page.evaluate(() =>
            window.__E2E_TAURI__.invocations().filter(({ command }) => command === "convert_pgn"),
        ),
    ).toEqual([]);
});

test("a dropped file that cannot be granted shows an error, not the guide", async ({
    page,
    emitTauriEvent,
}) => {
    await page.goto("/library");
    await waitForChessBaseListener(page);
    await emitTauriEvent({ event: "native-database-selected", payload: { kind: "failed" } });
    await expect(
        page.getByText("The dropped database file could not be opened.", { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Coming from ChessBase?" })).toHaveCount(0);
});
