import type { Locator, Page } from "@playwright/test";
import {
    chooseColorScheme,
    contrastRatio,
    DATABASE_TAB_URL,
    expect,
    expectColorScheme,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    focusWithTab,
    gameOpeningCommands,
    gameOpeningFixture,
    pgnFileCommands,
    selectFilesTreeRow,
    test,
} from "./fixtures";

// The ring that shows where the keyboard is reads at 3:1 on its surroundings (f-20261230-43).

/** The focus ring of `control` and every background under its upper edge, from the document up. */
function paintedRing(control: Locator) {
    return control.evaluate((element) => {
        // A switch and a segment draw the ring on the element after their input. The input has a ring
        // too, but is itself invisible.
        const ringed = [element, element.nextElementSibling].find((candidate) => {
            if (!candidate) return false;
            const style = getComputedStyle(candidate);
            return (
                style.opacity !== "0" &&
                style.outlineStyle === "solid" &&
                Number.parseFloat(style.outlineWidth) > 0
            );
        });
        if (!ringed) return null;
        const style = getComputedStyle(ringed);
        const box = ringed.getBoundingClientRect();
        // What lies there and not the element's parents: a control can stand on a sibling, as the
        // colour choice stands on its text field.
        const under = document.elementsFromPoint(
            box.left + box.width / 2,
            box.top -
                Number.parseFloat(style.outlineOffset) -
                Number.parseFloat(style.outlineWidth) / 2,
        );
        return {
            color: style.outlineColor,
            layers: under.reverse().map((layer) => getComputedStyle(layer).backgroundColor),
        };
    });
}

/** Expects a ring at 3:1 on `control`, which has the keyboard. */
async function expectVisibleRing(name: string, control: Locator) {
    const ring = await paintedRing(control);
    expect.soft(ring, `${name} has a focus ring`).not.toBeNull();
    if (!ring) return;
    expect.soft(ring.layers.length, `${name} ring is inside the window`).toBeGreaterThan(0);
    expect
        .soft(contrastRatio(ring.color, ring.layers), `${name} focus ring`)
        .toBeGreaterThanOrEqual(3);
}

async function expectVisibleRingAfterTab(page: Page, name: string, control: Locator) {
    await focusWithTab(page, control);
    await expectVisibleRing(name, control);
}

for (const scheme of ["light", "dark", "dim"] as const) {
    test(`focus rings are easy to see in ${scheme}`, async ({ page, mockScenario }) => {
        await chooseColorScheme(page, scheme);
        await mockScenario({ commands: filesWorkspaceCommands([[]], gameOpeningCommands) });

        await page.goto("/settings");
        await expectColorScheme(page, scheme);
        await expectVisibleRingAfterTab(
            page,
            "tab",
            page.locator(".mantine-Tabs-tab[data-active]"),
        );
        await expectVisibleRingAfterTab(page, "switch", page.getByRole("switch").first());
        await expectVisibleRingAfterTab(page, "slider", page.getByRole("slider").first());
        await page.getByRole("tab", { name: "General", exact: true }).click();
        await expectVisibleRingAfterTab(
            page,
            "segment",
            page.locator(".mantine-SegmentedControl-input:checked").first(),
        );

        await page.goto("/accounts");
        const addAccount = page.getByRole("button", { name: "Add Account", exact: true });
        await expectVisibleRingAfterTab(page, "filled gold button", addAccount);
        await addAccount.click();
        const account = page.getByRole("dialog", { name: "Add Account", exact: true });
        await expectVisibleRingAfterTab(page, "checkbox", account.getByRole("checkbox"));

        await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
        await expect(page).toHaveURL(DATABASE_TAB_URL);
        await expectVisibleRingAfterTab(
            page,
            "colour choice of the player field",
            page.getByRole("button", { name: /^Player.*colou?r/i }),
        );
        const actions = page.getByRole("button", { name: "Database actions" });
        await expectVisibleRingAfterTab(page, "icon button", actions);
        await actions.click();
        await page.getByRole("menuitem", { name: "Renumber games…" }).click();
        const confirmation = page.getByRole("dialog", { name: "Renumber games" });
        await expectVisibleRingAfterTab(
            page,
            "secondary button",
            confirmation.getByRole("button", { name: "Cancel", exact: true }),
        );
        await expectVisibleRingAfterTab(
            page,
            "red button",
            confirmation.getByRole("button", { name: "Renumber", exact: true }),
        );
    });

    test(`the focus ring of an accordion is easy to see in ${scheme}`, async ({
        page,
        mockScenario,
    }) => {
        await chooseColorScheme(page, scheme);
        const file = filesWorkspaceFixture.pgnFile;
        await mockScenario({ commands: filesWorkspaceCommands([[file]], pgnFileCommands) });
        await page.goto("/library");
        await expectColorScheme(page, scheme);
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
        await selectFilesTreeRow(page, file.name);
        await page.getByRole("button", { name: "Open game", exact: true }).click();
        await page.getByRole("tab", { name: "Info", exact: true }).click();
        // After a click the board takes the keyboard back from a control that a script focuses, so
        // only Tab presses lead to the header.
        const header = page.locator(".mantine-Accordion-control").first();
        await expect(header).toBeVisible();
        await expect(async () => {
            await page.keyboard.press("Tab");
            await expect(header).toBeFocused({ timeout: 100 });
        }).toPass({ intervals: [0] });
        await expectVisibleRing("accordion", header);
    });
}
