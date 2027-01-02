import { test as plain } from "@playwright/test";
import {
    assertNothingClipped,
    assertPageNotClipped,
    expect,
    focusWithTab,
    releaseHeld,
    test,
} from "./fixtures";

test("settings-responsive: preserves keyboard focus at narrow 200% font scale", async ({
    page,
    assertAccessible,
    assertNoHorizontalOverflow,
    capture,
}) => {
    await page.goto("/settings");

    await expect(page.getByRole("heading", { name: /settings/i })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Anarchy", exact: true })).toHaveCount(0);
    const categoryTabs = page
        .getByRole("heading", { name: /settings/i })
        .locator("../..")
        .getByRole("tab");
    await expect(categoryTabs).toHaveCount(8);
    await expect(categoryTabs.last()).toHaveAccessibleName("Advanced");
    // The Board tab is open first, so it has to be there to be measured.
    await expect(page.getByRole("tabpanel", { name: /board/i })).toBeVisible();
    await expect(page.locator("[data-settings-section=look]")).toContainText("Look");
    await expect(page.locator("[data-settings-section=highlights]")).toContainText("Highlights");
    await expect(page.locator("[data-settings-section=movingPieces]")).toContainText(
        "Moving Pieces",
    );
    await expect(page.locator("[data-settings-section=arrowsDrawing]")).toContainText(
        "Arrows & Drawing",
    );
    await assertNoHorizontalOverflow();
    await assertPageNotClipped(page);
    const general = page.getByRole("tab", { name: /general/i });
    await general.focus();
    await page.keyboard.press("Enter");
    await expect(general).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("slider", { name: /font size/i })).toBeVisible();
    await assertNoHorizontalOverflow();
    await assertPageNotClipped(page);
    await assertAccessible();
    await capture("settings-responsive");
    await expect(page).toHaveScreenshot("settings-responsive.png", { fullPage: true });

    await page.getByRole("button", { name: "Application menu", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "New Tab", exact: true })).toBeFocused();
    await page.keyboard.press("End");
    await expect(page.getByRole("menuitem", { name: "Exit", exact: true })).toBeFocused();
    // Exit, then up past the divider: Help, whose list the right arrow opens.
    await page.keyboard.press("ArrowUp");
    await expect(page.getByRole("menuitem", { name: "Help", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("menuitem", { name: "Guide", exact: true })).toBeFocused();
    const aboutItem = page.getByRole("menuitem", { name: "About", exact: true });
    for (let i = 0; i < 20; i++) {
        if (await aboutItem.evaluate((item) => item === document.activeElement)) break;
        await page.keyboard.press("ArrowDown");
    }
    await expect(aboutItem).toBeFocused();
    await page.keyboard.press("Enter");
    const about = page.getByRole("dialog", { name: "ChessRiddle Studio" });
    await expect(about).toBeVisible();
    await expect(about).toHaveCSS("opacity", "1");
    await capture("settings-about-modal");
    const support = about.getByRole("link", {
        name: "https://github.com/felixabeck/chessriddle-studio",
    });
    await support.scrollIntoViewIfNeeded();
    await expect(support).toHaveAttribute(
        "href",
        "https://github.com/felixabeck/chessriddle-studio",
    );
    const openLicenses = about.getByRole("button", { name: "Open-source licenses", exact: true });
    await openLicenses.scrollIntoViewIfNeeded();
    // The label wraps inside the dialog instead of running over its edge.
    const [labelBox, dialogBox] = await Promise.all([
        openLicenses.boundingBox(),
        about.boundingBox(),
    ]);
    expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width);
    await capture("settings-about-support");

    await openLicenses.click();
    const licenses = page.getByRole("dialog", { name: "Open-source licenses", exact: true });
    // Case-sensitive: the Apache licence texts repeat the phrase in lower case.
    const firstBlock = licenses.getByText(/THIRD-PARTY NOTICES/);
    await expect(firstBlock).toBeVisible();
    // Off-screen blocks are not laid out, and a long address wraps instead of being cut off.
    await expect(firstBlock).toHaveCSS("content-visibility", "auto");
    await expect(firstBlock).toHaveCSS("overflow-wrap", "anywhere");
    await expect(licenses).toHaveCSS("opacity", "1");
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await capture("settings-about-licenses");
});

