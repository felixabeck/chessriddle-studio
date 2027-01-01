import type { Page } from "@playwright/test";
import { activeWorkspaceTab, expect, openApplicationMenu, test } from "./fixtures";

async function openFileMenu(page: Page) {
    await openApplicationMenu(page);
}

/**
 * The app persists the workspace after it renders, so a read right after navigation or a click can
 * find nothing or the previous tab. `activeWorkspaceTab` asserts inside, and `expect.poll` does not
 * retry a callback that throws, so a missing workspace reads as `undefined` and is polled again.
 */
async function expectActiveTabType(page: Page, type: string) {
    await expect
        .poll(async () => {
            try {
                return (await activeWorkspaceTab(page))?.type;
            } catch {
                return undefined;
            }
        })
        .toBe(type);
}

const saveToDialog = (page: Page) =>
    page.getByRole("dialog", { name: "Save a copy…", exact: true });

test("File menu lists Save and Save a copy… between Open File and Exit", async ({ page }) => {
    await page.goto("/");
    await openFileMenu(page);
    const save = page.getByRole("menuitem", { name: /^Save/ });
    await expect(save).toHaveCount(2);
    await expect(save.nth(0)).toContainText("Save");
    await expect(save.nth(0)).toContainText("ctrl+s", { ignoreCase: true });
    await expect(save.nth(1)).toContainText("Save a copy…");
    await expect(save.nth(1)).toContainText("ctrl+shift+d", { ignoreCase: true });
});

test("File → Save a copy… opens the dialog of the active analysis tab", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expectActiveTabType(page, "analysis");
    await openFileMenu(page);
    await page.getByRole("menuitem", { name: "Save a copy…" }).click();
    await expect(saveToDialog(page)).toBeVisible();
});

test("File → Save, Save a copy… and Print are disabled without an analysis tab", async ({
    page,
}) => {
    await page.goto("/");
    await expectActiveTabType(page, "new");
    await openFileMenu(page);
    for (const name of ["Save", "Save a copy…", "Print…"])
        await expect(page.getByRole("menuitem", { name, exact: true })).toBeDisabled();
});
