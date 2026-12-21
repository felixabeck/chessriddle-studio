import { expect, test, seedAnalysisEngines } from "./fixtures";
import type { Page } from "@playwright/test";

// Two engines with the same name: the board must remember the one started by its id.
const ENGINES = [
    { id: "start-engine-a", name: "Same Stockfish", handleId: "start-handle-a" },
    { id: "start-engine-b", name: "Same Stockfish", handleId: "start-handle-b" },
];

function engineButton(page: Page, id: string, name: "Enable engine" | "Disable engine") {
    return page.locator(`[data-engine-card-id="${id}"]`).getByRole("button", { name, exact: true });
}

async function openAnalysisBoard(page: Page, viaNewTab: boolean) {
    if (viaNewTab) await page.getByRole("button", { name: "New Tab", exact: true }).click();
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await page.getByRole("tab", { name: "Analysis", exact: true }).click();
}

test("a new board starts the engine last started by hand, and the setting can turn it off", async ({
    page,
}) => {
    await seedAnalysisEngines(page, ENGINES);
    await page.goto("/");
    await openAnalysisBoard(page, false);

    // Nothing was started by hand yet: the first board starts nothing.
    await expect(engineButton(page, "start-engine-a", "Enable engine")).toBeVisible();
    await expect(engineButton(page, "start-engine-b", "Enable engine")).toBeVisible();
    await engineButton(page, "start-engine-b", "Enable engine").click();
    await expect(engineButton(page, "start-engine-b", "Disable engine")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("last-used-engines"))).toBe(
        JSON.stringify(["start-engine-b"]),
    );

    // The next board starts that engine and leaves the other one off.
    await openAnalysisBoard(page, true);
    await expect(engineButton(page, "start-engine-b", "Disable engine")).toBeVisible();
    await expect(engineButton(page, "start-engine-a", "Enable engine")).toBeVisible();

    // A pause on that board is kept, and does not forget the engine.
    await engineButton(page, "start-engine-b", "Disable engine").click();
    await expect(engineButton(page, "start-engine-b", "Enable engine")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("last-used-engines"))).toBe(
        JSON.stringify(["start-engine-b"]),
    );

    // Off in Settings: the next board starts nothing.
    await page.goto("/settings");
    await page.locator('[data-settings-category="analysis"]').click();
    const row = page.locator('[data-setting-id="engine-start"]');
    await row.scrollIntoViewIfNeeded();
    await expect(row.getByRole("textbox")).toHaveValue("Last used");
    await expect(row).toHaveScreenshot("engine-start-setting.png");
    await row.getByRole("textbox").click();
    await page.getByRole("option", { name: "Off", exact: true }).click();
    await expect(row.getByRole("textbox")).toHaveValue("Off");
    expect(await page.evaluate(() => localStorage.getItem("engine-start-mode"))).toBe(
        JSON.stringify("off"),
    );

    await page.goto("/");
    await openAnalysisBoard(page, true);
    await expect(engineButton(page, "start-engine-b", "Enable engine")).toBeVisible();
    await expect(engineButton(page, "start-engine-a", "Enable engine")).toBeVisible();
});
