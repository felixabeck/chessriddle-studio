import type { Page } from "@playwright/test";
import {
    focusByKeyboard,
    dragMosaicDivider,
    expect,
    goToSettings,
    preserveStorageForReload,
    scrollbarFreeScreenshot,
    seedAnalysisEngines,
    seedBoardLayouts,
    test,
    bestMovesPayload,
    type AnalysisRequest,
} from "./fixtures";
import { importFromPhoto, scoresheetPhotoCommands } from "./scoresheetPhotoImport";
import { defaultLayoutForKind } from "../src/state/layoutPresets";
import { MOSAIC_DIVIDER_ALLOWANCE_PX } from "../src/state/paneLayout";

async function openAnalysisBoard(page: Page) {
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
}

const LEGACY_KEYS = [
    "panels-beside-notation",
    "board-beside-splits",
    "detached-explorer",
    "detached-explorer-placement",
    "detached-explorer-heights",
] as const;

test.describe("legacy layout carry-over", () => {
    // Carry-over runs only when no layout is stored yet, so no default layout seed here.
    test.use({ shippedBoardLayouts: true });

    test("board-arrange: carries over legacy beside + pinned database, handles width fallback, divider persistence, Return and Reset", async ({
        page,
        mockScenario,
        assertNoHorizontalOverflow,
    }) => {
        await mockScenario({});
        await page.addInitScript(() => {
            localStorage.setItem("panels-beside-notation", "true");
            localStorage.setItem(
                "board-beside-splits",
                JSON.stringify({ board: 42, notation: 52 }),
            );
            localStorage.setItem("detached-explorer", "true");
            localStorage.setItem("detached-explorer-placement", JSON.stringify("tabs"));
            localStorage.setItem("detached-explorer-heights", JSON.stringify({ tabs: 220 }));
        });
        await openAnalysisBoard(page);

        const layout = page.locator("[data-board-layout]");
        const dbArea = page.locator('[data-panel-area="database"]');
        await expect(layout).toHaveAttribute("data-board-layout", "mosaic");
        await expect(dbArea).toBeVisible();
        await expect(page.getByRole("tab", { name: "Database", exact: true })).toHaveCount(0);

        // Carry-over wrote `analysis-board-layouts` (seeding all three kinds) and removed all five legacy keys.
        const expectedCarried = {
            direction: "row",
            first: "left",
            splitPercentage: 42,
            second: {
                direction: "column",
                first: "database",
                splitPercentage: 30,
                second: {
                    direction: "row",
                    first: "bottomRight",
                    second: "topRight",
                    splitPercentage: 52,
                },
            },
        };
        const afterCarryOver = await page.evaluate((keys) => {
            const stored = JSON.parse(localStorage.getItem("analysis-board-layouts")!);
            const remaining = keys.filter((key) => localStorage.getItem(key) !== null);
            return { stored, remaining };
        }, LEGACY_KEYS);
        expect(afterCarryOver.remaining).toEqual([]);
        expect(afterCarryOver.stored).toEqual({
            version: 1,
            kinds: {
                repertoire: { arrangement: expectedCarried, tabsHidden: false },
                game: { arrangement: expectedCarried, tabsHidden: false },
                preparation: { arrangement: expectedCarried, tabsHidden: false },
            },
            saved: [],
        });
        await assertNoHorizontalOverflow("wide-carried-over");
        await expect(layout).toHaveScreenshot("board-arrange-beside-database.png");

        // Dragging the outer row divider persists in `analysis-board-layouts` (game kind) across reload.
        const mosaic = layout.locator(".mosaic-root");
        await dragMosaicDivider(page, {
            root: mosaic,
            split: mosaic.locator("> .mosaic-split.-row").first(),
            percentage: 48,
            direction: "row",
            crossAxisRatio: 0.25,
        });
        await page.mouse.move(0, 0);
        await expect
            .poll(() =>
                page.evaluate(() =>
                    Math.abs(
                        JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game
                            .arrangement.splitPercentage - 48,
                    ),
                ),
            )
            .toBeLessThan(1);
        const draggedSplit = await page.evaluate(
            () =>
                JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game.arrangement
                    .splitPercentage,
        );
        await preserveStorageForReload(page);
        await expect(dbArea).toBeVisible();
        expect(
            await page.evaluate(
                () =>
                    JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game
                        .arrangement.splitPercentage,
            ),
        ).toBeCloseTo(draggedSplit, 1);

        // Case 3: too narrow for 3 panes (800 x 720) falls back to shared layout with all panels in tabs.
        await page.setViewportSize({ width: 800, height: 720 });
        await expect(layout).toHaveAttribute("data-board-layout", "mosaic");
        await expect(dbArea).toHaveCount(0);
        await expect(page.getByRole("tab", { name: "Database", exact: true })).toBeVisible();
        await assertNoHorizontalOverflow("fallback-800x720");

        // Case 1: narrower than two pane floors switches to stacked.
        await page.setViewportSize({ width: 600, height: 720 });
        await expect(layout).toHaveAttribute("data-board-layout", "stacked");
        await expect(dbArea).toHaveCount(0);

        // Widening back restores the stored arrangement with Database as its own area.
        await page.setViewportSize({ width: 1440, height: 1000 });
        await expect(layout).toHaveAttribute("data-board-layout", "mosaic");
        await expect(dbArea).toBeVisible();
        await assertNoHorizontalOverflow("wide-1440x1000");

        // Return button moves Database back to the tabs and selects it.
        await dbArea.getByRole("button", { name: "Return to the tabs", exact: true }).click();
        await expect(dbArea).toHaveCount(0);
        await expect(page.getByRole("tab", { name: "Database", exact: true })).toHaveAttribute(
            "aria-selected",
            "true",
        );

        // Reset layout in Settings restores all three kinds to their presets.
        await goToSettings(page);
        await page.getByRole("tab", { name: "Analysis & notation", exact: true }).click();
        await page.getByRole("button", { name: "Reset layout", exact: true }).click();
        const afterReset = await page.evaluate(() =>
            JSON.parse(localStorage.getItem("analysis-board-layouts")!),
        );
        expect(afterReset.version).toBe(1);
        expect(afterReset.saved).toEqual([]);
        expect(afterReset.kinds.game).toEqual(defaultLayoutForKind("game"));
        expect(afterReset.kinds.repertoire).toEqual(defaultLayoutForKind("repertoire"));
        expect(afterReset.kinds.preparation).toEqual(defaultLayoutForKind("preparation"));
    });
});

