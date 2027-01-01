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

/** The focus ring of `control`, its effective opacity, and every background under its upper edge, from the document up. */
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
        let opacity = 1;
        for (let node: Element | null = ringed; node; node = node.parentElement) {
            opacity *= Number.parseFloat(getComputedStyle(node).opacity);
        }
        const offset = Number.parseFloat(style.outlineOffset);
        const width = Number.parseFloat(style.outlineWidth);
        const ringTop = box.top - offset - width;
        const ringBottom = box.bottom + offset + width;
        const ringLeft = box.left - offset - width;
        const ringRight = box.right + offset + width;
        const clips = (value: string) =>
            value === "hidden" || value === "clip" || value === "auto" || value === "scroll";
        let clipped = false;
        for (let node = ringed.parentElement; node; node = node.parentElement) {
            const nodeStyle = getComputedStyle(node);
            const clip = node.getBoundingClientRect();
            if (
                clips(nodeStyle.overflowY) &&
                (ringTop < clip.top - 0.01 || ringBottom > clip.bottom + 0.01)
            ) {
                clipped = true;
                break;
            }
            if (
                clips(nodeStyle.overflowX) &&
                (ringLeft < clip.left - 0.01 || ringRight > clip.right + 0.01)
            ) {
                clipped = true;
                break;
            }
        }
        return {
            color: style.outlineColor,
            opacity,
            clipped,
            layers: under.reverse().map((layer) => getComputedStyle(layer).backgroundColor),
        };
    });
}

function withOpacity(cssColor: string, opacity: number): string {
    if (opacity >= 1) return cssColor;
    const match = cssColor.match(/^rgba?\(([^,]+),\s*([^,]+),\s*([^,)]+)(?:,\s*([^)]+))?\)$/);
    if (!match) return cssColor;
    const alpha = (match[4] ? Number.parseFloat(match[4]) : 1) * opacity;
    return `rgba(${match[1]}, ${match[2]}, ${match[3]}, ${alpha})`;
}

/** Expects a ring at 3:1 on `control`, which has the keyboard. */
async function expectVisibleRing(name: string, control: Locator, { unclipped = false } = {}) {
    const ring = await paintedRing(control);
    expect.soft(ring, `${name} has a focus ring`).not.toBeNull();
    if (!ring) return;
    expect.soft(ring.layers.length, `${name} ring is inside the window`).toBeGreaterThan(0);
    if (unclipped) {
        expect.soft(ring.clipped, `${name} ring is not clipped by an ancestor`).toBe(false);
    }
    expect
        .soft(
            contrastRatio(withOpacity(ring.color, ring.opacity), ring.layers),
            `${name} focus ring`,
        )
        .toBeGreaterThanOrEqual(3);
}

async function expectVisibleRingAfterTab(
    page: Page,
    name: string,
    control: Locator,
    options?: { unclipped?: boolean },
) {
    await focusWithTab(page, control);
    await expectVisibleRing(name, control, options);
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
        // Wait for the modal fade-in so ancestor opacity is settled before measuring the ring.
        await expect(account).toHaveCSS("opacity", "1");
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
        // Wait for the modal fade-in so ancestor opacity is settled before measuring the ring.
        await expect(confirmation).toHaveCSS("opacity", "1");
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

    test(`top-bar highlighted controls and tab close focus rings are easy to see in ${scheme}`, async ({
        page,
        mockScenario,
    }) => {
        await chooseColorScheme(page, scheme);
        await mockScenario({
            commands: {
                ...filesWorkspaceCommands([[]], gameOpeningCommands),
                coach_available: { result: true },
                coach_connection_handles: { result: ["conn-1"] },
                coach_connections: {
                    result: [
                        {
                            handle: "conn-1",
                            kind: "api",
                            label: "Local model",
                            address: "http://localhost:11434/v1",
                            hasKey: false,
                            status: "ready",
                        },
                    ],
                },
                coach_models: {
                    result: {
                        models: [
                            {
                                id: "help-model",
                                name: "Help model",
                                effortLevels: [],
                                defaultEffort: null,
                            },
                        ],
                        truncated: false,
                    },
                },
            },
        });

        await page.goto(`/databases/${gameOpeningFixture.databaseId}`);
        await expectColorScheme(page, scheme);
        await expect(page).toHaveURL(DATABASE_TAB_URL);

        // Open Coach from the top bar so its button takes data-active (--cf-bar-hover fill).
        const coachButton = page.getByRole("button", { name: "Ask the Coach", exact: true });
        await coachButton.click();
        await expect(coachButton).toHaveAttribute("data-active", "true");
        await expect(page.getByRole("textbox").first()).toBeVisible();
        // Tab forward from the preceding bar link: focusWithTab's Shift+Tab interacts with the open Coach panel in WebKit.
        await page.getByRole("link", { name: "Coach", exact: true }).focus();
        await expect(async () => {
            await page.keyboard.press("Tab");
            await expect(coachButton).toBeFocused({ timeout: 100 });
        }).toPass({ intervals: [0] });
        await expectVisibleRing("open Coach button", coachButton, { unclipped: true });
        await coachButton.click();

        // Hovered inactive pinned link (.pinned:hover) before leaving the database tab.
        const libraryLink = page.getByRole("link", { name: "Library", exact: true });
        await libraryLink.hover();
        await expectVisibleRingAfterTab(page, "hovered pinned Library link", libraryLink, {
            unclipped: true,
        });

        // Switch to Library so the database tab remains in the top bar as an inactive closable tab.
        await libraryLink.click();
        const dbTabMain = page
            .getByRole("navigation")
            .getByRole("link", { name: /Opening fixture database/ });
        const dbTabClose = page
            .getByRole("navigation")
            .getByRole("button", { name: /Close Opening fixture database/ });
        await expect(dbTabMain).toBeVisible();
        await expect(dbTabClose).toBeVisible();

        // Unhovered tab close button.
        await expectVisibleRingAfterTab(page, "unhovered tab close button", dbTabClose, {
            unclipped: true,
        });

        // Hovered inactive tab: hover its main label so the whole tab takes --cf-bar-hover.
        await dbTabMain.hover();
        await expectVisibleRingAfterTab(page, "hovered tab main", dbTabMain, { unclipped: true });
        await expectVisibleRingAfterTab(page, "hovered tab close button", dbTabClose, {
            unclipped: true,
        });

        // Pointer directly on the tab close button while focused.
        await dbTabClose.hover();
        await expectVisibleRingAfterTab(page, "directly hovered tab close button", dbTabClose, {
            unclipped: true,
        });
    });
}
