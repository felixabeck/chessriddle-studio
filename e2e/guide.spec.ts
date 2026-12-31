import type { Locator, Page } from "@playwright/test";
import {
    chooseApplicationSubmenuItem,
    expect,
    openApplicationSubmenu,
    scrollbarFreeScreenshot,
    tabPanelOffset,
    test,
    waitForTransitionsSettled,
} from "./fixtures";
import { HELP_TOPIC_ORDER } from "../src/components/assistant/topics/order";

test("Help menu opens the Guide without an AI connection, switches topics, and follows links", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await mockScenario({
        commands: {
            coach_available: { result: false },
        },
    });

    await page.goto("/");

    if (testInfo.project.name === "guide-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }

    // No AI connection or Coach availability is needed to reach the Guide.
    await expect(page.getByRole("button", { name: "Ask the Coach", exact: true })).toHaveCount(0);

    await openApplicationSubmenu(page, "Help");
    await expect(page.getByRole("menuitem", { name: "Ask the Coach", exact: true })).toHaveCount(0);

    const guideItem = page.getByRole("menuitem", { name: "Guide", exact: true });
    await expect(guideItem).toBeVisible();
    await guideItem.click();

    await expect(page.getByRole("heading", { name: "Guide", exact: true })).toBeVisible();

    const nav = page.getByRole("navigation");
    const guideTab = nav
        .locator('[data-page-tab="guide"]')
        .getByRole("button", { name: "Guide", exact: true });
    await expect(guideTab).toBeVisible();
    await expect(guideTab).toHaveAttribute("aria-current", "page");

    const firstTopicHeading = page.getByRole("heading", {
        name: "Tabs and the New tab page",
        exact: true,
    });
    await expect(firstTopicHeading).toBeVisible();

    // The pointer still rests where the menu item was; move it off the topic list so the
    // capture does not depend on the menu's length.
    await page.mouse.move(900, 600);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("guide-overview.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Clicking the Next button advances to the second topic in HELP_TOPIC_ORDER.
    const secondTopicId = HELP_TOPIC_ORDER[1];
    const secondTopicTab = page.locator(`[role="tab"][data-topic-id="${secondTopicId}"]`);
    const secondTopicTitle = (await secondTopicTab
        .locator(".mantine-Tabs-tabLabel")
        .textContent())!;
    const nextButton = page
        .getByRole("tabpanel")
        .getByRole("button", { name: `Next: ${secondTopicTitle}`, exact: true });
    await nextButton.scrollIntoViewIfNeeded();
    await nextButton.click();
    await expect(page.getByRole("heading", { name: secondTopicTitle, exact: true })).toBeVisible();

    // Switching to another topic renders its body, suppresses unavailable target links to plain
    // text, and leaves available targets clickable.
    const aiTopicTab = page.getByRole("tab", { name: "Coach and AI connections", exact: true });
    await aiTopicTab.scrollIntoViewIfNeeded();
    await aiTopicTab.click();
    await expect(
        page.getByRole("heading", { name: "Coach and AI connections", exact: true }),
    ).toBeVisible();

    const panel = page.getByRole("tabpanel");
    await expect(panel).not.toContainText("[[");
    await expect(panel).not.toContainText("{{label:");
    await expect(panel.getByRole("button", { name: "AI", exact: true })).toHaveCount(0);
    await expect(panel).toContainText("Manage your connections in AI.");

    const enginesLink = panel.locator(
        '[data-testid="help-target-link"][data-target-id="page:engines"]',
    );
    await expect(enginesLink).toHaveText("Engines");

    await assertNoHorizontalOverflow();
    await assertAccessible();

    await enginesLink.click();
    await expect(page).toHaveURL(/\/engines$/);

    await guideTab.click();
    await expect(page).toHaveURL(/\/guide\?topic=ai-connections$/);
    await nav.getByRole("button", { name: "Close Guide", exact: true }).click();
    await expect(page).not.toHaveURL(/\/guide/);
    await expect(page.getByRole("heading", { name: "Guide", exact: true })).toHaveCount(0);
    await expect(guideTab).toHaveCount(0);
});

async function openGuide(page: Page) {
    await chooseApplicationSubmenuItem(page, "Help", "Guide");
    await expect(page.getByRole("heading", { name: "Guide", exact: true })).toBeVisible();
}

const topicEntry = (page: Page, id: string) => page.locator(`[role="tab"][data-topic-id="${id}"]`);

/** Expects all of `inner` within the box of `outer` and within the window. */
async function expectInside(page: Page, inner: Locator, outer: Locator) {
    const { width, height } = page.viewportSize()!;
    await expect
        .poll(async () => {
            const a = (await inner.boundingBox())!;
            const b = (await outer.boundingBox())!;
            return (
                a.y >= Math.max(b.y, 0) - 1 &&
                a.y + a.height <= Math.min(b.y + b.height, height) + 1 &&
                a.x >= Math.max(b.x, 0) - 1 &&
                a.x + a.width <= Math.min(b.x + b.width, width) + 1
            );
        })
        .toBe(true);
}

test("the open Guide tab comes back to its topic and offset, and a closed one to the first topic", async ({
    page,
}) => {
    await page.goto("/");
    await openGuide(page);
    await topicEntry(page, "puzzles").click();
    await expect(page).toHaveURL(/\/guide\?topic=puzzles$/);

    const link = page.getByRole("tabpanel").getByTestId("help-target-link").last();
    await link.evaluate((element) => element.scrollIntoView({ block: "center" }));
    const offset = await tabPanelOffset(page);
    expect(offset).toBeGreaterThan(0);
    await link.click();
    await expect(page).not.toHaveURL(/\/guide/);

    const guideTab = page.getByRole("navigation").locator('[data-page-tab="guide"]');
    await guideTab.getByRole("button", { name: "Guide", exact: true }).click();
    await expect(topicEntry(page, "puzzles")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => tabPanelOffset(page)).toBe(offset);
    await expectInside(
        page,
        topicEntry(page, "puzzles"),
        page.getByRole("tablist", { name: "Topics" }),
    );

    await guideTab.getByRole("button", { name: "Close Guide", exact: true }).click();
    await openGuide(page);
    await expect(topicEntry(page, HELP_TOPIC_ORDER[0])).toHaveAttribute("aria-selected", "true");
    expect(await tabPanelOffset(page)).toBe(0);
    // The topic that was scrolled before the tab closed starts at the top too.
    await topicEntry(page, "puzzles").click();
    await expect(topicEntry(page, "puzzles")).toHaveAttribute("aria-selected", "true");
    expect(await tabPanelOffset(page)).toBe(0);
});

test("a compact Guide reaches every topic with the wheel, and Next shows the heading and the entry", async ({
    page,
}, testInfo) => {
    test.skip(testInfo.project.name === "guide", "The wide Guide has no compact list.");
    await page.goto("/");
    await openGuide(page);
    const list = page.getByRole("tablist", { name: "Topics" });
    const lastEntry = topicEntry(page, HELP_TOPIC_ORDER.at(-1)!);
    await list.hover();
    await page.mouse.wheel(0, 20_000);
    await expectInside(page, lastEntry, list);

    const content = page.locator(".mantine-ScrollArea-viewport", {
        has: page.getByRole("tabpanel"),
    });
    for (const id of HELP_TOPIC_ORDER.slice(1)) {
        await page
            .getByRole("tabpanel")
            .getByRole("button", { name: /^Next: / })
            .click();
        await expect(topicEntry(page, id)).toHaveAttribute("aria-selected", "true");
        expect(await tabPanelOffset(page)).toBe(0);
        await expectInside(
            page,
            page.getByRole("tabpanel").getByRole("heading", { level: 2 }),
            content,
        );
        await expectInside(page, topicEntry(page, id), list);
    }

    // A word wider than the window, as some languages have them at large text, breaks.
    const longWord = lastEntry.locator(".mantine-Tabs-tabLabel");
    await longWord.evaluate((label) => {
        label.textContent = "Eröffnungsrepertoires".repeat(8);
    });
    expect(
        await list.evaluate((element) => element.scrollWidth - element.clientWidth),
        "nothing hidden beside the list",
    ).toBe(0);
    expect(await longWord.evaluate((label) => label.scrollWidth - label.clientWidth)).toBe(0);
});