test("board-arrange: database area below the board renders cleanly and 200% font scale follows scaled pane floor", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({});
    const belowBoard = {
        direction: "row",
        first: {
            direction: "column",
            first: "left",
            second: "database",
            splitPercentage: 70,
        },
        second: {
            direction: "column",
            first: "topRight",
            second: "bottomRight",
        },
    } as const;
    await seedBoardLayouts(page, belowBoard);
    await openAnalysisBoard(page);

    const layout = page.locator("[data-board-layout]");
    const dbArea = page.locator('[data-panel-area="database"]');
    const boardTile = page.locator("#left");
    const cgBoard = boardTile.locator("cg-board");
    await expect(dbArea).toBeVisible();
    await expect(cgBoard).toBeVisible();

    // A viewport change reaches the board through ResizeObserver frames, so the boxes are read
    // until the layout has settled instead of once.
    const assertBoardInsideTile = () =>
        expect(async () => {
            const tileBox = (await boardTile.boundingBox())!;
            const boardBox = (await cgBoard.boundingBox())!;
            expect(boardBox.y).toBeGreaterThanOrEqual(tileBox.y - 1);
            expect(boardBox.y + boardBox.height).toBeLessThanOrEqual(
                tileBox.y + tileBox.height + 1,
            );
            expect(boardBox.x).toBeGreaterThanOrEqual(tileBox.x - 1);
            expect(boardBox.x + boardBox.width).toBeLessThanOrEqual(tileBox.x + tileBox.width + 1);
        }).toPass();

    // At 1440x900 and 800x720 (both 2 panes -> mosaic) with Database below the board, the board
    // must shrink to stay fully inside its tile.
    await assertBoardInsideTile();
    await page.setViewportSize({ width: 800, height: 720 });
    await expect(dbArea).toBeVisible();
    await assertBoardInsideTile();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(dbArea).toBeVisible();
    await assertBoardInsideTile();

    await expect(layout).toHaveScreenshot("board-arrange-database-below-board.png");

    // At 200% font scale, a 3-pane arrangement needs >= 1932px, so 1440px falls back to shared layout;
    // the 2-pane arrangement here needs >= 1286px and still fits at 1440px without header overflow.
    await page.evaluate(() => {
        localStorage.setItem("font-size", "200");
        document.documentElement.style.fontSize = "32px";
    });
    await preserveStorageForReload(page);
    await expect(dbArea).toBeVisible();
    const headerFits = await dbArea.evaluate((area) => {
        const header = area.firstElementChild as HTMLElement;
        return header.scrollWidth <= header.clientWidth + 1;
    });
    expect(headerFits).toBe(true);

    // At 1200px with 200% font scale (< 1286px), the board stacks and the panel area returns to tabs.
    await page.setViewportSize({ width: 1200, height: 900 });
    await expect(layout).toHaveAttribute("data-board-layout", "stacked");
    await expect(dbArea).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Database", exact: true })).toBeVisible();
});

test("board-arrange: drag Database below board and reload, move notation beside tabs, return by button", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({});
    await openAnalysisBoard(page);

    const layout = page.locator("[data-board-layout]");
    const dbTab = page.getByRole("tab", { name: "Database", exact: true });
    const boardArea = page.locator("#left");
    const tabsArea = page.locator("#topRight");
    const dbArea = page.locator('[data-panel-area="database"]');

    await expect(dbTab).toBeVisible();
    const tabBox = (await dbTab.boundingBox())!;
    const boardBox = (await boardArea.boundingBox())!;

    // Press Database tab and drag to the bottom edge of the board; verify drag preview snapshot.
    await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(boardBox.x + boardBox.width / 2, boardBox.y + boardBox.height - 24, {
        steps: 8,
    });
    const preview = page.getByTestId("board-arrange-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-arrange-target", "left");
    await expect(preview).toHaveAttribute("data-arrange-side", "bottom");
    // The drag crosses the tab panel, so its hover scrollbar is still fading on a timer.
    await expect(layout).toHaveScreenshot("board-arrange-drag-preview.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Release to place Database below the board, then reload and verify persistence.
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
    await expect(dbArea).toBeVisible();
    await expect(dbTab).toHaveCount(0);

    await preserveStorageForReload(page);
    await expect(dbArea).toBeVisible();
    expect(
        await page.evaluate(
            () =>
                JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game.arrangement,
        ),
    ).toEqual({
        direction: "row",
        first: {
            direction: "column",
            first: "left",
            second: "database",
            splitPercentage: 50,
        },
        second: {
            direction: "column",
            first: "topRight",
            second: "bottomRight",
        },
    });

    // Drag notation grip to the left edge of the tab strip (notation beside tabs).
    const notationGrip = page.locator('[data-arrange-grip="bottomRight"]');
    const gripBox = (await notationGrip.boundingBox())!;
    const tabsBox = (await tabsArea.boundingBox())!;
    await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(tabsBox.x + 24, tabsBox.y + tabsBox.height / 2, { steps: 8 });
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-arrange-target", "topRight");
    await expect(preview).toHaveAttribute("data-arrange-side", "left");
    await page.mouse.up();
    await expect(preview).toHaveCount(0);

    const afterNotationMove = await page.evaluate(
        () => JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game.arrangement,
    );
    expect(afterNotationMove.second).toEqual({
        direction: "row",
        first: "bottomRight",
        second: "topRight",
        splitPercentage: 50,
    });
    await assertNoHorizontalOverflow("dragged-database-and-notation");

    // Return Database by button.
    await dbArea.getByRole("button", { name: "Return to the tabs", exact: true }).click();
    await expect(dbArea).toHaveCount(0);
    await expect(dbTab).toHaveAttribute("aria-selected", "true");
});