test("settings-responsive: keybinds list the six drawing colours and their right-click modifiers", async ({
    page,
    assertNoHorizontalOverflow,
    capture,
}) => {
    // This project runs at 200% font; 1280px is still compact there, so headings are omitted.
    await page.addInitScript(() => {
        localStorage.setItem("font-size", JSON.stringify(100));
    });
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto("/settings");
    await expect(
        page.getByRole("heading", { name: /settings/i }).locator("../.."),
    ).not.toHaveAttribute("data-compact");
    await expect(page.locator("[data-settings-group=chess]")).toHaveText("Chess");
    await expect(page.locator("[data-settings-group=app]")).toHaveText("App");
    const shortcuts = page.getByRole("tab", { name: /shortcuts/i });
    await shortcuts.click();
    await expect(shortcuts).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("[data-settings-section=tabsFiles]")).toContainText("Tabs & Files");
    await expect(page.locator("[data-settings-section=navigation]")).toContainText(
        "Moving Through the Game",
    );
    await expect(page.locator("[data-settings-section=editing]")).toContainText("Editing");
    await expect(page.locator("[data-settings-section=annotations]")).toContainText("Annotations");
    await expect(page.locator("[data-settings-section=engine]")).toContainText("Engine");
    await expect(page.locator("[data-settings-section=panels]")).toContainText("Panels");
    await expect(page.locator("[data-settings-section=drawing]")).toContainText("Drawing");
    const expected = {
        green: "Right-click",
        red: "Shift+Right-click",
        blue: "Alt+Right-click",
        yellow: "Shift+Alt+Right-click",
        orange: "Ctrl+Right-click",
        cyan: "Ctrl+Alt+Right-click",
    };
    for (const [color, gesture] of Object.entries(expected)) {
        const row = page.getByTestId(`drawing-color-${color}`);
        await expect(row).toContainText(color, { ignoreCase: true });
        await expect(row.locator("kbd")).toHaveText(gesture.split("+"));
    }
    const drawing = page.getByText("Drawing", { exact: true });
    await drawing.scrollIntoViewIfNeeded();
    await assertNoHorizontalOverflow();
    await capture("settings-keybinds-drawing");
});

for (const layout of ["narrow", "wide"] as const) {
    test(`settings-responsive: a shortcut in use is named and can be swapped (${layout})`, async ({
        page,
        assertAccessible,
        assertNoHorizontalOverflow,
        capture,
    }) => {
        if (layout === "wide") {
            await page.addInitScript(() => {
                localStorage.setItem("font-size", JSON.stringify(100));
            });
            await page.setViewportSize({ width: 1280, height: 1000 });
        }
        await page.goto("/settings");
        await page.getByRole("tab", { name: /shortcuts/i }).click();
        const nextMove = page.getByRole("button", { name: "Next move", exact: true });
        const previousMove = page.getByRole("button", { name: "Previous move", exact: true });
        await nextMove.click();
        await page.keyboard.press("ArrowLeft");

        const note = page.getByText("Already used by: Previous move");
        await expect(note).toBeVisible();
        await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
        await note.scrollIntoViewIfNeeded();
        await assertNoHorizontalOverflow();
        await assertPageNotClipped(page);
        await assertAccessible();
        await capture(`settings-shortcut-in-use-${layout}`);

        await page.getByRole("button", { name: "Swap shortcuts" }).click();
        await expect(nextMove).toHaveText("←");
        await expect(previousMove).toHaveText("→");
        await expect(note).toHaveCount(0);
    });
}

