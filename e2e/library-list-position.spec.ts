import {
    databaseCommands,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    pgnFileCommands,
    selectFilesTreeRow,
    test,
} from "./fixtures";

const files = Array.from({ length: 80 }, (_, index) => ({
    ...filesWorkspaceFixture.pgnFile,
    handle: { id: { id: `listed-${index}` }, kind: "fileWorkspace" },
    name: `Game file ${String(index).padStart(2, "0")}`,
}));
const databaseTitle = "Listed database";

for (const selectedName of ["Game file 60", databaseTitle]) {
    test(`the Library comes back to the row of ${selectedName}, where Tab enters the list`, async ({
        page,
        mockScenario,
    }) => {
        await mockScenario({
            commands: filesWorkspaceCommands([], {
                list_file_workspace: { result: { entries: files, unread: [] } },
                ...pgnFileCommands,
                ...databaseCommands("listed-db", "listed.db3", {
                    type: "success",
                    title: databaseTitle,
                    description: "Games",
                    player_count: 2,
                    event_count: 2,
                    game_count: 3,
                    storage_size: "2048",
                    indexed: false,
                }),
            }),
        });
        await page.goto("/library");
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
        const tree = page.getByRole("tree", { name: "Library", exact: true });
        await expect(tree.getByRole("treeitem")).toHaveCount(files.length + 1);
        const selected = await selectFilesTreeRow(page, selectedName);

        const navigation = page.getByRole("navigation");
        await navigation.getByRole("link", { name: "Coach", exact: true }).click();
        await expect(page).toHaveURL("/coach");
        await navigation.getByRole("link", { name: "Library", exact: true }).click();
        await expect(page).toHaveURL("/library");

        await expect(selected).toHaveAttribute("aria-selected", "true");
        await expect(selected).toBeInViewport({ ratio: 1 });
        await expect(selected).toHaveAttribute("tabindex", "0");
        await expect(tree.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);

        // From the row, Tab goes through the row's own buttons and then leaves the list.
        await selected.focus();
        const buttonCount = await selected.locator('button:not([tabindex="-1"])').count();
        expect(buttonCount).toBeGreaterThan(0);
        for (let press = 0; press < buttonCount; press++) {
            await page.keyboard.press("Tab");
            await expect(selected.locator("button:focus")).toHaveCount(1);
        }
        await page.keyboard.press("Tab");
        await expect(tree.locator(":focus")).toHaveCount(0);
    });
}