test("board-arrange: keyboard placing, aria-modal hotkey suppression, fit rule, and 200% font scale targets", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({});
    await openAnalysisBoard(page);

    const layout = page.locator("[data-board-layout]");
    const stripGrip = page.locator('[data-arrange-grip="topRight"]');
    const placingDialog = page.getByTestId("board-arrange-placing");
    const dbArea = page.locator('[data-panel-area="database"]');

    // Open tab strip grip menu by keyboard and choose "Show Database as its own area".
    await focusByKeyboard(stripGrip);
    await page.keyboard.press("Enter");
    const showDatabase = page.getByRole("menuitem", { name: "Show Database as its own area" });
    await expect(showDatabase).toBeVisible();
    await showDatabase.click();

    await expect(placingDialog).toBeVisible();
    await expect(placingDialog).toHaveAttribute("aria-modal", "true");
    await expect(layout).toHaveScreenshot("board-arrange-placing-targets.png");

    // Place Database below the board by keyboard activation, verify focus moves to Database's grip.
    const belowBoardBtn = placingDialog.getByRole("button", {
        name: "Below the board",
        exact: true,
    });
    await focusByKeyboard(belowBoardBtn);
    await page.keyboard.press("Enter");
    await expect(placingDialog).toHaveCount(0);
    await expect(dbArea).toBeVisible();
    await expect(page.locator('[data-arrange-grip="database"]')).toBeFocused();

    // Move notation beside tabs by keyboard via notation grip.
    const notationGrip = page.locator('[data-arrange-grip="bottomRight"]');
    await focusByKeyboard(notationGrip);
    await page.keyboard.press("Enter");
    await expect(placingDialog).toBeVisible();
    await focusByKeyboard(
        placingDialog.getByRole("button", { name: "Left of the tabs", exact: true }),
    );
    await page.keyboard.press("Enter");
    await expect(placingDialog).toHaveCount(0);
    await expect(notationGrip).toBeFocused();

    // Fit rule: at 1100px width, 3 panes (board | notation | tabs) fit, 4 panes do not.
    await page.setViewportSize({ width: 1100, height: 900 });
    await expect(layout).toHaveAttribute("data-board-layout", "mosaic");
    await stripGrip.click();
    await page.getByRole("menuitem", { name: "Show Analysis as its own area" }).click();
    await expect(placingDialog).toBeVisible();
    const targetNames = await placingDialog.getByRole("button").allInnerTexts();
    // Sideways placement beside board, notation or tabs would require 4 panes and must not be offered.
    expect(targetNames).not.toContain("Left of the board");
    expect(targetNames).not.toContain("Right of the board");
    expect(targetNames).not.toContain("Left of the notation");
    expect(targetNames).not.toContain("Right of the notation");
    expect(targetNames).not.toContain("Left of the tabs");
    expect(targetNames).not.toContain("Right of the tabs");
    await page.keyboard.press("Escape");
    await expect(placingDialog).toHaveCount(0);

    // Return Database by keyboard ("Back into the tabs"), verify focus and selection on Database tab.
    await page.setViewportSize({ width: 1440, height: 900 });
    const dbGrip = page.locator('[data-arrange-grip="database"]');
    await focusByKeyboard(dbGrip);
    await page.keyboard.press("Enter");
    await expect(placingDialog).toBeVisible();
    await focusByKeyboard(
        placingDialog.getByRole("button", { name: "Back into the tabs", exact: true }),
    );
    await page.keyboard.press("Enter");
    await expect(placingDialog).toHaveCount(0);
    await expect(dbArea).toHaveCount(0);
    const dbTab = page.getByRole("tab", { name: "Database", exact: true });
    await expect(dbTab).toBeFocused();
    await expect(dbTab).toHaveAttribute("aria-selected", "true");

    // Board hotkeys (e.g. ArrowLeft move navigation) do nothing while placing is open.
    const e2 = page.locator("cg-board").first();
    const boardBox = (await e2.boundingBox())!;
    // White e2 -> e4 (file 4 from 0..7, rank 6 -> 4 from top)
    await page.mouse.click(
        boardBox.x + boardBox.width * (4.5 / 8),
        boardBox.y + boardBox.height * (6.5 / 8),
    );
    await page.mouse.click(
        boardBox.x + boardBox.width * (4.5 / 8),
        boardBox.y + boardBox.height * (4.5 / 8),
    );
    await expect(page.locator('[data-notation-current="true"]')).toContainText("e4");
    await focusByKeyboard(notationGrip);
    await page.keyboard.press("Enter");
    await expect(placingDialog).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator('[data-notation-current="true"]')).toContainText("e4");
    await page.keyboard.press("Escape");
    await expect(placingDialog).toHaveCount(0);

    // 200% font scale: grips, panel area header and placing targets do not overflow or clip.
    await page.evaluate(() => {
        const stored = JSON.parse(localStorage.getItem("analysis-board-layouts")!);
        stored.kinds.game = {
            arrangement: {
                direction: "row",
                first: {
                    direction: "column",
                    first: "left",
                    second: "database",
                    splitPercentage: 65,
                },
                second: { direction: "column", first: "topRight", second: "bottomRight" },
            },
            tabsHidden: false,
        };
        localStorage.setItem("analysis-board-layouts", JSON.stringify(stored));
        localStorage.setItem("font-size", "200");
        document.documentElement.style.fontSize = "32px";
    });
    await preserveStorageForReload(page);
    await expect(dbArea).toBeVisible();
    await expect(page.locator('[data-arrange-grip="database"]')).toBeVisible();
    await expect(page.locator('[data-arrange-grip="bottomRight"]')).toBeVisible();
    await expect(page.locator('[data-arrange-grip="topRight"]')).toBeVisible();

    const headerFits = await dbArea.evaluate((area) => {
        const header = area.firstElementChild as HTMLElement;
        return header.scrollWidth <= header.clientWidth + 1;
    });
    expect(headerFits).toBe(true);

    await page.locator('[data-arrange-grip="database"]').click();
    await expect(placingDialog).toBeVisible();
    const dialogFits = await placingDialog.evaluate((el) => {
        const buttons = [...el.querySelectorAll("button")];
        return (
            el.scrollWidth <= el.clientWidth + 1 &&
            buttons.every((button) => button.scrollWidth <= button.clientWidth + 1)
        );
    });
    expect(dialogFits).toBe(true);
});

test("board-arrange: hiding the tabs keeps their place and size, survives reload, and Show tabs restores them", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({});
    const stored = {
        direction: "row",
        first: "left",
        splitPercentage: 50,
        second: {
            direction: "column",
            first: "database",
            splitPercentage: 30,
            second: {
                direction: "column",
                first: "topRight",
                second: "bottomRight",
                splitPercentage: 40,
            },
        },
    } as const;
    await seedBoardLayouts(page, stored);
    await openAnalysisBoard(page);

    const tabList = page.locator("[data-board-tab-list]");
    await expect(tabList).toBeVisible();
    const hide = page.getByRole("button", { name: "Hide the tabs" });
    await hide.hover();
    await expect(page.getByRole("tooltip", { name: "Hide the tabs" })).toBeVisible();
    await hide.click();
    await expect(tabList).toBeHidden();
    await expect(page.locator('[data-panel-area="database"]')).toBeVisible();
    // The hovered button's tooltip does not stay behind (the stuck tooltip showed only in WebKit;
    // BoardAnalysis.test.tsx guards the mechanism: the × is unmounted while hidden).
    await expect(page.getByRole("tooltip", { name: "Hide the tabs" })).toHaveCount(0);

    // Returning the Database area while hidden keeps the tabs hidden.
    await page
        .locator('[data-panel-area="database"]')
        .getByRole("button", { name: "Return to the tabs" })
        .click();
    await expect(page.locator('[data-panel-area="database"]')).toHaveCount(0);
    await expect(tabList).toBeHidden();

    await preserveStorageForReload(page);
    await expect(page.locator("[data-board-layout]")).toHaveAttribute(
        "data-board-layout",
        "mosaic",
    );
    await expect(tabList).toBeHidden();
    expect(
        await page.evaluate(
            () => JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game.tabsHidden,
        ),
    ).toBe(true);

    // While hidden, the notation grip still starts placing the notation directly.
    await page.locator('[data-arrange-grip="bottomRight"]').click();
    await expect(page.getByTestId("board-arrange-placing")).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("board-arrange-placing")).toHaveCount(0);

    // The notation header shows a Show the tabs button while they are hidden.
    const showTabs = page
        .locator("#bottomRight")
        .getByRole("button", { name: "Show the tabs", exact: true });
    await expect(showTabs).toBeVisible();
    await assertNoHorizontalOverflow("tabs-hidden-notation-header");
    const buttonBox = (await showTabs.boundingBox())!;
    const tileBox = (await page.locator("#bottomRight").boundingBox())!;
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(tileBox.x + tileBox.width);
    expect(buttonBox.y).toBeGreaterThanOrEqual(tileBox.y);
    await showTabs.click();
    await expect(tabList).toBeVisible();
    await expect(showTabs).toHaveCount(0);
    expect(
        await page.evaluate(
            () => JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game,
        ),
    ).toEqual({
        arrangement: {
            direction: "row",
            first: "left",
            splitPercentage: 50,
            second: {
                direction: "column",
                first: "topRight",
                second: "bottomRight",
                splitPercentage: 40,
            },
        },
        tabsHidden: false,
    });
});