test("settings-responsive: resetting all shortcuts asks first and is off while all are defaults", async ({
    page,
    assertAccessible,
    assertNoHorizontalOverflow,
    capture,
}) => {
    await page.goto("/settings");
    await page.getByRole("tab", { name: /shortcuts/i }).click();
    const reset = page.getByRole("button", { name: "Reset all shortcuts", exact: true });
    const nextMove = page.getByRole("button", { name: "Next move", exact: true });
    await expect(reset).toBeDisabled();

    await nextMove.click();
    await page.keyboard.press("Control+Shift+Y");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(nextMove).toHaveText("Ctrl+Shift+y");

    await reset.click();
    const question = page.getByRole("dialog", { name: "Reset all shortcuts?" });
    await expect(question).toBeVisible();
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await capture("settings-reset-shortcuts");
    await question.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(nextMove).toHaveText("Ctrl+Shift+y");

    await reset.click();
    await question.getByRole("button", { name: "Reset all shortcuts", exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(nextMove).toHaveText("→");
    await expect(reset).toBeDisabled();
});

test("settings-responsive: a fixed shortcut is named and can be neither saved nor swapped", async ({
    page,
    assertNoHorizontalOverflow,
    capture,
}) => {
    await page.goto("/settings");
    await page.getByRole("tab", { name: /shortcuts/i }).click();
    await page.getByRole("button", { name: "Apply layout 1", exact: true }).click();
    const save = page.getByRole("button", { name: "Save", exact: true });
    for (const [keys, holder] of [
        ["F11", "Toggle Fullscreen"],
        ["Alt+9", "Go to a tab"],
        ["Control+1", "Go to a tab"],
    ]) {
        await page.keyboard.press(keys);
        await expect(page.getByText(`Already used by: ${holder}`)).toBeVisible();
        await expect(save).toBeDisabled();
        await expect(page.getByRole("button", { name: "Swap shortcuts" })).toHaveCount(0);
    }
    await assertNoHorizontalOverflow();
    await capture("settings-fixed-shortcut");
});

test("settings-responsive: a shortcut is recorded, saved and swapped without a mouse", async ({
    page,
    assertAccessible,
    capture,
}) => {
    await page.goto("/settings");
    await page.getByRole("tab", { name: /shortcuts/i }).click();
    const nextMove = page.getByRole("button", { name: "Next move", exact: true });
    const previousMove = page.getByRole("button", { name: "Previous move", exact: true });
    const save = page.getByRole("button", { name: "Save", exact: true });
    const recorder = page.getByRole("group", { name: "Next move", exact: true });

    await nextMove.focus();
    await page.keyboard.press("Enter");
    await expect(recorder).toBeFocused();
    await page.keyboard.press("Control+Shift+Y");
    await expect(recorder.getByRole("status")).toHaveText("Ctrl+Shift+y");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(save).toBeFocused();
    await assertAccessible();
    await capture("settings-shortcut-keyboard");
    await page.keyboard.press("Enter");
    await expect(nextMove).toBeFocused();
    await expect(nextMove).toHaveText("Ctrl+Shift+y");

    await page.keyboard.press("Enter");
    await page.keyboard.press("j");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(save).toBeFocused();
    // The clash disables Save, which replaces the focused element; the recording goes on.
    await page.keyboard.press("ArrowLeft");
    await expect(save).toBeDisabled();
    await expect(recorder).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Swap shortcuts" })).toBeFocused();
    await page.keyboard.press("Space");
    await expect(nextMove).toBeFocused();
    await expect(nextMove).toHaveText("←");
    await expect(previousMove).toHaveText("Ctrl+Shift+y");

    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(recorder.getByRole("status")).toContainText("Tab");
    await page.keyboard.press("Escape");
    await expect(nextMove).toBeFocused();
    await expect(nextMove).toHaveText("←");
});

test("settings-responsive: a shortcut is no longer recorded after a click elsewhere", async ({
    page,
}) => {
    await page.goto("/settings");
    await page.getByRole("tab", { name: /shortcuts/i }).click();
    const save = page.getByRole("button", { name: "Save", exact: true });
    const row = (name: string) => page.getByRole("button", { name, exact: true });

    // The note and Swap make the first row taller, so the second one moves up when it ends.
    await row("Next move").click();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("button", { name: "Swap shortcuts" })).toBeVisible();
    await row("Previous move").click();
    await expect(page.getByRole("group", { name: "Previous move", exact: true })).toBeFocused();
    await page.keyboard.press("j");
    await expect(save).toHaveCount(1);
    await expect(row("Next move")).toHaveText("→");

    const search = page.getByRole("textbox", { name: /search/i });
    await search.click();
    await expect(save).toHaveCount(0);
    await page.keyboard.type("sound");
    await expect(search).toHaveValue("sound");
});

test("settings-responsive: uses the fixed accent and retains scheme selection", async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto("/settings");
    const general = page.getByRole("tab", { name: /general/i });
    await general.click();
    await expect(general).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("radiogroup", { name: "Accent Color" })).toHaveCount(0);
    await expect(page.getByRole("radio", { name: /accent color/i })).toHaveCount(0);
    await expect(page.getByText("Accent Color", { exact: true })).toHaveCount(0);
    for (const name of ["Light", "Dark", "Auto"]) {
        const radio = page.getByRole("radio", { name, exact: true });
        // SegmentedControl paints the associated label, while its native input owns focus/state.
        await expect(page.locator(`label[for="${await radio.getAttribute("id")}"]`)).toBeVisible();
        await radio.focus();
        await expect(radio).toBeFocused();
        await page.keyboard.press("Space");
        await expect(radio).toBeChecked();
    }
});

