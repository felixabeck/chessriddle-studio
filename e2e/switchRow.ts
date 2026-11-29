import type { Locator } from "@playwright/test";

/**
 * The cursor over an element inside a switch row (common/SwitchRow) and whether the row's hover
 * layer is tinted. Hover the element first; outside a switch row the cursor says so.
 */
export function switchRowLook(element: Locator) {
    return element.evaluate((node) => {
        const row = node.closest("[data-switch-row]");
        if (!row) return { cursor: "no switch row", tinted: false };
        const layer = getComputedStyle(row, "::before").backgroundColor;
        return {
            cursor: getComputedStyle(node).cursor,
            tinted: layer !== "rgba(0, 0, 0, 0)" && layer !== "transparent",
        };
    });
}