test("board-arrange: Report tab lives in the strip and pulls out as its own area, and engine leaves follow arrangement fallback and return", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({});
    await seedAnalysisEngines(page, [
        { id: "arrange-engine-1", name: "Arrange Stockfish", handleId: "e2e-engine-handle" },
        { id: "arrange-engine-2", name: "Arrange Leela", handleId: "e2e-engine-handle" },
    ]);
    await openAnalysisBoard(page);

    const layout = page.locator("[data-board-layout]");
    const tabsArea = page.locator("#topRight");
    const reportTab = tabsArea.getByRole("tab", { name: "Report", exact: true });
    const analysisTab = tabsArea.getByRole("tab", { name: "Analysis", exact: true });
    await expect(reportTab).toBeVisible();
    await expect(analysisTab).toBeVisible();
    // Analysis no longer hosts an inner Engines/Report tablist.
    await analysisTab.click();
    await expect(tabsArea.getByRole("tablist")).toHaveCount(1);
    await expect(tabsArea.getByRole("tab", { name: "Engines", exact: true })).toHaveCount(0);

    // Pull Report out as its own area via the strip grip menu.
    await page.locator('[data-arrange-grip="topRight"]').click();
    await page.getByRole("menuitem", { name: "Show Report as its own area", exact: true }).click();
    const placingDialog = page.getByTestId("board-arrange-placing");
    await expect(placingDialog).toBeVisible();
    await placingDialog.getByRole("button", { name: "Below the board", exact: true }).click();
    await expect(placingDialog).toHaveCount(0);

    const reportArea = page.locator('[data-panel-area="report"]');
    await expect(reportArea).toBeVisible();
    await expect(reportArea.getByTestId("report-needs-moves")).toBeVisible();
    await expect(reportTab).toHaveCount(0);

    await preserveStorageForReload(page);
    await expect(reportArea).toBeVisible();
    await expect(reportTab).toHaveCount(0);

    await reportArea.getByRole("button", { name: "Return to the tabs", exact: true }).click();
    await expect(reportArea).toHaveCount(0);
    await expect(reportTab).toHaveAttribute("aria-selected", "true");

    // Pull Analysis out as its own area, then pull an engine leaf out beside the board.
    await page.locator('[data-arrange-grip="topRight"]').click();
    await page
        .getByRole("menuitem", { name: "Show Analysis as its own area", exact: true })
        .click();
    await placingDialog.getByRole("button", { name: "Below the notation", exact: true }).click();
    const analysisArea = page.locator('[data-panel-area="analysis"]');
    await expect(analysisArea).toBeVisible();

    await analysisArea.locator('[data-arrange-grip="engine:arrange-engine-1"]').click();
    await page.getByRole("menuitem", { name: "Show as its own area", exact: true }).click();
    await placingDialog.getByRole("button", { name: "Below the board", exact: true }).click();

    const engineWindow = page.locator('[data-engine-window="arrange-engine-1"]');
    await expect(engineWindow).toBeVisible();
    await expect(analysisArea.locator('[data-engine-card-id="arrange-engine-1"]')).toHaveCount(0);
    await expect(analysisArea.locator('[data-engine-card-id="arrange-engine-2"]')).toBeVisible();

    // Narrow stacked width hides detached areas and lists the engine back in the Engines panel.
    await page.setViewportSize({ width: 600, height: 800 });
    await expect(layout).toHaveAttribute("data-board-layout", "stacked");
    await expect(engineWindow).toHaveCount(0);
    await expect(analysisArea).toHaveCount(0);
    await tabsArea.getByRole("tab", { name: "Analysis", exact: true }).click();
    await expect(tabsArea.locator('[data-engine-card-id="arrange-engine-1"]')).toBeVisible();

    // Widening back restores the stored arrangement with both Analysis and the engine window.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(layout).toHaveAttribute("data-board-layout", "mosaic");
    await expect(engineWindow).toBeVisible();
    await expect(analysisArea).toBeVisible();

    // When Analysis is its own area, dragging an engine window onto the Analysis header returns it.
    const gripBox = (await engineWindow
        .locator('[data-arrange-grip="engine:arrange-engine-1"]')
        .boundingBox())!;
    const analysisHeaderBox = (await page.locator('[data-panel-header="analysis"]').boundingBox())!;
    await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(
        analysisHeaderBox.x + analysisHeaderBox.width / 2,
        analysisHeaderBox.y + analysisHeaderBox.height / 2,
        { steps: 8 },
    );
    const preview = page.getByTestId("board-arrange-preview");
    await expect(preview).toHaveAttribute("data-arrange-kind", "return");
    await expect(preview).toHaveAttribute("data-arrange-target", "engines");
    await page.mouse.up();

    await expect(engineWindow).toHaveCount(0);
    await expect(analysisArea.locator('[data-engine-card-id="arrange-engine-1"]')).toBeVisible();
});