test("settings search TextInput keeps Mantine outline-none on keyboard focus", async ({ page }) => {
    await page.goto("/settings");
    const search = page.getByPlaceholder("Search", { exact: true });
    await expect(search).toBeVisible();
    await focusWithTab(page, search);
    expect(await search.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    // BASE (unlayered Mantine, measured 2026-11-07): Input .m_8fb7ebe7:focus
    // sets outline: none. Chromium still reports outline-width as the UA
    // medium (3px) while style is none; the painted outline is absent.
    await expect(search).toHaveCSS("outline-style", "none");
});

test("row Feedback button draws its 2px focus outline outside its fill", async ({ page }) => {
    await page.goto("/settings");
    const feedback = page.getByRole("button", { name: "Feedback", exact: true });
    await expect(feedback).toBeVisible();
    await focusWithTab(page, feedback);
    expect(await feedback.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    await expect(feedback).toHaveCSS("outline-width", "2px");
    await expect(feedback).toHaveCSS("outline-offset", "0px");
});

test("settings-responsive: retired Anarchy setting is absent from search", async ({
    page,
    capture,
}) => {
    await page.goto("/settings");

    const search = page.getByPlaceholder("Search", { exact: true });
    for (const query of ["en passant", "croissant", "anarchy"]) {
        await search.fill(query);
        await expect(
            page.getByText(`No settings found for "${query}"`, { exact: true }),
        ).toBeVisible();
    }

    await capture("settings-retired-search");
});

test("settings-responsive: search shows shortcuts, drawing modifiers and themes", async ({
    page,
    assertNoHorizontalOverflow,
    capture,
}) => {
    await page.goto("/settings");

    const search = page.getByPlaceholder("Search", { exact: true });
    const group = (label: string) => page.locator(`[data-search-group="${label}"]`);

    await search.fill("dark mode");
    await expect(group("General").getByRole("radiogroup", { name: "Theme" })).toBeVisible();
    await capture("settings-search-theme");

    await search.fill("shortcuts ");
    await expect(group("Shortcuts · Tabs & Files")).toContainText("New tab");
    await expect(group("Shortcuts").getByText("Green", { exact: true })).toBeAttached();
    await assertNoHorizontalOverflow();
    await assertPageNotClipped(page);
    await capture("settings-search-shortcuts");

    await search.fill("drawing orange");
    await expect(group("Shortcuts").getByText("Orange", { exact: true })).toBeVisible();
    await assertPageNotClipped(page);
    await capture("settings-search-drawing");
});

// The page-wide clipping check proves the 320px layout, so each of its rules is pinned here on a
// synthetic page: one case per rule, so dropping any rule turns exactly its case red.
const text = "<span style='white-space: nowrap'>An unbreakable line of text</span>";
// Caret navigation reaches the native input value, while strict clipping still rejects its box.
const nativeTextInputCase = {
    name: "input narrower than its value",
    html: `<input style="width: 50px" value="A value much longer than the field" />`,
};
type ClippingCase = { name: string; html: string; lost: boolean; scrollY?: number };
const clippingCases: ClippingCase[] = [
    {
        name: "hidden box narrower than its text",
        lost: true,
        html: `<div style="width: 50px; overflow: hidden">${text}</div>`,
    },
    {
        name: "clip box narrower than its text",
        lost: true,
        html: `<div style="width: 50px; overflow: clip">${text}</div>`,
    },
    {
        name: "visible spill past the viewport",
        lost: true,
        html: `<div style="width: 50px"><span style="white-space: nowrap">${"text ".repeat(30)}</span></div>`,
    },
    {
        name: "fixed box whose content overflows it vertically",
        lost: true,
        html: `<div style="position: fixed; top: 0; width: 200px; height: 20px"><div style="padding-top: 60px">tall</div></div>`,
    },
    {
        name: "fixed box past the right edge",
        lost: true,
        html: `<div style="position: fixed; left: 300px; width: 100px">x</div>`,
    },
    {
        name: "fixed box below the bottom edge",
        lost: true,
        html: `<div style="position: fixed; top: 700px; height: 100px">x</div>`,
    },
    { name: "box left of the page", lost: true, html: `<div style="margin-left: -60px">x</div>` },
    {
        name: "absolute box above the document",
        lost: true,
        html: `<div style="position: absolute; top: -50px; height: 20px">x</div>`,
    },
    {
        name: "box left of its scrolling container",
        lost: true,
        html: `<div style="width: 100px; margin-left: 100px; overflow: auto"><div style="margin-left: -60px">x</div></div>`,
    },
    {
        name: "box above its clipping container",
        lost: true,
        html: `<div style="position: relative; overflow: hidden; height: 50px; margin-top: 100px"><div style="position: absolute; top: -30px; height: 20px">x</div></div>`,
    },
    {
        name: "ellipsis box cut vertically",
        lost: true,
        html: `<div style="height: 20px; overflow: hidden; text-overflow: ellipsis"><div style="padding-top: 60px">tall</div></div>`,
    },
    {
        name: "scroller squeezed to no width",
        lost: true,
        html: `<div style="display: flex; width: 100px"><div style="flex: 0 0 100px">x</div><div style="flex: 1 1 0%; min-width: 0; overflow-x: auto">${text}</div></div>`,
    },
    {
        name: "text indented left of the page",
        lost: true,
        html: `<h1 style="white-space: nowrap; text-indent: -120px">Heading</h1>`,
    },
    { ...nativeTextInputCase, lost: false },
    {
        name: "scroller squeezed to no height",
        lost: true,
        html: `<div style="display: flex; flex-direction: column; height: 40px"><div style="height: 40px">x</div><div style="flex: 1 1 0%; min-height: 0; overflow: auto"><div style="height: 80px">hidden list</div></div></div>`,
    },
    {
        name: "hidden box cutting a padded parent's text",
        lost: true,
        html: `<div style="width: 50px; overflow: hidden"><span style="display: inline-block; padding: 0 4px; white-space: nowrap">An unbreakable line</span></div>`,
    },
    {
        name: "hidden box around a scroller, overflowing only by padding",
        lost: false,
        html: `<div style="width: 100px; overflow: hidden"><div style="overflow-x: auto">${text}</div><span style="display: inline-block; padding-right: 150px">x</span></div>`,
    },
    {
        name: "tight line box whose font overhangs it",
        lost: false,
        html: `<div style="overflow: hidden; font-size: 40px; line-height: 1">Hg</div>`,
    },
    {
        name: "hidden box cutting only a parent's padding",
        lost: false,
        html: `<div style="width: 50px; overflow: hidden"><span style="display: inline-block; padding-right: 60px">x</span></div>`,
    },
    {
        name: "hidden box overflowing only by an empty margin",
        lost: false,
        html: `<div style="width: 50px; overflow: hidden"><span style="display: inline-block; width: 40px; margin-right: 50px">x</span></div>`,
    },
    {
        name: "visible spill within the viewport",
        lost: false,
        html: `<div style="width: 50px">${text}</div>`,
    },
    {
        name: "auto box",
        lost: false,
        html: `<div style="width: 50px; overflow-x: auto">${text}</div>`,
    },
    {
        name: "scroll box",
        lost: false,
        html: `<div style="width: 50px; overflow-x: scroll">${text}</div>`,
    },
    {
        name: "spill into an auto parent",
        lost: false,
        html: `<div style="overflow: auto"><div style="width: 50px">${text}</div></div>`,
    },
    {
        name: "spill into a scroll parent",
        lost: false,
        html: `<div style="overflow: scroll"><div style="width: 50px">${text}</div></div>`,
    },
    {
        name: "single-line ellipsis",
        lost: false,
        html: `<div style="width: 50px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis">An unbreakable line of text</div>`,
    },
    {
        name: "invisible box above its clipping container",
        lost: false,
        html: `<div style="position: relative; overflow: hidden; height: 50px; margin-top: 100px"><div style="position: absolute; top: -30px; height: 20px; opacity: 0">x</div></div>`,
    },
    {
        name: "absolute box below the fold",
        lost: false,
        html: `<div style="position: absolute; top: 2000px">x</div>`,
    },
    {
        name: "content above the viewport after scrolling down",
        lost: false,
        scrollY: 500,
        html: `<div style="height: 3000px">x</div>`,
    },
];

// The default mode is the Files columns' horizontal-only check, and must stay that.
const defaultModeCases: ClippingCase[] = [
    { ...nativeTextInputCase, lost: true },
    {
        name: "a scroll container",
        lost: true,
        html: `<div style="width: 50px; overflow-x: auto">${text}</div>`,
    },
    {
        name: "an invisible box narrower than its text",
        lost: true,
        html: `<div style="width: 50px; overflow: hidden; opacity: 0">${text}</div>`,
    },
    {
        name: "an empty box left of its scrolling container",
        lost: true,
        html: `<div style="width: 100px; margin-left: 100px; overflow: auto"><div style="margin-left: -60px; height: 20px"></div></div>`,
    },
    {
        name: "a box above its clipping container",
        lost: false,
        html: `<div style="position: relative; overflow: hidden; height: 50px; margin-top: 100px"><div style="position: absolute; top: -30px; height: 20px">x</div></div>`,
    },
];

for (const [mode, cases] of [
    ["reachable", clippingCases],
    ["clipped", defaultModeCases],
] as const) {
    for (const { name, html, lost, scrollY } of cases) {
        plain(
            `clipping instrument (${mode}): ${lost ? "rejects" : "accepts"} ${name}`,
            async ({ page }) => {
                await page.setContent(`<body style="margin: 0">${html}</body>`);
                if (scrollY) await page.evaluate((y) => window.scrollTo(0, y), scrollY);
                const check = assertNothingClipped(page.locator("body"), { mode });
                if (lost) await expect(check).rejects.toThrow(/content clipped/);
                else await check;
            },
        );
    }
}

for (const { name, fontSize, viewport } of [
    { name: "narrow", fontSize: 200, viewport: { width: 320, height: 720 } },
    { name: "wide", fontSize: 100, viewport: { width: 1280, height: 900 } },
]) {
    test(`settings-responsive: a folder move shows its progress and can be cancelled (${name})`, async ({
        page,
        mockScenario,
        emitTauriEvent,
        assertAccessible,
        assertNoHorizontalOverflow,
        capture,
    }) => {
        await page.addInitScript((size) => {
            localStorage.setItem("font-size", JSON.stringify(size));
        }, fontSize);
        await page.setViewportSize(viewport);
        const id = "folder-move-grant";
        await mockScenario({
            commands: {
                issue_puzzle_workspace: {
                    result: {
                        status: "pending",
                        grant: { id: { id }, kind: "puzzle" },
                        displayName: "External disk",
                        itemCount: 3,
                    },
                },
                get_progress: { result: null },
                apply_folder_switch: {
                    hold: true,
                    error: {
                        tag: "backend-error",
                        category: "cancellation",
                        message: "Cancellation",
                    },
                },
            },
        });
        await page.goto("/settings?category=directories");
        const row = page.locator('[data-setting-id="puzzles-directory"]');
        await row.getByRole("button", { name: "E2E puzzles" }).click();
        const dialog = page.getByRole("dialog", { name: "Move existing files?", exact: true });
        await dialog.getByRole("button", { name: "Move files to new folder", exact: true }).click();
        const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
        await expect(cancel).toBeDisabled();

        const report = (progress: number, revision: number) =>
            emitTauriEvent({
                event: "progress-event",
                payload: {
                    id,
                    generation: "1",
                    progress,
                    finished: false,
                    state: "running",
                    cleared: false,
                    revision,
                },
            });
        await report(42.5, 1);
        await expect(dialog.getByRole("status")).toHaveText("Copying and checking files… 42%");
        await expect(dialog.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42.5");
        await expect(cancel).toBeEnabled();
        await expect(dialog).toHaveCSS("opacity", "1");
        await assertNoHorizontalOverflow();
        await assertAccessible();
        await capture(`folder-move-running-${name}`);

        await cancel.click();
        await expect
            .poll(() =>
                page.evaluate(() =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter(({ command }) => command === "cancel_folder_switch")
                        .map(({ args }) => args),
                ),
            )
            .toEqual([{ grant: { id: { id }, kind: "puzzle" } }]);
        await expect(dialog).toBeVisible();
        await report(100, 2);
        await expect(dialog.getByRole("status")).toHaveText("Finishing the move…");
        await expect(cancel).toBeDisabled();

        await releaseHeld(page, "apply_folder_switch");
        await expect(dialog).toBeHidden();
        await expect(page.getByText("Your previous folder is still in use.")).toBeVisible();
        await capture(`folder-move-cancelled-${name}`);
    });

    test(`settings-responsive: a refused folder move says what to do instead (${name})`, async ({
        page,
        mockScenario,
        assertAccessible,
        assertNoHorizontalOverflow,
        capture,
    }) => {
        await page.addInitScript((size) => {
            localStorage.setItem("font-size", JSON.stringify(size));
        }, fontSize);
        await page.setViewportSize(viewport);
        await mockScenario({
            commands: {
                issue_puzzle_workspace: {
                    result: {
                        status: "pending",
                        grant: { id: { id: "shared-folder-grant" }, kind: "puzzle" },
                        displayName: "External disk",
                        itemCount: 3,
                    },
                },
                get_progress: { result: null },
                apply_folder_switch: {
                    error: {
                        tag: "folder-switch",
                        category: "conflict",
                        message: "shared",
                        folderSwitch: { reason: "shared-folder" },
                    },
                },
            },
        });
        await page.goto("/settings?category=directories");
        const row = page.locator('[data-setting-id="puzzles-directory"]');
        await row.getByRole("button", { name: "E2E puzzles" }).click();
        const dialog = page.getByRole("dialog", { name: "Move existing files?", exact: true });
        await dialog.getByRole("button", { name: "Move files to new folder", exact: true }).click();
        await expect(dialog.getByRole("alert")).toHaveText(
            "The current folder also holds files of your Library or another Studio folder. Choose “Use new folder only” and move the databases yourself.",
        );
        await expect(
            dialog.getByRole("button", { name: "Use new folder only", exact: true }),
        ).toBeEnabled();
        await expect(dialog).toHaveCSS("opacity", "1");
        await assertNoHorizontalOverflow();
        await assertAccessible();
        await capture(`folder-move-refused-${name}`);
    });
}
