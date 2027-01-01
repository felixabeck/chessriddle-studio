import type { Locator } from "@playwright/test";
import {
    chooseColorScheme,
    contrastRatio,
    expect,
    expectCollapseOpened,
    expectColorScheme,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    gameOpeningCommands,
    paintedText,
    pgnFileCommands,
    puzzleDatabaseCommands,
    selectFilesTreeRow,
    test,
} from "./fixtures";

// An empty box is easy to see, and a control that cannot be changed looks it (f-20261230-44).

/** Expects the empty box of `control` to have no fill and a border at 3:1 on what lies behind it. */
async function expectVisibleBox(name: string, control: Locator) {
    await expect(control).not.toBeChecked();
    const { layers } = await paintedText(control);
    const border = await control.evaluate((element) => {
        const style = getComputedStyle(element);
        return { color: style.borderTopColor, width: style.borderTopWidth };
    });
    expect.soft(border.width, `${name} border width`).toBe("2px");
    expect.soft(layers.at(-1), `${name} fill`).toBe("rgba(0, 0, 0, 0)");
    expect.soft(contrastRatio(border.color, layers), `${name} border`).toBeGreaterThanOrEqual(3);
}

for (const scheme of ["light", "dark", "dim"] as const) {
    test(`choice controls show whether they are empty or locked in ${scheme}`, async ({
        page,
        mockScenario,
    }) => {
        await chooseColorScheme(page, scheme);
        await page.addInitScript(() =>
            localStorage.setItem("puzzle-db", JSON.stringify({ id: "puzzles" })),
        );
        const { pgnFile, openingDirectory } = filesWorkspaceFixture;
        await mockScenario({
            commands: filesWorkspaceCommands([[pgnFile, openingDirectory], [openingDirectory]], {
                ...gameOpeningCommands,
                ...pgnFileCommands,
                ...puzzleDatabaseCommands("puzzles", "Puzzles"),
            }),
        });

        await page.goto("/library");
        await expectColorScheme(page, scheme);
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
        await selectFilesTreeRow(page, pgnFile.name);
        await page
            .getByRole("treeitem", { name: pgnFile.name, exact: true })
            .getByRole("button", { name: "Move", exact: true })
            .click();
        const move = page.getByRole("dialog", { name: "Move file", exact: true });
        await expectVisibleBox("radio button", move.getByRole("radio").first());

        await page.goto("/accounts");
        await page.getByRole("button", { name: "Add Account", exact: true }).click();
        const checkbox = page
            .getByRole("dialog", { name: "Add Account", exact: true })
            .getByRole("checkbox");
        await expectVisibleBox("checkbox", checkbox);
        // No dialog keeps a ticked box locked for longer than a moment, so the test locks it.
        await checkbox.check();
        const box = checkbox.locator("..");
        await expect(box).toHaveCSS("opacity", "1");
        await checkbox.evaluate((input: HTMLInputElement) => {
            input.disabled = true;
        });
        await expect(checkbox).toBeChecked();
        await expect(box).toHaveCSS("opacity", "0.5");

        await page.goto("/");
        await page.getByRole("button", { name: "Coordinates", exact: true }).click();
        const panel = page.locator("[data-coordinates-panel]");
        const pieces = panel.getByRole("switch", { name: "Show pieces" });
        const track = pieces.locator("+ .mantine-Switch-track");
        await expect(pieces).toBeChecked();
        await expect(track).toHaveCSS("opacity", "1");
        // A round locks the choices.
        await panel.locator("[data-coordinates-start]").click();
        await expect(pieces).toBeDisabled();
        await expect(pieces).toBeChecked();
        await expect(track).toHaveCSS("opacity", "0.5");

        await page.goto("/");
        await page.getByRole("button", { name: "Puzzles", exact: true }).click();
        await page.getByRole("button", { name: "Settings", exact: true }).click();
        const progressive = page.getByRole("switch", { name: /^Progressive/ });
        const ratings = page.locator(".mantine-RangeSlider-trackContainer");
        await expectCollapseOpened(progressive);
        await expect(ratings).toHaveCSS("opacity", "1");
        // Progressive picks the rating itself.
        await progressive.click();
        await expect(progressive).toBeChecked();
        await expect(ratings).toHaveCSS("opacity", "0.5");
    });
}
