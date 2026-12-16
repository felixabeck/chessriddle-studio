import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

/**
 * Brings a card group of the Coach page's "My games" into view: its tab on a page too narrow for
 * the two columns, nothing to do on a wide one, which shows every card and no tabs.
 */
export async function showGamesTab(page: Page, view: "insights" | "games" | "setup") {
    const tab = page.getByTestId(`coach-games-tab-${view}`);
    await expect(tab).toBeAttached();
    if (!(await tab.isVisible())) return;
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
}