test("board-arrange: the name of an engine window switches its engine in place", async ({
    page,
    mockScenario,
    capture,
}) => {
    await mockScenario({});
    const engine = (id: string, name: string) => ({ id, name, handleId: "e2e-engine-handle" });
    await seedAnalysisEngines(page, [
        engine("switch-1", "Switch Stockfish"),
        engine("switch-2", "Switch Leela"),
        engine("switch-3", "Switch Maia"),
    ]);
    await openAnalysisBoard(page);

    const tabsArea = page.locator("#topRight");
    const card = (id: string) => tabsArea.locator(`[data-engine-card-id="${id}"]`);
    const engineWindow = (id: string) => page.locator(`[data-engine-window="${id}"]`);
    const placingDialog = page.getByTestId("board-arrange-placing");
    const pullOut = async (id: string, side: string) => {
        await tabsArea.locator(`[data-arrange-grip="engine:${id}"]`).click();
        await page.getByRole("menuitem", { name: "Show as its own area", exact: true }).click();
        await placingDialog.getByRole("button", { name: side, exact: true }).click();
        await expect(engineWindow(id)).toBeVisible();
    };
    const name = (engineName: string) =>
        page.getByRole("button", { name: `${engineName}: switch engine`, exact: true });
    const item = (engineName: string) =>
        page.getByRole("menuitem", { name: engineName, exact: true });

    await tabsArea.getByRole("tab", { name: "Analysis", exact: true }).click();
    // Inside the panel the name stays plain text: the engines are listed there already.
    await expect(name("Switch Stockfish")).toHaveCount(0);
    await pullOut("switch-1", "Below the board");
    await engineWindow("switch-1")
        .getByRole("button", { name: "Enable engine", exact: true })
        .click();
    const place = await engineWindow("switch-1").boundingBox();

    // Dragging by the name still moves the window and opens no menu on release.
    const nameBox = (await name("Switch Stockfish").boundingBox())!;
    await page.mouse.move(nameBox.x + 10, nameBox.y + nameBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(nameBox.x + 60, nameBox.y + 8, { steps: 4 });
    await page.mouse.up();
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect(await engineWindow("switch-1").boundingBox()).toEqual(place);

    await name("Switch Stockfish").click();
    await expect(page.getByRole("menuitem")).toHaveText([
        "Switch Stockfish",
        "Switch Leela",
        "Switch Maia",
    ]);
    await expect(page.locator(".mantine-Menu-dropdown")).toHaveCSS("opacity", "1");
    await capture("engine-window-switch-menu");
    await item("Switch Leela").click();
    await expect(engineWindow("switch-2")).toBeVisible();
    await expect(engineWindow("switch-1")).toHaveCount(0);
    expect(await engineWindow("switch-2").boundingBox()).toEqual(place);
    // After a mouse pick the keyboard belongs to the board again.
    await expect(page.locator("[data-board-focus-target]")).toBeFocused();
    // The window was running, so its new engine runs, and the previous one waits in the panel.
    await expect(
        engineWindow("switch-2").getByRole("button", { name: "Disable engine", exact: true }),
    ).toBeVisible();
    await expect(
        card("switch-1").getByRole("button", { name: "Enable engine", exact: true }),
    ).toBeVisible();

    // Two windows trade places.
    await pullOut("switch-1", "Right of Switch Leela");
    const left = (await engineWindow("switch-2").boundingBox())!;
    const right = (await engineWindow("switch-1").boundingBox())!;
    await focusByKeyboard(name("Switch Leela"));
    await page.keyboard.press("Enter");
    await item("Switch Stockfish").press("Enter");
    await expect.poll(() => engineWindow("switch-1").boundingBox()).toEqual(left);
    await expect.poll(() => engineWindow("switch-2").boundingBox()).toEqual(right);
    // Focus must outlast the closing menu, which stays in the page while it fades out.
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(name("Switch Stockfish")).toBeFocused();

    // A pick made before the opening menu has taken focus must not lose it either.
    await page.evaluate(() => {
        new MutationObserver((_, observer) => {
            const pick = Array.from(
                document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            ).find((element) => element.textContent?.includes("Switch Leela"));
            if (!pick) return;
            observer.disconnect();
            pick.focus();
            pick.click();
        }).observe(document.body, { childList: true, subtree: true });
    });
    await page.keyboard.press("Enter");
    await expect.poll(() => engineWindow("switch-2").boundingBox()).toEqual(left);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(name("Switch Leela")).toBeFocused();
});

test("board-arrange: Photo panel pulls out, hides on non-review tabs while keeping its place, and returns on ×", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: scoresheetPhotoCommands() });
    await page.goto("/");
    await importFromPhoto(page);

    const photoTab = page.locator('[data-panel-tab="photo"]');
    await expect(photoTab).toBeVisible();
    await expect(photoTab).toHaveAttribute("data-draggable-tab", "true");

    // Grip menu lists "Show Photo as its own area".
    await page.locator('[data-arrange-grip="topRight"]').click();
    const showPhoto = page.getByRole("menuitem", {
        name: "Show Photo as its own area",
        exact: true,
    });
    await expect(showPhoto).toBeVisible();
    await page.keyboard.press("Escape");

    // Drag the Photo strip tab below the board to pull it out.
    const tabBox = (await photoTab.boundingBox())!;
    const boardBox = (await page.locator("#left").boundingBox())!;
    await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(boardBox.x + boardBox.width / 2, boardBox.y + boardBox.height - 24, {
        steps: 8,
    });
    const preview = page.getByTestId("board-arrange-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("data-arrange-target", "left");
    await expect(preview).toHaveAttribute("data-arrange-side", "bottom");
    await page.mouse.up();
    await expect(preview).toHaveCount(0);

    const photoArea = page.locator('[data-panel-area="photo"]');
    await expect(photoArea).toBeVisible();
    await expect(photoArea.locator('[data-panel-header="photo"]')).toContainText("Photo");
    await expect(photoTab).toHaveCount(0);
    const storedAfterPullOut = await page.evaluate(
        () => JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game.arrangement,
    );
    expect(JSON.stringify(storedAfterPullOut)).toContain('"photo"');

    // Open a non-review analysis tab: Photo tile hides while the stored arrangement keeps `"photo"`.
    await page.getByRole("button", { name: "New Tab", exact: true }).click();
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expect(photoArea).toHaveCount(0);
    expect(
        await page.evaluate(
            () =>
                JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game.arrangement,
        ),
    ).toEqual(storedAfterPullOut);

    // Switching back to the review tab shows Photo in the exact same place (below the board `#left`).
    await page.getByRole("tab", { name: /Alice/ }).click();
    await expect(photoArea).toBeVisible();
    const restoredBoardBox = (await page.locator("#left").boundingBox())!;
    const restoredPhotoBox = (await photoArea.boundingBox())!;
    expect(restoredPhotoBox.y).toBeGreaterThanOrEqual(
        restoredBoardBox.y + restoredBoardBox.height - 1,
    );
    expect(Math.abs(restoredPhotoBox.x - restoredBoardBox.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(restoredPhotoBox.width - restoredBoardBox.width)).toBeLessThanOrEqual(2);

    // Clicking × returns Photo to the tab strip and selects it.
    await photoArea.getByRole("button", { name: "Return to the tabs", exact: true }).click();
    await expect(photoArea).toHaveCount(0);
    await expect(photoTab).toBeVisible();
    await expect(photoTab).toHaveAttribute("aria-selected", "true");
});

