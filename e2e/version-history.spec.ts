import {
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    pgnFileCommands,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
    chooseLibraryDetailAction,
} from "./fixtures";

const repertoire = {
    ...filesWorkspaceFixture.pgnFile,
    name: "Repertoire White",
    gameCount: 12,
    metadata: { type: "repertoire", tags: [] },
};

const versions = [
    {
        id: "0000000069490d40-aaaaaaaa",
        createdAt: "2026-12-01T09:40:00Z",
        gameCount: 11,
        size: 18_432,
        hasPractice: true,
        reason: "beforeRestore",
    },
    {
        id: "0000000069487f00-bbbbbbbb",
        createdAt: "2026-11-30T18:10:00Z",
        gameCount: 12,
        size: 20_480,
        hasPractice: true,
        reason: "edit",
    },
    {
        id: "000000006947c3c0-cccccccc",
        createdAt: "2026-11-29T20:05:00Z",
        gameCount: 12,
        size: 19_968,
        hasPractice: false,
        reason: "edit",
    },
];

test("version-history: the file panel lists versions and confirms a restore", async ({
    page,
    mockScenario,
}) => {
    await page.addInitScript(() => localStorage.setItem("auto-save", "false"));
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoire]], {
            ...pgnFileCommands,
            list_versions: { result: { enabled: true, versions } },
            restore_file_version: { result: null },
        }),
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoire.name);
    await chooseLibraryDetailAction(page, "Version history");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("listitem")).toHaveCount(3);
    await expect(dialog).toContainText("Before a restore");
    await expect(dialog).toContainText("with practice progress");
    await waitForFontsSettled(page);
    await expect(page).toHaveScreenshot("version-history-file.png");

    await dialog.getByRole("button", { name: "Restore", exact: true }).nth(1).click();
    await expect(dialog).toContainText("so you can undo this");
    await expect(dialog).toContainText("Practice progress goes back to that state too.");
    await expect(page).toHaveScreenshot("version-history-confirm.png");
    await dialog.getByRole("button", { name: "Restore", exact: true }).click();
    const restores = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "restore_file_version"),
    );
    expect(restores).toHaveLength(1);
    expect(restores[0].args).toMatchObject({ id: versions[1].id });
});

test("version-history: Settings shows the space used and removed files", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            version_history_overview: {
                result: {
                    pgnBytes: 2_621_440,
                    databaseBytes: 0,
                    removed: [
                        {
                            bucket: "a".repeat(64),
                            kind: "pgn",
                            displayName: "Old Sicilian.pgn",
                            metadata: { type: "repertoire", tags: [] },
                            bytes: 20_480,
                            versions: [versions[1]],
                        },
                    ],
                },
            },
        },
    });
    await page.goto("/settings?category=directories");
    const row = page.locator('[data-setting-id="version-history"]');
    await row.scrollIntoViewIfNeeded();
    await expect(row).toContainText("Files: 2.5 MB");
    await waitForFontsSettled(page);
    await expect(row).toHaveScreenshot("version-history-settings-row.png");
    await row.getByRole("button", { name: "Versions of removed files (1)", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Old Sicilian.pgn");
    await expect(dialog).toContainText("Chapters: 12 · 20 KB · with practice progress");
    await expect(page).toHaveScreenshot("version-history-removed-files.png");
});