test("board-arrange: a line between stacked panes resizes only the panes it touches", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({});
    await seedBoardLayouts(page, {
        direction: "row",
        first: "left",
        splitPercentage: 45,
        second: {
            direction: "column",
            splitPercentage: 60,
            first: {
                direction: "column",
                first: "database",
                second: "annotate",
                splitPercentage: 75,
            },
            second: {
                direction: "column",
                first: "topRight",
                second: "bottomRight",
                splitPercentage: 60,
            },
        },
    });
    await openAnalysisBoard(page);

    const database = page.locator('[data-panel-area="database"]');
    const annotate = page.locator('[data-panel-area="annotate"]');
    const tabs = page.locator("#topRight");
    const notation = page.locator("#bottomRight");
    const height = async (pane: typeof database) => (await pane.boundingBox())!.height;
    const heights = async () => ({
        database: await height(database),
        annotate: await height(annotate),
        tabs: await height(tabs),
        notation: await height(notation),
    });
    await expect(database).toBeVisible();
    await expect(annotate).toBeVisible();
    const before = await heights();
    // The line jumps to the pointer, which grabs it up to a pixel off its middle.
    const expectHeight = (pane: typeof database, expected: number) =>
        expect
            .poll(async () => Math.abs((await height(pane)) - expected), {
                message: `height ${expected}`,
            })
            .toBeLessThan(1.5);

    // Grab the line below Annotate.
    const area = (await annotate.boundingBox())!;
    const x = area.x + area.width / 2;
    const y = (area.y + area.height + (await tabs.boundingBox())!.y) / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 60, { steps: 6 });
    await expectHeight(annotate, before.annotate + 60);
    await expectHeight(database, before.database);
    await expectHeight(tabs, before.tabs - 60);
    await expectHeight(notation, before.notation);

    // Pushed up past Annotate, its title bar stays whole and Database gives way.
    await page.mouse.move(x, y - before.annotate - 60, { steps: 12 });
    await expect.poll(async () => height(database)).toBeLessThan(before.database - 60);
    const header = (await annotate.locator("[data-panel-header]").boundingBox())!;
    const pushed = (await annotate.boundingBox())!;
    expect(header.height).toBeGreaterThan(0);
    expect(header.y + header.height).toBeLessThanOrEqual(pushed.y + pushed.height);
    expect(pushed.height).toBeLessThan(header.height + 16);

    // The same drag back to its start gives every pane its size back.
    await page.mouse.move(x, y, { steps: 12 });
    await page.mouse.up();
    await expectHeight(database, before.database);
    await expectHeight(annotate, before.annotate);
    await expectHeight(tabs, before.tabs);
    await expectHeight(notation, before.notation);
});

for (const fontScale of [100, 200]) {
    test(`board-arrange: the tabs keep their whole line at ${fontScale}% text size`, async ({
        page,
        mockScenario,
    }) => {
        await mockScenario({});
        // Stored with the tabs squeezed to about 20px below Database.
        await seedBoardLayouts(page, {
            direction: "row",
            first: "left",
            splitPercentage: 45,
            second: {
                direction: "column",
                first: {
                    direction: "column",
                    first: "database",
                    second: "topRight",
                    splitPercentage: 95,
                },
                second: "bottomRight",
                splitPercentage: 45,
            },
        });
        await page.addInitScript(
            (scale) => localStorage.setItem("font-size", JSON.stringify(scale)),
            fontScale,
        );
        await openAnalysisBoard(page);

        const database = page.locator('[data-panel-area="database"]');
        const tabs = page.locator("#topRight");
        const notation = page.locator("#bottomRight");
        await expect(database).toBeVisible();
        // The line's margin and border below it take 5px; 3px more allow for rounding.
        const LINE_FRAME_PX = 5;
        const ROUNDING_PX = 3;
        /** From the end of the tab line to the end of its pane, which clips what reaches further. */
        const roomBelowLine = () =>
            tabs.evaluate((element) => {
                const pane = element.getBoundingClientRect();
                const line = element.querySelector('[role="tablist"]')!.getBoundingClientRect();
                return line.top < pane.top ? -1 : pane.bottom - line.bottom;
            });
        /** The line is whole, and the pane is no higher than it needs. */
        const expectTabsAtTheirLine = async () => {
            await expect.poll(roomBelowLine).toBeGreaterThanOrEqual(LINE_FRAME_PX);
            expect(await roomBelowLine()).toBeLessThan(LINE_FRAME_PX + ROUNDING_PX);
        };
        await expectTabsAtTheirLine();

        // Pushed up further, the tabs keep their line and Database gives way.
        const before = (await database.boundingBox())!.height;
        const pane = (await tabs.boundingBox())!;
        const x = pane.x + pane.width / 2;
        const y = (pane.y + pane.height + (await notation.boundingBox())!.y) / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y - 60, { steps: 6 });
        await expect
            .poll(async () => (await database.boundingBox())!.height)
            .toBeLessThan(before - 50);
        await expectTabsAtTheirLine();
        await page.mouse.up();
        await expectTabsAtTheirLine();

        // A lower window shrinks every pane in proportion, but not the tabs below their line.
        const notationBefore = (await notation.boundingBox())!.height;
        await page.setViewportSize({ width: 1440, height: 700 });
        await expect
            .poll(async () => (await notation.boundingBox())!.height)
            .toBeLessThan(notationBefore - 50);
        await expectTabsAtTheirLine();
    });
}

test("board-arrange: a narrowed engine card keeps a compact header and stops at its floor", async ({
    page,
    mockScenario,
    emitTauriEvent,
}) => {
    await mockScenario({});
    const multiPv = [{ type: "string" as const, name: "MultiPV", value: "4" }];
    await seedAnalysisEngines(page, [
        {
            id: "narrow-engine-1",
            name: "Narrow Stockfish",
            handleId: "e2e-engine-handle",
            settings: multiPv,
        },
        {
            id: "narrow-engine-2",
            name: "Narrow ChessDB",
            handleId: "e2e-engine-handle",
            settings: multiPv,
        },
    ]);
    await openAnalysisBoard(page);

    const tabsArea = page.locator("#topRight");
    await tabsArea.getByRole("tab", { name: "Analysis", exact: true }).click();
    const placingDialog = page.getByTestId("board-arrange-placing");
    await tabsArea.locator('[data-arrange-grip="engine:narrow-engine-1"]').click();
    await page.getByRole("menuitem", { name: "Show as its own area", exact: true }).click();
    await placingDialog.getByRole("button", { name: "Below the board", exact: true }).click();
    await tabsArea.locator('[data-arrange-grip="engine:narrow-engine-2"]').click();
    await page.getByRole("menuitem", { name: "Show as its own area", exact: true }).click();
    await placingDialog
        .getByRole("button", { name: "Right of Narrow Stockfish", exact: true })
        .click();

    const left = page.locator('[data-engine-window="narrow-engine-1"]');
    const right = page.locator('[data-engine-window="narrow-engine-2"]');
    await expect(left).toBeVisible();
    await expect(right).toBeVisible();
    const requests = (id: string) =>
        page.evaluate(
            (id) =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter(({ command }) => command === "get_best_moves")
                    .map(({ args }) => args as AnalysisRequest)
                    .filter((args) => args.id === id),
            id,
        );
    for (const card of [left, right]) {
        await card.getByRole("button", { name: "Enable engine", exact: true }).click();
    }
    await expect.poll(async () => (await requests("narrow-engine-2")).length).toBeGreaterThan(0);
    const before = {
        "narrow-engine-1": (await requests("narrow-engine-1")).length,
        "narrow-engine-2": (await requests("narrow-engine-2")).length,
    };
    await left.getByRole("button", { name: "Check the opponent's threat", exact: true }).click();
    for (const id of ["narrow-engine-1", "narrow-engine-2"] as const) {
        await expect.poll(async () => (await requests(id)).length).toBeGreaterThan(before[id]);
        const request = (await requests(id)).at(-1)!;
        await emitTauriEvent({
            event: "best-moves-payload",
            payload: bestMovesPayload(request, ["e4", "e5"], ["e2e4", "e7e5"], 34),
        });
    }
    const header = left.locator("[data-panel-header]");
    const linesFull = left.getByRole("radiogroup", { name: "Number of lines" });
    const linesCompact = left.getByRole("textbox", { name: "Number of lines" });
    const threatBadge = left.getByTestId("threat-badge");
    const depthLabel = left.getByText("Depth", { exact: true });
    // Every shown header control sits beside the previous one inside the header box.
    const expectHeaderFits = async () => {
        const boxes = await header.evaluate((element) => {
            // The progress bar is absolutely placed along the header's bottom edge.
            const controls = [...element.querySelectorAll<HTMLElement>(":scope > *")]
                .filter((child) => getComputedStyle(child).position !== "absolute")
                .flatMap((child) =>
                    child.dataset.noDrag === "true" || child.matches("[class*=status]")
                        ? [...child.children]
                        : [child],
                );
            const shown = controls
                .map((control) => control.getBoundingClientRect())
                .filter((rect) => rect.width > 0);
            const own = element.getBoundingClientRect();
            return {
                overflow: element.scrollWidth - element.clientWidth,
                inside: shown.every((rect) => rect.left >= own.left && rect.right <= own.right),
                ordered: shown.every((rect, i) => i === 0 || rect.left >= shown[i - 1]!.right),
            };
        });
        expect(boxes).toEqual({ overflow: 0, inside: true, ordered: true });
    };
    const dragDividerTo = async (leftWidth: number) => {
        const l = (await left.boundingBox())!;
        const r = (await right.boundingBox())!;
        const y = l.y + l.height / 2;
        await page.mouse.move((l.x + l.width + r.x) / 2, y);
        await page.mouse.down();
        await page.mouse.move(l.x + leftWidth, y, { steps: 12 });
        await page.mouse.up();
    };

    // Wide: the full header with the Threat badge, the 1-5 selector and the Depth label.
    await page.setViewportSize({ width: 1920, height: 900 });
    await dragDividerTo(560);
    await expect.poll(async () => (await left.boundingBox())!.width).toBeGreaterThan(32 * 16);
    await expect(threatBadge).toBeVisible();
    await expect(linesFull).toBeVisible();
    await expect(linesCompact).toBeHidden();
    await expect(depthLabel).toBeVisible();
    await expectHeaderFits();

    // Below 32rem the badge goes; the pressed threat toggle still marks threat mode.
    await dragDividerTo(470);
    await expect(threatBadge).toBeHidden();
    await expect(
        left.getByRole("button", { name: "Check the opponent's threat", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(linesFull).toBeVisible();
    await expect(linesCompact).toBeHidden();
    await expect(depthLabel).toBeVisible();
    await expect(left.getByRole("button", { name: "Move to second window" })).toBeVisible();
    await expectHeaderFits();

    // Dragged far past the floor, the card stops at 20rem with the compact header.
    await dragDividerTo(40);
    const floor = 20 * 16;
    const narrow = (await left.boundingBox())!.width;
    expect(narrow).toBeGreaterThanOrEqual(floor - 8);
    expect(narrow).toBeLessThan(floor + 8);
    await expect(linesFull).toBeHidden();
    await expect(linesCompact).toBeVisible();
    await expect(depthLabel).toBeHidden();
    await expect(left.getByRole("button", { name: "Move to second window" })).toBeHidden();
    const depth = left.locator('[data-tooltip="Depth 20"]');
    await expect(depth).toBeVisible();
    await expect(depth).toHaveAttribute("aria-description", "Depth 20");
    await expect(
        left.getByRole("button", { name: "Return to the Engines panel", exact: true }),
    ).toBeVisible();
    await expect(
        left.getByRole("button", { name: "Move Narrow Stockfish", exact: true }),
    ).toBeVisible();
    await expect(left.getByRole("button", { name: "Disable engine", exact: true })).toBeVisible();
    const title = header.getByText("Narrow Stockfish", { exact: true });
    expect((await title.boundingBox())!.width).toBeGreaterThan(16);
    await expectHeaderFits();
    await expect(header).toHaveScreenshot("board-arrange-engine-card-floor.png");
    // The floored split is what gets stored, not only what is drawn.
    const storedEngineSplit = await page.evaluate(() => {
        type Node = string | { first: Node; second: Node; splitPercentage?: number };
        const find = (node: Node): number | undefined =>
            typeof node === "string"
                ? undefined
                : node.first === "engine:narrow-engine-1" &&
                    node.second === "engine:narrow-engine-2"
                  ? (node.splitPercentage ?? 50)
                  : (find(node.first) ?? find(node.second));
        return find(
            JSON.parse(localStorage.getItem("analysis-board-layouts")!).kinds.game.arrangement,
        );
    });
    const leftNow = (await left.boundingBox())!;
    const rightNow = (await right.boundingBox())!;
    // Each Mosaic tile keeps a 4px margin on both sides (src/styles/react-mosaic.css).
    const tileMargins = 8;
    const rowWidth = rightNow.x + rightNow.width - leftNow.x + tileMargins;
    expect(storedEngineSplit).toBeGreaterThanOrEqual(
        ((floor + MOSAIC_DIVIDER_ALLOWANCE_PX / 2) / rowWidth) * 100 - 0.5,
    );

    // The compact Select sets the same line count the wide selector shows.
    await linesCompact.click();
    await page.getByRole("option", { name: "2", exact: true }).click();
    await expect(linesCompact).toHaveValue("2");
    await dragDividerTo(560);
    await expect(linesFull.getByRole("radio", { name: "2", exact: true })).toBeChecked();

    // A narrower window keeps the right card at its floor although its stored share shrinks.
    const wideLeft = (await left.boundingBox())!;
    const wideRight = (await right.boundingBox())!;
    await dragDividerTo(wideRight.x + wideRight.width - wideLeft.x - floor - 20);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect
        .poll(async () => (await right.boundingBox())!.width)
        .toBeGreaterThanOrEqual(floor - 8);

    // The line above the cards goes to the bottom of the window: their title bars stay whole.
    const boardPane = (await page.locator("#left").boundingBox())!;
    const card = (await left.boundingBox())!;
    const lineX = card.x + card.width / 2;
    await page.mouse.move(lineX, (boardPane.y + boardPane.height + card.y) / 2);
    await page.mouse.down();
    await page.mouse.move(lineX, 899, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await left.boundingBox())!.height).toBeLessThan(60);
    const bar = (await header.boundingBox())!;
    const low = (await left.boundingBox())!;
    expect(bar.y).toBeGreaterThanOrEqual(low.y);
    expect(bar.y + bar.height).toBeLessThanOrEqual(low.y + low.height);
});

test("board-arrange: the tabs stay on one line and shrink only as far as the pane needs", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
    assertAccessible,
}) => {
    await mockScenario({});
    await openAnalysisBoard(page);
    const strip = page.locator("[data-board-tab-list]");
    const tabs = strip.getByRole("tab");
    const tabList = strip.getByRole("tablist");
    const annotate = strip.getByRole("tab", { name: "Annotate", exact: true });
    const info = strip.getByRole("tab", { name: "Info", exact: true });
    const lines = async () =>
        new Set(
            await tabs.evaluateAll((items) =>
                items.map((item) => Math.round(item.getBoundingClientRect().top)),
            ),
        ).size;
    const texts = async () => (await tabs.allTextContents()).filter((text) => text !== "");
    const count = await tabs.count();

    await info.click();
    await expect(tabList).not.toHaveAttribute("data-tight");
    expect(await texts()).toHaveLength(count);

    const seen = new Set<string>();
    for (let width = 1440; width >= 880; width -= 40) {
        await page.setViewportSize({ width, height: 900 });
        // The answer follows the resize by a frame or two.
        await expect.poll(lines, { message: `lines at ${width}px` }).toBe(1);
        const shown = (await texts()).length;
        const tight = (await tabList.getAttribute("data-tight")) !== null;
        seen.add(shown === count ? (tight ? "tight" : "roomy") : "icons");
    }
    expect([...seen]).toEqual(["roomy", "tight", "icons"]);

    // Only the active tab is written out; the others say their name on hover.
    expect(await texts()).toEqual(["Info"]);
    await expect(strip).toHaveScreenshot("board-tabs-icons.png");
    await annotate.hover();
    await expect(page.getByRole("tooltip", { name: "Annotate", exact: true })).toBeVisible();
    await annotate.click();
    await expect(annotate).toHaveAttribute("aria-selected", "true");
    expect(await texts()).toEqual(["Annotate"]);
    expect(await lines()).toBe(1);
    await page.mouse.move(0, 0);
    await assertNoHorizontalOverflow("board-tabs-icons");
    await assertAccessible();

    // The stacked layout has no grip beside the tabs and uses the same line.
    const stackedTabs = page.locator("#topRight").getByRole("tablist").getByRole("tab");
    for (const width of [600, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(page.locator("[data-board-layout='stacked']")).toBeVisible();
        await expect(strip).toHaveCount(0);
        await expect
            .poll(() =>
                stackedTabs.evaluateAll(
                    (items) =>
                        new Set(items.map((item) => Math.round(item.getBoundingClientRect().top)))
                            .size,
                ),
            )
            .toBe(1);
    }
    await expect(stackedTabs).toHaveText(["", "", "", "Annotate", ""]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(async () => (await texts()).length).toBe(count);
    await expect(tabList).not.toHaveAttribute("data-tight");
});

test("board-arrange: squashed panes open with whole title bars and one line can enlarge them", async ({
    page,
    mockScenario,
    capture,
}) => {
    await mockScenario({});
    // Database, Annotate and the tabs are one group; the notation is outside it.
    await seedBoardLayouts(page, {
        direction: "row",
        first: "left",
        splitPercentage: 45,
        second: {
            direction: "column",
            splitPercentage: 12,
            first: {
                direction: "column",
                first: "database",
                splitPercentage: 20,
                second: {
                    direction: "column",
                    first: "annotate",
                    second: "topRight",
                    splitPercentage: 20,
                },
            },
            second: "bottomRight",
        },
    });
    await openAnalysisBoard(page);

    const database = page.locator('[data-panel-area="database"]');
    const annotate = page.locator('[data-panel-area="annotate"]');
    const tabs = page.locator("#topRight");
    const notation = page.locator("#bottomRight");
    const box = async (pane: typeof database) => (await pane.boundingBox())!;
    const expectWholeHeader = async (pane: typeof database) => {
        const header = await box(pane.locator("[data-panel-header]").first());
        const area = await box(pane);
        expect(header.height).toBeGreaterThan(20);
        expect(header.y).toBeGreaterThanOrEqual(area.y);
        expect(header.y + header.height).toBeLessThanOrEqual(area.y + area.height);
    };
    await expect(database).toBeVisible();
    await expectWholeHeader(database);
    await expectWholeHeader(annotate);
    await capture("squashed-panes-open");

    // The line below Annotate goes down past its own group: the tabs move along, the notation
    // gives the space.
    const before = { database: await box(database), tabs: await box(tabs) };
    const area = await box(annotate);
    const x = area.x + area.width / 2;
    const y = (area.y + area.height + before.tabs.y) / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 250, { steps: 10 });
    await expect
        .poll(async () => Math.abs((await box(annotate)).height - area.height - 250))
        .toBeLessThan(1.5);
    expect((await box(database)).height).toBeCloseTo(before.database.height, 0);
    expect((await box(tabs)).height).toBeCloseTo(before.tabs.height, 0);
    await capture("squashed-panes-enlarged");

    // Back up and out of the window: every title bar stays whole.
    await page.mouse.move(x, 2, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await box(annotate)).height).toBeLessThan(area.height + 1.5);
    await expectWholeHeader(database);
    await expectWholeHeader(annotate);

    // The line above the notation goes to the bottom of the window: its title bar stays whole.
    const strip = await box(tabs);
    const moves = await box(notation);
    const line = (strip.y + strip.height + moves.y) / 2;
    await page.mouse.move(x, line);
    await page.mouse.down();
    await page.mouse.move(x, page.viewportSize()!.height - 1, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await box(notation)).height).toBeLessThan(60);
    await expectWholeHeader(notation);
});
