import { readFileSync } from "node:fs";
import type {
    CalendarRange,
    NormalizedGame,
    NotebookEntry,
    Outcome,
} from "../src/bindings/generated";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import {
    assertButtonGlyphsUnclipped,
    databaseCommands,
    dialogScreenshot,
    expect,
    gameContentId,
    invocationArgs,
    type MockScenario,
    preserveStorageForReload,
    scrollbarFreeScreenshot,
    test,
    waitForFontsSettled,
    waitForTransitionsSettled,
    releaseHeld,
    requestClose,
} from "./fixtures";
import { showGamesTab } from "./coachGamesTabs";
import { lex } from "../src/state/tests/lexPgn";
import { switchRowLook } from "./switchRow";

const coachCardScreenshot = fileURLToPath(new URL("./coach-card-screenshot.css", import.meta.url));

function sampleReviewedRows() {
    const timeClasses = ["classical", "rapid", "blitz", "bullet"] as const;
    const opponents = ["Elena", "Marcus", "Jonas", "Clara", "David", "Sofia"];
    const results = ["1-0", "0-1", "1/2-1/2"] as const;

    // 42 reviewed games: 30 in the current window (~86% accuracy) and 12 in the preceding window
    // (~80% accuracy), so Insights shows both numbers and comparison deltas immediately.
    return Array.from({ length: 42 }, (_, index) => {
        const isCurrent = index < 30;
        const userSide = index % 2 === 0 ? "white" : "black";
        const opponent = opponents[index % opponents.length];
        const white = userSide === "white" ? "Felix" : opponent;
        const black = userSide === "black" ? "Felix" : opponent;
        const timeClass = timeClasses[index % timeClasses.length];
        const accuracy = isCurrent ? 85 + (index % 4) : 79 + (index % 3);
        const month = isCurrent ? "11" : "09";
        const day = String(28 - (index % 25)).padStart(2, "0");
        const date = `2026.${month}.${day}`;
        const dateKey = `2026${month}${day}`;
        const time = `${String(10 + (index % 12)).padStart(2, "0")}:15:00`;
        const losesMaterial = index % 3 === 0 ? 1 : 0;
        const missesWin = index % 4 === 0 ? 1 : 0;
        const other = index % 2 === 0 ? 1 : 0;

        const repertoire =
            index % 5 === 0
                ? {
                      status: "left",
                      ply: 10,
                      moveNumber: 5,
                      played: "Be7",
                      expected: ["Nc6", "e6"],
                      fileName: "Sicilian.pgn",
                  }
                : index % 5 === 1
                  ? {
                        status: "left",
                        ply: 12,
                        moveNumber: 6,
                        played: "Be2",
                        expected: ["Be3"],
                        fileName: "RuyLopez.pgn",
                    }
                  : { status: "followed", lastPly: 14 };

        return {
            sourceId: "database:my-games.db3",
            contentId: String(index + 1).padStart(64, "0"),
            rowNumberHint: index + 1,
            document: JSON.stringify({
                state: "reviewed",
                rulesVersion: 1,
                analysisKey: "a".repeat(64),
                date,
                dateKey,
                time,
                white,
                black,
                userSide,
                result: results[index % results.length],
                timeControl: "600+5",
                timeClass,
                plyCount: 54,
                accuracy,
                phaseAccuracy: {
                    opening: Math.min(100, accuracy + 4),
                    middlegame: accuracy,
                    endgame: Math.max(0, accuracy - 5),
                },
                mistakesByKind: {
                    allowsMate: 0,
                    missesMate: 0,
                    losesMaterial,
                    missesMaterial: 0,
                    missesWin,
                    decisive: 0,
                    other,
                },
                mistakesByPhase: {
                    opening: 0,
                    middlegame: losesMaterial + missesWin,
                    endgame: other,
                },
                clockedMoves: 24,
                timeTroubleMoves: index % 2 === 0 ? 3 : 0,
                timeTroubleMistakes: index % 2 === 0 ? 1 : 0,
                repertoire,
            }),
        };
    });
}

test("Coach page renders all four cards, shows truthful review status, preserves filters across navigation, and fits all widths and themes", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    await page.addInitScript(() => {
        localStorage.setItem(
            "own-games-identity",
            JSON.stringify({
                names: ["Felix"],
                sources: [{ kind: "database", fileName: "my-games.db3" }],
            }),
        );
    });

    const rows = sampleReviewedRows();

    await mockScenario({
        commands: {
            review_cache_query_reviewed_window: {
                result: { rows, cut: false },
            },
        },
    });

    await page.goto("/");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }

    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    const nav = page.getByRole("navigation");
    const coachLink = nav.getByRole("link", { name: "Coach", exact: true });
    await expect(coachLink).toBeVisible();
    await coachLink.click();

    await expect(page).toHaveURL(/\/coach$/);
    await expect(coachLink).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { name: "Coach", exact: true })).toBeVisible();
    // The narrow projects have one tab for each group of cards, starting on Insights.
    await expect(page.getByRole("heading", { name: "Insights", exact: true })).toBeVisible();
    await showGamesTab(page, "games");
    await expect(page.getByRole("heading", { name: "Reviewed games", exact: true })).toBeVisible();
    await showGamesTab(page, "setup");
    await expect(page.getByRole("heading", { name: "Your games", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Review status", exact: true })).toBeVisible();

    // Truthful review status: with no local engine installed, never claims "Up to date" and hides Pause.
    const statusText = page.getByTestId("coach-review-status-text");
    await expect(statusText).toHaveText("No local engine installed.");
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toHaveCount(0);

    // Turning background review off updates status text immediately, then restore it.
    const bgReviewToggle = page.getByRole("switch", {
        name: "Review my games in the background",
        exact: true,
    });
    // Keyboard as in Settings: Tab reaches each switch once (the row adds no stop), Space flips it.
    await page.getByRole("button", { name: "Open Engines", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(bgReviewToggle).toBeFocused();
    await page.keyboard.press("Space");
    await expect(statusText).toHaveText("Background review is turned off.");
    await expect(bgReviewToggle).not.toBeChecked();
    await page.keyboard.press("Tab");
    await expect(
        page.getByRole("switch", { name: "Include games older than 12 months", exact: true }),
    ).toBeFocused();
    // The whole row flips the switch, as a Settings row does: here a click on its description.
    const enabledDescription = page.getByText(
        "Automatically analyze your own games with your engine while the app is open",
        { exact: true },
    );
    await enabledDescription.click();
    await expect(statusText).toHaveText("No local engine installed.");
    await expect(bgReviewToggle).toBeChecked();
    // Pointer cursor and hover tint over the whole row, as in Settings.
    await enabledDescription.hover();
    expect(await switchRowLook(enabledDescription)).toEqual({ cursor: "pointer", tinted: true });

    // Populated Insights (with comparison deltas and repertoire departures) and Reviewed games list.
    await showGamesTab(page, "insights");
    const insightsMetrics = page.getByTestId("coach-insights-metrics");
    await expect(insightsMetrics).toBeVisible();
    await expect(insightsMetrics).toContainText("Based on 30 reviewed games");
    await expect(insightsMetrics).toContainText("Changes compared to the previous 12 games");
    await expect(insightsMetrics).toContainText("Sicilian.pgn");

    // Clicking the switch scrolls the page's scroller, and the offset it leaves differed between CI
    // runs at narrow and scaled widths, so pin the capture to the top of the page (f-20261128-17).
    const leftoverScroll = await page.getByTestId("coach-page").evaluate((element) => {
        const tops: number[] = [];
        for (let node = element.parentElement; node; node = node.parentElement) {
            node.scrollTop = 0;
            tops.push(node.scrollTop);
        }
        return tops.filter((top) => top !== 0);
    });
    expect(leftoverScroll).toEqual([]);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    // Capture the top viewport (header, then both columns or the tabs), then full-card element
    // snapshots of the populated Insights and Reviewed games cards (the page scrolls inside
    // AppShell.Main, so page fullPage cannot capture below the fold).
    await expect(page).toHaveScreenshot("coach-page.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    const insightsCard = page.getByTestId("coach-insights-card");
    await expect(insightsCard).toHaveScreenshot("coach-insights.png", {
        stylePath: [scrollbarFreeScreenshot, coachCardScreenshot],
    });

    await showGamesTab(page, "games");
    await expect(page.getByTestId("coach-reviewed-games-list")).toBeVisible();
    await expect(page.getByTestId("coach-reviewed-game-row").first()).toBeVisible();
    await page.mouse.move(10, 10);
    const gamesCard = page.getByTestId("coach-reviewed-games-card");
    await expect(gamesCard).toHaveScreenshot("coach-games.png", {
        stylePath: [scrollbarFreeScreenshot, coachCardScreenshot],
    });
    await showGamesTab(page, "insights");

    // A departure point opens its menu: the repertoire at the point and the games that left it
    // there, newest first (sheet row 58).
    const departure = page.getByTestId("coach-repertoire-departure-button").first();
    await departure.scrollIntoViewIfNeeded();
    await departure.click();
    const departureMenu = page.getByTestId("coach-repertoire-departure-menu");
    await expect(departureMenu).toBeVisible();
    await expect(departureMenu.getByRole("menuitem", { name: "Show in repertoire" })).toBeVisible();
    await expect(departureMenu.getByTestId("coach-repertoire-departure-game")).toHaveCount(6);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    // Mantine's menu holds a focus-trap helper inside role="menu", which axe flags in every
    // Mantine menu; the closed page was checked above, as the Notebook menu test does.
    await assertNoHorizontalOverflow();
    await expect(page).toHaveScreenshot("coach-insights-departure-menu.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await page.keyboard.press("Escape");
    await expect(departureMenu).toBeHidden();

    await page.getByRole("heading", { name: "Insights", exact: true }).scrollIntoViewIfNeeded();

    // Drive filter selects, navigate away to Library and back to Coach, and verify choices survive.
    // Time control takes any combination: the list stays open while options are ticked.
    const timeControlSelect = page.getByRole("textbox", { name: "Time control", exact: true });
    await expect(timeControlSelect).toHaveValue("All");
    await timeControlSelect.click();
    await page.getByRole("option", { name: "Rapid", exact: true }).click();
    await page.getByRole("option", { name: "Classical", exact: true }).click();
    await expect(page.getByRole("option", { name: "All", exact: true })).toHaveAttribute(
        "aria-checked",
        "false",
    );
    await page.keyboard.press("Escape");
    await expect(timeControlSelect).toHaveValue("Classical, Rapid");

    const colorSelect = page.getByRole("textbox", { name: "Color", exact: true });
    await colorSelect.click();
    await page.getByRole("option", { name: "White", exact: true }).click();
    await expect(colorSelect).toHaveValue("White");

    const libraryLink = nav.getByRole("link", { name: "Library", exact: true });
    await libraryLink.click();
    await expect(page).toHaveURL(/\/library$/);

    await coachLink.click();
    await expect(page).toHaveURL(/\/coach$/);
    await expect(page.getByRole("textbox", { name: "Time control", exact: true })).toHaveValue(
        "Classical, Rapid",
    );
    await expect(page.getByRole("textbox", { name: "Color", exact: true })).toHaveValue("White");
});

test("Coach My games uses two columns only when the page itself is wide enough, and tabs otherwise, also beside the open Coach panel", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    // The rule is measured in rem, so the narrow and font-scaled projects only repeat the narrow case.
    test.skip(
        testInfo.project.name === "coach-page-320" || testInfo.project.name === "coach-page-scaled",
        "the narrow case runs in the wide projects at a narrow window",
    );
    await page.addInitScript(
        ({ isDim }) => {
            if (isDim) {
                localStorage.setItem("mantine-color-scheme-value", "dark");
                localStorage.setItem("theme-variant", JSON.stringify("dim"));
            }
            localStorage.setItem(
                "own-games-identity",
                JSON.stringify({
                    names: ["Felix"],
                    sources: [{ kind: "database", fileName: "my-games.db3" }],
                }),
            );
            localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
            localStorage.setItem(
                "coach-selection",
                JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
            );
        },
        { isDim: testInfo.project.name === "coach-page-dim" },
    );
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            review_cache_query_reviewed_window: {
                result: { rows: sampleReviewedRows(), cut: false },
            },
        },
    });

    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto("/coach");
    await expect(page.getByTestId("coach-insights-metrics")).toContainText(
        "Based on 30 reviewed games",
    );

    const box = async (testId: string) => {
        const found = await page.getByTestId(testId).boundingBox();
        expect(found, testId).not.toBeNull();
        return found!;
    };
    const rem = await page.evaluate(() =>
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    // Box edges come from fractional rem layout; a pixel of rounding is not a layout difference.
    const near = (actual: number, expected: number) =>
        expect(Math.abs(actual - expected)).toBeLessThan(1.5);

    // The header spans the content's outer edges, the title on the first column's left edge. In the
    // reading column the section switch ends on the right edge; on the wide page it sits on the
    // centre line every section shares, so it stays put when the section changes.
    const expectHeaderOnContentEdges = async (
        left: number,
        right: number,
        switchPlace: "end" | "centre",
    ) => {
        const header = await box("coach-page-header");
        const title = await box("coach-page-title");
        const sectionSwitch = await box("coach-section-switch");
        near(header.x, left);
        near(header.x + header.width, right);
        near(title.x, left);
        if (switchPlace === "end") {
            near(sectionSwitch.x + sectionSwitch.width, right);
        } else {
            near(sectionSwitch.x + sectionSwitch.width / 2, (left + right) / 2);
        }
    };

    const gamesTabs = page.locator('[data-coach-pinned="tabs"]');
    const cards = {
        insights: [page.getByTestId("coach-insights-card")],
        games: [page.getByTestId("coach-reviewed-games-card")],
        setup: [
            page.getByTestId("coach-your-games-card"),
            page.getByTestId("coach-lookups-card"),
            page.getByTestId("coach-write-access-card"),
            page.getByTestId("coach-review-status-text"),
        ],
    };
    // The narrow page shows one tab's cards in the reading column, under the tabs.
    const expectTabs = async (shown: keyof typeof cards) => {
        await expect(gamesTabs.getByRole("tab")).toHaveCount(3);
        for (const [view, group] of Object.entries(cards)) {
            for (const card of group) await expect(card).toBeVisible({ visible: view === shown });
        }
        const card = (await cards[shown][0].boundingBox())!;
        const bar = (await gamesTabs.getByRole("tablist").boundingBox())!;
        near(bar.x, card.x);
        expect(bar.x + bar.width).toBeLessThan(card.x + card.width);
        expect(card.y).toBeGreaterThanOrEqual(bar.y + bar.height);
        // At most 60rem less the page's 1rem padding each side.
        expect(card.width).toBeLessThanOrEqual(58 * rem + 1);
        await expectHeaderOnContentEdges(card.x, card.x + card.width, "end");
    };

    // 1. Wide window, no side panel: the setup cards sit in a narrow column left of Insights.
    expect((await box("coach-page-frame")).width).toBeGreaterThanOrEqual(82 * rem);
    const setup = await box("coach-games-setup");
    const main = await box("coach-games-main");
    near(setup.y, main.y);
    expect(setup.x + setup.width).toBeLessThan(main.x);
    near(setup.width, 22 * rem);
    expect(main.width).toBeGreaterThan(58 * rem);
    await expect(gamesTabs).toBeHidden();
    // The page context reads this to tell the Coach that every card shows (`isGamesTabBarShown`).
    await expect(gamesTabs).toHaveCSS("display", "none");
    for (const card of ["coach-insights-card", "coach-reviewed-games-card"]) {
        const cardBox = await box(card);
        near(cardBox.x, main.x);
        near(cardBox.width, main.width);
    }
    await expectHeaderOnContentEdges(setup.x, main.x + main.width, "centre");
    // Insights keeps its own two-column arrangement in the right column.
    const kinds = page.getByRole("heading", { name: "Mistakes per game by kind", exact: true });
    const time = page.getByRole("heading", { name: "Time management", exact: true });
    const kindsBox = (await kinds.boundingBox())!;
    const timeBox = (await time.boundingBox())!;
    near(kindsBox.y, timeBox.y);
    expect(kindsBox.x).toBeLessThan(timeBox.x);
    await assertNoHorizontalOverflow();

    // A very wide window: the page stops at its 100rem maximum and stays centred, so the header
    // and the columns end 1rem inside it.
    await page.setViewportSize({ width: 1920, height: 1000 });
    await expect
        .poll(async () => (await box("coach-page-header")).width)
        .toBeLessThanOrEqual(98 * rem + 1.5);
    const veryWideHeader = await box("coach-page-header");
    near(veryWideHeader.width, 98 * rem);
    const veryWideFrame = await box("coach-page-frame");
    near(
        veryWideHeader.x - veryWideFrame.x,
        veryWideFrame.x + veryWideFrame.width - (veryWideHeader.x + veryWideHeader.width),
    );
    await page.setViewportSize({ width: 1600, height: 1000 });
    await expect.poll(async () => (await box("coach-games-setup")).x).toBeCloseTo(setup.x, 0);

    // 2. Same window with the Coach's side panel open: the page is narrower than the switch, so it
    // gets tabs although the window has not changed.
    const askCoach = page.getByRole("button", { name: "Ask the Coach", exact: true });
    await askCoach.click();
    const panel = page.getByTestId("coach-dock");
    await expect(panel).toBeVisible();
    await expect(panel).not.toHaveAttribute("data-overlay", "true");
    // The switch reads the frame, the width the page has beside the panel.
    const frameWidth = (await box("coach-page-frame")).width;
    expect(frameWidth).toBeLessThan(82 * rem);
    await expectTabs("insights");
    await assertNoHorizontalOverflow();
    await showGamesTab(page, "setup");
    await expectTabs("setup");

    // Closing the panel gives the page its width back, and the two columns return with every card.
    await askCoach.click();
    await expect(panel).toBeHidden();
    await expect
        .poll(async () => Math.abs((await box("coach-games-main")).y - setup.y))
        .toBeLessThan(1.5);
    await expect(gamesTabs).toBeHidden();
    for (const card of Object.values(cards).flat()) await expect(card).toBeVisible();

    // 3. Narrow window: tabs again, on the one chosen last; the Setup tab says that the automatic
    // review needs the player (no engine is installed here).
    await page.setViewportSize({ width: 1200, height: 1000 });
    await expectTabs("setup");
    await expect(page.getByTestId("coach-games-tab-setup")).toHaveAccessibleName(
        "Setup The automatic review needs your attention",
    );
    await showGamesTab(page, "games");
    await expectTabs("games");
    await showGamesTab(page, "insights");
    await expectTabs("insights");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-games-tabs.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // The Notebook and Training keep the reading column on the wide window, and the section switch
    // stays where it was on "My games", so switching back and forth needs no mouse movement.
    await page.setViewportSize({ width: 1600, height: 1000 });
    await expect
        .poll(async () => Math.abs((await box("coach-games-main")).y - setup.y))
        .toBeLessThan(1.5);
    const wideSwitch = await box("coach-section-switch");
    for (const section of ["Profile", "Notebook", "Training", "My games"]) {
        await page.getByTestId("coach-section-switch").getByText(section, { exact: true }).click();
        await expect(page.getByTestId("coach-page")).toHaveAttribute(
            "data-section",
            { Profile: "profile", Notebook: "notebook", Training: "training", "My games": "games" }[
                section
            ]!,
        );
        const header = await box("coach-page-header");
        if (section !== "My games") {
            expect(header.width).toBeLessThanOrEqual(58 * rem + 1);
        }
        const sectionSwitch = await box("coach-section-switch");
        near(sectionSwitch.x, wideSwitch.x);
        near(sectionSwitch.y, wideSwitch.y);
        near(sectionSwitch.width, wideSwitch.width);
    }
});

test("Coach Insights trend shows a point's values on hover and by keyboard, and Time control takes a combination", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }
    await page.addInitScript(() => {
        localStorage.setItem(
            "own-games-identity",
            JSON.stringify({
                names: ["Felix"],
                sources: [{ kind: "database", fileName: "my-games.db3" }],
            }),
        );
    });
    // Newest first by date, the order the native query returns, so the time axis and the points'
    // dates read as they do with real data.
    const rows = sampleReviewedRows().sort(
        (a, b) => Number(JSON.parse(b.document).dateKey) - Number(JSON.parse(a.document).dateKey),
    );
    await mockScenario({
        commands: {
            review_cache_query_reviewed_window: { result: { rows, cut: false } },
        },
    });
    await page.goto("/");
    await page.getByRole("navigation").getByRole("link", { name: "Coach", exact: true }).click();
    await expect(page.getByTestId("coach-insights-metrics")).toBeVisible();

    const trend = page.getByTestId("coach-insights-trend");
    await trend.scrollIntoViewIfNeeded();
    const tip = page.getByTestId("coach-insights-trend-tip");
    await expect(tip).toHaveCount(0);

    if (testInfo.project.name === "coach-page-dark") {
        const headlineSection = page
            .getByTestId("coach-insights-metrics")
            .locator("section")
            .first();
        await headlineSection.scrollIntoViewIfNeeded();
        await waitForTransitionsSettled(page);
        await expect(headlineSection).toHaveScreenshot("coach-insights-trend-axes.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }

    // Keyboard: focusing the plot shows the newest point; ArrowLeft moves one point back.
    const plotGroup = trend.getByRole("group");
    // Settle the pointer and any tooltip it opened, so Axe never measures a half-faded one.
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await plotGroup.focus();
    await expect(tip).toBeVisible();
    await expect(tip).toContainText("3 games");
    // The newest point's games end on Nov 28 ("Nov 27 – 28, 2026").
    await expect(tip).toContainText("28, 2026");
    await assertAccessible();
    await page.keyboard.press("Home");
    await expect(tip).toContainText("Nov 4");
    await page.keyboard.press("ArrowRight");
    await expect(tip).not.toContainText("Nov 4");
    await expect(tip).toContainText("3 games");
    await plotGroup.blur();
    await expect(tip).toHaveCount(0);

    // Every point is also in a text list, oldest first.
    await expect(trend.locator("ol > li")).toHaveCount(10);

    // Pointer: hovering the plot shows the nearest point with its accuracy, games and dates.
    // The section is scrolled into view first, so its screenshot does not scroll it away from
    // under the pointer.
    const headline = page.getByTestId("coach-insights-metrics").locator("section").first();
    await headline.scrollIntoViewIfNeeded();
    const plot = page.getByTestId("coach-insights-trend-plot");
    const box = await plot.boundingBox();
    if (!box) throw new Error("trend plot has no box");
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height / 2);
    await expect(tip).toBeVisible();
    await expect(tip).toContainText(/\d+\.\d%/);
    await expect(tip).toContainText("games");
    await expect(tip).toContainText("2026");
    await assertNoHorizontalOverflow();
    await waitForTransitionsSettled(page);
    if (testInfo.project.name === "coach-page") {
        await expect(
            page.getByTestId("coach-insights-metrics").locator("section").first(),
        ).toHaveScreenshot("coach-insights-trend-hover.png", {
            // Without the card stylesheet: it unclamps the page scroller, which moves the plot
            // away from under the pointer and ends the hover. The section fits the viewport.
            stylePath: scrollbarFreeScreenshot,
        });
    }
    await page.mouse.move(5, 5);
    await expect(tip).toHaveCount(0);

    // Time control: tick Classical and Rapid, then read the combination in the closed trigger.
    const timeControl = page.getByRole("textbox", { name: "Time control", exact: true });
    await timeControl.click();
    await page.getByRole("option", { name: "Classical", exact: true }).click();
    await page.getByRole("option", { name: "Rapid", exact: true }).click();
    await expect(page.getByRole("option", { name: "Classical", exact: true })).toHaveAttribute(
        "aria-checked",
        "true",
    );
    await expect(timeControl).toHaveValue("Classical, Rapid");
    await assertAccessible();
    // 22 of the 42 sample games are classical or rapid, and all of them fit the last 30.
    await expect(page.getByTestId("coach-insights-metrics")).toContainText(
        "Based on 22 reviewed games",
    );
    await assertNoHorizontalOverflow();
    await waitForTransitionsSettled(page);
    if (testInfo.project.name === "coach-page") {
        await expect(page).toHaveScreenshot("coach-insights-timecontrol-combination.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }

    // Keyboard on the closed trigger: Escape closes, ArrowDown reopens on the first ticked option
    // (Classical), and Enter unticks it.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await timeControl.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(timeControl).toHaveValue("Rapid");
    await expect(page.getByTestId("coach-insights-metrics")).toContainText(
        "Based on 11 reviewed games",
    );
});

test("Coach page shows reviewing status with players, date, progress, and header activity mark", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "Reviewing-state snapshot is pinned in the desktop light project",
    );

    const dbHandle = { id: { id: "db-own-1" }, kind: "database" };
    const sampleGame = {
        id: 1,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        event: "Club Rapid",
        event_id: 1,
        site: "Local",
        site_id: 1,
        date: "2026.11.27",
        time: "18:30:00",
        round: "1",
        white: "Felix",
        white_id: 1,
        white_elo: null,
        black: "Elena",
        black_id: 2,
        black_elo: null,
        result: "1-0",
        time_control: "600+5",
        eco: "C20",
        ply_count: 14,
        moves: "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 1-0",
    };
    const contentId = await gameContentId(sampleGame);

    await page.addInitScript(() => {
        localStorage.setItem(
            "own-games-identity",
            JSON.stringify({
                names: ["Felix"],
                sources: [{ kind: "database", fileName: "my-games.db3" }],
            }),
        );
        localStorage.setItem(
            "engines",
            JSON.stringify({
                version: 1,
                value: [
                    {
                        type: "local",
                        id: "sf-local",
                        name: "Stockfish 17",
                        version: "17",
                        handle: { id: { id: "eng-sf-1" }, kind: "engine" },
                        filename: "stockfish",
                        loaded: true,
                    },
                ],
                receipts: {},
            }),
        );
    });

    await mockScenario({
        commands: {
            list_workspace_databases: {
                result: {
                    entries: [
                        {
                            handle: dbHandle,
                            filename: "my-games.db3",
                            availability: "available",
                        },
                    ],
                    unread: [],
                },
            },
            get_db_info: {
                result: {
                    status: "ready",
                    filename: "my-games.db3",
                    title: "My Games",
                    description: "",
                    player_count: 2,
                    event_count: 1,
                    game_count: 1,
                    storage_size: 1024,
                    indexed: true,
                },
            },
            get_games: {
                result: { data: [sampleGame], count: 1 },
            },
            get_db_game: {
                hold: true,
            },
            review_cache_reconcile_source: {
                result: {
                    pending: [{ contentId, priorFailedAttempts: 0, reason: "review" }],
                    counts: { reviewed: 0, failed: 0 },
                },
            },
            prepare_analysis: {
                result: "bg-review-op-1",
            },
            analyze_game: {
                hold: true,
            },
        },
    });

    await page.goto("/");

    const nav = page.getByRole("navigation");
    const coachLink = nav.getByRole("link", { name: /^Coach/ });
    await coachLink.click();
    await expect(page).toHaveURL(/\/coach$/);

    // Opening /coach starts the driver immediately; it reaches "reviewing" and holds on analyze_game.
    await expect(page.getByTestId("coach-review-status-text")).toContainText(
        "Reviewing Felix – Elena · 2026.11.27 (1/1)",
    );
    await expect(page.getByTestId("coach-review-activity-mark")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-reviewing.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("Coach Notebook section shows populated principles with focus and groups, and remembers section across navigation", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    const entries = [
        {
            id: "p-focus-1",
            kind: "principle",
            title: "Check forcing moves before quiet ones",
            body: "Scan **checks**, **captures**, and *threats* on every critical turn.\n\n- Look at your opponent's replies first.\n- Double-check undefended pieces.",
            group: "Calculation",
            source: "Coach session",
            inFocus: true,
            archived: false,
            positionFen: null,
            orientation: null,
            lineSan: [],
            createdAt: 1700000001000,
            updatedAt: 1700000005000,
        },
        {
            id: "p-ungrouped-1",
            kind: "principle",
            title: "Keep pawns on opposite colors to a bad bishop",
            body: "Fix the opponent's pawns on the color of their remaining bishop.",
            group: null,
            source: null,
            inFocus: false,
            archived: false,
            positionFen: null,
            orientation: null,
            lineSan: [],
            createdAt: 1700000002000,
            updatedAt: 1700000004000,
        },
        {
            id: "p-endgame-1",
            kind: "principle",
            title: "Activate the king early in rook endgames",
            body: "1. Centralize the king.\n2. Place the rook behind passed pawns.",
            group: "Endgame",
            source: "Dvoretsky",
            inFocus: false,
            archived: false,
            positionFen: null,
            orientation: null,
            lineSan: [],
            createdAt: 1700000003000,
            updatedAt: 1700000003000,
        },
    ];

    await mockScenario({
        commands: {
            notebook_list_entries: {
                result: {
                    entries,
                    total: entries.length,
                    counts: {
                        principles: 3,
                        lessons: 2,
                        notes: 1,
                        coachNotes: 0,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 1,
                    groups: ["Calculation", "Endgame"],
                    latestBackupDate: "2026-11-28",
                },
            },
        },
    });

    await page.goto("/coach?section=notebook");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }

    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page.getByTestId("coach-notebook-section")).toBeVisible();
    await expect(page.getByTestId("notebook-focus-section")).toHaveCount(0);
    await expect(page.getByTestId("notebook-entry-card-p-focus-1")).toBeVisible();
    await expect(page.getByTestId("notebook-focus-badge-p-focus-1")).toBeVisible();
    await expect(page.getByTestId("notebook-group-ungrouped")).toBeVisible();
    await expect(page.getByTestId("notebook-group-Endgame")).toBeVisible();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-notebook.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Navigate away and back to /coach without query param: Notebook section is remembered.
    const nav = page.getByRole("navigation");
    await nav.getByRole("link", { name: "Library", exact: true }).click();
    await expect(page).toHaveURL(/\/library$/);
    await nav.getByRole("link", { name: "Coach", exact: true }).click();
    await expect(page).toHaveURL(/\/coach$/);
    await expect(page.getByTestId("coach-notebook-section")).toBeVisible();
});

test("Coach Notebook empty state explains the three kinds", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "Empty notebook snapshot is pinned in the desktop light project",
    );

    await mockScenario({});
    await page.goto("/coach?section=notebook");

    await expect(page.getByTestId("notebook-empty")).toBeVisible();
    await expect(page.getByTestId("notebook-empty")).toContainText("Principles");
    await expect(page.getByTestId("notebook-empty")).toContainText("Lessons");
    await expect(page.getByTestId("notebook-empty")).toContainText("Notes");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-notebook-empty.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("Coach Notebook explains the shown kind under the tabs, in tab tooltips and in an empty tab", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "Empty Lessons tab snapshot is pinned in the desktop light project",
    );

    await mockScenario({
        commands: {
            notebook_list_entries: {
                result: {
                    entries: [],
                    total: 0,
                    counts: {
                        principles: 2,
                        lessons: 0,
                        notes: 1,
                        coachNotes: 0,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 0,
                    groups: [],
                    latestBackupDate: null,
                },
            },
        },
    });

    await page.goto("/coach?section=notebook&kind=lesson");

    const lessonDescription =
        "What you learned from one position, with an optional line and what to remember; it opens on the board.";
    await expect(page.getByTestId("notebook-kind-description-lesson")).toBeVisible();
    await expect(page.getByTestId("notebook-kind-description-lesson")).toHaveText(
        lessonDescription,
    );
    await expect(page.getByTestId("notebook-kind-description-principle")).toBeHidden();
    await expect(page.getByTestId("notebook-tab-principle")).toHaveAccessibleDescription(
        "A rule you hold your own play to; put a few in focus to rate them kept or broken in each game note.",
    );

    const emptyCard = page.getByTestId("notebook-empty-kind");
    await expect(emptyCard).toContainText("No lessons yet.");
    await expect(emptyCard).toContainText(lessonDescription);
    await expect(emptyCard).toContainText(
        "On an analysis board, choose More actions → Save position to notebook… to save the position as a lesson.",
    );

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-notebook-empty-lessons.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Every description shares one grid cell; the hidden ones keep their height, so the search
    // row stays where it is whichever tab is shown.
    const principleLine = page.getByTestId("notebook-kind-description-principle");
    expect(await principleLine.evaluate((element) => getComputedStyle(element).visibility)).toBe(
        "hidden",
    );
    expect((await principleLine.boundingBox())?.height ?? 0).toBeGreaterThan(0);
    const searchTop = async () =>
        (await page.getByTestId("notebook-search-input").boundingBox())?.y ?? Number.NaN;
    const lessonSearchTop = await searchTop();
    for (const kind of ["principle", "note", "gameNote", "lesson"] as const) {
        await page.getByTestId(`notebook-tab-${kind}`).click();
        await expect(page.getByTestId(`notebook-kind-description-${kind}`)).toBeVisible();
        expect(await searchTop()).toBe(lessonSearchTop);
    }

    // The New entry dialog describes the chosen kind and follows the choice.
    await page.getByTestId("notebook-new-button").click();
    const dialog = page.getByTestId("notebook-entry-dialog");
    await expect(dialog.getByTestId("notebook-dialog-kind-description-lesson")).toBeVisible();
    await dialog.getByText("Note", { exact: true }).click();
    await expect(dialog.getByTestId("notebook-dialog-kind-description-note")).toBeVisible();
    await expect(dialog.getByTestId("notebook-dialog-kind-description-lesson")).toBeHidden();
    await expect(dialog.getByRole("radiogroup")).toHaveAccessibleDescription(
        "Everything else as free text, such as tournament reflections, reminders or thoughts on your training.",
    );
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(dialog).toHaveScreenshot("coach-notebook-entry-dialog-note.png");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Hovering a tab shows its description, so the kinds can be compared without switching.
    await page.getByTestId("notebook-tab-principle").hover();
    await expect(
        page.getByRole("tooltip", {
            name: "A rule you hold your own play to; put a few in focus to rate them kept or broken in each game note.",
            exact: true,
        }),
    ).toBeVisible();
    await page.mouse.move(10, 10);
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    // The tooltip opens by keyboard focus too.
    await page.getByTestId("notebook-tab-lesson").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("notebook-tab-note")).toBeFocused();
    await expect(
        page.getByRole("tooltip", {
            name: "Everything else as free text, such as tournament reflections, reminders or thoughts on your training.",
            exact: true,
        }),
    ).toBeVisible();
    await expect(page.getByRole("tooltip")).toHaveCount(1);
});

test("Coach Notebook lessons tab renders board preview with move-numbered line and opens on analysis board", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    const lessons = [
        {
            id: "l-1",
            kind: "lesson",
            title: "Lucena bridge maneuver",
            body: "Build the bridge on the **fourth rank** to shield the king from rook checks.",
            group: "Endgame",
            source: "Felix – Elena, Club Rapid 2026",
            inFocus: false,
            archived: false,
            positionFen: "1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 42",
            orientation: "white",
            lineSan: ["Rd1+", "Ke7", "Rd4"],
            createdAt: 1700000010000,
            updatedAt: 1700000015000,
        },
        {
            id: "l-2",
            kind: "lesson",
            title: "Sicilian counterplay on the c-file",
            body: "Look for **...Rxc3** exchanges when the white king stays in the center.",
            group: "Middlegame",
            source: null,
            inFocus: false,
            archived: false,
            positionFen: "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15",
            orientation: "black",
            lineSan: ["Bd7", "a3", "Rc8"],
            createdAt: 1700000011000,
            updatedAt: 1700000012000,
        },
        {
            // A picture kept with the lesson before any position: the card shows the picture.
            id: "l-3",
            kind: "lesson",
            title: "Rook ending from the course",
            body: "Set this up later.",
            group: "Endgame",
            source: null,
            inFocus: false,
            archived: false,
            positionFen: null,
            orientation: null,
            lineSan: [],
            createdAt: 1700000009000,
            updatedAt: 1700000009000,
            pictureId: "c".repeat(64),
            whenToUse: null,
        },
    ];

    await mockScenario({
        commands: {
            scoresheet_read_photos: { result: [{ status: "ok", dataUrl: BOARD_PICTURE }] },
            notebook_list_entries: {
                result: {
                    entries: lessons,
                    total: lessons.length,
                    counts: {
                        principles: 3,
                        lessons: 3,
                        notes: 1,
                        coachNotes: 0,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 1,
                    groups: ["Endgame", "Middlegame"],
                    latestBackupDate: "2026-11-28",
                },
            },
        },
    });

    await page.goto("/coach?section=notebook&kind=lesson");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }

    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page.getByTestId("coach-notebook-section")).toBeVisible();
    await expect(page.getByTestId("notebook-entry-card-l-1")).toBeVisible();
    await expect(page.getByTestId("notebook-lesson-line-l-1")).toHaveText("42. ♖d1+ ♔e7 43. ♖d4");
    await expect(page.getByTestId("notebook-lesson-line-l-2")).toHaveText("15... ♗d7 16. a3 ♖c8");
    // The card reads its picture once it is in view (below the fold on narrow windows).
    await page.getByTestId("notebook-lesson-picture-l-3").scrollIntoViewIfNeeded();
    const cardPicture = page.getByTestId("notebook-lesson-picture-thumbnail-l-3").locator("img");
    await expect(cardPicture).toBeVisible();
    expect(
        await cardPicture.evaluate((image: HTMLImageElement) => image.naturalWidth),
    ).toBeGreaterThan(0);
    // Back to the top for the page capture; the card keeps its read picture while mounted.
    await page.getByTestId("coach-notebook-section").evaluate((element) => {
        for (let node: Element | null = element; node; node = node.parentElement) {
            node.scrollTop = 0;
        }
        window.scrollTo(0, 0);
    });

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-notebook-lessons.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Opening a lesson creates an analysis tab at that position.
    if (testInfo.project.name === "coach-page") {
        await page.getByTestId("notebook-open-lesson-l-1").click();
        await expect(page).toHaveURL(/\/$/);
        await expect(page.getByTestId("coach-notebook-section")).toHaveCount(0);
        await expect(page.getByRole("tab", { name: "Lucena bridge maneuver" })).toBeVisible();
        await expect(page.locator("cg-board")).toBeVisible();
    }
});

test("Coach keeps its header and tabs in sight while a long Notebook scrolls", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }
    const entriesOf = (kind: "lesson" | "note", title: string) =>
        Array.from({ length: 24 }, (_, index) => ({
            id: `${kind}-${index + 1}`,
            kind,
            title: `${title} ${index + 1}`,
            body: "Build the bridge on the **fourth rank** to shield the king from rook checks.",
            group: null,
            source: null,
            inFocus: false,
            archived: false,
            // A board's pieces have layers of their own, which must pass under the pinned rows.
            positionFen: kind === "lesson" ? "1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 42" : null,
            orientation: kind === "lesson" ? "white" : null,
            lineSan: [],
            createdAt: 1700000000000 - index,
            updatedAt: 1700000000000 - index,
        }));
    const entries = [...entriesOf("lesson", "Lesson"), ...entriesOf("note", "Note")];
    await mockScenario({
        commands: {
            notebook_get_player_profile: { result: { fields: [] } },
            notebook_list_entries: {
                result: {
                    entries,
                    total: entries.length,
                    counts: {
                        principles: 0,
                        lessons: 24,
                        notes: 24,
                        coachNotes: 0,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 0,
                    groups: [],
                    latestBackupDate: null,
                },
            },
        },
    });
    await page.goto("/coach?section=notebook&kind=lesson");
    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }
    await expect(page.getByTestId("notebook-entry-card-lesson-24")).toBeAttached();

    const frame = page.getByTestId("coach-page-frame");
    const header = page.getByTestId("coach-page-header");
    const switchControl = page.getByTestId("coach-section-switch");
    const tabs = page.locator('[data-coach-pinned="tabs"]');
    const scrollTop = () => frame.evaluate((element) => element.scrollTop);
    const scrollTo = async (top: number) => {
        await frame.evaluate((element, value) => {
            element.scrollTop = value;
        }, top);
    };
    const tabsTop = async () => (await tabs.boundingBox())!.y - (await frame.boundingBox())!.y;

    await scrollTo(1200);
    if (testInfo.project.name === "coach-page-320") {
        // The header wraps here, so only the tabs stay.
        await expect(switchControl).not.toBeInViewport();
        expect(await tabsTop()).toBeCloseTo(0, 0);
    } else {
        await expect(switchControl).toBeInViewport({ ratio: 0.99 });
        const headerBox = (await header.boundingBox())!;
        const tabsBox = (await tabs.boundingBox())!;
        // No gap between the rows through which a card would show.
        expect(tabsBox.y).toBeLessThanOrEqual(headerBox.y + headerBox.height);
        expect(tabsBox.y + tabsBox.height).toBeGreaterThan(headerBox.y + headerBox.height);
    }
    await expect(page.getByTestId("notebook-tab-lesson")).toBeInViewport({ ratio: 0.99 });
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await expect(page).toHaveScreenshot("coach-notebook-scrolled.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // A control scrolled into view stops below the rows, and focusing a pinned tab moves nothing.
    const cardButton = page.getByTestId("notebook-entry-card-lesson-5").getByRole("button").first();
    await cardButton.evaluate((element) => element.scrollIntoView({ block: "start" }));
    const pinnedTabs = (await tabs.boundingBox())!;
    expect((await cardButton.boundingBox())!.y).toBeGreaterThanOrEqual(
        pinnedTabs.y + pinnedTabs.height - 1,
    );
    const beforeFocus = await scrollTop();
    await page.getByTestId("notebook-tab-lesson").focus();
    expect(await scrollTop()).toBe(beforeFocus);

    // Another tab and another section start at their beginning.
    await scrollTo(1200);
    await page.getByTestId("notebook-tab-note").click();
    await expect(page.getByTestId("notebook-tab-note")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("notebook-entry-card-note-24")).toBeAttached();
    expect(await scrollTop()).toBe(0);
    if (testInfo.project.name !== "coach-page-320") {
        await scrollTo(1200);
        await switchControl.getByText("My games", { exact: true }).click();
        // "My games" has tabs only on a page too narrow for its two columns.
        await expect(tabs).toBeVisible({ visible: testInfo.project.name === "coach-page-scaled" });
        expect(await scrollTop()).toBe(0);
        await switchControl.getByText("Notebook", { exact: true }).click();
        await expect(page.getByTestId("notebook-entry-card-note-24")).toBeAttached();

        // Longer labels can wrap the header without resizing the page: the tabs follow below it,
        // half a rem under its lower strip.
        await scrollTo(1200);
        const oneLine = (await header.boundingBox())!.height;
        const wrapped = await page.addStyleTag({
            content: '[data-testid="coach-section-switch"] { min-width: 100%; }',
        });
        await header.evaluate((element) => {
            element.style.display = "flex";
        });
        await expect
            .poll(async () => (await header.boundingBox())!.height)
            .toBeGreaterThan(oneLine);
        const wrappedBox = (await header.boundingBox())!;
        await expect
            .poll(async () => {
                const box = (await tabs.boundingBox())!;
                return box.y - (wrappedBox.y + wrappedBox.height);
            })
            .toBeCloseTo(testInfo.project.name === "coach-page-scaled" ? -16 : -8, 0);
        await wrapped.evaluate((element: HTMLStyleElement) => element.remove());
    }

    // Every section with tabs pins them: in a window just high enough for that, all of them scroll.
    await scrollTo(0);
    const fullWindow = page.viewportSize()!;
    if (testInfo.project.name !== "coach-page-scaled") {
        await page.setViewportSize({ width: fullWindow.width, height: 440 });
    }
    const rem = await page.evaluate(() =>
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    for (const section of ["Profile", "Training", "Notebook"]) {
        await switchControl.getByText(section, { exact: true }).click();
        await expect(tabs).toHaveCount(1);
        const tablist = tabs.getByRole("tablist");
        await expect(tablist).toBeVisible();
        // One height in every section, with or without counts.
        const heights = await tablist
            .getByRole("tab")
            .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
        for (const height of heights) {
            expect(height).toBeCloseTo(
                (testInfo.project.name === "coach-page-320" ? 2 : 2.25) * rem,
                0,
            );
        }
        await expect
            .poll(async () => {
                await scrollTo(10_000);
                return scrollTop();
            })
            .toBeGreaterThan(150);
        await expect(tablist).toBeInViewport({ ratio: 0.99 });
        await scrollTo(0);
    }
    await page.setViewportSize(fullWindow);
    await expect(page.getByTestId("notebook-entry-card-note-24")).toBeAttached();

    // A window too low to give up the space pins nothing.
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 320 });
    await scrollTo(1200);
    await expect(page.getByTestId("notebook-tab-note")).not.toBeInViewport();
    await expect(switchControl).not.toBeInViewport();
});

test("Analysis board More menu opens Save position to notebook dialog prefilled and links to lessons", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "Board save-lesson dialog snapshot is pinned in the desktop light project",
    );

    await mockScenario({
        commands: {
            notebook_list_entries: {
                result: {
                    entries: [],
                    total: 0,
                    counts: {
                        principles: 0,
                        lessons: 1,
                        notes: 0,
                        coachNotes: 0,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 0,
                    groups: ["Opening", "Endgame"],
                    latestBackupDate: null,
                },
            },
            notebook_create_entry: {
                result: {
                    id: "lesson-from-board",
                    kind: "lesson",
                    title: "Starting position study",
                    body: "",
                    group: "Opening",
                    source: null,
                    inFocus: false,
                    archived: false,
                    positionFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                    orientation: "white",
                    lineSan: [],
                    createdAt: 1700000020000,
                    updatedAt: 1700000020000,
                },
            },
        },
    });

    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expect(page.locator("cg-board")).toBeVisible();

    await page.getByRole("button", { name: "More actions", exact: true }).click();
    const moreMenu = page.getByRole("menu", { name: "More actions", exact: true });
    await expect(moreMenu).toBeVisible();
    await moreMenu
        .getByRole("menuitem", { name: "Save position to notebook…", exact: true })
        .click();

    const dialog = page.getByRole("dialog", { name: "Save position to notebook", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("notebook-dialog-board-preview")).toBeVisible();
    await expect(dialog.getByTestId("notebook-dialog-position")).toHaveValue(
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    );

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(dialog).toHaveScreenshot("board-save-lesson-dialog.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await dialog.getByTestId("notebook-dialog-title").fill("Starting position study");
    await dialog.getByTestId("notebook-dialog-save").click();
    await expect(dialog).toHaveCount(0);

    const openLink = page.getByTestId("notebook-saved-open-link");
    await expect(openLink).toBeVisible();
    await openLink.click();
    await expect(page).toHaveURL(/\/coach\?section=notebook&kind=lesson$/);
    await expect(page.getByTestId("notebook-tab-lesson")).toHaveAttribute("aria-selected", "true");
});

test("Analysis board More menu opens Game note dialog with principles and takeaways", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    await mockScenario({
        commands: {
            notebook_list_entries: {
                result: {
                    entries: [
                        {
                            id: "p-focus-1",
                            kind: "principle",
                            title: "Check candidate moves before moving",
                            body: "",
                            group: null,
                            source: null,
                            inFocus: true,
                            archived: false,
                            positionFen: null,
                            orientation: null,
                            lineSan: [],
                            createdAt: 1700000000000,
                            updatedAt: 1700000000000,
                        },
                    ],
                    total: 1,
                    counts: {
                        principles: 1,
                        lessons: 0,
                        notes: 0,
                        coachNotes: 0,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 1,
                    groups: [],
                    latestBackupDate: null,
                },
            },
            notebook_get_game_note: {
                result: {
                    analysisKey: "a".repeat(64),
                    white: "?",
                    black: "?",
                    date: "",
                    dateKey: null,
                    result: "*",
                    event: "",
                    mainlinePlies: 1,
                    startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                    orientation: "white",
                    mainlineSan: ["e4"],
                    conclusion: "Took control of the center cleanly.",
                    principleMarks: [
                        {
                            principleId: "p-focus-1",
                            principleTitle: "Check candidate moves before moving",
                            kept: true,
                        },
                    ],
                    takeaways: [
                        {
                            id: "tk-1",
                            movesBefore: 0,
                            positionFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                            moveSan: "e4",
                            moveLabel: "1. e4",
                            categoryId: "cat-3",
                            text: "Double-check tactical replies before pushing.",
                        },
                    ],
                    createdAt: 1700000000000,
                    updatedAt: 1700000000000,
                },
            },
        },
    });

    await page.goto("/");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }

    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const board = page.locator("cg-board");
    await expect(board).toBeVisible();

    // Play 1. e4 on the board so the game has a mainline move.
    const box = await board.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + (box!.width * 4.5) / 8, box!.y + (box!.height * 6.5) / 8);
    await page.mouse.click(box!.x + (box!.width * 4.5) / 8, box!.y + (box!.height * 4.5) / 8);

    await page.getByRole("button", { name: "More actions", exact: true }).click();
    const moreMenu = page.getByRole("menu", { name: "More actions", exact: true });
    await expect(moreMenu).toBeVisible();
    await moreMenu.getByRole("menuitem", { name: "Game note…", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "Game note", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("game-note-conclusion")).toHaveValue(
        "Took control of the center cleanly.",
    );
    await expect(dialog.getByTestId("game-note-principle-p-focus-1")).toBeVisible();
    await expect(dialog.getByTestId("game-note-takeaway-0")).toBeVisible();

    // One heading level for the three sections, Kept marked in its colour once chosen.
    await expect(dialog.getByRole("heading", { level: 3 })).toHaveText([
        "Conclusion",
        "Principles in focus",
        "Takeaways",
    ]);
    await expect(dialog.getByTestId("game-note-principle-control-p-focus-1")).toHaveAttribute(
        "data-rating",
        "kept",
    );
    await expect(dialog.getByRole("textbox", { name: "Conclusion" })).toBeVisible();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(dialog).toHaveScreenshot("board-game-note-dialog.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    if (testInfo.project.name === "coach-page" || testInfo.project.name === "coach-page-dark") {
        // On a wide window the dialog is wider than a form dialog, the conclusion has room for
        // several lines, and the board stays in view beside it: takeaways refer to its moves.
        await page.setViewportSize({ width: 1600, height: 1000 });
        await waitForTransitionsSettled(page);
        const dialogBox = (await dialog.boundingBox())!;
        expect(dialogBox.width).toBeGreaterThan(700);
        const boardBox = (await board.boundingBox())!;
        expect(boardBox.x).toBeLessThan(dialogBox.x);
        const conclusionBox = (await dialog.getByTestId("game-note-conclusion").boundingBox())!;
        expect(conclusionBox.height).toBeGreaterThan(90);
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await expect(page).toHaveScreenshot("board-game-note-dialog-wide.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }

    // The chosen rating takes its colour: Kept and Broken tint the chosen segment differently,
    // and Not rated keeps the neutral look.
    const rating = dialog.getByTestId("game-note-principle-control-p-focus-1");
    const indicatorTint = () =>
        rating
            .locator(".mantine-SegmentedControl-indicator")
            .evaluate((element) => getComputedStyle(element).backgroundColor);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    const keptTint = await indicatorTint();
    await rating.getByText("Broken", { exact: true }).click();
    await expect(rating).toHaveAttribute("data-rating", "broken");
    await waitForTransitionsSettled(page);
    const brokenTint = await indicatorTint();
    await assertAccessible();
    await rating.getByText("Not rated", { exact: true }).click();
    await expect(rating).toHaveAttribute("data-rating", "none");
    await waitForTransitionsSettled(page);
    const neutralTint = await indicatorTint();
    expect(new Set([keptTint, brokenTint, neutralTint]).size).toBe(3);
    await assertAccessible();
});

test("a refused game note save and the question about unsaved text are in view with two takeaways (f-20261229-47)", async ({
    page,
    mockScenario,
    assertAccessible,
}, testInfo) => {
    test.skip(testInfo.project.name !== "coach-page", "One laptop-sized window");
    await page.setViewportSize({ width: 1366, height: 768 });
    await mockScenario({ commands: { notebook_save_game_note: { error: "conflict" } } });
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const box = (await page.locator("cg-board").boundingBox())!;
    await page.mouse.click(box.x + (box.width * 4.5) / 8, box.y + (box.height * 6.5) / 8);
    await page.mouse.click(box.x + (box.width * 4.5) / 8, box.y + (box.height * 4.5) / 8);
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Game note…", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "Game note", exact: true });
    await dialog.getByTestId("game-note-conclusion").fill("Mine");
    for (const index of [0, 1]) {
        await dialog.getByTestId("game-note-add-takeaway").click();
        await dialog.getByTestId(`game-note-takeaway-text-${index}`).fill(`Takeaway ${index}`);
    }
    const save = dialog.getByTestId("game-note-save");
    await save.click();
    await expect(dialog.getByTestId("game-note-submit-error")).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await waitForTransitionsSettled(page);
    await page.screenshot({ path: testInfo.outputPath("refused-save.png") });

    const question = page.getByRole("dialog", { name: "Discard unsaved changes?", exact: true });
    await page.keyboard.press("Escape");
    await expect(question.getByRole("button", { name: "Discard", exact: true })).toBeInViewport({
        ratio: 1,
    });
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await page.screenshot({ path: testInfo.outputPath("discard-question.png") });
    await page.keyboard.press("Escape");
    await expect(question).toBeHidden();
    await expect(dialog.getByTestId("game-note-takeaway-text-1")).toHaveValue("Takeaway 1");
});

test("Coach Notebook menu shows Export as Markdown and the latest backup date", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "Notebook menu snapshot is pinned in the desktop light project",
    );

    await mockScenario({
        commands: {
            notebook_list_entries: {
                result: {
                    entries: [],
                    total: 0,
                    counts: {
                        principles: 0,
                        lessons: 0,
                        notes: 0,
                        coachNotes: 0,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 0,
                    groups: [],
                    latestBackupDate: "2026-11-28",
                },
            },
        },
    });

    await page.goto("/coach?section=notebook");
    await expect(page.getByTestId("notebook-menu-trigger")).toBeVisible();
    await assertAccessible();

    await page.getByTestId("notebook-menu-trigger").click();
    const dropdown = page.getByTestId("notebook-menu-dropdown");
    await expect(dropdown).toBeVisible();
    await expect(page.getByTestId("notebook-menu-export")).toHaveText("Export as Markdown…");
    await expect(page.getByTestId("notebook-menu-backup-date")).toContainText("Latest backup:");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();

    await expect(page).toHaveScreenshot("coach-notebook-menu.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("Coach Notebook damaged state offers backup restore and start empty", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    await mockScenario({
        commands: {
            notebook_list_entries: {
                error: "damaged",
            },
            notebook_damaged_status: {
                result: {
                    restorableBackupDate: "2026-11-27",
                },
            },
        },
    });

    await page.goto("/coach?section=notebook");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }

    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page.getByTestId("notebook-store-damaged")).toBeVisible();
    await expect(page.getByTestId("notebook-recover-restore")).toContainText(
        "Restore the backup from",
    );
    await expect(page.getByTestId("notebook-recover-empty")).toHaveText("Start an empty notebook");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-notebook-damaged.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("Coach Notebook Game notes tab renders the mistake tally and collapsible game note cards", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    const key1 = "1".repeat(64);
    const key2 = "2".repeat(64);
    const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

    await mockScenario({
        commands: {
            notebook_list_game_notes: {
                result: {
                    notes: [
                        {
                            analysisKey: key1,
                            white: "Felix",
                            black: "Elena",
                            date: "2026.11.28",
                            dateKey: "20261128",
                            result: "1-0",
                            event: "Club Rapid",
                            mainlinePlies: 2,
                            startFen,
                            orientation: "white",
                            mainlineSan: ["e4", "e5"],
                            conclusion: "Controlled the center and converted cleanly.",
                            principleMarks: [
                                {
                                    principleId: "p-focus-1",
                                    principleTitle: "Check forcing moves before quiet ones",
                                    kept: true,
                                },
                                {
                                    principleId: "p-focus-2",
                                    principleTitle: "Take decisions quicker.",
                                    kept: false,
                                },
                            ],
                            takeaways: [
                                {
                                    id: "tk-1",
                                    movesBefore: 1,
                                    positionFen: afterE4,
                                    moveSan: "e5",
                                    moveLabel: "1... e5",
                                    categoryId: "cat-3",
                                    text: "Verify tactical replies before advancing.",
                                },
                            ],
                            createdAt: 1700000001000,
                            updatedAt: 1700000005000,
                        },
                        {
                            analysisKey: key2,
                            white: "Marcus",
                            black: "Felix",
                            date: "2026.11.25",
                            dateKey: "20261125",
                            result: "0-1",
                            event: "League Round 4",
                            mainlinePlies: 2,
                            startFen,
                            orientation: "black",
                            mainlineSan: ["d4", "d5"],
                            conclusion:
                                "Active rook endgame saved the full point. I defended a worse middlegame for a long time, found counterplay on the queenside once the queens came off, and used the clock better than in my last games. The rook went behind the passed pawn at the right moment, and the king walked to the centre before my opponent's did.",
                            principleMarks: [],
                            takeaways: [
                                {
                                    id: "tk-2",
                                    movesBefore: null,
                                    positionFen: null,
                                    moveSan: null,
                                    moveLabel: null,
                                    categoryId: "cat-1",
                                    text: "Missed an intermediate knight check in time trouble.",
                                },
                            ],
                            createdAt: 1700000000000,
                            updatedAt: 1700000002000,
                        },
                    ],
                    total: 2,
                    counts: {
                        principles: 3,
                        lessons: 2,
                        notes: 1,
                        coachNotes: 0,
                        gameNotes: 2,
                        procedures: 0,
                    },
                    categories: [
                        { id: "cat-1", name: "Own candidate move missed", sortOrder: 0 },
                        { id: "cat-3", name: "Calculation error", sortOrder: 1 },
                        { id: "cat-4", name: "Evaluation error", sortOrder: 2 },
                    ],
                    latestBackupDate: "2026-11-28",
                },
            },
            notebook_mistake_tally: {
                result: {
                    window: "last10",
                    timeClasses: ["classical"],
                    totalNotesInWindow: 2,
                    categories: [
                        { id: "cat-1", name: "Own candidate move missed", sortOrder: 0 },
                        { id: "cat-3", name: "Calculation error", sortOrder: 1 },
                        { id: "cat-4", name: "Evaluation error", sortOrder: 2 },
                    ],
                    categoryTotals: [3, 2, 0],
                    uncategorizedTotal: 0,
                    rows: [
                        {
                            analysisKey: key1,
                            white: "Felix",
                            black: "Elena",
                            date: "2026.11.28",
                            categoryCounts: [1, 2, 0],
                            uncategorizedCount: 0,
                        },
                        {
                            analysisKey: key2,
                            white: "Marcus",
                            black: "Felix",
                            date: "2026.11.25",
                            categoryCounts: [2, 0, 0],
                            uncategorizedCount: 0,
                        },
                    ],
                },
            },
        },
    });

    await page.goto("/coach?section=notebook&kind=gameNote");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }

    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page.getByTestId("mistake-tally-table")).toBeVisible();
    await expect(page.getByTestId("tally-sum-cat-1").locator("[data-bar-fill]")).toBeVisible();
    await expect(page.getByTestId("tally-sum-cat-3").locator("[data-bar-fill]")).toBeVisible();
    await expect(page.getByTestId("tally-sum-cat-4").locator("[data-bar-fill]")).toHaveCount(0);
    await expect(page.getByTestId(`game-note-card-${key1}`)).toBeVisible();

    // A principle chip: the title, then Kept or Broken as its own coloured mark, no colon.
    const brokenChip = page.getByTestId(`game-note-mark-${key1}-p-focus-2`);
    await expect(brokenChip).toHaveText("Take decisions quicker.Broken");
    await expect(brokenChip.locator("[data-kept]")).toHaveText("Broken");
    await expect(brokenChip.locator("[data-kept]")).toHaveAttribute("data-kept", "false");
    const keptChip = page.getByTestId(`game-note-mark-${key1}-p-focus-1`);
    await expect(keptChip.locator("[data-kept]")).toHaveText("Kept");
    const markTint = (chip: typeof keptChip) =>
        chip
            .locator("[data-kept]")
            .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await markTint(keptChip)).not.toBe(await markTint(brokenChip));

    // Notes start collapsed with their takeaways counted by kind; the first one is opened so the
    // picture holds both forms.
    await expect(page.getByTestId(`game-note-takeaways-list-${key2}`)).toHaveCount(0);
    await expect(page.getByTestId(`game-note-kinds-${key2}`)).toHaveText(
        "Own candidate move missed1",
    );
    await page.getByTestId(`game-note-toggle-${key1}`).click();
    await expect(page.getByTestId(`game-note-takeaways-list-${key1}`)).toBeVisible();
    await expect(page.getByTestId("tally-summary-cat-1")).toHaveAttribute("aria-pressed", "false");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-notebook-game-notes.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // The collapsed note shows its conclusion's first two lines; opened, all of it.
    const conclusion2 = page.getByTestId(`game-note-conclusion-${key2}`);
    const lineHeight = await conclusion2.evaluate((element) =>
        Number.parseFloat(getComputedStyle(element).lineHeight),
    );
    const collapsedHeight = (await conclusion2.boundingBox())!.height;
    expect(collapsedHeight).toBeLessThanOrEqual(2 * lineHeight + 2);
    expect(await conclusion2.evaluate((element) => element.scrollHeight)).toBeGreaterThan(
        collapsedHeight + 1,
    );

    // A kind in the summary narrows the list and says so; the × lifts it.
    await page.getByTestId("tally-summary-cat-1").click();
    await expect(page.getByTestId("tally-summary-cat-1")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("notebook-kind-filter")).toContainText(
        "Own candidate move missed",
    );
    await page.getByTestId("notebook-kind-filter-clear").click();
    await expect(page.getByTestId("notebook-kind-filter")).toHaveCount(0);

    // A game row brings its note into view, opened and focused.
    await page.getByTestId(`tally-open-${key2}`).click();
    await expect(page.getByTestId(`game-note-takeaways-list-${key2}`)).toBeVisible();
    await expect(page.getByTestId(`game-note-card-${key2}`)).toBeFocused();
    await expect(page.getByTestId(`game-note-card-${key2}`)).toBeInViewport();
    expect((await conclusion2.boundingBox())!.height).toBeGreaterThan(collapsedHeight + 1);

    // A low window leaves the first note room to reach the top, where it stops below the tabs.
    if (testInfo.project.name !== "coach-page-scaled") {
        await page.setViewportSize({ width: page.viewportSize()!.width, height: 480 });
    }
    await page.getByTestId(`tally-open-${key1}`).click();
    const firstCard = page.getByTestId(`game-note-card-${key1}`);
    await expect(firstCard).toBeFocused();
    const pinnedTabs = page.locator('[data-coach-pinned="tabs"]');
    await expect
        .poll(async () => {
            const tabsBox = (await pinnedTabs.boundingBox())!;
            const gap = (await firstCard.boundingBox())!.y - (tabsBox.y + tabsBox.height);
            return gap > -1 && gap < 40;
        })
        .toBe(true);
});

test("Coach Notebook Principles tab renders kept-in-N-of-M meter on focused principles", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    await mockScenario({
        commands: {
            notebook_list_entries: {
                result: {
                    entries: [
                        {
                            id: "p-counted-1",
                            kind: "principle",
                            title: "Check forcing moves before quiet ones",
                            body: "Scan checks, captures, and threats on every critical turn.",
                            group: "Calculation",
                            source: "Coach session",
                            inFocus: true,
                            archived: false,
                            positionFen: null,
                            orientation: null,
                            lineSan: [],
                            createdAt: 1700000001000,
                            updatedAt: 1700000005000,
                        },
                        {
                            id: "p-counted-2",
                            kind: "principle",
                            title: "Keep rooks active in endgames",
                            body: "Place rooks behind passed pawns.",
                            group: "Endgame",
                            source: null,
                            inFocus: true,
                            archived: false,
                            positionFen: null,
                            orientation: null,
                            lineSan: [],
                            createdAt: 1700000002000,
                            updatedAt: 1700000004000,
                        },
                    ],
                    total: 2,
                    counts: {
                        principles: 2,
                        lessons: 1,
                        notes: 1,
                        coachNotes: 0,
                        gameNotes: 10,
                        procedures: 0,
                    },
                    focusCount: 2,
                    groups: ["Calculation", "Endgame"],
                    latestBackupDate: "2026-11-28",
                },
            },
            notebook_principle_counts: {
                result: [
                    { principleId: "p-counted-1", kept: 7, rated: 10 },
                    { principleId: "p-counted-2", kept: 0, rated: 3 },
                ],
            },
        },
    });

    await page.goto("/coach?section=notebook&kind=principle");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }

    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    const counted1 = page.getByTestId("notebook-principle-count-p-counted-1");
    await expect(counted1).toBeVisible();
    await expect(counted1).toContainText("Kept in 7 of 10 rated games");
    await expect(counted1.locator("[data-bar-fill]")).toBeVisible();

    const counted2 = page.getByTestId("notebook-principle-count-p-counted-2");
    await expect(counted2).toBeVisible();
    await expect(counted2).toContainText("Kept in 0 of 3 rated games");
    await expect(counted2.locator("[data-bar-fill]")).toHaveCount(0);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-notebook-principles-counted.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("Coach Training setup builds an editable starting plan suggestion and shows Plan view across widths and themes", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    const savedPlan = {
        goal: "Reach 1800 FIDE this season",
        note: "Sunday is a rest day.",
        firstWeekday: 1,
        areas: [
            {
                id: "area-1",
                name: "Calculation",
                weeklyTargetMinutes: 75,
                activities: ["chessriddle", "offlinePuzzles", "coordinates"],
                sortOrder: 0,
            },
            {
                id: "area-2",
                name: "Study",
                weeklyTargetMinutes: 75,
                activities: ["practice", "endgames"],
                sortOrder: 1,
            },
            {
                id: "area-3",
                name: "Play",
                weeklyTargetMinutes: 75,
                activities: ["onlineGames"],
                sortOrder: 2,
            },
            {
                id: "area-4",
                name: "Fix",
                weeklyTargetMinutes: 75,
                activities: ["gameAnalysis"],
                sortOrder: 3,
            },
        ],
        weeklyQuestions: [
            { id: "wq-1", text: "What went well?", sortOrder: 0 },
            { id: "wq-2", text: "What was hard?", sortOrder: 1 },
            { id: "wq-3", text: "What changes next week?", sortOrder: 2 },
        ],
        monthlyQuestions: [
            { id: "mq-1", text: "What improved this month?", sortOrder: 0 },
            { id: "mq-2", text: "What did not improve?", sortOrder: 1 },
            { id: "mq-3", text: "What is next month’s focus?", sortOrder: 2 },
        ],
        createdAt: 1700000001000,
        updatedAt: 1700000001000,
    };

    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan: null, setupDismissed: false } },
            notebook_save_training_plan: { result: savedPlan },
        },
    });

    await page.goto("/coach?section=training");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page.getByTestId("training-setup-card")).toBeVisible();
    // Without the personal Coach: the template comes first and one line leads to the AI settings.
    await expect(page.getByTestId("training-setup-plan-with-coach")).toHaveCount(0);
    await expect(page.getByTestId("training-setup-template")).toHaveText(
        "Start from a simple template",
    );
    await expect(page.getByTestId("training-setup-coach-hint")).toContainText(
        "A connected Coach can plan it with you.",
    );
    await expect(page.getByTestId("training-setup-coach-settings")).toHaveText("Open AI settings");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-training-setup.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Request a 5-hour starting plan suggestion, verify editor rows, edit goal, and save.
    await page.getByTestId("training-setup-template").click();
    await expect(page.getByTestId("training-setup-hours-input")).toHaveValue("5");
    await assertNoHorizontalOverflow();
    if (testInfo.project.name === "coach-page") {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertAccessible();

        await expect(page.getByTestId("training-setup-card")).toHaveScreenshot(
            "coach-training-setup-hours.png",
            { stylePath: scrollbarFreeScreenshot },
        );
    }
    await page.getByTestId("training-setup-use-template").click();

    await expect(page.getByTestId("training-plan-dialog")).toBeVisible();
    await expect(page.getByTestId("training-plan-suggestion-banner")).toHaveText(
        "A simple template for 5 h/week. It knows nothing about you; change anything.",
    );
    const areaRows = page.getByTestId("training-plan-area-row");
    await expect(areaRows).toHaveCount(4);
    for (const [index, name] of ["Calculation", "Study", "Play", "Fix"].entries()) {
        await expect(areaRows.nth(index).getByTestId("training-plan-area-name")).toHaveValue(name);
        await expect(areaRows.nth(index).getByTestId("training-plan-area-target")).toHaveValue(
            "75",
        );
    }
    await expect(page.getByTestId("training-plan-note-input")).toHaveValue(
        /^Calculation: How well can I think\?[\s\S]*Equal shares are only a neutral starting point\./,
    );
    await expect(page.getByTestId("training-plan-weekly-question-input")).toHaveCount(3);
    await expect(page.getByTestId("training-plan-monthly-question-input")).toHaveCount(3);

    if (testInfo.project.name === "coach-page") {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertNoHorizontalOverflow();
        await assertAccessible();

        await expect(page).toHaveScreenshot("coach-training-suggestion-editor.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }

    await page.getByTestId("training-plan-goal-input").fill(savedPlan.goal);
    await page.getByTestId("training-plan-save-button").click();

    await expect(page.getByTestId("training-plan-card")).toBeVisible();
    await expect(page.getByTestId("training-plan-area-item")).toHaveCount(4);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-training-plan.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("Coach Training Materials view renders links and plain locations across widths and themes", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    await mockScenario({
        commands: {
            notebook_get_training_plan: {
                result: { plan: null, setupDismissed: true },
            },
            notebook_list_materials: {
                result: {
                    materials: [
                        {
                            id: "mat-1",
                            title: "Woodpecker Method",
                            kind: "Book",
                            areaId: "area-2",
                            location: "Shelf 2, blue binder",
                            note: "Cycle 1–3, 30 minutes per day.",
                            source: null,
                            series: null,
                            status: null,
                            createdAt: 1700000001000,
                            updatedAt: 1700000002000,
                        },
                        {
                            id: "mat-2",
                            title: "Rook Endgames Course",
                            kind: "Course",
                            areaId: "area-4",
                            location: "https://example.com/rook-endgames",
                            note: "Lucena and Philidor drills.",
                            source: null,
                            series: null,
                            status: null,
                            createdAt: 1700000001000,
                            updatedAt: 1700000001500,
                        },
                    ],
                    total: 2,
                    files: [],
                    filesUnavailable: false,
                    kinds: ["Book", "Course"],
                    areas: [
                        {
                            id: "area-2",
                            name: "Tactics and calculation",
                            weeklyTargetMinutes: 90,
                            activities: ["chessriddle"],
                            sortOrder: 0,
                        },
                        {
                            id: "area-4",
                            name: "Endgames and strategy",
                            weeklyTargetMinutes: 60,
                            activities: ["endgames"],
                            sortOrder: 1,
                        },
                    ],
                },
            },
        },
    });

    await page.goto("/coach?section=training&view=materials");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page.getByTestId("training-materials-list")).toBeVisible();
    await expect(page.getByTestId("training-material-link")).toHaveAttribute(
        "href",
        "https://example.com/rook-endgames",
    );
    await expect(page.getByTestId("training-material-location-text")).toHaveText(
        "Shelf 2, blue binder",
    );

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-training-materials.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

/** A large collection sorted by the Coach: one platform's courses in series, two single books. */
const SORTED_MATERIALS = [
    ...[
        { series: "In Grandmasters' Mind", count: 18, active: 1, completed: 2 },
        { series: "Advanced Endgame Theory", count: 16, active: 2, completed: 0 },
        { series: "Classical Masterpieces, commented by Grandmasters", count: 3, active: 0 },
        { series: "King Safety", count: 1, active: 0 },
    ].flatMap(({ series, count, active, completed = 0 }) =>
        Array.from({ length: count }, (_, i) => ({
            title: count === 1 ? "Spartan Shield" : `${series}, part ${i + 1}`,
            kind: "Course",
            note: "Level 1500–2600 · 5h 22m.",
            source: "ChessMood",
            series,
            status: i < active ? "active" : i < active + completed ? "completed" : "library",
        })),
    ),
    { title: "Woodpecker Method", kind: "Book", source: "Quality Chess", status: "active" },
    { title: "Notes on thinking at the board", kind: "Notes" },
    { title: "Notes from a training camp", kind: "Notes" },
].map((material, i) => ({
    id: `mat-${i}`,
    areaId: null,
    location: null,
    note: "",
    source: null,
    series: null,
    status: null,
    createdAt: 1700000001000,
    updatedAt: 1700000002000,
    ...material,
}));

test("Coach Training Materials view folds a large collection by source and series", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }
    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_materials: {
                result: {
                    materials: SORTED_MATERIALS,
                    total: SORTED_MATERIALS.length,
                    files: [],
                    filesUnavailable: false,
                    kinds: ["Book", "Course", "Notes"],
                    areas: [],
                },
            },
        },
    });
    await page.goto("/coach?section=training&view=materials");

    // Opens on what the player works through now.
    const cards = page.getByTestId("training-material-card").filter({ visible: true });
    await expect(cards).toHaveCount(4);
    await page.getByTestId("training-materials-filter").getByText("All (41)").click();

    const minds = page.getByRole("button", { name: /^In Grandmasters' Mind \(18\)/ });
    await expect(minds).toHaveAttribute("aria-expanded", "false");
    await expect(minds).toContainText("Active (1) · Completed (2)");
    const masterpieces = page.getByRole("button", { name: /^Classical Masterpieces/ });
    await masterpieces.click();
    await expect(page.getByText("commented by Grandmasters, part 3")).toBeVisible();
    await expect(page.getByText("In Grandmasters' Mind, part 1", { exact: true })).toHaveCount(0);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-training-materials-sorted.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

/** The personal Coach's current notice key (`PERSONAL_COACH_NOTICE_ACCEPTED_KEY`). */
const PERSONAL_COACH_NOTICE_KEY = "personal-coach-notice-accepted-v31";

const MATERIALS_WITH_FILES = {
    materials: [
        {
            id: "mat-1",
            title: "Endgame Manual",
            kind: "Book",
            areaId: "area-4",
            location: "Shelf 2",
            note: "Rook endings first.",
            source: null,
            series: null,
            status: null,
            createdAt: 1700000001000,
            updatedAt: 1700000002000,
        },
        {
            id: "mat-2",
            title: "Italian Game Course",
            kind: "Course",
            areaId: null,
            location: null,
            note: "",
            source: null,
            series: null,
            status: null,
            createdAt: 1700000001000,
            updatedAt: 1700000001500,
        },
    ],
    total: 2,
    kinds: ["Book", "Course"],
    areas: [
        {
            id: "area-4",
            name: "Endgames and strategy",
            weeklyTargetMinutes: 60,
            activities: ["endgames"],
            sortOrder: 0,
        },
    ],
    files: [
        {
            materialId: "mat-1",
            name: "Endgame Manual – complete edition with all exercises.pdf",
            kind: "text",
            parts: 148,
            textBytes: 1_200_000,
            cut: true,
            unreadablePages: 12,
            pictures: 0,
            picturesMissing: false,
            addedAt: 1700000003000,
        },
    ],
    filesUnavailable: false,
};

test("Coach Training Materials view shows attached files, the attach action, reading and an unreadable store (step 6)", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }
    await page.addInitScript((key) => {
        localStorage.setItem(key, JSON.stringify(["conn-1"]));
    }, PERSONAL_COACH_NOTICE_KEY);
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_materials: { result: MATERIALS_WITH_FILES },
            coach_attach_material_file: { hold: true, error: "cancelled" },
            coach_choose_material_file: {
                result: {
                    name: "Schach-Training.docx",
                    kind: "word",
                    parts: 7,
                    pictures: 164,
                },
            },
        },
    });

    await page.goto("/coach?section=training&view=materials");
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }
    await expect(page.getByTestId("training-materials-file-helper")).toHaveText(
        "The Coach reads an attached file only when a question needs it. The parts it reads are sent to your AI provider.",
    );
    await expect(page.getByTestId("training-material-file-summary")).toHaveText(
        "Endgame Manual – complete edition with all exercises.pdf · 148 parts",
    );
    await expect(page.getByTestId("training-material-file-cut")).toHaveText(
        "The file was too long; only its beginning was kept.",
    );
    await expect(page.getByTestId("training-material-file-unreadable")).toHaveText(
        "12 pages had no readable text.",
    );
    await expect(page.getByTestId("training-material-file-open")).toHaveText("Open");
    await expect(page.getByTestId("training-material-file-attach")).toHaveText("Attach file…");
    await expect(page.getByTestId("training-material-file-none")).toHaveText(
        "No file attached. The Coach cannot read this material yet.",
    );

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-training-materials-files.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Adding a material starts with its file, which names it.
    await page.getByTestId("training-materials-add-button").click();
    await page.getByTestId("training-material-file-choose").click();
    await expect(page.getByTestId("training-material-title-input")).toHaveValue("Schach-Training");
    await expect(page.getByTestId("training-material-file-chosen")).toHaveText(
        "Schach-Training.docx · 7 parts · 164 pictures",
    );
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(
        page.getByRole("dialog").filter({ has: page.getByTestId("training-material-dialog") }),
    ).toHaveScreenshot("coach-training-material-add.png", { stylePath: dialogScreenshot });
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByTestId("training-material-discard-confirm").click();
    await expect(page.getByTestId("training-material-dialog")).toHaveCount(0);

    if (testInfo.project.name !== "coach-page") return;

    // While reading: the line names no file and offers Cancel.
    await page.getByTestId("training-material-file-attach").click();
    await expect(page.getByTestId("training-material-file-reading")).toContainText(
        "Reading the file…",
    );
    await expect(page.getByTestId("training-material-file-cancel")).toBeEnabled();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("coach-training-materials-reading.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await releaseHeld(page, "coach_attach_material_file");
    await expect(page.getByTestId("training-material-file-attach")).toBeVisible();

    // A store that cannot be read: one line, no file lines, no attach action.
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_materials: {
                result: { ...MATERIALS_WITH_FILES, files: [], filesUnavailable: true },
            },
        },
    });
    await page.reload();
    await expect(page.getByTestId("training-materials-files-unavailable")).toHaveText(
        "Attached files cannot be read right now.",
    );
    await expect(page.getByTestId("training-material-file-summary")).toHaveCount(0);
    await expect(page.getByTestId("training-material-file-attach")).toHaveCount(0);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("coach-training-materials-unavailable.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

const TEXT_MATERIAL_FOR_READER = {
    materials: [
        {
            id: "mat-1",
            title: "Lucena notes",
            kind: "Book",
            areaId: null,
            location: null,
            note: "",
            source: null,
            series: null,
            status: null,
            createdAt: 1700000001000,
            updatedAt: 1700000002000,
        },
    ],
    total: 1,
    kinds: ["Book"],
    areas: [],
    files: [
        {
            materialId: "mat-1",
            name: "lucena.txt",
            kind: "text",
            parts: 1,
            textBytes: 17,
            cut: false,
            unreadablePages: 0,
            pictures: 0,
            picturesMissing: false,
            addedAt: 1700000003000,
        },
    ],
    filesUnavailable: false,
};

const LUCENA_FILE_INFO = TEXT_MATERIAL_FOR_READER.files[0];

test("Coach Training Materials reader opens a text file, edits it and saves the full string", async ({
    page,
    mockScenario,
}, testInfo) => {
    if (testInfo.project.name !== "coach-page") return;

    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript((key) => {
        localStorage.setItem(key, JSON.stringify(["conn-1"]));
    }, PERSONAL_COACH_NOTICE_KEY);
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_materials: { result: TEXT_MATERIAL_FOR_READER },
            coach_read_material_file: {
                result: {
                    info: LUCENA_FILE_INFO,
                    part: {
                        number: 1,
                        label: "lucena.txt",
                        text: "Lucena position.",
                        lineContinues: false,
                    },
                },
            },
            coach_save_material_text: { result: LUCENA_FILE_INFO },
        },
    });

    await page.goto("/coach?section=training&view=materials");
    await expect(page.getByTestId("training-material-file-open")).toHaveText("Open");
    await page.getByTestId("training-material-file-open").click();
    const reader = page.getByTestId("training-material-file-reader");
    await expect(reader).toBeVisible();
    await expect(page.getByTestId("training-material-file-part")).toHaveText("Lucena position.");
    const editor = page.getByTestId("training-material-file-editor");
    await expect(editor).toHaveValue("Lucena position.");
    await editor.fill("Lucena position.\nKeep the rook on the fourth.");
    await page.getByTestId("training-material-file-save").click();
    const saved = await page.evaluate(() => {
        const call = window.__E2E_TAURI__
            .invocations()
            .find(({ command }) => command === "coach_save_material_text");
        return call?.args as { materialId?: string; text?: string; base?: unknown } | undefined;
    });
    expect(saved).toEqual({
        materialId: "mat-1",
        text: "Lucena position.\nKeep the rook on the fourth.",
        base: { kind: "loaded", updatedAt: 1700000003000 },
    });
});

test("Coach Training Materials reader keeps the draft of a save the Coach overtook", async ({
    page,
    mockScenario,
}, testInfo) => {
    if (testInfo.project.name !== "coach-page") return;

    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_materials: { result: TEXT_MATERIAL_FOR_READER },
            coach_read_material_file: {
                result: {
                    info: LUCENA_FILE_INFO,
                    part: {
                        number: 1,
                        label: "lucena.txt",
                        text: "Lucena position.",
                        lineContinues: false,
                    },
                },
            },
            coach_save_material_text: { error: "conflict" },
        },
    });

    await page.goto("/coach?section=training&view=materials");
    await page.getByTestId("training-material-file-open").click();
    const editor = page.getByTestId("training-material-file-editor");
    await expect(editor).toHaveValue("Lucena position.");
    await editor.fill("My own wording.");
    await page.getByTestId("training-material-file-save").click();
    const conflict = page.getByTestId("training-material-file-conflict");
    await expect(conflict).toContainText("Nothing was saved.");
    await expect(conflict).toBeInViewport();
    await expect(editor).toHaveValue("My own wording.");
    await page.screenshot({ path: testInfo.outputPath("material-conflict.png") });
    await page.getByTestId("training-material-file-save").click();
    await expect
        .poll(() =>
            page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter(({ command }) => command === "coach_save_material_text")
                    .map(({ args }) => (args as { base?: unknown }).base),
            ),
        )
        .toEqual([{ kind: "loaded", updatedAt: 1700000003000 }, { kind: "replace" }]);
});

/** A Sunday with a weekend tournament, the weekly club evening of that week and two tasks. */
const calendarSunday: CalendarRange = {
    events: [
        {
            id: "club",
            kind: "club",
            title: "Club evening",
            startDate: "2026-11-05",
            endDate: "2026-11-05",
            startTime: "19:30",
            endTime: "23:00",
            location: "Schachclub",
            note: "",
            repeatWeekly: true,
            repeatUntil: null,
            skippedDays: [],
            coachWritten: false,
            createdAt: 1700000001000,
            updatedAt: 1700000001000,
        },
        {
            id: "open",
            kind: "tournament",
            title: "Hamburg Open",
            startDate: "2026-11-28",
            endDate: "2026-11-29",
            startTime: null,
            endTime: null,
            location: "Hamburg",
            note: "Rounds 4 and 5 on Sunday",
            repeatWeekly: false,
            repeatUntil: null,
            skippedDays: [],
            coachWritten: false,
            createdAt: 1700000001000,
            updatedAt: 1700000001000,
        },
    ],
    occurrences: [
        { eventId: "club", startDate: "2026-11-26", endDate: "2026-11-26" },
        { eventId: "open", startDate: "2026-11-28", endDate: "2026-11-29" },
    ],
    tasks: [
        {
            id: "task-1",
            date: "2026-11-29",
            title: "Opening check before round 4",
            minutes: 20,
            areaId: "area-3",
            areaName: "Openings",
            materialId: null,
            materialTitle: null,
            done: true,
            comment: "Checked the Najdorf line, all fine.",
            seriesId: null,
            activity: null,
            games: null,
            loggedGames: 0,
            loggedMinutes: null,
            doneMinutes: null,
            coachWritten: false,
            createdAt: 1700000001000,
            updatedAt: 1700000001000,
        },
        {
            id: "task-2",
            date: "2026-11-29",
            title: "Tactics warm-up before round 5",
            minutes: 15,
            areaId: null,
            areaName: null,
            materialId: null,
            materialTitle: null,
            done: false,
            comment: "",
            seriesId: null,
            // #21: a task naming its trainer, with 6 of its 15 minutes logged by Studio.
            activity: "chessriddle",
            games: null,
            loggedGames: 0,
            loggedMinutes: 6,
            doneMinutes: null,
            coachWritten: false,
            createdAt: 1700000001000,
            updatedAt: 1700000001000,
        },
        // Other days: a plan that was met, one that was missed in part, and one still to come.
        {
            id: "task-3",
            date: "2026-11-25",
            title: "Planned training",
            minutes: 45,
            areaId: "area-2",
            areaName: null,
            materialId: null,
            materialTitle: null,
            done: true,
            comment: "",
            seriesId: null,
            activity: null,
            games: null,
            loggedGames: 0,
            loggedMinutes: null,
            doneMinutes: null,
            coachWritten: false,
            createdAt: 1700000001000,
            updatedAt: 1700000001000,
        },
        {
            id: "task-4",
            date: "2026-11-27",
            title: "Planned training",
            minutes: 90,
            areaId: "area-1",
            areaName: null,
            materialId: null,
            materialTitle: null,
            done: false,
            comment: "",
            seriesId: null,
            activity: null,
            games: null,
            loggedGames: 0,
            loggedMinutes: 30,
            doneMinutes: null,
            coachWritten: false,
            createdAt: 1700000001000,
            updatedAt: 1700000001000,
        },
        {
            id: "task-5",
            date: "2026-11-30",
            title: "Planned training",
            minutes: 60,
            areaId: "area-2",
            areaName: null,
            materialId: null,
            materialTitle: null,
            done: false,
            comment: "",
            seriesId: null,
            activity: null,
            games: null,
            loggedGames: 0,
            loggedMinutes: null,
            doneMinutes: null,
            coachWritten: false,
            createdAt: 1700000001000,
            updatedAt: 1700000001000,
        },
    ],
    // Sunday mixes planned and additional training, Saturday several areas and none.
    trained: [
        { date: "2026-11-24", areaId: "area-1", minutes: 25, additionalMinutes: 25 },
        { date: "2026-11-25", areaId: "area-2", minutes: 45, additionalMinutes: 0 },
        { date: "2026-11-26", areaId: "area-2", minutes: 60, additionalMinutes: 60 },
        { date: "2026-11-27", areaId: "area-1", minutes: 30, additionalMinutes: 0 },
        { date: "2026-11-28", areaId: null, minutes: 15, additionalMinutes: 15 },
        { date: "2026-11-28", areaId: "area-1", minutes: 60, additionalMinutes: 60 },
        { date: "2026-11-28", areaId: "area-3", minutes: 30, additionalMinutes: 30 },
        { date: "2026-11-29", areaId: "area-1", minutes: 25, additionalMinutes: 25 },
        { date: "2026-11-29", areaId: "area-2", minutes: 6, additionalMinutes: 0 },
        { date: "2026-11-29", areaId: "area-3", minutes: 20, additionalMinutes: 0 },
    ],
    truncated: false,
};

test("Coach Training Calendar view renders the day, the week rows, neutral marks, logged sessions, and the session dialog across widths and themes", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    const plan = {
        goal: "Reach 1800 FIDE this season",
        note: "Sunday is a rest day.",
        firstWeekday: 1,
        areas: [
            {
                id: "area-1",
                name: "Playing and analyzing own games",
                weeklyTargetMinutes: 90,
                activities: ["onlineGames", "gameAnalysis"],
                sortOrder: 0,
            },
            {
                id: "area-2",
                name: "Tactics and calculation",
                weeklyTargetMinutes: 90,
                activities: ["chessriddle"],
                sortOrder: 1,
            },
            {
                id: "area-3",
                name: "Openings",
                weeklyTargetMinutes: null,
                activities: ["practice"],
                sortOrder: 2,
            },
        ],
        weeklyQuestions: [{ id: "wq-1", text: "What went well?", sortOrder: 0 }],
        monthlyQuestions: [{ id: "mq-1", text: "What improved this month?", sortOrder: 0 }],
        createdAt: 1700000001000,
        updatedAt: 1700000001000,
    };

    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan, setupDismissed: false } },
            notebook_list_calendar: { calendar: calendarSunday },
            notebook_training_minutes_summary: {
                result: {
                    byArea: [
                        { areaId: "area-1", minutes: 140 },
                        { areaId: "area-2", minutes: 111 },
                        { areaId: "area-3", minutes: 50 },
                    ],
                    withoutAreaMinutes: 15,
                    totalMinutes: 316,
                    sessionCount: 4,
                    doneTaskCount: 2,
                },
            },
            notebook_list_session_notes: {
                result: {
                    notes: [
                        // A game Studio logged by itself, beside the plan of the shown day.
                        {
                            id: "sn-4",
                            date: "2026-11-29",
                            minutes: 25,
                            areaId: "area-1",
                            areaName: "Playing and analyzing own games",
                            materialId: null,
                            materialTitle: null,
                            text: "",
                            source: "onlineGames",
                            subject: "Felix – Rival",
                            exercises: null,
                            solvedElsewhere: false,
                            taskId: null,
                            taskTitle: null,
                            createdAt: 1700000004000,
                            updatedAt: 1700000004000,
                        },
                        {
                            id: "sn-1",
                            date: "2026-11-28",
                            minutes: 105,
                            areaId: "area-1",
                            areaName: "Playing and analyzing own games",
                            materialId: null,
                            materialTitle: null,
                            text: "Annotated two classical games without engine first.",
                            taskId: "past-task",
                            taskTitle: null,
                            createdAt: 1700000003000,
                            updatedAt: 1700000003000,
                        },
                        {
                            id: "sn-2",
                            date: "2026-11-26",
                            minutes: 60,
                            areaId: "area-2",
                            areaName: "Tactics and calculation",
                            materialId: "mat-1",
                            materialTitle: "Woodpecker Method",
                            text: "Cycle 2 puzzles 41 to 80.",
                            taskId: "past-task",
                            taskTitle: null,
                            createdAt: 1700000002000,
                            updatedAt: 1700000002000,
                        },
                        {
                            id: "sn-3",
                            date: "2026-11-24",
                            minutes: 25,
                            areaId: null,
                            areaName: null,
                            materialId: null,
                            materialTitle: null,
                            text: "Quick endgame review with club partner.",
                            taskId: "past-task",
                            taskTitle: null,
                            createdAt: 1700000001000,
                            updatedAt: 1700000001000,
                        },
                    ],
                    total: 3,
                },
            },
            notebook_list_materials: {
                result: {
                    materials: [
                        {
                            id: "mat-1",
                            title: "Woodpecker Method",
                            kind: "Book",
                            areaId: "area-2",
                            location: "Shelf 2",
                            note: "",
                            source: null,
                            series: null,
                            status: null,
                            createdAt: 1700000001000,
                            updatedAt: 1700000001000,
                        },
                    ],
                    total: 1,
                    files: [],
                    filesUnavailable: false,
                    kinds: ["Book"],
                    areas: plan.areas,
                },
            },
        },
    });

    await page.goto("/coach?section=training");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page.getByTestId("training-week-summary")).toBeVisible();
    await expect(page.getByTestId("training-week-range")).toHaveText(/Nov 23.*29, 2026/);
    await expect(page.getByTestId("training-session-note-card")).toHaveCount(4);
    await expect(page.getByTestId("training-day-card")).toBeVisible();
    await expect(page.getByTestId("training-task-row")).toHaveCount(2);
    // #21: the open task with a trainer shows it, its logged minutes and a Start; no AI is
    // connected in this scenario.
    const trainerTask = page.getByTestId("training-task-row").nth(1);
    await expect(trainerTask).toContainText("ChessRiddle puzzles");
    await expect(trainerTask).toContainText("6 of 15 min");
    await expect(trainerTask.getByTestId("training-task-start")).toBeVisible();
    await expect(page.getByTestId("training-task-start")).toHaveCount(1);
    // Training beside the plan stands apart from the tasks.
    await expect(page.getByTestId("training-additional-row")).toHaveCount(1);
    await expect(page.getByTestId("training-additional-row")).toContainText("Felix – Rival");
    await expect(page.getByTestId("training-day-summary")).toHaveText(
        "1 of 2 done · 51 min trained · 35 min planned",
    );
    await expect(page.getByRole("switch", { name: "Log training automatically" })).toBeChecked();
    await expect(page.getByTestId("training-event-line")).toHaveCount(1);
    await expect(page.getByTestId("training-week-day")).toHaveCount(7);
    await expect(
        page.getByTestId("training-week-area-area-1").locator('[data-tone="neutral"]'),
    ).toBeVisible();
    await expect(
        page.getByTestId("training-week-area-area-2").locator('[data-tone="neutral"]'),
    ).toBeVisible();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-training-week.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    // The areas with their icons and colours, and the week in one sentence.
    await expect(page.getByTestId("training-week-summary")).toHaveScreenshot(
        "coach-training-week-areas.png",
        { stylePath: scrollbarFreeScreenshot },
    );

    // The month: each day filled by its minutes, the plan as a level, the areas' minutes below.
    await page.getByTestId("training-period-switch").getByText("Month").click();
    await expect(page.getByTestId("training-month-trained")).toHaveCount(6);
    await expect(page.getByTestId("training-month-planned")).toHaveCount(4);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page.getByTestId("training-month-view")).toHaveScreenshot(
        "coach-training-month-areas.png",
        { stylePath: scrollbarFreeScreenshot },
    );
    await page.getByTestId("training-period-switch").getByText("Week").click();
    await expect(page.getByTestId("training-week-summary")).toBeVisible();

    // Open the Log a session dialog and verify defaults and accessibility.
    if (testInfo.project.name === "coach-page") {
        await page.getByTestId("training-log-session-button").click();
        await expect(page.getByTestId("training-session-dialog")).toBeVisible();
        await expect(page.getByTestId("training-session-date-input")).toHaveValue("2026-11-29");
        await waitForTransitionsSettled(page);
        await assertNoHorizontalOverflow();
        await assertAccessible();

        await expect(page).toHaveScreenshot("coach-training-session-dialog.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
});

const dueLesson: NotebookEntry = {
    id: "lesson-due",
    kind: "lesson",
    writer: "user",
    title: "Fight for d4 at once",
    body: "Against 1. e4, c5 takes the d4 square under control from the side.",
    group: "Openings",
    source: null,
    inFocus: false,
    archived: false,
    positionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    orientation: "black",
    lineSan: ["c5", "Nf3", "d6"],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    pictureId: null,
    coachChanged: false,
    whenToUse: null,
    sourceId: null,
    contentId: null,
    rowNumberHint: null,
    originLabel: null,
    originWhite: null,
};

test("Coach Training Today: a lesson due shows on today's card, and Start opens the lessons trainer (#21)", async ({
    page,
    mockScenario,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "The Today flow is pinned in the desktop light project",
    );
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_calendar: { calendar: calendarSunday },
            chessriddle_training_available: { result: false },
            notebook_lesson_training_items: {
                result: { items: [{ entry: dueLesson, review: null }], groups: ["Openings"] },
            },
        },
    });
    await page.goto("/coach?section=training");

    // No AI connection is configured: the page works for the player alone.
    const due = page.getByTestId("training-today-due");
    await expect(due).toBeVisible();
    await expect(page.getByTestId("training-today-lessons")).toContainText("1 lesson due");
    // The Library holds no repertoire, so its row is left out rather than showing 0.
    await expect(page.getByTestId("training-today-repertoire")).toHaveCount(0);

    await page.getByTestId("training-today-lessons-start").click();
    await expect(page.locator("[data-lesson-training-card]")).toBeVisible();
});

test("Coach Training This week empty state renders one sentence when no notes are logged", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "Empty week snapshot is pinned in the desktop light project",
    );
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));

    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
        },
    });

    await page.goto("/coach?section=training");

    await expect(page.getByTestId("training-week-range")).toHaveText(/Nov 23.*29, 2026/);
    await expect(page.getByTestId("training-week-empty-notes")).toBeVisible();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-training-week-empty.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

/** The week's and the month's buttons share their columns, whatever their labels' lengths. */
async function expectSharedOfferColumns(page: Page, testIdPrefix: string) {
    for (const action of ["start", "skip"]) {
        const [week, month] = await Promise.all(
            ["week", "month"].map((kind) =>
                page.getByTestId(`${testIdPrefix}-${action}-${kind}`).boundingBox(),
            ),
        );
        expect(week).not.toBeNull();
        expect(month?.x).toBeCloseTo(week!.x, 1);
        expect(month?.width).toBeCloseTo(week!.width, 1);
    }
}

for (const { width, scale } of [
    { width: 1440, scale: 100 },
    { width: 700, scale: 100 },
    { width: 320, scale: 100 },
    { width: 320, scale: 200 },
]) {
    test(`Coach review offers keep equal buttons with long French labels at ${width}px, ${scale}%`, async ({
        page,
        mockScenario,
        assertNoHorizontalOverflow,
    }, testInfo) => {
        test.skip(testInfo.project.name !== "coach-page", "sets its own size and scale");
        await page.setViewportSize({ width, height: 900 });
        await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
        await page.addInitScript((fontSize) => {
            localStorage.setItem("i18nextLng", "fr-FR");
            localStorage.setItem("font-size", String(fontSize));
        }, scale);
        await mockScenario({
            commands: {
                notebook_training_review_offer_facts: {
                    result: {
                        planExists: true,
                        firstWeekday: 1,
                        newestWeeklyEndDate: "2026-11-15",
                        newestMonthlyEndDate: "2026-09-30",
                        hasWeekSessionNote: true,
                        hasMonthSessionNote: true,
                    },
                },
            },
        });

        for (const { view, list, prefix } of [
            {
                view: "reviews",
                list: "training-reviews-offers",
                prefix: "training-reviews-offer",
            },
            { view: "plan", list: "coach-review-offer-bar", prefix: "coach-review-offer" },
        ]) {
            await page.goto(`/coach?section=training&view=${view}`);
            const offers = page.getByTestId(list);
            await expect(offers).toBeVisible();
            await expect(page.getByTestId(`${prefix}-start-week`)).toHaveText(
                "Faire le bilan de la semaine dernière",
            );
            await waitForFontsSettled(page);
            await expectSharedOfferColumns(page, prefix);
            await assertButtonGlyphsUnclipped(offers);
            // The glyph check looks at heights only; both the button and its label can cut sideways.
            expect(
                await offers
                    .locator(".mantine-Button-root, .mantine-Button-label")
                    .evaluateAll((boxes) =>
                        boxes
                            .filter((box) => box.scrollWidth > box.clientWidth)
                            .map((box) => box.textContent),
                    ),
            ).toEqual([]);
            // The page scrolls inside its frame, which the document's own width does not show.
            expect(
                await page
                    .getByTestId("coach-page-frame")
                    .evaluate((frame) => frame.scrollWidth - frame.clientWidth),
            ).toBeLessThanOrEqual(0);
            await assertNoHorizontalOverflow();
        }
    });
}

test("Coach Training Reviews view, offer line, weekly review and monthly review", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    const plan = {
        goal: "Reach 1800 rapid",
        note: "Sunday rest",
        firstWeekday: 1,
        areas: [
            {
                id: "area-1",
                name: "Tactics and calculation",
                weeklyTargetMinutes: 120,
                activities: ["chessriddle"],
                sortOrder: 0,
            },
            {
                id: "area-2",
                name: "Endgames and strategy",
                weeklyTargetMinutes: 90,
                activities: ["endgames"],
                sortOrder: 1,
            },
        ],
        weeklyQuestions: [
            { id: "wq-1", text: "What went well?", sortOrder: 0 },
            { id: "wq-2", text: "What was hard?", sortOrder: 1 },
        ],
        monthlyQuestions: [{ id: "mq-1", text: "What improved?", sortOrder: 0 }],
        updatedAt: 1700000000000,
    };

    const storedFacts = JSON.stringify({
        version: 1,
        training: {
            status: "ok",
            areas: [
                { name: "Tactics and calculation", minutes: 105, targetMinutes: 120 },
                { name: "Endgames and strategy", minutes: 95, targetMinutes: 90 },
            ],
            withoutAreaMinutes: 15,
            totalMinutes: 215,
            sessionCount: 5,
        },
        ownGames: {
            status: "ok",
            gameCount: 6,
            mistakesByKind: {
                allowsMate: 1,
                missesMate: 0,
                losesMaterial: 4,
                missesMaterial: 2,
                missesWin: 0,
                decisive: 0,
                other: 0,
            },
            cut: false,
        },
        gameNotes: {
            status: "ok",
            noteCount: 3,
            takeawaysByCategory: [
                { categoryName: "Time trouble", count: 3 },
                { categoryName: "Calculation", count: 2 },
            ],
            principlesKept: 5,
            principlesBroken: 2,
        },
    });

    const reviewedRow = (allowsMate: number, losesMaterial: number, missesMaterial: number) => ({
        sourceId: "src-1",
        contentId: `c-${allowsMate}-${losesMaterial}`,
        rowNumberHint: 1,
        document: JSON.stringify({
            state: "reviewed",
            rulesVersion: 1,
            analysisKey: "a".repeat(64),
            date: "2026.11.18",
            dateKey: "20261118",
            time: null,
            white: "Felix",
            black: "Opponent",
            userSide: "white",
            result: "1-0",
            timeControl: "600+0",
            timeClass: "rapid",
            plyCount: 44,
            accuracy: 84,
            phaseAccuracy: { opening: 90, middlegame: 82, endgame: 80 },
            mistakesByKind: {
                allowsMate,
                missesMate: 0,
                losesMaterial,
                missesMaterial,
                missesWin: 0,
                decisive: 0,
                other: 0,
            },
            mistakesByPhase: { opening: 0, middlegame: 2, endgame: 1 },
            clockedMoves: 20,
            timeTroubleMoves: 3,
            timeTroubleMistakes: 1,
            repertoire: { status: "unknown" },
        }),
    });

    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan, setupDismissed: false } },
            notebook_training_review_offer_facts: {
                result: {
                    planExists: true,
                    firstWeekday: 1,
                    newestWeeklyEndDate: "2026-11-15",
                    newestMonthlyEndDate: "2026-09-30",
                    hasWeekSessionNote: true,
                    hasMonthSessionNote: true,
                },
            },
            notebook_list_training_reviews: {
                result: {
                    reviews: [
                        {
                            id: "rev-past-1",
                            periodKind: "week",
                            startDate: "2026-11-09",
                            endDate: "2026-11-15",
                            answers: [
                                {
                                    question: "What went well?",
                                    answer: "Kept daily tactics short and focused.",
                                },
                            ],
                            ratings: [],
                            factsJson: storedFacts,
                            createdAt: 1700000000000,
                            updatedAt: 1700000000000,
                        },
                    ],
                    total: 1,
                },
            },
            notebook_training_minutes_summary: {
                result: {
                    byArea: [
                        { areaId: "area-1", minutes: 105 },
                        { areaId: "area-2", minutes: 95 },
                    ],
                    withoutAreaMinutes: 15,
                    totalMinutes: 215,
                    sessionCount: 5,
                    doneTaskCount: 0,
                },
            },
            review_cache_query_reviewed_window: {
                result: {
                    rows: [reviewedRow(1, 3, 2), reviewedRow(0, 1, 1)],
                    cut: false,
                },
            },
            notebook_game_note_facts_summary: {
                result: {
                    noteCount: 3,
                    takeawaysByCategory: [
                        { categoryId: "cat-1", categoryName: "Time trouble", count: 3 },
                        { categoryId: "cat-2", categoryName: "Calculation", count: 2 },
                    ],
                    principlesKept: 5,
                    principlesBroken: 2,
                },
            },
            notebook_earlier_monthly_ratings: {
                result: [
                    {
                        startDate: "2026-09-01",
                        endDate: "2026-09-30",
                        ratings: [
                            { label: "Lichess rapid", value: 1640 },
                            { label: "OTB", value: 1715 },
                        ],
                    },
                    {
                        startDate: "2026-08-01",
                        endDate: "2026-08-31",
                        ratings: [
                            { label: "Lichess rapid", value: 1605 },
                            { label: "OTB", value: 1700 },
                        ],
                    },
                    {
                        startDate: "2026-07-01",
                        endDate: "2026-07-31",
                        ratings: [{ label: "Lichess rapid", value: 1580 }],
                    },
                ],
            },
        },
    });

    await page.goto("/coach?section=training&view=reviews");

    if (testInfo.project.name === "coach-page-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page.getByTestId("coach-review-offer-bar")).toBeHidden();
    await expect(page.getByTestId("training-reviews-offers")).toBeVisible();
    await expectSharedOfferColumns(page, "training-reviews-offer");
    await expect(page.getByTestId("training-reviews-view")).toBeVisible();
    await expect(page.getByTestId("training-review-card")).toHaveCount(1);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-training-reviews.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Weekly review dialog with all three fact blocks populated.
    await page.getByTestId("training-reviews-offer-start-week").click();
    await expect(page.getByTestId("training-review-dialog")).toBeVisible();
    await expect(page.getByTestId("training-review-facts-training-area-0")).toBeVisible();
    await expect(page.getByTestId("training-review-facts-training-area-1")).toBeVisible();
    await expect(page.getByTestId("training-review-facts-mistake-losesMaterial")).toBeVisible();
    await expect(page.getByTestId("training-review-facts-mistake-missesMaterial")).toBeVisible();
    await expect(page.getByTestId("training-review-facts-category-0")).toBeVisible();
    await expect(page.getByTestId("training-review-facts-category-1")).toBeVisible();
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-training-weekly-review.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Close weekly dialog and open monthly review dialog with earlier rating lines & trend plots.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("training-review-dialog")).toBeHidden();

    await page.getByTestId("training-reviews-offer-start-month").click();
    await expect(page.getByTestId("training-review-dialog")).toBeVisible();
    await expect(page.getByTestId("training-review-ratings-section")).toBeVisible();
    await expect(page.getByTestId("training-review-rating-trend-0")).toBeVisible();
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-training-monthly-review.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("Coach's notes on the Profile section show the notes with mark, change list, and undo across themes (step 21)", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript(
        ({ isDim }) => {
            if (isDim) {
                localStorage.setItem("mantine-color-scheme-value", "dark");
                localStorage.setItem("theme-variant", JSON.stringify("dim"));
            }
            // Keep the Coach's notes snapshots focused on the notes without the Phase 2 intro card.
            localStorage.setItem("personal-coach-intro-dismissed", JSON.stringify(true));
        },
        { isDim: testInfo.project.name === "coach-page-dim" },
    );

    const coachNotes = [
        {
            id: "cn-1",
            kind: "coachNote",
            writer: "coach",
            title: "Time trouble around move 15",
            body: "Often spends 7–9 minutes on the first middlegame decision in 15+10 games, then rushes moves 25–35.",
            group: "Habits",
            source: null,
            inFocus: false,
            archived: false,
            positionFen: null,
            orientation: null,
            lineSan: [],
            createdAt: 1732800000000,
            updatedAt: 1732870000000,
        },
        {
            id: "cn-2",
            kind: "coachNote",
            writer: "coach",
            title: "Prefers concrete calculation over general advice",
            body: "Responds best to short tactical examples from recent rapid games.",
            group: null,
            source: null,
            inFocus: false,
            archived: false,
            positionFen: null,
            orientation: null,
            lineSan: [],
            createdAt: 1732700000000,
            updatedAt: 1732750000000,
        },
    ];

    const changes = [
        {
            id: "chg-1",
            changedAt: 1732870000000,
            turnId: "turn-2",
            action: "changed",
            entryId: "cn-1",
            entryKind: "coachNote",
            entryTitle: "Time trouble around move 15",
            undone: false,
            canUndo: true,
        },
        {
            id: "chg-2",
            changedAt: 1732750000000,
            turnId: "turn-1",
            action: "written",
            entryId: "cn-2",
            entryKind: "coachNote",
            entryTitle: "Prefers concrete calculation over general advice",
            undone: false,
            canUndo: true,
        },
        {
            id: "chg-3",
            changedAt: 1732650000000,
            turnId: "turn-0",
            action: "archived",
            entryId: "cn-old",
            entryKind: "coachNote",
            entryTitle: "Old opening note",
            undone: true,
            canUndo: false,
        },
    ];

    await mockScenario({
        commands: {
            coach_available: { result: true },
            notebook_list_entries: {
                result: {
                    entries: coachNotes,
                    total: coachNotes.length,
                    counts: {
                        principles: 2,
                        lessons: 1,
                        notes: 1,
                        coachNotes: coachNotes.length,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 1,
                    groups: ["Habits"],
                    latestBackupDate: "2026-11-29",
                },
            },
            notebook_list_coach_changes: {
                result: changes,
            },
            notebook_undo_coach_change: { result: null },
            notebook_get_player_profile: { result: { fields: [] } },
        },
    });

    // Step 21: the Coach's notes live on the Profile section; an old link lands there.
    await page.goto("/coach?section=notebook&kind=coachNote");
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page).toHaveURL(/\/coach\?section=profile$/);
    await expect(page.getByTestId("coach-profile-notes")).toBeVisible();
    await expect(page.getByTestId("notebook-tab-coachNote")).toHaveCount(0);
    await expect(page.getByTestId("notebook-entry-card-cn-1")).toHaveCount(1);
    await expect(page.getByTestId("notebook-entry-card-cn-1")).toBeVisible();
    const coachBadge = page.getByTestId("notebook-coach-badge-cn-1");
    await expect(coachBadge).toBeVisible();
    // A colour the theme does not have leaves the mark as loose capitals: no fill, no border.
    await expect(coachBadge).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(coachBadge).toHaveCSS("border-top-style", "solid");
    await expect(coachBadge).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
    await expect(page.getByTestId("coach-profile-tab-notes")).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.getByTestId("coach-profile-tab-notes")).toContainText("2");
    await expect(page.getByTestId("notebook-coach-changes-list")).toHaveCount(0);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-notebook-coach-notes.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await page.getByTestId("coach-profile-tab-procedures").click();
    await expect(page.getByTestId("notebook-empty-procedures")).toBeVisible();
    await expect(page.getByTestId("notebook-new-button")).toHaveCount(1);
    await expect(page.getByTestId("notebook-entry-card-cn-1")).toHaveCount(0);

    // Recent changes: a tab of its own, by day.
    await page.getByTestId("coach-profile-tab-changes").click();
    await expect(page.getByTestId("coach-changes-day")).toHaveCount(3);
    await expect(page.getByTestId("coach-change-line-chg-1")).toBeVisible();
    await expect(page.getByTestId("coach-change-undo-chg-1")).toBeVisible();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-profile-changes.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // The tab stays the open one when the section is left and opened again.
    const sections = page.getByTestId("coach-section-switch");
    await sections.getByText("Training", { exact: true }).click();
    await expect(page.getByTestId("coach-training-section")).toBeVisible();
    await sections.getByText("Profile", { exact: true }).click();
    await expect(page.getByTestId("notebook-coach-changes-list")).toBeVisible();
});

test("Coach Profile section shows the player's words, marks the Coach's, and saves a field when it is left (step 18)", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }
    const profile = (style: string) => ({
        fields: [
            { field: "style", text: style, writer: "user", updatedAt: 1_764_000_000_000 },
            {
                field: "timeManagement",
                text: "Often in time trouble after move 30 in classical games.",
                writer: "coach",
                updatedAt: 1_764_000_000_000,
            },
        ],
    });
    await mockScenario({
        commands: {
            notebook_get_player_profile: { result: profile("Aggressive, likes open positions.") },
            notebook_set_player_profile_field: {
                result: profile("Aggressive, likes open positions and the King's Gambit."),
            },
        },
    });
    await page.goto("/coach?section=profile");

    const card = page.getByTestId("coach-profile");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("coach-profile-field-style")).toHaveValue(
        "Aggressive, likes open positions.",
    );
    await expect(card).toContainText("Last changed by the Coach");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(card).toHaveScreenshot("coach-profile.png", {
        stylePath: [scrollbarFreeScreenshot, coachCardScreenshot],
    });

    const style = page.getByTestId("coach-profile-field-style");
    await style.fill("Aggressive, likes open positions and the King's Gambit.");
    await style.blur();
    await expect(card).toContainText("Saved");
    const saves = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => call.command === "notebook_set_player_profile_field")
            .map((call) => call.args),
    );
    expect(saves).toEqual([
        {
            field: "style",
            text: "Aggressive, likes open positions and the King's Gambit.",
            base: { kind: "loaded", updatedAt: 1_764_000_000_000 },
        },
    ]);

    // A text over the limit is never sent: it is still there, and marked, after another section.
    const other = page.getByTestId("coach-profile-field-other");
    await other.fill("x".repeat(601));
    const sections = page.getByTestId("coach-section-switch");
    await sections.getByText("Notebook", { exact: true }).click();
    await expect(card).toBeHidden();
    await sections.getByText("Profile", { exact: true }).click();
    await expect(other).toHaveValue("x".repeat(601));
    await expect(page.getByTestId("coach-profile-tab-unsaved-about")).toBeVisible();
});

test("Coach Look-ups card lists the Library's databases, each on until switched off (step 18)", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({
        commands: databaseCommands("mega", "mega-2024.db3", {
            title: "Mega Database 2024",
            description: "",
            player_count: 900_000,
            event_count: 300_000,
            game_count: 10_000_000,
            storage_size: "4000000000",
            indexed: true,
        }),
    });
    await page.goto("/coach");

    const card = page.getByTestId("coach-lookups-card");
    await card.scrollIntoViewIfNeeded();
    const row = card.getByTestId("coach-lookup-row");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Mega Database 2024");
    const toggle = card.getByRole("switch", { name: "Let the Coach look up Mega Database 2024" });
    await expect(toggle).toBeChecked();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(card).toHaveScreenshot("coach-lookups.png", {
        stylePath: [scrollbarFreeScreenshot, coachCardScreenshot],
    });

    await toggle.click({ force: true });
    await expect(toggle).not.toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("coach-lookup-off"))).toBe(
        JSON.stringify({ off: [{ kind: "database", fileName: "mega-2024.db3" }] }),
    );
});

test("Coach Write access card lets the Coach write game notes, game comments and training until switched off (areas 1 to 3)", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await mockScenario({});
    await page.goto("/coach");

    const card = page.getByTestId("coach-write-access-card");
    await card.scrollIntoViewIfNeeded();
    const toggle = card.getByRole("switch", { name: "Game notes" });
    await expect(toggle).toBeChecked();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(card).toHaveScreenshot("coach-write-access.png", {
        stylePath: [scrollbarFreeScreenshot, coachCardScreenshot],
    });

    const comments = card.getByRole("switch", { name: "Games and repertoires" });
    const training = card.getByRole("switch", { name: "Training" });
    await expect(comments).toBeChecked();
    await expect(training).toBeChecked();
    await toggle.click({ force: true });
    await expect(toggle).not.toBeChecked();
    await expect(comments).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("coach-writes"))).toBe(
        JSON.stringify({ version: 3, gameNotes: false, gameComments: true, training: true }),
    );
    await comments.click({ force: true });
    await expect(comments).not.toBeChecked();
    await training.click({ force: true });
    await expect(training).not.toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("coach-writes"))).toBe(
        JSON.stringify({ version: 3, gameNotes: false, gameComments: false, training: false }),
    );

    // The choice comes back after a reload.
    await preserveStorageForReload(page);
    await card.scrollIntoViewIfNeeded();
    await expect(toggle).not.toBeChecked();
    await expect(comments).not.toBeChecked();
    await expect(training).not.toBeChecked();
});

test("Coach Write access card with unreadable settings writes nothing until reset (areas 1 to 3)", async ({
    page,
    mockScenario,
}) => {
    await page.addInitScript(() => localStorage.setItem("coach-writes", "{"));
    await mockScenario({});
    await page.goto("/coach");

    const card = page.getByTestId("coach-write-access-card");
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByTestId("coach-write-access-unreadable")).toBeVisible();
    const toggle = card.getByRole("switch", { name: "Game notes" });
    const comments = card.getByRole("switch", { name: "Games and repertoires" });
    const training = card.getByRole("switch", { name: "Training" });
    await expect(toggle).not.toBeChecked();
    await expect(comments).not.toBeChecked();
    await expect(comments).toBeDisabled();
    await expect(training).not.toBeChecked();
    await expect(training).toBeDisabled();
    // The unreadable bytes stay until the player resets them.
    expect(await page.evaluate(() => localStorage.getItem("coach-writes"))).toBe("{");
    await card.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(toggle).toBeChecked();
    await expect(comments).toBeChecked();
    await expect(training).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("coach-writes"))).toBe(
        JSON.stringify({ version: 3, gameNotes: true, gameComments: true, training: true }),
    );
});

function personalCoachMockCommands(options: { withModel?: boolean } = {}) {
    const withModel = options.withModel ?? true;
    return {
        coach_available: { result: true },
        coach_connection_handles: { result: ["conn-1"] },
        coach_connections: {
            result: [
                {
                    handle: "conn-1",
                    kind: "api",
                    label: "OpenAI",
                    address: "https://api.openai.com/v1",
                    hasKey: true,
                    status: "ready",
                },
            ],
        },
        coach_models: {
            result: {
                models: withModel
                    ? [
                          {
                              id: "gpt-test",
                              name: "GPT Test",
                              effortLevels: [],
                              defaultEffort: null,
                          },
                      ]
                    : [],
                truncated: false,
            },
        },
    };
}

test("Coach introduction card is shown while no connection accepted the notice, beside Ask the Coach", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }

    await mockScenario({
        commands: personalCoachMockCommands(),
    });

    await page.goto("/coach");
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    await expect(page.getByTestId("coach-intro-card")).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask the Coach", exact: true })).toBeVisible();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-personal-intro.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("Personal Coach notice names the ratings and training materials it sends", async ({
    page,
    mockScenario,
    assertAccessible,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }
    // An acceptance of an earlier notice text does not turn the personal coach on (steps 3c, 4, 4b,
    // 5a, 5b, 5c, 6, 8, 18, 19 and 20); the newest of them (-v11) makes the card say what
    // happened (step 8b).
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v2", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v3", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v4", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v5", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v6", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v7", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v8", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v9", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v10", JSON.stringify(["conn-1"]));
        localStorage.setItem("personal-coach-notice-accepted-v11", JSON.stringify(["conn-1"]));
    });

    await mockScenario({
        commands: personalCoachMockCommands(),
    });

    await page.goto("/coach");
    // Step 8b: a connection that was on under the earlier text gets the "changed" form of the card.
    const introCard = page.getByTestId("coach-intro-card");
    await expect(introCard).toBeVisible();
    await expect(introCard).toHaveAttribute("data-form", "changed");
    await expect(introCard).toContainText("What your personal Coach sends has changed");
    await expect(introCard).toContainText("You had accepted the Coach's notice for OpenAI.");
    if (["coach-page", "coach-page-dark", "coach-page-320"].includes(testInfo.project.name)) {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertAccessible();
        await expect(introCard).toHaveScreenshot("coach-8b-changed-card.png");
    }
    await page.getByRole("button", { name: "See what it sends now" }).click();

    const notice = page.getByRole("dialog", { name: "What the Coach sends" });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(
        "Once you accept this notice for OpenAI, your questions to the Coach send the following to OpenAI.",
    );
    // Step 8: the notice is set in sections, each a heading with its list.
    for (const heading of [
        "With every question",
        "When the Coach looks something up for its answer",
        "When you ask from an analysis board, also",
        "Only when you start it yourself",
    ]) {
        await expect(notice.getByRole("heading", { name: heading })).toBeVisible();
    }
    // Step 7: the conversation carries what the Coach looked up for the question before.
    await expect(notice.getByTestId("personal-coach-notice-every-question")).toContainText(
        "including what the Coach looked up for your previous question",
    );
    await expect(notice.getByTestId("personal-coach-notice-every-question")).toContainText(
        "both players' ratings and the site, with your newest rating for each site and time control",
    );
    // Step 6: an attached file's name, its parts' titles and the parts the Coach reads; v18: the
    // pictures whose positions it reads.
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "its name, the titles of its parts, search results and the parts the Coach reads and the pictures whose positions it reads",
    );
    await expect(notice.getByTestId("personal-coach-notice-board")).toContainText(
        "What the engine and your reference database on this computer say about the position",
    );
    // Step 8: the notes import's comparison sends the notebook's titles and beginnings.
    await expect(notice.getByTestId("personal-coach-notice-on-start")).toContainText(
        "the titles and beginnings of the principles, lessons and notes already in your notebook",
    );
    // Step 18: the profile and the overview with every question; the repertoire, practice and
    // database look-ups.
    await expect(notice.getByTestId("personal-coach-notice-every-question")).toContainText(
        "Your profile in your own words",
    );
    // Step 21: the background is a look-up; every question carries the notebook map.
    await expect(notice.getByTestId("personal-coach-notice-every-question")).toContainText(
        "whether you saved a chess background, how long it is and when it last changed",
    );
    await expect(notice.getByTestId("personal-coach-notice-every-question")).toContainText(
        "a map of your notebook",
    );
    // Package A / v16: every question also carries the procedures index.
    await expect(notice.getByTestId("personal-coach-notice-every-question")).toContainText(
        "an index of your procedures with title and when to use",
    );
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "Your chess background",
    );
    await expect(notice.getByTestId("personal-coach-notice-every-question")).toContainText(
        "your practice state, and the names of your databases",
    );
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "Lines of your repertoire with your comments, arrows and marked squares, and your practice results",
    );
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "except those you switched off, and the opponent preparation built from them",
    );
    // Package C / v17: the stored practice sessions, and the one "Feedback from the Coach" sends.
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "Your practice sessions in repertoire Practice, ChessRiddle Training, the offline puzzles and the endgame trainer",
    );
    await expect(notice.getByTestId("personal-coach-notice-on-start")).toContainText(
        "Feedback from the Coach: the practice session you send",
    );
    // Training options / v20: whether a ChessRiddle account is connected.
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "Whether a ChessRiddle account is connected",
    );
    // The account's puzzles / v23: attempts made outside this Studio; v25: Duels and Arenas.
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "your puzzle attempts from the website, the app and Studio on other computers, including rated Duels and finished Arenas",
    );
    // Full access / v26: Studio's settings.
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "Studio's settings for display, language, spell checking, tabs, board, engine start, sound, reading aloud, saving, notation, repertoire depth, practice, puzzles, game report and automatic review",
    );
    // Own games / v27: the own names and the sources that count as the player's games.
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "Your own player names, the names of your connected accounts and which databases count as your games",
    );
    // Opening books / v28: the ChessBase books of the opening explorer.
    await expect(notice.getByTestId("personal-coach-notice-look-up")).toContainText(
        "The names of the ChessBase opening books in your opening explorer and what they hold for a position",
    );

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-3c-notice.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Step 8b (U1): the buttons are in view without scrolling, while the sections scroll behind
    // them, at every window size, including a short one.
    const accept = notice.getByRole("button", { name: "Accept", exact: true });
    const cancel = notice.getByRole("button", { name: "Cancel", exact: true });
    const footer = notice.getByTestId("ai-notice-footer");
    const content = page.locator(".mantine-Modal-content");
    const expectButtonsInView = async () => {
        await expect(accept).toBeInViewport({ ratio: 1 });
        await expect(cancel).toBeInViewport({ ratio: 1 });
        await expect(accept).toBeEnabled();
    };
    await expectButtonsInView();
    await expect(footer).toHaveAttribute("data-scrollable", "true");
    // The sections scroll to their last line, which ends above the buttons.
    await content.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    const closing = notice.getByText("The Coach keeps its own memory of you", {
        exact: false,
    });
    await expect(closing).toBeInViewport({ ratio: 1 });
    const closingBox = await closing.boundingBox();
    const footerBox = await footer.boundingBox();
    expect(closingBox!.y + closingBox!.height).toBeLessThanOrEqual(footerBox!.y);
    await expectButtonsInView();
    if (testInfo.project.name === "coach-page-320") {
        await waitForTransitionsSettled(page);
        await expect(page).toHaveScreenshot("coach-8-notice-end.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
    // The keyboard scrolls the sections from where the dialog puts the focus (after the
    // screenshots: a key press shows the focus ring).
    await content.evaluate((element) => element.scrollTo(0, 0));
    await page.keyboard.press("PageDown");
    await expect.poll(() => content.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    if (testInfo.project.name === "coach-page") {
        // A short window: the buttons are still in view, and Escape still closes the notice.
        await page.setViewportSize({ width: 1024, height: 600 });
        await content.evaluate((element) => element.scrollTo(0, 0));
        await expectButtonsInView();
        await page.keyboard.press("Escape");
        await expect(notice).toHaveCount(0);
        await page.getByRole("button", { name: "See what it sends now" }).click();
        await expect(notice).toBeVisible();
        await expectButtonsInView();
        await cancel.click();
        await expect(notice).toHaveCount(0);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByRole("button", { name: "See what it sends now" }).click();
        await expect(notice).toBeVisible();
    }

    // Accepting stores the connection under the new key; the earlier keys stay as they were (read, never written).
    await notice.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(notice).toHaveCount(0);
    const stored = await page.evaluate(() => ({
        current: localStorage.getItem("personal-coach-notice-accepted-v31"),
        v11: localStorage.getItem("personal-coach-notice-accepted-v11"),
        v9: localStorage.getItem("personal-coach-notice-accepted-v9"),
        v10: localStorage.getItem("personal-coach-notice-accepted-v10"),
        earlier: localStorage.getItem("personal-coach-notice-accepted"),
        v8: localStorage.getItem("personal-coach-notice-accepted-v8"),
        v2: localStorage.getItem("personal-coach-notice-accepted-v2"),
        v3: localStorage.getItem("personal-coach-notice-accepted-v3"),
        v4: localStorage.getItem("personal-coach-notice-accepted-v4"),
        v5: localStorage.getItem("personal-coach-notice-accepted-v5"),
        v6: localStorage.getItem("personal-coach-notice-accepted-v6"),
        v7: localStorage.getItem("personal-coach-notice-accepted-v7"),
    }));
    expect(JSON.parse(stored.current ?? "[]")).toEqual(["conn-1"]);
    expect(stored.earlier).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v2).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v3).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v4).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v5).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v6).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v7).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v8).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v9).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v10).toBe(JSON.stringify(["conn-1"]));
    expect(stored.v11).toBe(JSON.stringify(["conn-1"]));
});

test("Personal Coach: a scripted turn finds and reads one of the player's games, its activity line naming the players", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript(
        ({ isDim }) => {
            if (isDim) {
                localStorage.setItem("mantine-color-scheme-value", "dark");
                localStorage.setItem("theme-variant", JSON.stringify("dim"));
            }
            localStorage.setItem(
                "own-games-identity",
                JSON.stringify({
                    names: ["Felix"],
                    sources: [{ kind: "database", fileName: "my-games.db3" }],
                }),
            );
            localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
            localStorage.setItem(
                "coach-selection",
                JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
            );
        },
        { isDim: testInfo.project.name === "coach-page-dim" },
    );

    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            review_cache_query_reviewed_window: {
                result: { rows: sampleReviewedRows(), cut: false },
            },
            // Held, so the running turn with its activity line can be seen and measured.
            personal_turn: {
                hold: true,
                result: {
                    type: "completed",
                    text: "In your game against Elena you left your Sicilian file on move 5 with Be7; your own comment there says you were unsure.",
                    segments: [
                        {
                            type: "text",
                            text: "In your game against Elena you left your Sicilian file on move 5 with Be7; your own comment there says you were unsure.",
                        },
                    ],
                },
            },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    await expect(page.getByTestId("coach-insights-metrics")).toContainText(
        "Based on 30 reviewed games",
    );

    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("What went wrong in my last game against Elena?");
    await composer.press("Enter");

    type TurnArgs = { id?: string; turn?: { rulesVersion?: number; digest?: { text?: string } } };
    let args: TurnArgs | undefined;
    await expect
        .poll(async () => {
            const call = await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .find(({ command }) => command === "personal_turn"),
            );
            args = call?.args as TurnArgs | undefined;
            return args?.id;
        })
        .toBeTruthy();
    // The turn carries the review rules version, and every digest line names its game's identifier.
    expect(args?.turn?.rulesVersion).toBe(1);
    expect(args?.turn?.digest?.text).toMatch(/\n- \[[0-9a-f]{12}\] 2026\.11\./);

    const running = panel.getByTestId("personal-coach-running");
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: args!.id!,
            update: { type: "activity", source: "findingGames", text: null },
        },
    });
    await expect(running).toContainText("Looking through your games…");
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: args!.id!,
            update: { type: "activity", source: "readingGame", text: "Elena – Felix" },
        },
    });
    await expect(running).toContainText("Reading your game Elena – Felix…");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-4b-reading-game.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: args!.id!,
            update: {
                type: "text",
                delta: "In your game against Elena you left your Sicilian file",
            },
        },
    });
    await releaseHeld(page, "personal_turn");
    await expect(panel.getByTestId("personal-coach-answer")).toContainText(
        "your own comment there says you were unsure",
    );
    await expect(running).toHaveCount(0);
});

test("Personal Coach: a failed answer's error line reads at AA contrast on the card in every theme (f-20261203-03)", async ({
    page,
    mockScenario,
    assertAccessible,
}, testInfo) => {
    const projectName = testInfo.project.name;
    test.skip(
        !["coach-page", "coach-page-dark", "coach-page-dim"].includes(projectName),
        "light, dark and Dim carry the colour",
    );
    await page.addInitScript(
        ({ isDim }) => {
            if (isDim) {
                localStorage.setItem("mantine-color-scheme-value", "dark");
                localStorage.setItem("theme-variant", JSON.stringify("dim"));
            }
            localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
            localStorage.setItem(
                "coach-selection",
                JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
            );
        },
        { isDim: projectName === "coach-page-dim" },
    );
    await mockScenario({
        commands: { ...personalCoachMockCommands(), personal_turn: { error: "network" } },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("What should I train this week?");
    await composer.press("Enter");

    await expect(panel.getByRole("alert")).toHaveText(
        "The service could not be reached. Check the address and your connection.",
    );
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    // axe's colour-contrast rule measured this line at 3.79:1 in dark before the theme fix.
    await assertAccessible();
});

test("Personal Coach: an answer links one of the player's games, never shows the mark, and opens the game with its review (step 9)", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    const dbHandle = { id: { id: "db-own-1" }, kind: "database" };
    const ownGame = {
        id: 1,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        event: "Club Rapid",
        event_id: 1,
        site: "https://lichess.org/abcdefgh",
        site_id: 1,
        date: "2026.11.27",
        time: "18:30:00",
        round: "1",
        white: "Felix",
        white_id: 1,
        white_elo: null,
        black: "Elena",
        black_id: 2,
        black_elo: null,
        result: "0-1",
        time_control: "600+5",
        eco: "C20",
        ply_count: 14,
        moves: "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 0-1",
    };
    const contentId = await gameContentId(ownGame);
    const id = contentId.slice(0, 12);
    await page.addInitScript(
        ({ isDim }) => {
            if (isDim) {
                localStorage.setItem("mantine-color-scheme-value", "dark");
                localStorage.setItem("theme-variant", JSON.stringify("dim"));
            }
            localStorage.setItem(
                "own-games-identity",
                JSON.stringify({
                    names: ["Felix"],
                    sources: [{ kind: "database", fileName: "my-games.db3" }],
                }),
            );
            localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
            localStorage.setItem(
                "coach-selection",
                JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
            );
        },
        { isDim: testInfo.project.name === "coach-page-dim" },
    );

    const answerText = `Your most recent loss was against Elena [[game:${id}]]. It went wrong on move 6, when 6. Re1 let Black expand with b5.`;
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            review_cache_query_reviewed_window: {
                result: { rows: sampleReviewedRows(), cut: false },
            },
            list_workspace_databases: {
                result: {
                    entries: [
                        { handle: dbHandle, filename: "my-games.db3", availability: "available" },
                    ],
                    unread: [],
                },
            },
            get_db_info: {
                result: {
                    status: "ready",
                    filename: "my-games.db3",
                    title: "My Games",
                    description: "",
                    player_count: 2,
                    event_count: 1,
                    game_count: 1,
                    storage_size: 1024,
                    indexed: true,
                },
            },
            get_games: { result: { data: [ownGame], count: 1 } },
            get_db_game: { result: { kind: "found", game: ownGame } },
            // The opened game's moves, read by the native PGN reader.
            lex_pgn: {
                pgnTokens: {
                    [ownGame.moves]: [
                        { type: "San", value: "e4" },
                        { type: "San", value: "e5" },
                        { type: "San", value: "Nf3" },
                        { type: "San", value: "Nc6" },
                        { type: "San", value: "Bb5" },
                        { type: "San", value: "a6" },
                        { type: "San", value: "Ba4" },
                        { type: "San", value: "Nf6" },
                        { type: "San", value: "O-O" },
                        { type: "San", value: "Be7" },
                        { type: "San", value: "Re1" },
                        { type: "San", value: "b5" },
                        { type: "San", value: "Bb3" },
                        { type: "San", value: "d6" },
                        { type: "Outcome", value: "0-1" },
                    ],
                },
            },
            review_cache_reconcile_source: {
                result: { pending: [], counts: { reviewed: 1, failed: 0 } },
            },
            // Held, so the streamed text can be seen before the answer completes.
            personal_turn: {
                hold: true,
                result: {
                    type: "completed",
                    text: answerText,
                    segments: [
                        { type: "text", text: "Your most recent loss was against Elena " },
                        {
                            type: "game",
                            game: {
                                sourceId: "database:my-games.db3",
                                contentId,
                                rowNumberHint: 1,
                                players: "Felix – Elena",
                                dateKey: "20261127",
                            },
                        },
                        {
                            type: "text",
                            text: ". It went wrong on move 6, when 6. Re1 let Black expand with b5.",
                        },
                    ],
                },
            },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("Show me my most recent loss and tell me where it went wrong.");
    await composer.press("Enter");

    let turnId: string | undefined;
    await expect
        .poll(async () => {
            const call = await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .find(({ command }) => command === "personal_turn"),
            );
            turnId = (call?.args as { id?: string } | undefined)?.id;
            return turnId;
        })
        .toBeTruthy();

    // A streamed mark is never shown: neither while it is written nor once it is complete.
    const running = panel.getByTestId("personal-coach-running");
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: turnId!,
            update: { type: "text", delta: "Your most recent loss was against Elena [[game:" },
        },
    });
    await expect(running).toContainText("Your most recent loss was against Elena");
    await expect(running).not.toContainText("[[");
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: { turn: turnId!, update: { type: "text", delta: `${id}]]. It went wrong` } },
    });
    await expect(running).toContainText("against Elena . It went wrong");
    await expect(running).not.toContainText("game:");

    await releaseHeld(page, "personal_turn");
    const answer = panel.getByTestId("personal-coach-answer");
    const link = answer.getByRole("button", {
        name: "Open the game Felix – Elena, Nov 27, 2026",
        exact: true,
    });
    await expect(link).toBeVisible();
    await expect(link).toHaveText("Felix – Elena, Nov 27, 2026");
    await expect(answer).not.toContainText("[[");
    await expect(running).toHaveCount(0);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-9-game-link.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // The click opens the game from the player's own database in an analysis tab, Review in front.
    await link.click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("tab", { name: "Report", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    const reads = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "get_db_game")
            .map(({ args }) => args),
    );
    expect(reads.length).toBeGreaterThan(0);
});

test("Personal Coach: a scripted turn searches and reads an attached file, its activity line naming the material (step 6)", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript(
        ({ isDim, key }) => {
            if (isDim) {
                localStorage.setItem("mantine-color-scheme-value", "dark");
                localStorage.setItem("theme-variant", JSON.stringify("dim"));
            }
            localStorage.setItem(key, JSON.stringify(["conn-1"]));
            localStorage.setItem(
                "coach-selection",
                JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
            );
        },
        { isDim: testInfo.project.name === "coach-page-dim", key: PERSONAL_COACH_NOTICE_KEY },
    );

    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            // Held, so the running turn with its activity line can be seen and measured.
            personal_turn: {
                hold: true,
                result: {
                    type: "completed",
                    text: "Your Endgame Manual (part 3, pages 41–44) builds the bridge with the rook on the fourth rank.",
                    segments: [
                        {
                            type: "text",
                            text: "Your Endgame Manual (part 3, pages 41–44) builds the bridge with the rook on the fourth rank.",
                        },
                    ],
                },
            },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("What does my endgame book say about the Lucena position?");
    await composer.press("Enter");

    let turnId: string | undefined;
    await expect
        .poll(async () => {
            const call = await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .find(({ command }) => command === "personal_turn"),
            );
            turnId = (call?.args as { id?: string } | undefined)?.id;
            return turnId;
        })
        .toBeTruthy();

    const running = panel.getByTestId("personal-coach-running");
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: turnId!,
            update: { type: "activity", source: "searchingMaterials", text: null },
        },
    });
    await expect(running).toContainText("Looking through your materials…");
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: turnId!,
            update: { type: "activity", source: "readingMaterial", text: "Endgame Manual" },
        },
    });
    await expect(running).toContainText("Reading “Endgame Manual”…");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-6-reading-material.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await releaseHeld(page, "personal_turn");
    await expect(panel.getByTestId("personal-coach-answer")).toContainText(
        "builds the bridge with the rook on the fourth rank",
    );
    await expect(running).toHaveCount(0);
});

test("Personal Coach dock, header button, scripted turn, page persistence, and analysis tab hiding", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript(
        ({ isDim }) => {
            if (isDim) {
                localStorage.setItem("mantine-color-scheme-value", "dark");
                localStorage.setItem("theme-variant", JSON.stringify("dim"));
            }
            localStorage.setItem(
                "own-games-identity",
                JSON.stringify({
                    names: ["Felix"],
                    sources: [{ kind: "database", fileName: "my-games.db3" }],
                }),
            );
            localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
            localStorage.setItem(
                "coach-selection",
                JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
            );
        },
        { isDim: testInfo.project.name === "coach-page-dim" },
    );

    const isNarrow =
        testInfo.project.name === "coach-page-320" || testInfo.project.name === "coach-page-scaled";
    const rows = sampleReviewedRows();

    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            review_cache_query_reviewed_window: {
                result: { rows, cut: false },
            },
            personal_turn: {
                result: {
                    type: "completed",
                    text: "Focus on your rook endgames this week and keep daily tactics steady.",
                    segments: [
                        {
                            type: "text",
                            text: "Focus on your rook endgames this week and keep daily tactics steady.",
                        },
                    ],
                },
                delay: 400,
            },
        },
    });

    await page.goto("/coach");
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    const askCoachBtn = page.getByRole("button", { name: "Ask the Coach", exact: true });
    await expect(askCoachBtn).toBeVisible();
    await askCoachBtn.click();

    const panel = page.getByTestId("coach-dock");
    await expect(panel).toBeVisible();
    if (isNarrow) {
        await expect(panel).toHaveAttribute("data-overlay", "true");
    } else {
        await expect(panel).not.toHaveAttribute("data-overlay", "true");
    }

    // Wait for Insights to finish loading so the Coach page provider reports the populated numbers.
    await expect(page.getByTestId("coach-insights-metrics")).toContainText(
        "Based on 30 reviewed games",
    );

    // Scripted turn: send a question, stream activity & text events, settle on command answer.
    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("What should I focus on this week?");
    await composer.press("Enter");

    let turnId: string | undefined;
    let firstTurnInput: { page?: string; pageText?: string } | undefined;
    await expect
        .poll(async () => {
            const call = await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .find(({ command }) => command === "personal_turn"),
            );
            const args = call?.args as
                | { id?: string; turn?: { page?: string; pageText?: string } }
                | undefined;
            turnId = args?.id;
            firstTurnInput = args?.turn;
            return turnId;
        })
        .toBeTruthy();

    expect(firstTurnInput?.page).toBe("coach");
    expect(firstTurnInput?.pageText).toContain("Section: My games");
    expect(firstTurnInput?.pageText).toContain("Last 30 games (30 reviewed games):");
    expect(firstTurnInput?.pageText).toContain("Overall accuracy:");

    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: turnId!,
            update: { type: "activity", source: "lookingUp", text: "endgames" },
        },
    });
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: turnId!,
            update: {
                type: "text",
                delta: "Focus on your rook endgames this week and keep daily tactics steady.",
            },
        },
    });

    await expect(panel.getByTestId("personal-coach-answer")).toContainText(
        "Focus on your rook endgames this week",
    );

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-personal-dock-games.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Switch to Notebook section, leave /coach and come back, then open an analysis tab.
    if (!isNarrow) {
        // Scroll Insights into view so the dock is captured beside Insights with its numbers.
        await page.getByTestId("coach-insights-card").scrollIntoViewIfNeeded();
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertNoHorizontalOverflow();
        await assertAccessible();

        await expect(page).toHaveScreenshot("coach-personal-dock-insights.png", {
            stylePath: scrollbarFreeScreenshot,
        });

        await page.getByTestId("coach-section-switch").scrollIntoViewIfNeeded();
        await page.getByTestId("coach-section-switch").getByText("Notebook").click();
        await expect(panel).toBeVisible();
        await expect(panel.getByTestId("personal-coach-answer")).toContainText(
            "Focus on your rook endgames this week",
        );

        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertNoHorizontalOverflow();
        await assertAccessible();

        await expect(page).toHaveScreenshot("coach-personal-dock-notebook.png", {
            stylePath: scrollbarFreeScreenshot,
        });

        // Send a second question on the Notebook section and verify its pageText carries Notebook context.
        await composer.fill("What is on my notebook tab?");
        await composer.press("Enter");
        let secondTurnInput: { page?: string; pageText?: string } | undefined;
        await expect
            .poll(async () => {
                const calls = await page.evaluate(() =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter(({ command }) => command === "personal_turn"),
                );
                if (calls.length < 2) return undefined;
                const args = calls[1]?.args as
                    | { turn?: { page?: string; pageText?: string } }
                    | undefined;
                secondTurnInput = args?.turn;
                return secondTurnInput;
            })
            .toBeTruthy();
        expect(secondTurnInput?.page).toBe("coach");
        expect(secondTurnInput?.pageText).toContain("Section: Notebook");
        expect(secondTurnInput?.pageText).toContain("Tab: Principles");
        await expect(panel.getByTestId("personal-coach-answer")).toHaveCount(2);

        // Leave /coach for /library and return: dock and scripted conversation stay intact.
        const nav = page.getByRole("navigation");
        await nav.getByRole("link", { name: "Library", exact: true }).click();
        await expect(page).toHaveURL(/\/library$/);
        await expect(panel).toBeVisible();
        await expect(panel.getByTestId("personal-coach-answer").first()).toContainText(
            "Focus on your rook endgames this week",
        );

        await nav.getByRole("link", { name: "Coach", exact: true }).click();
        await expect(page).toHaveURL(/\/coach/);
        await expect(panel).toBeVisible();
        await expect(panel.getByTestId("personal-coach-answer").first()).toContainText(
            "Focus on your rook endgames this week",
        );

        // Open a New Tab (non-analysis board tab): Coach dock stays visible; once "Analysis Board"
        // is chosen, the dock hides and "Ask the Coach" selects the board's Coach panel.
        await page.getByRole("button", { name: "New Tab", exact: true }).click();
        await expect(page.getByRole("button", { name: /^Analysis Board$/ })).toBeVisible();
        await expect(panel).toBeVisible();
        await page.getByRole("button", { name: /^Analysis Board$/ }).click();
        await expect(page.locator("cg-board")).toBeVisible();
        await expect(panel).toBeHidden();
        await askCoachBtn.click();
        await expect(panel).toBeHidden();
        await expect(page.getByRole("tab", { name: "Coach", exact: true })).toHaveAttribute(
            "aria-selected",
            "true",
        );
    }
});

test("Personal Coach scripted turn shows change line with Undo and Open in the dock", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name !== "coach-page" && testInfo.project.name !== "coach-page-dark") {
        return;
    }

    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });

    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            notebook_get_player_profile: { result: { fields: [] } },
            personal_turn: {
                result: {
                    type: "completed",
                    text: "I noted your 1900 rapid goal so we can tailor your endgame and tactics plan around it.",
                    segments: [
                        {
                            type: "text",
                            text: "I noted your 1900 rapid goal so we can tailor your endgame and tactics plan around it.",
                        },
                    ],
                },
                delay: 300,
            },
            notebook_list_coach_changes: {
                result: [
                    {
                        id: "chg-e2e-1",
                        changedAt: 1764417600000,
                        turnId: "turn-e2e-1",
                        action: "written",
                        entryId: "entry-e2e-1",
                        entryKind: "coachNote",
                        entryTitle: "Goal: 1900 rapid",
                        undone: false,
                        canUndo: true,
                    },
                ],
            },
            notebook_undo_coach_change: { result: null },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();

    const panel = page.getByTestId("coach-dock");
    await expect(panel).toBeVisible();

    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("My goal for this year is to reach 1900 rapid.");
    await composer.press("Enter");

    let turnId: string | undefined;
    await expect
        .poll(async () => {
            const call = await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .find(({ command }) => command === "personal_turn"),
            );
            turnId = (call?.args as { id?: string } | undefined)?.id;
            return turnId;
        })
        .toBeTruthy();

    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: turnId!,
            update: { type: "activity", source: "noting", text: "Goal: 1900 rapid" },
        },
    });
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: turnId!,
            update: {
                type: "text",
                delta: "I noted your 1900 rapid goal so we can tailor your endgame and tactics plan around it.",
            },
        },
    });

    const changeLine = panel.getByTestId("coach-change-line-chg-e2e-1");
    await expect(changeLine).toBeVisible();
    await expect(changeLine).toContainText("Noted");
    await expect(changeLine).toContainText("Goal: 1900 rapid");
    await expect(panel.getByTestId("coach-change-undo-chg-e2e-1")).toBeVisible();
    await expect(panel.getByTestId("coach-change-open-chg-e2e-1")).toBeVisible();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-personal-dock-change-line.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Undo marks the line undone, and Open navigates to the Coach's notes on the Profile section
    // while keeping the dock open (step 21).
    await panel.getByTestId("coach-change-undo-chg-e2e-1").click();
    await expect(panel.getByTestId("coach-change-status-chg-e2e-1")).toHaveText("Undone");

    await panel.getByTestId("coach-change-open-chg-e2e-1").click();
    await expect(page).toHaveURL(/\/coach\?section=profile$/);
    await expect(page.getByTestId("coach-profile-notes")).toBeVisible();
    await expect(panel).toBeVisible();
});

/** The dock's empty personal conversation without any Coach's note (step 10's start card). */
async function openDockWithoutNotes(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
) {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });

    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            notebook_list_entries: { result: { entries: [], total: 0 } },
            personal_turn: {
                result: {
                    type: "completed",
                    text: "Welcome! What chess goal would you like to work toward first?",
                    segments: [
                        {
                            type: "text",
                            text: "Welcome! What chess goal would you like to work toward first?",
                        },
                    ],
                },
            },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();

    const panel = page.getByTestId("coach-dock");
    await expect(panel).toBeVisible();
    return panel;
}

test("Personal Coach empty dock shows the start card when Coach has no notes and Start sends the fixed setup message", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (
        testInfo.project.name !== "coach-page" &&
        testInfo.project.name !== "coach-page-dark" &&
        testInfo.project.name !== "coach-page-320"
    ) {
        return;
    }

    const panel = await openDockWithoutNotes(page, mockScenario);
    const card = panel.getByRole("region", { name: "Let the Coach get to know you" });
    await expect(card).toBeVisible();
    await expect(card).toContainText("you can skip any question");
    await expect(panel.getByTestId("personal-coach-setup-button")).toHaveCount(0);
    await expect(panel.getByTestId("personal-coach-empty")).toContainText(
        "Ask about your training plan, recent games, principles or notebook.",
    );

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-personal-dock-setup.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // "Start" sends the fixed first message.
    await card.getByRole("button", { name: "Start", exact: true }).click();
    await expect(panel.getByTestId("personal-coach-answer")).toContainText(
        "What chess goal would you like to work toward first?",
    );
    const sentQuestion = await page.evaluate(() => {
        const call = window.__E2E_TAURI__
            .invocations()
            .find(({ command }) => command === "personal_turn");
        return (call?.args as { turn?: { question?: string } } | undefined)?.turn?.question;
    });
    expect(sentQuestion).toBe("I’d like to set up my Coach. Ask me what you need to know.");
});

test("Personal Coach start card's Not now leaves the line and the small setup button, and is remembered", async ({
    page,
    mockScenario,
    assertAccessible,
}, testInfo) => {
    if (testInfo.project.name !== "coach-page" && testInfo.project.name !== "coach-page-dark") {
        return;
    }

    const panel = await openDockWithoutNotes(page, mockScenario);
    const card = panel.getByRole("region", { name: "Let the Coach get to know you" });
    await card.getByRole("button", { name: "Not now", exact: true }).click();

    await expect(card).toHaveCount(0);
    const setupButton = panel.getByTestId("personal-coach-setup-button");
    await expect(setupButton).toBeVisible();
    await expect(setupButton).toHaveText("Set up the Coach");
    await expect(setupButton).toHaveAttribute("data-variant", "default");
    await expect(panel.getByTestId("personal-coach-empty")).toContainText(
        "Ask about your training plan, recent games, principles or notebook.",
    );
    expect(
        await page.evaluate(() => localStorage.getItem("personal-coach-setup-card-dismissed")),
    ).toBe("true");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-personal-dock-setup-not-now.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // After a restart (storage kept) the card stays away.
    await preserveStorageForReload(page);
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const dock = page.getByTestId("coach-dock");
    await expect(dock.getByTestId("personal-coach-setup-button")).toBeVisible();
    await expect(page.getByTestId("personal-coach-setup-card")).toHaveCount(0);
});

test("Personal Coach: the newest saved conversation is open after a start, and an earlier one is resumed from the list", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (
        testInfo.project.name !== "coach-page" &&
        testInfo.project.name !== "coach-page-dark" &&
        testInfo.project.name !== "coach-page-320"
    ) {
        return;
    }
    const newest = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
    const earlier = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
    const body = (id: string, question: string, answer: string) =>
        JSON.stringify({
            version: 1,
            id,
            messages: [
                { id: "q1", role: "user", text: question },
                {
                    id: "a1",
                    role: "assistant",
                    text: answer,
                    state: "completed",
                    segments: [{ type: "text", text: answer }],
                    turnId: "turn-1",
                },
            ],
        });
    const now = Date.parse("2026-11-29T12:00:00Z");
    const summary = (id: string, title: string, hours: number) => ({
        id,
        title,
        name: null,
        createdAt: now - hours * 3_600_000,
        updatedAt: now - hours * 3_600_000,
        messages: 2,
    });
    const earlierTitle =
        "Where did I lose the thread in my game against Petrov in the Carlsbad structure?";
    await page.clock.setFixedTime(new Date(now));
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            coach_conversations_list: {
                result: [
                    summary(newest, "What should I train this week?", 2),
                    summary(earlier, earlierTitle, 26),
                ],
            },
            personal_turn: {
                result: {
                    type: "completed",
                    text: "Move 23.",
                    segments: [{ type: "text", text: "Move 23." }],
                },
            },
            coach_conversation_read: {
                results: [
                    body(newest, "What should I train this week?", "Two endgame sessions."),
                    body(earlier, earlierTitle, "After the minority attack on move 19."),
                ],
            },
        },
    });
    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    await expect(panel).toContainText("Two endgame sessions.");

    await panel.getByRole("button", { name: "Earlier conversations", exact: true }).click();
    const list = page.getByTestId("saved-conversations");
    await expect(list.getByTestId("saved-conversation")).toHaveCount(2);
    await expect(list.getByTestId("saved-conversation").first()).toContainText("Open now");
    await expect(
        list.getByRole("button", { name: "Open “What should I train this week?”" }),
    ).toBeFocused();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    // The list is 28rem wide, not as wide as its longest title.
    expect((await list.boundingBox())!.width).toBeLessThanOrEqual(448);
    await expect(page).toHaveScreenshot("coach-saved-conversations.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await list.getByRole("button", { name: `Open “${earlierTitle}”` }).click();
    await expect(panel).toContainText("After the minority attack on move 19.");
    await expect(panel).not.toContainText("Two endgame sessions.");
    await expect(list).toHaveCount(0);
    // Reading and resuming never write; a further question goes out with the resumed history and
    // then saves the resumed conversation.
    const calls = (name: string) =>
        page.evaluate(
            (wanted) =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter(({ command }) => command === wanted)
                    .map(({ args }) => JSON.stringify(args)),
            name,
        );
    expect(await calls("coach_conversation_save")).toEqual([]);
    await panel.getByRole("textbox").fill("Which move exactly?");
    await panel.getByRole("button", { name: "Send", exact: true }).click();
    await expect(panel).toContainText("Move 23.");
    const [turn] = await calls("personal_turn");
    expect(turn).toContain("Which move exactly?");
    expect(turn).toContain("After the minority attack on move 19.");
    expect(turn).not.toContain("Two endgame sessions.");
    // The newest save holds the answer with its turn id. The answer may be saved once before it: the
    // saver joins changes that follow each other at once. Never another conversation.
    const { id: turnId } = JSON.parse(turn) as { id: string };
    expect(turnId).toBeTruthy();
    await expect
        .poll(async () => (await calls("coach_conversation_save")).at(-1) ?? "")
        .toContain(turnId);
    const saves = await calls("coach_conversation_save");
    expect(saves.length).toBeLessThanOrEqual(2);
    for (const saved of saves) {
        expect(saved).toContain(earlier);
        expect(saved).toContain("Move 23.");
    }
});

test("Personal Coach: a long list of conversations is grouped by day, searched, and renamed in the row", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name !== "coach-page" && testInfo.project.name !== "coach-page-320") {
        return;
    }
    const now = Date.parse("2026-11-29T12:00:00Z");
    const titles: [string, number][] = [
        ["What should I train this week?", 1],
        ["I want to analyze this game. What were the takeaways for my endgame play?", 3],
        ["I want to analyze this game. Why did my kingside attack not work?", 26],
        ["Which Carlsbad plans fit my repertoire?", 50],
        ["Plan my tournament preparation", 80],
        ["How do I stop losing on time?", 120],
        ["Explain the Lucena position", 300],
        ["Is the Caro-Kann a good choice for me?", 400],
        ["Where do I lose most of my points?", 900],
    ];
    const entries = titles.map(([title, hours], index) => ({
        id: `3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d${10 + index}`,
        title,
        name: null,
        createdAt: now - hours * 3_600_000,
        updatedAt: now - hours * 3_600_000,
        messages: 2,
    }));
    await page.clock.setFixedTime(new Date(now));
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            coach_conversations_list: { result: entries },
        },
    });
    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    // A question not sent yet: Enter in the name field below must not send it.
    await panel.getByRole("textbox").fill("A question I am still writing");
    await panel.getByRole("button", { name: "Earlier conversations", exact: true }).click();
    const list = page.getByTestId("saved-conversations");
    const rows = list.getByTestId("saved-conversation");
    await expect(rows).toHaveCount(9);
    for (const [period, count] of [
        ["Today", 2],
        ["Yesterday", 1],
        ["Last 7 days", 3],
        ["Older", 3],
    ] as const) {
        await expect(
            list.getByRole("group", { name: period }).getByTestId("saved-conversation"),
        ).toHaveCount(count);
    }
    await rows.nth(1).hover();
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-conversation-list-long.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    const search = list.getByRole("searchbox", { name: "Search conversations" });
    await search.fill("analyze this game");
    await expect(rows).toHaveCount(2);
    await rows.nth(1).hover();
    await rows
        .nth(1)
        .getByRole("button", { name: /^Rename/ })
        .click();
    const field = list.getByRole("textbox", { name: "Name of the conversation" });
    await expect(field).toBeFocused();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-conversation-rename.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await expect(list).toBeVisible();

    await rows
        .nth(1)
        .getByRole("button", { name: /^Rename/ })
        .click();
    await field.fill("Failed kingside attack");
    await field.press("Enter");
    await expect(list.getByRole("button", { name: "Open “Failed kingside attack”" })).toBeFocused();
    const invocations = await page.evaluate(() =>
        window.__E2E_TAURI__.invocations().map(({ command, args }) => ({ command, args })),
    );
    expect(
        invocations
            .filter(({ command }) => command === "coach_conversation_rename")
            .map(({ args }) => args),
    ).toEqual([{ id: entries[2].id, name: "Failed kingside attack" }]);
    // Enter in the name field never sends a question.
    expect(invocations.some(({ command }) => command === "personal_turn")).toBe(false);
});

test("Personal Coach scripted turn shows plan proposal card and opens Training plan editor with left-out areas", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name !== "coach-page" && testInfo.project.name !== "coach-page-dark") {
        return;
    }

    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });

    const existingPlan = {
        goal: "Reach 1800 rapid",
        note: "Two rapid games on weekends.",
        firstWeekday: 7,
        areas: [
            {
                id: "area-tactics",
                name: "Tactics",
                weeklyTargetMinutes: 90,
                activities: [],
                sortOrder: 0,
            },
            {
                id: "area-openings",
                name: "Openings",
                weeklyTargetMinutes: 60,
                activities: ["practice"],
                sortOrder: 1,
            },
        ],
        weeklyQuestions: [{ id: "wq-1", text: "What went well?", sortOrder: 0 }],
        monthlyQuestions: [{ id: "mq-1", text: "What improved?", sortOrder: 0 }],
        createdAt: 1764000000000,
        updatedAt: 1764100000000,
    };

    const proposal = {
        goal: "Reach 1950 rapid with sharper endgame technique",
        note: "Keep Sundays light and review every rapid game.",
        areas: [
            { name: "Tactics", weeklyTargetMinutes: 120, activities: [] },
            { name: "Rook endgames", weeklyTargetMinutes: 90, activities: [] },
            { name: "Own games", weeklyTargetMinutes: 60, activities: [] },
        ],
        weeklyQuestions: ["Which endgame motif gave me trouble?", "Did I review my rapid games?"],
        monthlyQuestions: ["Where did my accuracy improve most?"],
    };

    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            notebook_list_entries: { result: { entries: [], total: 1 } },
            notebook_get_training_plan: {
                result: { plan: existingPlan, setupDismissed: false },
            },
            personal_turn: {
                result: {
                    type: "completed",
                    text: "Here is a focused training plan built around your endgame and tactical goals.",
                    segments: [
                        {
                            type: "text",
                            text: "Here is a focused training plan built around your endgame and tactical goals.",
                        },
                    ],
                    planProposal: proposal,
                },
            },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();

    const panel = page.getByTestId("coach-dock");
    await expect(panel).toBeVisible();

    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("Please suggest a training plan for 1950 rapid.");
    await composer.press("Enter");

    const proposalCard = panel.getByTestId("personal-coach-plan-proposal");
    await expect(proposalCard).toBeVisible();
    await expect(proposalCard).toContainText("Tactics");
    await expect(proposalCard).toContainText("120 min / week");
    await expect(proposalCard).toContainText("Rook endgames");
    await expect(proposalCard).toContainText("90 min / week");
    // Step 15, D1: the note and both question lists stand on the card under their labels.
    await expect(proposalCard.getByTestId("personal-coach-proposal-note")).toHaveText(
        "NotesKeep Sundays light and review every rapid game.",
    );
    await expect(proposalCard.getByTestId("personal-coach-proposal-weekly-questions")).toHaveText(
        "Weekly review questionsWhich endgame motif gave me trouble?Did I review my rapid games?",
    );
    await expect(proposalCard.getByTestId("personal-coach-proposal-monthly-questions")).toHaveText(
        "Monthly review questionsWhere did my accuracy improve most?",
    );

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(page).toHaveScreenshot("coach-personal-dock-proposal.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Click "Review this plan" -> navigates to Training and opens plan editor with left-out areas warning.
    await proposalCard.getByTestId("personal-coach-proposal-review").click();
    await expect(page).toHaveURL(/\/coach\?section=training&view=plan/);

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("training-plan-suggestion-banner")).toBeVisible();
    const leftOut = dialog.getByTestId("training-plan-left-out-areas");
    await expect(leftOut).toBeVisible();
    await expect(leftOut).toContainText("Openings");

    // Nothing has been saved yet.
    const saveCalls = await page.evaluate(
        () =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "notebook_save_training_plan").length,
    );
    expect(saveCalls).toBe(0);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await expect(dialog).toHaveScreenshot("coach-training-proposal-editor.png");

    // An area the player removes gets its own notice under the list (f-20261229-20).
    await dialog.getByRole("button", { name: "Remove area", exact: true }).first().click();
    const removed = dialog.getByTestId("training-plan-removed-areas");
    await expect(removed).toHaveText(
        "Removed: Tactics. When you save, their sessions, tasks and materials stay without an area.",
    );
    await expect(leftOut).toContainText("Openings");
    await removed.scrollIntoViewIfNeeded();
    await assertNoHorizontalOverflow();
    await assertAccessible();
});

function focusTogglePrinciple(inFocus: boolean) {
    return {
        id: "p-toggle-1",
        kind: "principle",
        writer: "user",
        title: "Take decisions quicker.",
        body: "Decide within the time you planned for the move.",
        group: null,
        source: null,
        inFocus,
        archived: false,
        positionFen: null,
        orientation: null,
        lineSan: [],
        createdAt: 1700000000000,
        updatedAt: inFocus ? 1700000002000 : 1700000001000,
    };
}

test("Coach Notebook principle card keeps its box and contents in place when focus is toggled", async ({
    page,
    mockScenario,
    assertAccessible,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }
    const other = { ...focusTogglePrinciple(false), id: "p-other-1", title: "Check forcing moves" };
    const entries = [focusTogglePrinciple(true), other];

    await mockScenario({
        commands: {
            notebook_list_entries: {
                result: {
                    entries,
                    total: entries.length,
                    counts: {
                        principles: 2,
                        lessons: 0,
                        notes: 0,
                        coachNotes: 0,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 1,
                    groups: [],
                    latestBackupDate: null,
                },
            },
            notebook_principle_counts: {
                result: [{ principleId: "p-toggle-1", kept: 2, rated: 3 }],
            },
            // Held, so the busy state between click and answer is measured too.
            notebook_set_principle_focus: {
                hold: true,
                results: [focusTogglePrinciple(false), focusTogglePrinciple(true)],
            },
        },
    });

    await page.goto("/coach?section=notebook");
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    const card = page.getByTestId("notebook-entry-card-p-toggle-1");
    const badge = page.getByTestId("notebook-focus-badge-p-toggle-1");
    const toggle = page.getByTestId("notebook-focus-p-toggle-1");
    await expect(badge).toBeVisible();
    await expect(page.getByTestId("notebook-principle-count-p-toggle-1")).toBeVisible();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);

    // The card's box and the box of every element inside it, to a hundredth of a pixel. While the
    // toggle is busy its icon is a spinner and the disabled actions sit in tooltip wrappers, so that
    // state compares the parts both states share: the title, the badges, the kept count, the body
    // and every action button.
    const layout = (scope: "all" | "stable" = "all") =>
        card.evaluate(
            (element, selector) => {
                const box = (node: Element) => {
                    const r = node.getBoundingClientRect();
                    return [r.x, r.y, r.width, r.height].map((n) => n.toFixed(2)).join(",");
                };
                return {
                    card: box(element),
                    parts: [...element.querySelectorAll(selector)].map(box),
                };
            },
            scope === "all" ? "*" : "h4, p, button, [data-testid]",
        );
    const stableInFocus = await layout("stable");
    const inFocus = await layout();

    if (["coach-page", "coach-page-dark", "coach-page-dim"].includes(testInfo.project.name)) {
        await assertAccessible();
        await expect(card).toHaveScreenshot("coach-notebook-principle-in-focus.png");
    }

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-busy", "true");
    // Disabled icon actions are dimmed, the pending one keeps its spinner at full strength.
    await expect(toggle).toHaveCSS("opacity", "1");
    await expect(card.locator("button:disabled:not([aria-busy])").first()).toHaveCSS(
        "opacity",
        "0.5",
    );
    expect(await layout("stable")).toEqual(stableInFocus);
    await releaseHeld(page, "notebook_set_principle_focus");
    await expect(badge).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    const outOfFocus = await layout();
    expect(outOfFocus).toEqual(inFocus);
    // The kept count stays: it belongs to the principle, not to the focus.
    await expect(page.getByTestId("notebook-principle-count-p-toggle-1")).toBeVisible();

    if (["coach-page", "coach-page-dark", "coach-page-dim"].includes(testInfo.project.name)) {
        await expect(card).toHaveScreenshot("coach-notebook-principle-out-of-focus.png");
    }

    await toggle.click();
    await releaseHeld(page, "notebook_set_principle_focus");
    await expect(badge).toBeVisible();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    expect(await layout()).toEqual(inFocus);
});

test("Coach Notebook entry dialog suggests existing groups in the app's own list and takes a new one", async ({
    page,
    mockScenario,
    assertAccessible,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page" && testInfo.project.name !== "coach-page-dark",
        "The Group suggestions are pinned in the desktop light and dark projects",
    );
    await mockScenario({
        commands: {
            notebook_list_entries: {
                result: {
                    entries: [focusTogglePrinciple(false)],
                    total: 1,
                    counts: {
                        principles: 1,
                        lessons: 0,
                        notes: 0,
                        coachNotes: 0,
                        gameNotes: 0,
                        procedures: 0,
                    },
                    focusCount: 0,
                    groups: ["Calculation", "Endgame", "Opening habits"],
                    latestBackupDate: null,
                },
            },
        },
    });
    await page.goto("/coach?section=notebook");
    await page.getByTestId("notebook-new-button").click();
    const dialog = page.getByTestId("notebook-entry-dialog");
    await expect(dialog).toBeVisible();

    const group = dialog.getByTestId("notebook-dialog-group");
    expect(await group.getAttribute("list")).toBeNull();
    expect(await dialog.locator("datalist").count()).toBe(0);
    await group.click();
    const listbox = page.getByRole("listbox");
    await expect(listbox.getByRole("option")).toHaveText([
        "Calculation",
        "Endgame",
        "Opening habits",
    ]);
    await group.fill("end");
    await expect(listbox.getByRole("option")).toHaveText(["Endgame"]);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-notebook-group-suggestions.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await listbox.getByRole("option", { name: "Endgame" }).click();
    await expect(group).toHaveValue("Endgame");

    // A new group name is typed freely.
    await group.fill("Time management");
    await page.keyboard.press("Escape");
    await expect(group).toHaveValue("Time management");
});

test("Coach Training setup card offers Plan it with the Coach first while the personal Coach is on", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript(
        ({ isDim }) => {
            if (isDim) {
                localStorage.setItem("mantine-color-scheme-value", "dark");
                localStorage.setItem("theme-variant", JSON.stringify("dim"));
            }
            localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
            localStorage.setItem(
                "coach-selection",
                JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
            );
        },
        { isDim: testInfo.project.name === "coach-page-dim" },
    );

    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            notebook_get_training_plan: { result: { plan: null, setupDismissed: false } },
            // Held, so each running turn is observed before it ends.
            personal_turn: {
                hold: true,
                results: [
                    {
                        type: "completed",
                        text: "About five hours suit most club players.",
                        segments: [
                            { type: "text", text: "About five hours suit most club players." },
                        ],
                    },
                    {
                        type: "completed",
                        text: "Gladly. What would you like to reach in the next three months?",
                        segments: [
                            {
                                type: "text",
                                text: "Gladly. What would you like to reach in the next three months?",
                            },
                        ],
                    },
                ],
            },
        },
    });

    await page.goto("/coach?section=training");
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }

    const setupCard = page.getByTestId("training-setup-card");
    await expect(setupCard).toBeVisible();
    await expect(setupCard.getByRole("button")).toHaveText([
        "Plan it with the Coach",
        "Start from a simple template",
        "I have a plan",
        "Not now",
    ]);
    await expect(page.getByTestId("training-setup-coach-hint")).toHaveCount(0);

    if (["coach-page", "coach-page-dark", "coach-page-dim"].includes(testInfo.project.name)) {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertNoHorizontalOverflow();
        await assertAccessible();
        await expect(setupCard).toHaveScreenshot("coach-training-setup-with-coach.png", {
            stylePath: coachCardScreenshot,
        });
    }

    // A conversation is already under way: the start procedure asks first (step 8, R3.3).
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("How many hours a week should I train?");
    await composer.press("Enter");
    // While the Coach answers, the filled button is disabled and its label must stay readable.
    await expect(page.getByTestId("training-setup-plan-with-coach")).toBeDisabled();
    if (["coach-page", "coach-page-dark", "coach-page-dim"].includes(testInfo.project.name)) {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await expect(setupCard).toHaveScreenshot("coach-training-setup-coach-answering.png", {
            stylePath: coachCardScreenshot,
        });
    }
    await releaseHeld(page, "personal_turn");
    await expect(panel).toContainText("About five hours suit most club players.");
    // On a narrow window the panel overlays the page: put it away to reach the card.
    if ((await panel.getAttribute("data-overlay")) === "true") {
        await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
        await expect(panel).toBeHidden();
    }

    // The Coach opens and asks whether to start a new conversation; a new one gets the question.
    await page.getByTestId("training-setup-plan-with-coach").click();
    await expect(panel).toBeVisible();
    const startNew = page.getByTestId("personal-coach-start-new");
    await expect(startNew).toBeVisible();
    await expect(panel).not.toContainText("Help me build a training plan.");
    await startNew.click();
    await expect(panel).toContainText("Help me build a training plan.");
    await expect(panel).not.toContainText("How many hours a week should I train?");
    await expect(panel).not.toContainText("About five hours suit most club players.");
    // While the turn runs, the button cannot send a second question.
    await expect(page.getByTestId("training-setup-plan-with-coach")).toBeDisabled();
    await releaseHeld(page, "personal_turn");
    await expect(panel).toContainText(
        "Gladly. What would you like to reach in the next three months?",
    );
    await expect(page.getByTestId("training-setup-plan-with-coach")).toBeEnabled();
});

// A small board picture (white king e1 and pawn e2, black king e8) as the intake commands give it.
const BOARD_PICTURE =
    "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCADQANADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD6goormq5atX2dtDaEOY6WiuaorL6z5F+x8zpaK+dqKn635G/1P+9+B9E0V87V7JTWKv0InhuXqdLRXNUU/rPkZ+x8zpaK+dqKn635G/1P+9+B9E0V87V6trWq2Oh6Vc6lq1zHa2Nsm+WV+gHQDA5JJIAA5JIAyTTWKv0M54bk6nZ0V8uz/tH2Q1QJb+G7p9N3qDNJdKk23jcfKClcjnA384GSM8exeD/E2meLtCh1XRZvMt5PldG4eFxjKOOzDI9iCCCQQTrKrKCvKJkoRlsz0CivnaisfrfkdP1P+9+B9E0V87V7JTWKv0InhuXqdLRXNUU/rPkZ+x8zpaK+dqKn635G/wBT/vfgfRNFfO1fRNbUa3tb6GFaj7K2t7hXNV0tc1WeJ6BR6hRRRXKbnjdFFFZHcFeyV43XslXEwrdAoooqjA8booorI7grG/aymvRpnhuCMSf2a880kxCZXzlVRHlscHa02Bnnk4O3jZr0nxh4Z0zxdoU2la1D5lvJ8yOvDwuM4dD2YZPsQSCCCQdqElCXMzmxMeaNkfB9e2/spzXq+L9ZhiEn9nPYB5yEyolWRRFlscHa02Bnnnrt4J/2dfEC6oI7fWdKk07eoNw6yJKFONx8oAjI5wN/OByM8e5fDjwPpngXQxZaePOupcNd3jrh7hx/6Coydq54yepLE9tatBwstbnDTpyUrs4eiiivMPXCvZK8br2SriYVugUUUVRgeN0UUVkdwV9E187V9E124TqcOM+z8wr52r6Jr52oxfQMH9r5BRRRXEdx7JRRRWpwhXjdeyV43UyN6PUKKKKg3PZKKKK1OEK8br2SvG6mRvR6hRRRUG57JRRRWpwhXjdeyV43UyN6PUKKKKg3PZKKKK1OEK6Wuarpa6sN1MK3QK+dq+ia5qlilexphp8tzxuivZKK5OU6vbeQUV43RRzB7HzPZK8bor2Sj4g/hedzxuivZKKOUPbeQUV43RRzB7HzPZK8bor2Sj4g/hedzxuivZKKOUPbeQUV43RRzB7HzPZK8bor2Sj4g/hedzxuivZKKOUPbeQUV43RRzB7HzPZK6WvnavomuvCu9zlxMOWwVzVdLXNU8T0M6PUKKKK5Tc8booorI7gr2SvG69kq4mFboFFFFUYHjdFFFZHcFeyV43XslXEwrdAoooqjA8booorI7gr2SvG69kq4mFboFFFFUYHjdFFFZHcFfRNfO1fRNduE6nDjPs/MK+dq+ia+dqMX0DB/a+QUUUVxHceyUUUVqcIV43XsleN1Mjej1CiiioNz2SiiitThCvG69krxupkb0eoUUUVBueyUUUVqcIV43XsleN1Mjej1CiiioNz2SiiitThCulrmq6WurDdTCt0CvnavomuapYpXsaYafLc8bor2SiuTlOr23kFFeN0Ucwex8z2SvG6K9ko+IP4Xnc8bor2SijlD23kFFeN0Ucwex8z2SvG6K9ko+IP4Xnc8bor2SijlD23kFFeN0Ucwex8z2SvG6K9ko+IP4Xnc8bor2SijlD23kFFeN0Ucwex8z2Sulr52r6Jrrwrvc5cTDlsFc1XS1zVPE9DOj1CiiiuU3PG6KKKyO4K9krxuvZKuJhW6BRRRVGB43RRRWR3BXsleN17JVxMK3QKKKKowPG6KKKyO4K9krxuvZKuJhW6BRRRVGB43RRRWR3BX0TXztX0TXbhOpw4z7PzCvnavomvnajF9Awf2vkFFFFcR3HslFFFanCFeN17JXjdTI3o9QoooqDc9kooorU4QrxuvZK8bqZG9HqFFFFQbnslFFFanCFeN17JXjdTI3o9QoooqDc9kooorU4Qrpa5qulrqw3UwrdAr52r6JrmqWKV7GmGny3PG6K9kork5Tq9t5BRXjdFHMHsfM9krxuivZKPiD+F53PG6K9koo5Q9t5BRXjdFHMHsfM9krxuivW9QvbfT7R7m7cpEmBwpZmYkBVVQCWZmIUKASSQACSBR8QfwjySivTgPF0ifaY/DVpHaj5jb3GqKt4QOoCJG0O44O0ecAcruZMnFrTL+O/hkIjlgnhcxXFtMAJbeQAEo4BIzgggglWUqyllYE3KhKCvIlYmMti5RXjdFRzFex8z2SvG6K9ko+IP4Xnc8bor2SijlD23kFFeN0Ucwex8z2Sulr52r6Jrrwrvc5cTDlsFc1XS1zVPE9DOj1CiiiuU3PG6KKKyO4K9krxuvZKuJhW6BRRRVGB43RRRWR3BXpwCyfEXw1Hd4FqlveTwFjtBvAsaIAe7eTJd4TuAzY+TI8xr1jU7CO/hjBklgnhcS29zCQJbeQAgOhIIzgkEEFWUsrBlYg7UJKEuZnNiY80bI7quB8RhY/iZZG1wXn0iUX+07sCOZPsu7+7nzLzb03Yfrs+UGueM40+zGy8PXDn5f7QFxNCBn+L7LsfO3P3fPG7H3kz8rtOsXglnu76f7Xql1tNxcldoYDO1EXJ2Rrk7UycZJJZmdm7a1aDhZa3OGnTkpXZ5TRRRXmHrhXsleN17JVxMK3QKKKKowPG6KKKyO4K+ia+dq+ia7cJ1OHGfZ+YV87V9E187UYvoGD+18goooriO49kooorU4QrxuvZK8bqZG9HqFFFFQbnslFFFanCFeLzypBHvfcckKqopZnYkBVVRksxJACgEkkAAk17RXmfw8SCX4n6ML0qEjtLua23NtzdARooH95vJe5+XngM2PlyHCHPNRLU+SEpBH4J8aS2hu10awiQAt9kn1EC7OP4Qqo0W44+X97jkZK84xFLiWaC4hltru3cxT28oAeFwAdrYJHQgggkMCGUlSCfpWvF/jGkCePdIktipuZtMlW8CtkhElT7PuH8IzJdYPG7DddnHVXw0Iw5o9DKhiZynyy6ndUUUVyFBXjdeyV43UyN6PUKKKKg3PZKKKK1OEK6Wuarpa6sN1MK3QK+dq+iaK0rUfa21CjW9lfS9z52or6JorH6p5m/1z+7+JzVFdLRVfVvMw9t5HNV43X0TRSeFv1NIYnl6HztRX0TRS+qeZf1z+7+JzVFdLRVfVvMw9t5HNV4wwcSwz280ttd27iWC4iIDwuARuXII6EggghgSrAqSD9GUUfVne6kXHEJJpq55BH8T/FKWhgk0jRJ7nBAvluZYkBPRvs+1iQvHy+d82PvLnjlrme6v7+fUdUn+06jcY82XbtUKM7Y0XJ2Rrk4XJ6kkszMx+iKKudKdRWlL8BQrQpu8Y/ic1RXS0VH1bzJ9t5HNV43X0TRSeFv1NIYnl6HztRX0TRS+qeZf1z+7+JzVFdLRVfVvMw9t5HNV0tFFa0qXs76kTnzH/9k=";

test("Coach Notebook lesson dialog reads a position from a pasted picture", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-dark", "coach-page-320", "coach-page-scaled"].includes(
            testInfo.project.name,
        ),
        "The picture reading is pinned wide in light and dark, at 320 px and at 200% text size",
    );
    await page.addInitScript(() => {
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            coach_paste_picture: { result: { dataUrl: BOARD_PICTURE } },
            coach_read_position: {
                result: {
                    status: "position",
                    fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
                    orientation: "white",
                },
            },
        },
    });
    await page.goto("/coach?section=notebook&kind=lesson");
    if (testInfo.project.name === "coach-page-scaled") {
        await expect(page.locator("html")).toHaveCSS("font-size", "32px");
    }
    await page.getByTestId("notebook-new-button").click();
    const dialog = page.getByTestId("notebook-entry-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("notebook-dialog-title").fill("King and pawn from the course");

    // Without a position or a picture the side to move cannot be chosen yet.
    await expect(
        dialog.getByTestId("notebook-dialog-side-to-move").getByRole("radio", { name: "Black" }),
    ).toBeDisabled();

    await dialog.getByTestId("notebook-dialog-picture-paste").click();
    const thumbnail = dialog.getByTestId("notebook-dialog-picture-thumbnail").locator("img");
    await expect(thumbnail).toBeVisible();
    // With a picture the side to move can be chosen before the reading, and a line says what next.
    await expect(
        dialog.getByTestId("notebook-dialog-side-to-move").getByRole("radio", { name: "Black" }),
    ).toBeEnabled();
    await expect(dialog.getByTestId("notebook-dialog-picture-guide")).toHaveText(
        "Read the position to put it on the board and practice it.",
    );
    // The re-encoded picture renders under the real CSP.
    expect(
        await thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth),
    ).toBeGreaterThan(0);

    const read = dialog.getByTestId("notebook-dialog-picture-read");
    await expect(read).toHaveText("Read position with OpenAI");
    await read.click();
    const notice = page.getByRole("dialog", { name: "Before you send a picture", exact: true });
    await expect(notice).toBeVisible();
    if (testInfo.project.name === "coach-page") {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertAccessible();
        await expect(notice).toHaveScreenshot("notebook-lesson-picture-notice.png", {
            stylePath: dialogScreenshot,
        });
    }
    await notice.getByRole("button", { name: "Send picture", exact: true }).click();
    await expect(notice).toHaveCount(0);

    await expect(dialog.getByTestId("notebook-dialog-position")).toHaveValue(
        "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
    );
    await expect(dialog.getByTestId("notebook-dialog-board-preview")).toBeVisible();
    await expect(
        dialog.getByTestId("notebook-dialog-side-to-move").getByRole("radio", { name: "White" }),
    ).toBeChecked();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    // The dialog itself, never the page behind its overlay, so nothing outside it moves the capture.
    const modal = page.getByRole("dialog", { name: "New notebook entry", exact: true });
    // The picture row starts just below the dialog's header, so the board, the picture and the
    // read position are in view together.
    await dialog.getByTestId("notebook-dialog-picture").evaluate((element) => {
        const content = element.closest(".mantine-Modal-content");
        const header = content?.querySelector(".mantine-Modal-header");
        if (!content || !header) throw new Error("the dialog's scroll area was not found");
        content.scrollTop +=
            element.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 12;
    });
    await waitForTransitionsSettled(page);
    // The board and the picture are framed the same size side by side, the board's controls below
    // both; at 320px the dialog is too narrow for two, and the picture wraps under the board.
    if (testInfo.project.name !== "coach-page-320") {
        const boardBox = await dialog.getByTestId("notebook-dialog-board-preview").boundingBox();
        const pictureBox = await dialog
            .getByTestId("notebook-dialog-picture-thumbnail")
            .boundingBox();
        const controlsBox = await dialog.getByTestId("notebook-dialog-flip-board").boundingBox();
        if (!boardBox || !pictureBox || !controlsBox)
            throw new Error("the picture row is not laid out");
        expect(Math.abs(pictureBox.y - boardBox.y)).toBeLessThan(1);
        expect(Math.abs(pictureBox.width - boardBox.width)).toBeLessThan(1);
        expect(pictureBox.x).toBeGreaterThan(boardBox.x + boardBox.width);
        expect(controlsBox.y).toBeGreaterThanOrEqual(boardBox.y + boardBox.height);
        // The board's edge follows the text size: 268 px at 100%, twice that at 200%.
        const edge = await dialog
            .getByTestId("notebook-dialog-board-preview")
            .locator("[data-mini-board]")
            .evaluate(
                (element) =>
                    element.getBoundingClientRect().width /
                    (parseFloat(getComputedStyle(document.documentElement).fontSize) / 16),
            );
        expect(Math.abs(edge - 268)).toBeLessThan(1);
        // A picture that is not square still fills the board's square, its height too.
        const thumbnail = dialog.getByTestId("notebook-dialog-picture-thumbnail");
        const square = await thumbnail.locator("img").getAttribute("src");
        await thumbnail.locator("img").evaluate((image: HTMLImageElement) => {
            const canvas = document.createElement("canvas");
            canvas.width = 200;
            canvas.height = 100;
            image.src = canvas.toDataURL("image/png");
            return image.decode();
        });
        const wideBox = await thumbnail.boundingBox();
        if (!wideBox) throw new Error("the wide picture is not laid out");
        expect(Math.abs(wideBox.height - boardBox.height)).toBeLessThan(1);
        await thumbnail.locator("img").evaluate((image: HTMLImageElement, src) => {
            image.src = src!;
            return image.decode();
        }, square);
    }
    await expect(modal).toHaveScreenshot("notebook-lesson-picture-read.png", {
        stylePath: [scrollbarFreeScreenshot, dialogScreenshot],
    });

    // Side to move rewrites the field; Remove picture drops the picture and keeps the position.
    await dialog
        .getByTestId("notebook-dialog-side-to-move")
        .getByText("Black", { exact: true })
        .click();
    await expect(dialog.getByTestId("notebook-dialog-position")).toHaveValue(
        "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1",
    );
    await dialog.getByTestId("notebook-dialog-picture-remove").click();
    await expect(dialog.getByTestId("notebook-dialog-picture-thumbnail")).toHaveCount(0);
    await expect(dialog.getByTestId("notebook-dialog-position")).toHaveValue(
        "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1",
    );
});

test("Coach Notebook lesson keeps a pasted picture without an AI connection, and Set up position puts its position on the board", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    if (testInfo.project.name === "coach-page-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("mantine-color-scheme-value", "dark");
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }
    await mockScenario({
        commands: {
            coach_available: { result: true },
            coach_connection_handles: { result: [] },
            coach_paste_picture: { result: { dataUrl: BOARD_PICTURE } },
        },
    });
    await page.goto("/coach?section=notebook&kind=lesson");
    if (testInfo.project.name === "coach-page-scaled") {
        await expect(page.locator("html")).toHaveCSS("font-size", "32px");
    }
    await page.getByTestId("notebook-new-button").click();
    const dialog = page.getByTestId("notebook-entry-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("notebook-dialog-title").fill("Rook ending from the course");

    await dialog.getByTestId("notebook-dialog-picture-paste").click();
    await expect(
        dialog.getByTestId("notebook-dialog-picture-thumbnail").locator("img"),
    ).toBeVisible();
    await expect(dialog.getByTestId("notebook-dialog-picture-guide")).toHaveText(
        "Set up the position on the board or paste a FEN.",
    );
    await expect(dialog.getByTestId("notebook-dialog-picture-read")).toHaveCount(0);
    await dialog
        .getByTestId("notebook-dialog-side-to-move")
        .getByText("Black", { exact: true })
        .click();

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    const modal = page.getByRole("dialog", { name: "New notebook entry", exact: true });
    await dialog.getByTestId("notebook-dialog-picture").evaluate((element) => {
        const content = element.closest(".mantine-Modal-content");
        const header = content?.querySelector(".mantine-Modal-header");
        if (!content || !header) throw new Error("the dialog's scroll area was not found");
        content.scrollTop +=
            element.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 12;
    });
    await waitForTransitionsSettled(page);
    await expect(modal).toHaveScreenshot("notebook-lesson-picture-no-connection.png", {
        stylePath: [scrollbarFreeScreenshot, dialogScreenshot],
    });

    // Set up position starts from the starting position with Black to move, beside the picture.
    await dialog.getByTestId("notebook-dialog-set-up").click();
    const setUp = page.getByTestId("notebook-setup");
    await expect(setUp).toBeVisible();
    await expect(setUp.getByTestId("notebook-setup-picture")).toBeVisible();
    await expect(
        setUp.getByTestId("notebook-setup-side-to-move").getByRole("radio", { name: "Black" }),
    ).toBeChecked();
    await expect(setUp.locator("cg-board piece")).toHaveCount(32);
    // Empty board keeps Black to move and cannot be used; the starting position can.
    await setUp.getByTestId("notebook-setup-empty").click();
    await expect(setUp.locator("cg-board piece")).toHaveCount(0);
    await expect(setUp.getByTestId("notebook-setup-apply")).toBeDisabled();
    await setUp.getByTestId("notebook-setup-start").click();
    await expect(setUp.locator("cg-board piece")).toHaveCount(32);
    // A piece dragged off the board leaves it (the real chessground, CR-6).
    await setUp.locator("cg-board").scrollIntoViewIfNeeded();
    const board = await setUp.locator("cg-board").boundingBox();
    if (!board) throw new Error("the set-up board has no box");
    const square = board.width / 8;
    // From h1 (the white rook; the bottom row stays in view at every scale) to just right of the
    // board, still inside the window.
    const rank1 = board.y + board.height - square / 2;
    await page.mouse.move(board.x + board.width - square / 2, rank1);
    await page.mouse.down();
    await page.mouse.move(board.x + board.width + square / 2, rank1, { steps: 8 });
    await page.mouse.up();
    await expect(setUp.locator("cg-board piece")).toHaveCount(31);
    await setUp.getByTestId("notebook-setup-start").click();
    await expect(setUp.locator("cg-board piece")).toHaveCount(32);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    const setUpModal = page.getByRole("dialog", { name: "Set up position", exact: true });
    await expect(setUpModal).toHaveScreenshot("notebook-lesson-setup.png", {
        stylePath: [scrollbarFreeScreenshot, dialogScreenshot],
    });
    await setUp.getByTestId("notebook-setup-apply").click();
    await expect(setUp).toHaveCount(0);
    await expect(dialog.getByTestId("notebook-dialog-position")).toHaveValue(
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1",
    );

    // Save stores the picture first and the lesson keeps its id.
    await dialog.getByTestId("notebook-dialog-save").click();
    await expect(dialog).toHaveCount(0);
    const calls = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) =>
                ["scoresheet_store_photos", "notebook_create_entry"].includes(call.command),
            )
            .map((call) => ({ command: call.command, args: call.args })),
    );
    expect(calls.map((call) => call.command)).toEqual([
        "scoresheet_store_photos",
        "notebook_create_entry",
    ]);
    const created = calls[1].args.input as { kind: string; pictureId: string | null };
    expect(created.kind).toBe("lesson");
    expect(created.pictureId).toMatch(/^[0-9a-f]{64}$/);
});

test("Personal Coach: Ask the Coach about these games starts a pattern review in the dock, and Discuss with the Coach asks first in a conversation", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript(
        ({ isDim }) => {
            if (isDim) {
                localStorage.setItem("mantine-color-scheme-value", "dark");
                localStorage.setItem("theme-variant", JSON.stringify("dim"));
            }
            localStorage.setItem(
                "own-games-identity",
                JSON.stringify({
                    names: ["Felix"],
                    sources: [{ kind: "database", fileName: "my-games.db3" }],
                }),
            );
            localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
            localStorage.setItem(
                "coach-selection",
                JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
            );
        },
        { isDim: testInfo.project.name === "coach-page-dim" },
    );
    const isNarrow =
        testInfo.project.name === "coach-page-320" || testInfo.project.name === "coach-page-scaled";
    const review = (
        id: string,
        periodKind: "week" | "month",
        startDate: string,
        endDate: string,
    ) => ({
        id,
        periodKind,
        startDate,
        endDate,
        answers: [{ question: "What went well?", answer: "Kept daily tactics short and focused." }],
        ratings: [],
        factsJson: null,
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
    });

    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            review_cache_query_reviewed_window: {
                result: { rows: sampleReviewedRows(), cut: false },
            },
            notebook_get_training_plan: {
                result: {
                    plan: {
                        goal: "Reach 1800 rapid",
                        note: "",
                        firstWeekday: 1,
                        areas: [
                            {
                                id: "area-1",
                                name: "Tactics and calculation",
                                weeklyTargetMinutes: 120,
                                activities: ["chessriddle"],
                                sortOrder: 0,
                            },
                        ],
                        weeklyQuestions: [{ id: "wq-1", text: "What went well?", sortOrder: 0 }],
                        monthlyQuestions: [],
                        updatedAt: 1700000000000,
                    },
                    setupDismissed: false,
                },
            },
            notebook_list_training_reviews: {
                result: {
                    reviews: [
                        review("rev-week-new", "week", "2026-11-16", "2026-11-22"),
                        review("rev-month", "month", "2026-10-01", "2026-10-31"),
                        review("rev-week-old", "week", "2026-11-09", "2026-11-15"),
                    ],
                    total: 3,
                },
            },
            personal_turn: {
                results: [
                    {
                        type: "completed",
                        text: "Two patterns repeat: you lose material in the middlegame, and your endgames are steadier than your openings.",
                        segments: [
                            {
                                type: "text",
                                text: "Two patterns repeat: you lose material in the middlegame, and your endgames are steadier than your openings.",
                            },
                        ],
                    },
                    {
                        type: "completed",
                        text: "Your answers say tactics went well; the log agrees.",
                        segments: [
                            {
                                type: "text",
                                text: "Your answers say tactics went well; the log agrees.",
                            },
                        ],
                    },
                ],
                delay: 300,
            },
        },
    });

    await page.goto("/coach");
    if (testInfo.project.name === "coach-page-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }
    const insightsCard = page.getByTestId("coach-insights-card");
    await expect(page.getByTestId("coach-insights-metrics")).toContainText(
        "Based on 30 reviewed games",
    );
    const askAbout = insightsCard.getByRole("button", { name: "Ask the Coach about these games" });
    await expect(askAbout).toBeVisible();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await expect(insightsCard.getByTestId("coach-insights-ask-coach")).toHaveScreenshot(
        "coach-4-insights-ask-coach.png",
    );

    // The pattern review starts in the dock at once: the conversation is empty.
    await askAbout.click();
    const panel = page.getByTestId("coach-dock");
    await expect(panel.getByTestId("personal-coach-question")).toHaveText(
        "What repeats in these games of mine? Last 30 games, time control: All, color: Both colors.",
    );
    await expect(panel.getByTestId("personal-coach-answer")).toContainText("Two patterns repeat");
    const first = await page.evaluate(
        () =>
            window.__E2E_TAURI__.invocations().find(({ command }) => command === "personal_turn")!
                .args as {
                turn: { work?: string; digest: { kind: string; text?: string } };
            },
    );
    expect(first.turn.work).toBe("patternReview");
    expect(first.turn.digest.kind).toBe("packet");
    expect(first.turn.digest.text).toContain("Reviewed games, newest first (30 of 30):");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-4-pattern-review-dock.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // On a narrow window the dock lies over the page; it is closed before moving on.
    if (isNarrow) {
        await panel.getByRole("button", { name: "Close Coach" }).click();
        await expect(panel).toBeHidden();
    }
    await page.getByTestId("coach-section-switch").getByText("Training").click();
    await page.getByRole("tab", { name: "Reviews" }).click();
    const cards = page.getByTestId("training-review-card");
    await expect(cards).toHaveCount(3);
    // Only the newest review of each kind can be discussed.
    await expect(cards.nth(0).getByTestId("training-review-discuss")).toBeVisible();
    await expect(cards.nth(1).getByTestId("training-review-discuss")).toBeVisible();
    await expect(cards.nth(2).getByTestId("training-review-discuss")).toHaveCount(0);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await expect(cards.nth(0)).toHaveScreenshot("coach-4-review-discuss.png", {
        stylePath: coachCardScreenshot,
    });

    // The conversation is not empty now, so the review talk asks first with three answers.
    await cards.nth(0).getByTestId("training-review-discuss").click();
    const question = page.getByRole("dialog", { name: "Start a new conversation?" });
    await expect(question).toBeVisible();
    await expect(question.getByTestId("personal-coach-start-new")).toBeVisible();
    await expect(question.getByTestId("personal-coach-start-continue")).toBeVisible();
    await expect(question.getByTestId("personal-coach-start-not-now")).toBeVisible();
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(question).toHaveScreenshot("coach-4-start-question.png");

    await question.getByTestId("personal-coach-start-continue").click();
    await expect(question).toBeHidden();
    await expect(panel.getByTestId("personal-coach-answer")).toHaveCount(2);
    const second = await page.evaluate(
        () =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "personal_turn")[1]!.args as {
                turn: { work?: string; question: string; history: unknown[] };
            },
    );
    expect(second.turn.work).toBe("reviewTalk");
    expect(second.turn.question).toMatch(/^Let's talk through my weekly review for /);
    expect(second.turn.history.length).toBeGreaterThan(0);
});

// A document of two parts (each part holds at most 12 KiB) as the pick command gives it.
const IMPORT_DOCUMENT = [
    "# Openings",
    "Develop the knights before the bishops, and castle early.",
    ...Array.from(
        { length: 60 },
        (_, i) =>
            `Line ${i + 1}: in the Najdorf, keep the bishop pair and play for f5 when the centre is closed.`,
    ),
    "# Endgames",
    ...Array.from(
        { length: 120 },
        (_, i) =>
            `Rook endings ${i + 1}: put the rook behind the passed pawn and activate the king first.`,
    ),
].join("\n");

const IMPORT_PART_ONE = {
    entries: [
        {
            kind: "principle",
            title: "Develop the knights before the bishops",
            body: "And castle early.",
            group: "Openings",
            shortened: false,
        },
        {
            kind: "lesson",
            title: "Najdorf: keep the bishop pair",
            body: "Play for f5 when the centre is closed.",
            group: "Openings",
            shortened: true,
        },
    ],
    plan: null,
    leftOut: ["Sixty numbered lines that repeat the same idea"],
    unusable: 0,
    beyondLimit: 0,
};

const IMPORT_PART_TWO = {
    entries: [
        {
            kind: "principle",
            title: "Rook behind the passed pawn",
            body: "Activate the king first.",
            group: "Endgames",
            shortened: false,
        },
        {
            kind: "note",
            title: "Endgame study plan",
            body: "Work through rook endings in order.",
            group: null,
            shortened: false,
        },
        {
            kind: "principle",
            title: "develop the knights  before the bishops",
            body: "",
            group: "Openings",
            shortened: false,
        },
        {
            kind: "lesson",
            title: "Rook endings: the rook belongs behind the pawn",
            body: "Put the rook behind the passed pawn, then bring the king.",
            group: "Endgames",
            shortened: false,
        },
        {
            kind: "principle",
            title: "Castle late in the Najdorf",
            body: "Keep the king in the centre until the queens are off.",
            group: "Openings",
            shortened: false,
        },
    ],
    plan: {
        proposal: {
            goal: "Know the basic rook endings",
            note: "",
            areas: [{ name: "Endgames", weeklyTargetMinutes: 60, activities: [] }],
            weeklyQuestions: ["Did I study one rook ending?"],
            monthlyQuestions: [],
        },
        shortened: false,
    },
    leftOut: [],
    unusable: 1,
    beyondLimit: 2,
};

// The proposals in the document's order: 0 and 1 from part one, 2 to 6 from part two. The note
// "Endgame study plan" (3) is in the notebook already, 4 doubles 0, the model calls 2 and 5 the
// same and 6 a contradiction of 0, and says that 1 means what a notebook entry says (step 8).
const IMPORT_CHECK = { inNotebook: [false, false, false, true, false, false, false], free: 4990 };
const IMPORT_COMPARISON = {
    same: [{ a: 2, b: 5, reason: "Both put the rook behind the passed pawn." }],
    contradict: [{ a: 0, b: 6, reason: "One says castle early, the other castle late." }],
    known: [
        {
            a: 1,
            title: "In the Najdorf, the two bishops are worth more than a pawn",
            reason: "Both say to keep the bishop pair in the Najdorf.",
        },
    ],
};

test("Coach Notebook imports notes: the dialog sends nothing before the button, then reads the parts into a review", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-dark", "coach-page-320"].includes(testInfo.project.name),
        "The import dialog is pinned wide in light and dark, and at 320 px",
    );
    await page.addInitScript(() => {
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
    });
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            coach_pick_document: {
                result: {
                    text: IMPORT_DOCUMENT,
                    name: "Schach-Training.docx",
                    cut: false,
                    pictures: [],
                    picturesLeftOut: 0,
                },
            },
            coach_import_part: { hold: true, results: [IMPORT_PART_ONE, IMPORT_PART_TWO] },
            notebook_import_check: { result: IMPORT_CHECK },
            coach_import_compare: { result: IMPORT_COMPARISON },
            notebook_import_save: { result: 5 },
        },
    });
    await page.goto("/coach?section=notebook");
    await page.getByTestId("notebook-menu-trigger").click();
    await page.getByTestId("notebook-menu-import").click();
    const dialog = page.getByRole("dialog", { name: "Import notes", exact: true });
    await expect(dialog).toBeVisible();
    // Choosing the item closes the Notebook's menu behind the dialog.
    await expect(page.getByTestId("notebook-menu-dropdown")).toBeHidden();
    await dialog.getByTestId("note-import-choose-file").click();
    await expect(dialog.getByTestId("note-import-file")).toContainText("Schach-Training.docx");
    await expect(dialog.getByTestId("note-import-summary")).toHaveText(
        "15 kB of text, read in 2 parts.",
    );
    const read = dialog.getByTestId("note-import-read");
    await expect(read).toHaveText("Read with OpenAI");
    // Nothing is sent before the button that names the provider: no model command ran.
    const modelCommands = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) =>
                    /^(personal_turn|coach_turn|scoresheet_read|coach_read_position|coach_import_)/.test(
                        command,
                    ),
                )
                .map(({ command, args }) => ({ command, args })),
        );
    expect(await modelCommands()).toEqual([]);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(dialog).toHaveScreenshot("note-import-ready.png");

    await read.click();
    const progress = dialog.getByTestId("note-import-progress");
    // Step 11a, R5: both parts are read at the same time.
    await expect(progress).toHaveText("Reading parts 1 to 2 of 2…");
    const sent = await modelCommands();
    expect(sent.map(({ command }) => command)).toEqual(["coach_import_part", "coach_import_part"]);
    const input = (sent[0].args as { input: { number: number; total: number; part: string } })
        .input;
    expect(input.number).toBe(1);
    expect(input.total).toBe(2);
    expect(input.part.startsWith("# Openings")).toBe(true);
    expect((sent[1].args as { input: { number: number } }).input.number).toBe(2);
    // One part of at most 12 KiB, never the whole document.
    expect(new TextEncoder().encode(input.part).length).toBeLessThanOrEqual(12 * 1024);
    expect(input.part.length).toBeLessThan(IMPORT_DOCUMENT.length);
    if (testInfo.project.name === "coach-page") {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertAccessible();
        await expect(dialog).toHaveScreenshot("note-import-progress.png");
    }

    await releaseHeld(page, "coach_import_part");
    await expect(progress).toHaveText("Reading part 2 of 2…");
    await releaseHeld(page, "coach_import_part");
    const review = page.getByTestId("note-import-review");
    await expect(review).toBeVisible();
    await expect(review.getByTestId("note-import-proposal")).toHaveCount(7);
    await expect(review.getByTestId("note-import-kind-principle")).toContainText(
        "Rook behind the passed pawn",
    );
    await expect(review.getByTestId("note-import-mark-shortened")).toHaveCount(1);
    await expect(review.getByTestId("note-import-plan")).toContainText(
        "Know the basic rook endings",
    );
    await expect(review.getByTestId("note-import-not-imported")).toContainText(
        "Sixty numbered lines that repeat the same idea",
    );
    // Another page, as a game link or the Coach opens it, is not covered by the review, and coming
    // back shows the review with its open editor (f-20261229-24).
    await review.getByTestId("note-import-edit").first().click();
    await review.getByTestId("note-import-editor-title").fill("Half typed");
    await page.evaluate(() => window.history.pushState({}, "", "/"));
    await expect(page.getByTestId("coach-page")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.evaluate(() => window.history.back());
    await expect(review.getByTestId("note-import-editor-title")).toHaveValue("Half typed");
    await review
        .getByTestId("note-import-editor")
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
    // Step 8, R1.2: the two causes of a proposal left out, each with its own line.
    await expect(review.getByTestId("note-import-unusable")).toHaveText(
        "1 proposal could not be used: it had no title, or a title or topic that is too long.",
    );
    await expect(review.getByTestId("note-import-beyond-limit")).toHaveText(
        "2 proposals were left out: a part held more entries than Studio takes from one part (150).",
    );
    // Step 8, R1.5: the proposal that says what a notebook entry says, by that entry's title.
    await expect(review.getByTestId("note-import-mark-known")).toHaveCount(1);
    await expect(review.getByTestId("note-import-known")).toContainText(
        "In the Najdorf, the two bishops are worth more than a pawn",
    );
    // I4: every kind of mark; the double and the entry already in the notebook start off, the
    // proposal with the same meaning as a notebook entry stays on.
    await expect(review.getByTestId("note-import-mark-in-notebook")).toHaveCount(1);
    await expect(review.getByTestId("note-import-mark-double")).toHaveCount(1);
    await expect(review.getByTestId("note-import-link-double")).toContainText(
        "Develop the knights before the bishops",
    );
    await expect(review.getByTestId("note-import-mark-same")).toHaveCount(2);
    await expect(review.getByTestId("note-import-mark-contradiction")).toHaveCount(2);
    await expect(review.getByTestId("note-import-link-contradiction").first()).toContainText(
        "One says castle early, the other castle late.",
    );
    await expect(page.getByTestId("note-import-save-count")).toHaveText(
        "5 of 7 proposals will be saved.",
    );
    // What the comparison was sent: number, kind, the starts of title and body, and the group
    // (step 11a, R4), nothing else.
    const compared = (await modelCommands()).filter(
        ({ command }) => command === "coach_import_compare",
    );
    expect(compared).toHaveLength(1);
    const comparedInput = (compared[0].args as { input: { proposals: Record<string, unknown>[] } })
        .input;
    expect(comparedInput.proposals).toHaveLength(7);
    expect(Object.keys(comparedInput.proposals[0]).sort()).toEqual([
        "body",
        "group",
        "kind",
        "number",
        "title",
    ]);
    expect(comparedInput.proposals[0].group).toBe("Openings");
    // A proposal without a group carries no group key.
    expect(Object.keys(comparedInput.proposals[3])).not.toContain("group");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    // The review scrolls inside the full-size dialog: its top (the principles with a contradiction,
    // a same-meaning pair and a double) and its end (the lessons, the note already in the
    // notebook, the plan, what was not imported and the save) are pinned apart.
    const scroller = page.locator(".mantine-Modal-content");
    await scroller.evaluate((element) => element.scrollTo(0, 0));
    await expect(page).toHaveScreenshot("note-import-review.png");
    if (testInfo.project.name === "coach-page") {
        // The lessons, with the shortened mark, in the middle of the wide review.
        await review
            .getByTestId("note-import-kind-lesson")
            .evaluate((element) => element.scrollIntoView({ block: "start" }));
        await waitForTransitionsSettled(page);
        await expect(page).toHaveScreenshot("note-import-review-lessons.png");
    }
    await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("note-import-review-end.png");

    // I5: the save stores what is switched on, with the import's source. The proposed plan was not
    // opened, so the dialog stays with it and asks before it is lost (f-20261229-23).
    await page.getByTestId("note-import-save").click();
    const end = page.getByTestId("note-import-end");
    await expect(end.getByTestId("note-import-end-saved")).toHaveText("5 entries saved.");
    await expect(end.getByTestId("note-import-plan")).toBeVisible();
    await expect(end.getByTestId("note-import-end-remaining")).toHaveCount(0);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("note-import-end-plan.png");
    await end.getByTestId("note-import-end-close").click();
    await expect(page.getByRole("dialog", { name: "Discard the training plan?" })).toBeVisible();
    await page.getByTestId("note-import-discard-plan-confirm").click();
    await expect(page.getByTestId("note-import-dialog")).toHaveCount(0);
    const saves = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "notebook_import_save")
            .map(({ args }) => args as { entries: { title: string }[]; source: string }),
    );
    expect(saves).toHaveLength(1);
    expect(saves[0].entries.map(({ title }) => title)).toEqual([
        "Develop the knights before the bishops",
        "Najdorf: keep the bishop pair",
        "Rook behind the passed pawn",
        "Rook endings: the rook belongs behind the pawn",
        "Castle late in the Najdorf",
    ]);
    expect(saves[0].source).toMatch(/^Import, Schach-Training\.docx, /);
});

// -- Coach step 8, R1.3: a long text is read to its end ------------------------------------------

const LONG_IMPORT_DOCUMENT = Array.from(
    { length: 450 },
    (_, i) => `Thought ${i + 1}: a rook behind a passed pawn belongs there in every rook ending.`,
).join("\n");

const longImportPart = (count: number, from: number) => ({
    entries: Array.from({ length: count }, (_, i) => ({
        kind: "note",
        title: `Thought ${from + i + 1}`,
        body: "",
        group: null,
        shortened: false,
    })),
    plan: null,
    leftOut: [],
    unusable: 0,
    beyondLimit: 0,
});

test("Coach Notebook import reads a long text to its end: the 600 bound leaves parts, offered after the save", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-320"].includes(testInfo.project.name),
        "The end view is pinned wide and at 320 px",
    );
    await page.addInitScript(() => {
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
    });
    const page50 = { inNotebook: Array.from({ length: 50 }, () => false), free: 4000 };
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            coach_pick_document: {
                result: {
                    text: LONG_IMPORT_DOCUMENT,
                    name: "Long notes.txt",
                    cut: false,
                    pictures: [],
                    picturesLeftOut: 0,
                },
            },
            // Part 1 brings 300 proposals and part 2 would pass 600, so parts 2 and 3 are left
            // (part 3, read at the same time, is ended and its answer dropped); the continuation
            // then reads parts 2 and 3.
            coach_import_part: {
                results: [
                    longImportPart(300, 0),
                    longImportPart(301, 300),
                    longImportPart(5, 900),
                    longImportPart(2, 300),
                    longImportPart(1, 302),
                ],
            },
            notebook_import_check: {
                results: [
                    ...Array.from({ length: 6 }, () => page50),
                    { inNotebook: [false, false, false], free: 3700 },
                ],
            },
            coach_import_compare: { result: { same: [], contradict: [], known: [] } },
            notebook_import_save: { result: 300 },
        },
    });
    await page.goto("/coach?section=notebook");
    await page.getByTestId("notebook-menu-trigger").click();
    await page.getByTestId("notebook-menu-import").click();
    const dialog = page.getByRole("dialog", { name: "Import notes", exact: true });
    await dialog.getByTestId("note-import-choose-file").click();
    await expect(dialog.getByTestId("note-import-summary")).toContainText("read in 3 parts.");
    await dialog.getByTestId("note-import-read").click();
    const review = page.getByTestId("note-import-review");
    await expect(review).toBeVisible();
    await expect(review.getByTestId("note-import-proposal")).toHaveCount(300);
    await expect(review.getByTestId("note-import-not-read-limit")).toHaveText(
        "Parts 2, 3 were not read, because one review takes at most 600 proposals. You can read them after you save or discard this review.",
    );

    await page.getByTestId("note-import-save").click();
    const end = page.getByTestId("note-import-end");
    await expect(end).toBeVisible();
    await expect(end.getByTestId("note-import-end-saved")).toHaveText("300 entries saved.");
    await expect(end.getByTestId("note-import-end-remaining")).toHaveText(
        "2 parts of the text are not read yet, because one review takes at most 600 proposals.",
    );
    const offer = end.getByTestId("note-import-continue");
    await expect(offer).toHaveText("Read the remaining parts (2)");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("note-import-end.png");

    await offer.click();
    await expect(review.getByTestId("note-import-proposal")).toHaveCount(3);
    const parts = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "coach_import_part")
            .map(({ args }) => (args as { input: { number: number; total: number } }).input),
    );
    // The continuation numbers its parts on over the whole text; part 3 started in the first
    // burst (step 11a, R5).
    expect(parts.map(({ number, total }) => `${number}/${total}`)).toEqual([
        "1/3",
        "2/3",
        "3/3",
        "2/3",
        "3/3",
    ]);
    await expect(review.getByTestId("note-import-not-read-limit")).toHaveCount(0);
    await page.getByTestId("note-import-save").click();
    await expect(page.getByTestId("note-import-dialog")).toHaveCount(0);
});

// -- Coach step 11a: three parts at the same time, answered out of order ------------------------

const THREE_PART_DOCUMENT = Array.from(
    { length: 400 },
    (_, i) => `Idea ${i + 1}: improve the worst piece before you open the position.`,
).join("\n");

const threePartAnswer = (titles: string[]) => ({
    entries: titles.map((title) => ({
        kind: "note",
        title,
        body: "",
        group: null,
        shortened: false,
    })),
    plan: null,
    leftOut: [],
    unusable: 0,
    beyondLimit: 0,
});

test("Coach Notebook import reads three parts at the same time, keeps the document's order and leaves out exact repeats", async ({
    page,
    mockScenario,
    assertAccessible,
}, testInfo) => {
    test.skip(testInfo.project.name !== "coach-page", "The repeats line is pinned wide");
    await page.addInitScript(() => {
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
    });
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            coach_pick_document: {
                result: {
                    text: THREE_PART_DOCUMENT,
                    name: "Ideas.txt",
                    cut: false,
                    pictures: [],
                    picturesLeftOut: 0,
                },
            },
            // Held calls are answered in the order released: part 3 first, then 2, then 1.
            coach_import_part: {
                hold: true,
                results: [
                    threePartAnswer(["Third idea", "Time management: medium."]),
                    threePartAnswer(["Second idea", "time management:  MEDIUM."]),
                    threePartAnswer(["First idea", "Time management: medium."]),
                ],
            },
            notebook_import_check: {
                result: { inNotebook: [false, false, false, false], free: 4000 },
            },
            coach_import_compare: { result: { same: [], contradict: [], known: [] } },
        },
    });
    await page.goto("/coach?section=notebook");
    await page.getByTestId("notebook-menu-trigger").click();
    await page.getByTestId("notebook-menu-import").click();
    const dialog = page.getByRole("dialog", { name: "Import notes", exact: true });
    await dialog.getByTestId("note-import-choose-file").click();
    await expect(dialog.getByTestId("note-import-summary")).toContainText("read in 3 parts.");
    await dialog.getByTestId("note-import-read").click();
    const progress = dialog.getByTestId("note-import-progress");
    await expect(progress).toHaveText("Reading parts 1 to 3 of 3…");
    const parts = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "coach_import_part")
                .map(({ args }) => (args as { input: { number: number } }).input.number),
        );
    expect(await parts()).toEqual([1, 2, 3]);
    // Part 3 answers first, then part 2: nothing is shown as found before part 1.
    await releaseHeld(page, "coach_import_part", 2);
    await expect(progress).toHaveText("Reading parts 1 to 2 of 3…");
    await releaseHeld(page, "coach_import_part", 1);
    await expect(progress).toHaveText("Reading part 1 of 3…");
    await expect(dialog.getByTestId("note-import-found")).toHaveText("0 proposals so far");
    await releaseHeld(page, "coach_import_part", 0);
    const review = page.getByTestId("note-import-review");
    await expect(review).toBeVisible();
    await expect(review.getByTestId("note-import-proposal")).toHaveCount(4);
    const compared = await page.evaluate(
        () =>
            (
                window.__E2E_TAURI__
                    .invocations()
                    .find(({ command }) => command === "coach_import_compare")!.args as {
                    input: { proposals: { number: number; title: string }[] };
                }
            ).input.proposals,
    );
    expect(compared.map(({ number, title }) => `${number} ${title}`)).toEqual([
        "0 First idea",
        "1 Time management: medium.",
        "2 Second idea",
        "3 Third idea",
    ]);
    const repeats = review.getByTestId("note-import-repeats");
    await expect(repeats).toHaveText("2 repeated proposals were left out.");
    const notImported = review.getByTestId("note-import-not-imported");
    await notImported.scrollIntoViewIfNeeded();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(notImported).toHaveScreenshot("note-import-repeats.png");
});

// -- Coach 5c: positions from the pictures of an imported Word document ------------------------

const PICTURE_DOCUMENT = [
    "# King and pawn",
    "The basic win: the king walks in front of its pawn. [picture 1]",
    "A scan I could never read again: [picture 2]",
    "Rule: the king belongs in front of the pawn.",
].join("\n");

const PICTURE_PART = {
    entries: [
        {
            kind: "lesson",
            title: "King in front of the pawn",
            body: "The king walks in front of its pawn and the pawn follows.",
            group: "Endgames",
            shortened: false,
            picture: 1,
        },
        {
            kind: "lesson",
            title: "The lost scan",
            body: "An old ending I wanted to look at again.",
            group: "Endgames",
            shortened: false,
            picture: 2,
        },
        {
            kind: "principle",
            title: "The king belongs in front of the pawn",
            body: "",
            group: "Endgames",
            shortened: false,
            picture: null,
        },
    ],
    plan: null,
    leftOut: [],
    unusable: 0,
    beyondLimit: 0,
};

/** The import's mocks up to the review of a document with two pictures, one of them readable. */
function pictureImportCommands() {
    return {
        ...personalCoachMockCommands(),
        coach_pick_document: {
            result: {
                text: PICTURE_DOCUMENT,
                name: "Endgame diagrams.docx",
                cut: false,
                pictures: [
                    { status: "readable", dataUrl: BOARD_PICTURE },
                    { status: "notReadable" },
                ],
                picturesLeftOut: 0,
            },
        },
        coach_import_part: { result: PICTURE_PART },
        notebook_import_check: { result: { inNotebook: [false, false, false], free: 4990 } },
        coach_import_compare: { result: { same: [], contradict: [], known: [] } },
        notebook_import_save: { result: 3 },
    };
}

async function openPictureReview(page: Page) {
    await page.goto("/coach?section=notebook");
    await page.getByTestId("notebook-menu-trigger").click();
    await page.getByTestId("notebook-menu-import").click();
    const dialog = page.getByRole("dialog", { name: "Import notes", exact: true });
    await dialog.getByTestId("note-import-choose-file").click();
    await expect(dialog.getByTestId("note-import-file")).toContainText("Endgame diagrams.docx");
    await dialog.getByTestId("note-import-read").click();
    const review = page.getByTestId("note-import-review");
    await expect(review).toBeVisible();
    return review;
}

const positionCommands = (page: Page) =>
    page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "coach_read_position")
            .map(({ args }) => args),
    );

test("Coach Notebook imports pictures of a Word document: a proposal shows the board picture it speaks about", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-dark", "coach-page-320"].includes(testInfo.project.name),
        "The import's pictures are pinned wide in light and dark, and at 320 px",
    );
    await page.addInitScript(() => {
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
    });
    await mockScenario({ commands: pictureImportCommands() });
    const review = await openPictureReview(page);
    const lessons = review.getByTestId("note-import-kind-lesson");
    const pictured = lessons.getByTestId("note-import-proposal").first();
    await expect(pictured.getByTestId("note-import-picture-thumbnail")).toBeVisible();
    await expect(pictured.getByRole("img", { name: "Picture 1 of the document" })).toBeVisible();
    await expect(
        lessons
            .getByTestId("note-import-proposal")
            .nth(1)
            .getByTestId("note-import-picture-not-readable"),
    ).toHaveText("Picture 2 of the document cannot be read, so no position can be read from it.");
    await expect(
        review.getByTestId("note-import-kind-principle").getByTestId("note-import-picture"),
    ).toHaveCount(0);

    // The picture opens larger; showing it sends nothing.
    await pictured.getByTestId("note-import-picture-thumbnail").click();
    const large = page.getByTestId("note-import-picture-large");
    await expect(large).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(large).toHaveCount(0);
    await expect(review).toBeVisible();
    // Focus goes back to the thumbnail the picture was opened from.
    await expect(pictured.getByTestId("note-import-picture-thumbnail")).toBeFocused();
    expect(await positionCommands(page)).toEqual([]);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await page.locator(".mantine-Modal-content").evaluate((element) => element.scrollTo(0, 0));
    // The picture pins the layout, so it is taken without the thumbnail's focus ring.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("note-import-picture-review.png");
});

test("Coach Notebook imports pictures of a Word document: a position is read on request, corrected, confirmed and saved with its lesson", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-dark", "coach-page-320"].includes(testInfo.project.name),
        "The import's pictures are pinned wide in light and dark, and at 320 px",
    );
    await page.addInitScript(() => {
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
    });
    await mockScenario({
        commands: {
            ...pictureImportCommands(),
            coach_read_position: {
                result: {
                    status: "position",
                    fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
                    orientation: "white",
                },
            },
        },
    });
    const review = await openPictureReview(page);
    const pictured = review
        .getByTestId("note-import-kind-lesson")
        .getByTestId("note-import-proposal")
        .first();
    // Nothing is sent before the button that names the provider.
    expect(await positionCommands(page)).toEqual([]);
    const readButton = pictured.getByTestId("note-import-picture-read");
    await expect(readButton).toHaveText("Read the position with OpenAI");
    await expect(review.getByTestId("note-import-read-all")).toHaveText(
        "Read all positions (1) with OpenAI",
    );
    await readButton.click();

    // The read position stands on a small board beside the picture, with its field.
    const board = pictured.getByTestId("note-import-read-board-preview");
    await expect(board).toBeVisible();
    await expect(pictured.getByTestId("note-import-picture-thumbnail")).toBeVisible();
    const field = pictured.getByTestId("note-import-read-fen");
    await expect(field).toHaveValue("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");
    const sent = await positionCommands(page);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
        read: { connection: "conn-1", model: "gpt-test", picture: BOARD_PICTURE },
    });
    // Black to move instead: the side-to-move control rewrites the field.
    await pictured
        .getByTestId("note-import-read-side-to-move")
        .getByText("Black", { exact: true })
        .click();
    await expect(field).toHaveValue("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await pictured.evaluate((element) => element.scrollIntoView({ block: "start" }));
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("note-import-picture-read.png");

    // "Use this position": the proposal is a lesson that opens on that position.
    await pictured.getByTestId("note-import-read-use").click();
    await expect(pictured.getByTestId("note-import-position-confirmed")).toHaveText(
        "The lesson opens on this position.",
    );
    await expect(pictured.getByTestId("note-import-position-board")).toBeVisible();
    if (testInfo.project.name === "coach-page") {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertAccessible();
        await pictured.evaluate((element) => element.scrollIntoView({ block: "start" }));
        await waitForTransitionsSettled(page);
        await expect(page).toHaveScreenshot("note-import-picture-confirmed.png");
    }

    // The save stores the lesson with its position and orientation, never the picture.
    await page.getByTestId("note-import-save").click();
    await expect(page.getByTestId("note-import-dialog")).toHaveCount(0);
    const saves = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "notebook_import_save")
            .map(({ args }) => args as { entries: Record<string, unknown>[] }),
    );
    expect(saves).toHaveLength(1);
    const lesson = saves[0].entries.find((entry) => entry.title === "King in front of the pawn");
    expect(lesson).toEqual({
        kind: "lesson",
        title: "King in front of the pawn",
        body: "The king walks in front of its pawn and the pawn follows.",
        group: "Endgames",
        positionFen: "4k3/8/8/8/8/8/4P3/4K3 b - - 0 1",
        orientation: "white",
    });
    expect(JSON.stringify(saves[0])).not.toContain("data:image");
});

// -- Coach 5b: game notes from the player's annotated games ------------------------------------

const HISTORY_DATABASE = { id: { id: "db-history-1" }, kind: "database" };
const HISTORY_START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function historyGame(
    id: number,
    white: string,
    black: string,
    date: string,
    result: Outcome,
    moves: string,
) {
    return {
        id,
        fen: HISTORY_START,
        event: "Club Rapid",
        event_id: 1,
        site: "Local",
        site_id: 1,
        date,
        time: null,
        round: "1",
        white,
        white_id: 1,
        white_elo: null,
        black,
        black_id: 2,
        black_elo: null,
        result,
        time_control: "900+10",
        eco: null,
        ply_count: null,
        moves,
    };
}

// Newest first: two of Felix's games with his comments, a game of other players, and one of his
// games with too little to read.
const HISTORY_GAMES: NormalizedGame[] = [
    historyGame(
        1,
        "Felix",
        "Elena",
        "2026.11.20",
        "0-1",
        "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 {I wanted to open the centre at once, but I had not castled yet.} exd4 6. e5 {Here I missed that d5 hits my bishop.} d5 7. Bb5 Ne4 8. cxd4 Bb4+ 9. Bd2 Nxd2 10. Nbxd2 O-O {Black is better. My centre is weak and I am behind in development.} 0-1",
    ),
    historyGame(
        2,
        "Marta",
        "Felix",
        "2026.11.12",
        "1/2-1/2",
        "1. d4 Nf6 2. c4 e6 3. Nc3 Bb4 4. Qc2 O-O 5. a3 Bxc3+ 6. Qxc3 b6 7. Bg5 Bb7 8. f3 h6 9. Bh4 d5 {I took twenty minutes for a normal move here.} 10. e3 Nbd7 11. cxd5 Nxd5 12. Bxd8 Nxc3 13. bxc3 Rfxd8 {With two minutes left I simplified and held the draw.} 1/2-1/2",
    ),
    historyGame(3, "Jonas", "Elena", "2026.11.08", "1-0", "1. e4 c5 2. Nf3 d6 {A club game.} 1-0"),
    historyGame(4, "Felix", "Jonas", "2026.11.01", "1-0", "1. e4 c5 2. Nf3 {ok} d6 1-0"),
];

const HISTORY_PROPOSALS = [
    {
        conclusion: "Black is better. My centre is weak and I am behind in development.",
        takeaways: [
            {
                moveNumber: 5,
                side: "white",
                category: null,
                text: "I wanted to open the centre at once, but I had not castled yet.",
            },
            {
                moveNumber: 6,
                side: "white",
                category: "Opponent's candidate move missed",
                text: "I missed that d5 hits my bishop.",
            },
        ],
        shortened: false,
    },
    {
        conclusion: "With two minutes left I simplified and held the draw.",
        takeaways: [
            {
                moveNumber: 9,
                side: "black",
                category: null,
                text: "I took twenty minutes for a normal move.",
            },
        ],
        shortened: false,
    },
];

/** Seeds the profile the imports of games start from: a connection, its notice, a name and a source. */
async function seedGameHistoryProfile(page: Page) {
    await page.addInitScript(() => {
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "own-games-identity",
            JSON.stringify({
                names: ["Felix"],
                sources: [{ kind: "database", fileName: "my-games.db3" }],
            }),
        );
    });
}

function historyCommands() {
    return {
        ...personalCoachMockCommands(),
        list_workspace_databases: {
            result: {
                entries: [
                    {
                        handle: HISTORY_DATABASE,
                        filename: "my-games.db3",
                        availability: "available",
                    },
                ],
                unread: [],
            },
        },
        get_db_info: {
            result: {
                status: "ready",
                filename: "my-games.db3",
                title: "My Games",
                description: "",
                player_count: 4,
                event_count: 1,
                game_count: HISTORY_GAMES.length,
                storage_size: 1024,
                indexed: true,
            },
        },
        get_games: { result: { data: HISTORY_GAMES, count: null } },
        get_db_game: { databaseGames: HISTORY_GAMES },
        lex_pgn: {
            pgnTokens: Object.fromEntries(
                HISTORY_GAMES.map((game) => [game.moves, lex(game.moves)]),
            ),
        },
        notebook_game_notes_exist: { result: [false, false] },
        coach_read_game_note: { hold: true, results: HISTORY_PROPOSALS },
    };
}

test("Coach Notebook Game notes toolbar buttons keep Inter cap height when the label ellipsizes", async ({
    page,
    mockScenario,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-320"].includes(testInfo.project.name),
        "Glyph clip is proven at desktop and 320 px",
    );
    await page.addInitScript(() => {
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
    });
    await mockScenario({ commands: historyCommands() });
    await page.goto("/coach?section=notebook&kind=gameNote");
    await waitForFontsSettled(page);
    const gameImport = page.getByTestId("notebook-game-import-button");
    const sheetImport = page.getByTestId("notebook-sheet-import-button");
    await expect(gameImport).toBeVisible();
    await expect(sheetImport).toBeVisible();
    await assertButtonGlyphsUnclipped(gameImport);
    await assertButtonGlyphsUnclipped(sheetImport);
    const squeezeLabel = async (button: typeof gameImport) => {
        const overflowPx = await button.evaluate((element) => {
            const label = element.querySelector(".mantine-Button-label");
            if (!(label instanceof HTMLElement)) throw new Error("import button has no label");
            element.style.maxWidth = "8rem";
            const style = getComputedStyle(label);
            return {
                overflowPx: label.scrollWidth - label.clientWidth,
                display: style.display,
                textOverflow: style.textOverflow,
            };
        });
        expect(overflowPx.display).toBe("block");
        expect(overflowPx.textOverflow).toBe("ellipsis");
        expect(overflowPx.overflowPx).toBeGreaterThan(1);
        await assertButtonGlyphsUnclipped(button);
    };
    await squeezeLabel(gameImport);
    await squeezeLabel(sheetImport);
});

test("Coach Game notes from a tracking sheet: the review names what was left out", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-320"].includes(testInfo.project.name),
        "The review's notices are proven wide and at 320 px",
    );
    await seedGameHistoryProfile(page);
    const entry = (opponent: string, shortened: boolean) => ({
        day: "2026-10-29",
        dateText: "29.10.26",
        opponent,
        color: null,
        result: null,
        event: "Club",
        conclusion: "Too fast in the opening. Move 35 was the mistake.",
        takeaways: [],
        shortened,
    });
    await mockScenario({
        commands: {
            ...historyCommands(),
            coach_read_tracking_sheet_part: {
                result: {
                    entries: [entry("Nobody", true), entry("Somebody", false)],
                    dropped: 0,
                    unusable: 3,
                },
            },
        },
    });
    await page.goto("/coach?section=notebook&kind=gameNote");
    await page.getByTestId("notebook-sheet-import-button").click();
    await page.getByTestId("sheet-import-paste-text").click();
    await page.getByTestId("sheet-import-paste-field").fill("29.10.26 | Nobody | Too fast.");
    await page.getByTestId("sheet-import-read").click();
    const review = page.getByTestId("sheet-import-review");
    await expect(review.getByTestId("sheet-import-unusable")).toHaveText(
        "Entries left out because they name no opponent or could not be read: 3.",
    );
    await expect(review.getByTestId("sheet-import-item")).toHaveCount(2);
    await expect(review.getByTestId("sheet-import-item-shortened")).toHaveText([
        "Some of what you wrote about this game is missing here: it is longer than a game note can hold, or it could not be read.",
    ]);
    await assertNoHorizontalOverflow();
    await assertAccessible();
});

test("Coach Game notes from a tracking sheet: games of one day are told apart and the pick can change", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-320"].includes(testInfo.project.name),
        "The choice of a game is proven wide and at 320 px",
    );
    await seedGameHistoryProfile(page);
    const games: NormalizedGame[] = [
        { ...HISTORY_GAMES[0], id: 1, round: "2", time: "18:20:00", eco: "C54", ply_count: 20 },
        { ...HISTORY_GAMES[0], id: 2, result: "1-0", time: "18:05:00", eco: "B40", ply_count: 61 },
    ];
    const entry = (day: string | null) => ({
        day,
        dateText: day === null ? "" : "20.11.26",
        opponent: "Elena",
        color: "white",
        result: null,
        event: "Club",
        conclusion: "Too fast in the opening.",
        takeaways: [],
        shortened: false,
    });
    await mockScenario({
        commands: {
            ...historyCommands(),
            get_games: { result: { data: games, count: null } },
            get_db_game: { databaseGames: games },
            notebook_game_notes_exist: { result: [false] },
            coach_read_tracking_sheet_part: {
                result: { entries: [entry("2026-11-20"), entry(null)], dropped: 0, unusable: 0 },
            },
        },
    });
    await page.goto("/coach?section=notebook&kind=gameNote");
    await page.getByTestId("notebook-sheet-import-button").click();
    await page.getByTestId("sheet-import-paste-text").click();
    await page.getByTestId("sheet-import-paste-field").fill("20.11.26 | Elena | Too fast.");
    await page.getByTestId("sheet-import-read").click();
    const review = page.getByTestId("sheet-import-review");
    await expect(review.getByTestId("sheet-import-item-none")).toHaveText(
        "Several of your games fit this entry, and it names no date. Add the date to your sheet and read it again.",
    );
    const choice = review.getByTestId("sheet-import-item-choose");
    const later = "Felix – Elena, 2026.11.20, 0-1, Round 2, 18:20:00, C54, 10 moves, Club Rapid";
    const earlier = "Felix – Elena, 2026.11.20, 1-0, Round 1, 18:05:00, B40, 31 moves, Club Rapid";
    await choice.click();
    await expect(page.getByRole("option")).toHaveText([later, earlier]);
    await page.screenshot({ path: testInfo.outputPath("sheet-choice-open.png") });
    await page.getByRole("option", { name: later }).click();
    await expect(review.getByTestId("sheet-import-item-game")).toBeVisible();
    await expect(choice).toHaveValue(later);
    await choice.click();
    await page.getByRole("option", { name: earlier }).click();
    await expect(choice).toHaveValue(earlier);
    await expect(choice).toBeEnabled();
    await expect(review.getByTestId("sheet-import-item-game")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("sheet-choice-picked.png") });
    await assertNoHorizontalOverflow();
    await assertAccessible();
});

test("Coach Game notes from annotated games: the counts before the button that names the provider, a scripted reading and the review", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-dark", "coach-page-320"].includes(testInfo.project.name),
        "The game-notes dialog is pinned wide in light and dark, and at 320 px",
    );
    await seedGameHistoryProfile(page);
    await mockScenario({ commands: historyCommands() });
    await page.goto("/coach?section=notebook&kind=gameNote");
    await page.getByTestId("notebook-game-import-button").click();
    const dialog = page.getByRole("dialog", { name: "Notes from your annotated games" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("game-import-qualify")).toHaveText(
        "2 games have enough of your comments to read.",
    );
    await expect(dialog.getByTestId("game-import-looked-at")).toHaveText("4 games looked at.");
    await expect(dialog.getByTestId("game-import-left-notOwn")).toHaveText("1 game is not yours");
    await expect(dialog.getByTestId("game-import-left-noComments")).toHaveText(
        "1 game has fewer than 40 characters of your comments",
    );
    const read = dialog.getByTestId("game-import-read");
    await expect(read).toHaveText("Read 2 games with OpenAI");
    // Nothing is sent before the button that names the provider: no model command ran.
    const modelCommands = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) =>
                    /^(personal_turn|coach_turn|scoresheet_read|coach_read_|coach_import_)/.test(
                        command,
                    ),
                )
                .map(({ command, args }) => ({ command, args })),
        );
    expect(await modelCommands()).toEqual([]);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(dialog).toHaveScreenshot("game-import-ready.png");

    await read.click();
    const progress = dialog.getByTestId("game-import-progress");
    await expect(progress).toHaveText("Reading game 1 of 2…");
    const sent = await modelCommands();
    expect(sent.map(({ command }) => command)).toEqual(["coach_read_game_note"]);
    const input = (sent[0].args as { input: Record<string, unknown> }).input;
    expect(input.userSide).toBe("white");
    expect(input.game).toContain("I wanted to open the centre at once, but I had not castled yet.");
    expect(input.categories).toEqual([
        "Own candidate move missed",
        "Opponent's candidate move missed",
        "Calculation error",
        "Evaluation error",
    ]);
    // The connection, model and effort, the interface language, the game, the side and the
    // kinds of mistake by name: nothing else of the profile is sent.
    expect(Object.keys(input).sort()).toEqual([
        "categories",
        "connection",
        "effort",
        "game",
        "language",
        "model",
        "userSide",
    ]);
    if (testInfo.project.name === "coach-page") {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertAccessible();
        await expect(dialog).toHaveScreenshot("game-import-progress.png");
    }

    await releaseHeld(page, "coach_read_game_note");
    await expect(progress).toHaveText("Reading game 2 of 2…");
    const second = (await modelCommands())[1].args as { input: Record<string, unknown> };
    expect(second.input.userSide).toBe("black");
    await releaseHeld(page, "coach_read_game_note");
    const review = page.getByTestId("game-import-review");
    await expect(review).toBeVisible();
    await expect(review.getByTestId("game-import-proposal")).toHaveCount(2);
    await expect(review.getByTestId("game-import-proposal").first()).toContainText("Felix – Elena");
    await expect(review.getByTestId("game-import-takeaway-move").first()).toHaveText("5. d4");
    await expect(review.getByTestId("game-import-takeaway-category")).toHaveText(
        "Opponent's candidate move missed",
    );
    await expect(review.getByTestId("game-import-counts")).toBeVisible();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    const scroller = page.locator(".mantine-Modal-content");
    await scroller.evaluate((element) => element.scrollTo(0, 0));
    await expect(page).toHaveScreenshot("game-import-review.png");

    // H3: the save stores both notes in one call; afterwards the Game notes tab shows them and
    // the tally counts their kinds of mistake.
    await expect(page.getByTestId("game-import-save")).toHaveText("Save 2 game notes");
    // The save is held until the tab's reload is set to answer with exactly the notes it sent.
    await page.evaluate((commands) => window.__E2E_TAURI__.configure({ commands }), {
        ...historyCommands(),
        notebook_save_game_notes: { hold: true, result: { saved: 2, leftOut: 0 } },
    });
    await page.getByTestId("game-import-save").click();
    await expect
        .poll(() =>
            page.evaluate(
                () =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter(({ command }) => command === "notebook_save_game_notes").length,
            ),
        )
        .toBe(1);
    const saves = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "notebook_save_game_notes")
            .map(({ args }) => args as { notes: Record<string, unknown>[] }),
    );
    expect(saves).toHaveLength(1);
    await page.evaluate((commands) => window.__E2E_TAURI__.configure({ commands }), {
        ...historyCommands(),
        notebook_save_game_notes: { result: { saved: 2, leftOut: 0 } },
        ...historySavedCommands(saves[0].notes),
    });
    await releaseHeld(page, "notebook_save_game_notes");
    await expect(page.getByTestId("game-import-dialog")).toHaveCount(0);
    expect(saves[0].notes.map((note) => [note.white, note.black, note.conclusion])).toEqual([
        ["Felix", "Elena", "Black is better. My centre is weak and I am behind in development."],
        ["Marta", "Felix", "With two minutes left I simplified and held the draw."],
    ]);
    expect(saves[0].notes.every((note) => (note.principleMarks as unknown[]).length === 0)).toBe(
        true,
    );
    // Each note keeps its game: the player's side, the whole main line from the starting position,
    // and every takeaway on the move the review showed, with the position before that move.
    const mainLine = (moves: string) =>
        moves
            .replace(/\{[^}]*\}/g, " ")
            .split(/\s+/)
            .filter(
                (token) =>
                    token !== "" &&
                    !/^\d+\.$/.test(token) &&
                    !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(token),
            );
    expect(
        saves[0].notes.map((note) => [
            note.orientation,
            note.startFen,
            note.mainlineSan,
            note.mainlinePlies,
        ]),
    ).toEqual(
        [HISTORY_GAMES[0], HISTORY_GAMES[1]].map((game, index) => [
            index === 0 ? "white" : "black",
            HISTORY_START,
            mainLine(game.moves),
            mainLine(game.moves).length,
        ]),
    );
    const takeaways = saves[0].notes.map((note) =>
        (note.takeaways as Record<string, unknown>[]).map((takeaway) => {
            const [, side, , , , fullmove] = String(takeaway.positionFen).split(" ");
            return [
                takeaway.movesBefore,
                takeaway.moveSan,
                side,
                Number(fullmove),
                takeaway.categoryId,
                takeaway.text,
            ];
        }),
    );
    expect(takeaways).toEqual([
        [
            [8, "d4", "w", 5, null, HISTORY_PROPOSALS[0].takeaways[0].text],
            [10, "e5", "w", 6, "cat-2", HISTORY_PROPOSALS[0].takeaways[1].text],
        ],
        [[17, "d5", "b", 9, null, HISTORY_PROPOSALS[1].takeaways[0].text]],
    ]);
    await expect(page.getByTestId("notebook-tab-gameNote")).toContainText("2");
    await expect(page.getByTestId("coach-notebook-section")).toContainText(
        "Black is better. My centre is weak and I am behind in development.",
    );
    // The tally loads again after the save: its caption counts the two new notes.
    await expect(page.getByTestId("mistake-tally-caption")).toContainText("2 game notes");
    if (testInfo.project.name !== "coach-page-dark") {
        await page.mouse.move(10, 10);
        await waitForTransitionsSettled(page);
        await assertNoHorizontalOverflow();
        await assertAccessible();
        await expect(page).toHaveScreenshot("game-import-saved-tab.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
});

test("Coach Game notes from annotated games: games read before without a note are left out, named and can be included", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-320"].includes(testInfo.project.name),
        "The game-notes dialog is checked wide and at 320 px",
    );
    await seedGameHistoryProfile(page);
    await mockScenario({
        commands: {
            ...historyCommands(),
            coach_read_game_note: { result: { conclusion: "", takeaways: [], shortened: false } },
        },
    });
    await page.goto("/coach?section=notebook&kind=gameNote");
    const open = page.getByTestId("notebook-game-import-button");
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Notes from your annotated games" });
    await dialog.getByTestId("game-import-read").click();
    await expect(page.getByTestId("game-import-nothing")).toBeVisible();
    // Nothing is left to save, so closing asks nothing.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await preserveStorageForReload(page);
    await open.click();
    await expect(dialog.getByTestId("game-import-left-readBefore")).toHaveText(
        "2 games were read before and have no game note",
    );
    await expect(dialog.getByTestId("game-import-qualify")).toHaveText(
        "There is no new game to read in this source.",
    );
    await expect(dialog.getByTestId("game-import-read")).toBeDisabled();
    await waitForTransitionsSettled(page);
    await page.screenshot({ path: testInfo.outputPath("game-import-read-before.png") });
    await assertNoHorizontalOverflow();
    await assertAccessible();

    await dialog.getByLabel("Include the games read before").check();
    await expect(dialog.getByTestId("game-import-read")).toHaveText("Read 2 games with OpenAI");
    await expect(dialog.getByTestId("game-import-left-readBefore")).toHaveCount(0);
    await expect(dialog.getByLabel("Include the games read before")).toBeChecked();
    await page.screenshot({ path: testInfo.outputPath("game-import-read-included.png") });
    await assertNoHorizontalOverflow();
    await assertAccessible();
});

test("The mistake tally counts the games of one time control", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    const note = (key: string, white: string, event: string, date: string) => ({
        analysisKey: key,
        white,
        black: "Felix",
        date,
        dateKey: date.replaceAll(".", ""),
        result: "1-0",
        event,
        mainlinePlies: 2,
        startFen: HISTORY_START,
        orientation: "black",
        mainlineSan: ["e4", "e5"],
        conclusion: "Too fast.",
        principleMarks: [],
        takeaways: [],
    });
    const saved = historySavedCommands([
        note("c".repeat(64), "Rapid, Rita", "Online rapid", "2026.11.28"),
        note("d".repeat(64), "Classic, Carl", "Club league", "2026.11.25"),
    ]);
    await mockScenario({
        commands: {
            ...saved,
            notebook_mistake_tally: {
                result: {
                    ...saved.notebook_mistake_tally.result,
                    timeClasses: ["rapid", "classical"],
                },
            },
        },
    });
    await page.goto("/coach?section=notebook&kind=gameNote");
    const card = page.getByTestId("mistake-tally-card");
    const toggles = card.getByRole("group", { name: "Time control" });
    const classical = toggles.getByRole("button", { name: "Classical" });
    await expect(toggles.getByRole("button", { name: "All" })).toHaveAttribute(
        "aria-pressed",
        "true",
    );
    await classical.click();
    await expect(classical).toHaveAttribute("aria-pressed", "true");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(card).toHaveScreenshot("coach-mistake-tally-time-control.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    // The choice is kept for the next visit.
    await preserveStorageForReload(page);
    await expect(classical).toHaveAttribute("aria-pressed", "true");
});

/**
 * The commands after the save: the Game notes tab lists exactly the notes the save sent (`saved`,
 * read from the held save call), and the tally counts their kinds of mistake.
 */
function historySavedCommands(saved: Record<string, unknown>[]) {
    const categories = [
        { id: "cat-1", name: "Own candidate move missed", sortOrder: 0 },
        { id: "cat-2", name: "Opponent's candidate move missed", sortOrder: 1 },
        { id: "cat-3", name: "Calculation error", sortOrder: 2 },
        { id: "cat-4", name: "Evaluation error", sortOrder: 3 },
    ];
    const notes = saved.map((note, index) => ({
        ...note,
        takeaways: (note.takeaways as Record<string, unknown>[]).map((takeaway, at) => ({
            id: `t${index}-${at}`,
            ...takeaway,
        })),
        createdAt: 1764547200000,
        updatedAt: 1764547200000,
    }));
    // The tally of exactly these notes: takeaways per kind of mistake, and those without one.
    const count = (note: Record<string, unknown>, id: string | null) =>
        (note.takeaways as Record<string, unknown>[]).filter(
            (takeaway) => takeaway.categoryId === id,
        ).length;
    const rows = saved.map((note) => ({
        analysisKey: note.analysisKey,
        white: note.white,
        black: note.black,
        date: note.date,
        categoryCounts: categories.map((category) => count(note, category.id)),
        uncategorizedCount: count(note, null),
    }));
    return {
        notebook_list_game_notes: {
            result: {
                notes,
                total: notes.length,
                counts: {
                    principles: 0,
                    lessons: 0,
                    notes: 0,
                    coachNotes: 0,
                    gameNotes: notes.length,
                    procedures: 0,
                },
                categories,
                latestBackupDate: null,
            },
        },
        notebook_mistake_tally: {
            result: {
                window: "last10",
                timeClasses: ["classical"],
                totalNotesInWindow: rows.length,
                categories,
                categoryTotals: categories.map((_, at) =>
                    rows.reduce((sum, row) => sum + row.categoryCounts[at], 0),
                ),
                uncategorizedTotal: rows.reduce((sum, row) => sum + row.uncategorizedCount, 0),
                rows,
            },
        },
    };
}

test("Coach Training Calendar: leave one week out of a weekly date and see it in the date's dialog", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "The Calendar flow is pinned in the desktop light project",
    );
    await page.clock.setFixedTime(new Date("2026-11-26T12:00:00Z"));
    const [club] = calendarSunday.events;
    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_calendar: {
                result: {
                    ...calendarSunday,
                    events: [{ ...club, skippedDays: ["2026-12-24", "2026-12-31"] }],
                    occurrences: [calendarSunday.occurrences[0]],
                    tasks: [],
                },
            },
        },
    });
    await page.goto("/coach?section=training&view=week");
    await page.getByTestId("training-event-edit").click();
    await expect(page.getByTestId("training-event-title-input")).toBeFocused();
    await expect(page.getByTestId("training-event-skipped-weeks")).toBeVisible();
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-training-event-skipped-weeks.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await page.getByTestId("training-event-delete").click();
    await expect(page.getByTestId("training-event-delete-dialog")).toBeVisible();
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-training-event-delete-week.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await page.getByTestId("training-event-confirm-skip-week").click();
    await expect
        .poll(() =>
            page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter((call) => call.command === "notebook_skip_event_day")
                    .map((call) => call.args),
            ),
        )
        .toEqual([{ id: "club", day: "2026-11-26" }]);
    await expect(page.getByTestId("training-event-delete-dialog")).toBeHidden();
});

test("Coach Training Calendar: add, tick and comment a task, add a tournament, and see the month", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "The Calendar flow is pinned in the desktop light project",
    );
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_calendar: { calendar: calendarSunday },
            notebook_set_task_done: { result: { ...calendarSunday.tasks[1], done: true } },
            notebook_set_task_comment: {
                result: { ...calendarSunday.tasks[1], comment: "Lost on time in a won position." },
            },
        },
    });
    await page.goto("/coach?section=training");
    await expect(page.getByTestId("training-task-row")).toHaveCount(2);

    const invocations = (command: string) => invocationArgs(page, command);

    // Add a task by typing its title and pressing Enter.
    await page.getByTestId("training-day-add-input").fill("Replay round 5 with the engine");
    await page.getByTestId("training-day-add-input").press("Enter");
    await expect
        .poll(() => invocations("notebook_create_tasks"))
        .toEqual([
            {
                input: {
                    date: "2026-11-29",
                    title: "Replay round 5 with the engine",
                    minutes: null,
                    areaId: null,
                    materialId: null,
                    repeat: null,
                },
            },
        ]);

    // Tick the open task and write a comment beside it.
    const open = page.getByTestId("training-task-row").nth(1);
    await open.getByTestId("training-task-done").click();
    await expect
        .poll(() => invocations("notebook_set_task_done"))
        .toEqual([{ id: "task-2", done: true, minutes: null }]);
    await open.getByTestId("training-task-comment-open").click();
    await page.getByTestId("training-task-comment-input").fill("Lost on time in a won position.");
    await page.getByTestId("training-task-comment-input").press("Control+Enter");
    await expect
        .poll(() => invocations("notebook_set_task_comment"))
        .toEqual([
            {
                id: "task-2",
                comment: "Lost on time in a won position.",
                base: { kind: "loaded", updatedAt: 1700000001000 },
            },
        ]);

    // Add a tournament through the date dialog.
    await page.getByTestId("training-day-add-event").click();
    await expect(page.getByTestId("training-event-dialog")).toBeVisible();
    // Mantine's focus trap moves focus to the data-autofocus Title in a timer after the dialog
    // mounts; filling Place before it fires lets focus jump back to Title, so the snapshot's
    // focus ring depended on timing (f-20261207-09).
    await expect(page.getByTestId("training-event-title-input")).toBeFocused();
    await page.getByTestId("training-event-title-input").fill("Club championship, round 1");
    await page.getByTestId("training-event-location-input").fill("Schachclub");
    await expect(page.getByTestId("training-event-location-input")).toBeFocused();
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-training-event-dialog.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await page.getByTestId("training-event-save-button").click();
    await expect
        .poll(() => invocations("notebook_create_event"))
        .toEqual([
            {
                input: {
                    kind: "tournament",
                    title: "Club championship, round 1",
                    startDate: "2026-11-29",
                    endDate: "2026-11-29",
                    startTime: null,
                    endTime: null,
                    location: "Schachclub",
                    note: "",
                    repeatWeekly: false,
                    repeatUntil: null,
                    skippedDays: [],
                },
            },
        ]);
    await expect(page.getByTestId("training-event-dialog")).toBeHidden();

    // The month shows the dates in their days.
    await page.getByTestId("training-period-switch").getByText("Month").click();
    await expect(page.getByTestId("training-month-grid")).toBeVisible();
    await expect(page.getByTestId("training-month-day")).toHaveCount(42);
    await expect(
        page.locator('[data-testid="training-month-day"][data-day="2026-11-28"]'),
    ).toContainText("Hamburg Open");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page).toHaveScreenshot("coach-training-month.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // A comment over the limit is never sent: it is still there, and named, after another section.
    const comment = page.getByTestId("training-task-comment-input");
    const tooLong = "x".repeat(2 * 1024 + 1); // CALENDAR_MAX_COMMENT_BYTES and one more
    await open.getByTestId("training-task-comment-open").click();
    await comment.fill(tooLong);
    const sections = page.getByTestId("coach-section-switch");
    await sections.getByText("Notebook", { exact: true }).click();
    await expect(comment).toBeHidden();
    await sections.getByText("Training", { exact: true }).click();
    await expect(comment).toHaveValue(tooLong);
    await expect(open).toContainText("Note is too long.");
    expect(await invocations("notebook_set_task_comment")).toHaveLength(1);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await comment.press("Escape");
    await expect(comment).toBeHidden();
});

const unstoredTexts = [
    {
        name: "a profile field",
        command: "notebook_set_player_profile_field",
        type: async (page: Page) => {
            await page.goto("/coach?section=profile");
            await page.getByTestId("coach-profile-field-style").fill("Likes open positions.");
        },
        sent: expect.objectContaining({ field: "style", text: "Likes open positions." }),
        answer: {
            fields: [
                {
                    field: "style",
                    text: "Likes open positions.",
                    writer: "user",
                    updatedAt: 1_764_000_000_001,
                },
            ],
        },
    },
    {
        name: "a task comment",
        command: "notebook_set_task_comment",
        type: async (page: Page) => {
            await page.goto("/coach?section=training");
            const row = page.getByTestId("training-task-row").nth(1);
            await row.getByTestId("training-task-comment-open").click();
            await page.getByTestId("training-task-comment-input").fill("Lost on time.");
        },
        sent: expect.objectContaining({ id: "task-2", comment: "Lost on time." }),
        answer: { ...calendarSunday.tasks[1], comment: "Lost on time." },
    },
    {
        name: "the minutes of a task",
        command: "notebook_set_task_done",
        type: async (page: Page) => {
            await page.goto("/coach?section=training");
            await page.getByTestId("training-task-minutes").first().click();
            await page.getByTestId("training-task-minutes-input").fill("37");
        },
        sent: { id: "task-1", done: true, minutes: 37 },
        answer: { ...calendarSunday.tasks[0], done: true, doneMinutes: 37 },
    },
];

for (const { name, command, type, sent, answer } of unstoredTexts) {
    test(`closing the window with the cursor in ${name} stores its text first`, async ({
        page,
        mockScenario,
    }, testInfo) => {
        test.skip(testInfo.project.name !== "coach-page", "No layout: one project is enough");
        await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
        await mockScenario({
            commands: {
                notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
                notebook_list_calendar: { calendar: calendarSunday },
                notebook_get_player_profile: { result: { fields: [] } },
                [command]: { result: answer, hold: true },
            },
        });
        await type(page);
        expect(await invocationArgs(page, command)).toEqual([]);

        await requestClose(page);

        await expect.poll(() => invocationArgs(page, command)).toEqual([sent]);
        // Longer than a close that waits for nothing takes.
        await page.waitForTimeout(500);
        expect(await invocationArgs(page, "close_settled_window")).toHaveLength(0);
        await releaseHeld(page, command);
        await expect.poll(() => invocationArgs(page, "close_settled_window")).toHaveLength(1);
        expect(await invocationArgs(page, command)).toHaveLength(1);
    });
}

test("closing the window after Escape in a task comment stores nothing", async ({
    page,
    mockScenario,
}, testInfo) => {
    test.skip(testInfo.project.name !== "coach-page", "No layout: one project is enough");
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_calendar: { calendar: calendarSunday },
        },
    });
    await page.goto("/coach?section=training");
    const row = page.getByTestId("training-task-row").nth(1);
    await row.getByTestId("training-task-comment-open").click();
    const comment = page.getByTestId("training-task-comment-input");
    await comment.fill("Lost on time.");
    await comment.press("Escape");

    await requestClose(page);

    await expect.poll(() => invocationArgs(page, "close_settled_window")).toHaveLength(1);
    expect(await invocationArgs(page, "notebook_set_task_comment")).toEqual([]);
});

test("closing the window over a changed entry and its changed position asks for both, the position first", async ({
    page,
    mockScenario,
}, testInfo) => {
    test.skip(testInfo.project.name !== "coach-page", "No layout: one project is enough");
    await mockScenario({
        commands: {
            coach_available: { result: true },
            coach_connection_handles: { result: [] },
        },
    });
    const closed = () => invocationArgs(page, "close_settled_window");
    await page.goto("/coach?section=notebook&kind=lesson");
    await page.getByTestId("notebook-new-button").click();
    const entry = page.getByTestId("notebook-entry-dialog");
    const title = entry.getByTestId("notebook-dialog-title");
    await title.fill("Rook ending from the course");

    // "Keep editing" ends the quit, and the next close asks again.
    const question = page.getByRole("dialog", { name: "Discard unsaved changes?" });
    await requestClose(page);
    await question.getByRole("button", { name: "Keep editing" }).click();
    await expect(question).toHaveCount(0);
    await expect(title).toHaveValue("Rook ending from the course");

    await entry.getByTestId("notebook-dialog-set-up").click();
    const setUp = page.getByTestId("notebook-setup");
    await setUp.getByTestId("notebook-setup-empty").click();
    await requestClose(page);
    await expect(question).toHaveCount(1);
    await question.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(setUp).toHaveCount(0);
    await expect(question).toHaveCount(1);
    await expect(title).toHaveValue("Rook ending from the course");
    expect(await closed()).toEqual([]);
    await question.getByRole("button", { name: "Discard", exact: true }).click();
    await expect.poll(closed).toHaveLength(1);
    expect(await invocationArgs(page, "notebook_create_entry")).toEqual([]);
});

test("closing the window over a changed game note asks, and closes at once after a save", async ({
    page,
    mockScenario,
}, testInfo) => {
    test.skip(testInfo.project.name !== "coach-page", "No layout: one project is enough");
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const board = page.locator("cg-board");
    await expect(board).toBeVisible();
    const box = (await board.boundingBox())!;
    await page.mouse.click(box.x + (box.width * 4.5) / 8, box.y + (box.height * 6.5) / 8);
    await page.mouse.click(box.x + (box.width * 4.5) / 8, box.y + (box.height * 4.5) / 8);
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Game note…", exact: true }).click();
    const conclusion = page.getByTestId("game-note-conclusion");
    await conclusion.fill("Play the centre first.");

    await requestClose(page);
    const question = page.getByRole("dialog", { name: "Discard unsaved changes?" });
    await question.getByRole("button", { name: "Keep editing" }).click();
    await expect(conclusion).toHaveValue("Play the centre first.");
    expect(await invocationArgs(page, "close_settled_window")).toEqual([]);

    await page.getByTestId("game-note-save").click();
    await expect(conclusion).toHaveCount(0);
    await requestClose(page);
    await expect.poll(() => invocationArgs(page, "close_settled_window")).toHaveLength(1);
    await expect(question).toHaveCount(0);
});

test("closing the window over an import out of sight opens the Coach page with its question", async ({
    page,
    mockScenario,
}, testInfo) => {
    test.skip(testInfo.project.name !== "coach-page", "No layout: one project is enough");
    await page.addInitScript(() => {
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
    });
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            coach_pick_document: {
                result: {
                    text: IMPORT_DOCUMENT,
                    name: "Schach-Training.docx",
                    cut: false,
                    pictures: [],
                    picturesLeftOut: 0,
                },
            },
            coach_import_part: { hold: true, results: [IMPORT_PART_ONE, IMPORT_PART_TWO] },
        },
    });
    await page.goto("/library");
    await page.getByRole("link", { name: "Coach", exact: true }).click();
    await page.getByTestId("coach-section-switch").getByText("Notebook", { exact: true }).click();
    await page.getByTestId("notebook-menu-trigger").click();
    await page.getByTestId("notebook-menu-import").click();
    await page.getByTestId("note-import-choose-file").click();
    await page.getByTestId("note-import-read").click();
    await expect(page.getByTestId("note-import-reading")).toBeVisible();
    // Another page is shown while the import goes on, as a game link does it.
    await page.evaluate(() => {
        window.history.pushState(null, "", "/library");
        window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(page.getByTestId("note-import-reading")).toHaveCount(0);

    await requestClose(page);
    await expect(page).toHaveURL(/\/coach/);
    await expect(page.getByTestId("note-import-discard-confirm")).toBeVisible();
    expect(await invocationArgs(page, "close_settled_window")).toEqual([]);
    await page.getByTestId("note-import-discard-confirm").click();
    await expect.poll(() => invocationArgs(page, "close_settled_window")).toHaveLength(1);
});

test("Coach Training Calendar: a task for a number of games shows the games played and is edited", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    test.skip(
        !["coach-page", "coach-page-320"].includes(testInfo.project.name),
        "The games of a task are pinned in the wide and the narrow light project",
    );
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    const [played, open] = calendarSunday.tasks;
    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_calendar: {
                calendar: {
                    ...calendarSunday,
                    tasks: [
                        {
                            ...played,
                            title: "Play one rapid game",
                            minutes: 45,
                            activity: "onlineGames",
                            games: 1,
                            loggedGames: 1,
                            loggedMinutes: 4,
                        },
                        {
                            ...open,
                            title: "Play two rapid games",
                            minutes: 90,
                            activity: "onlineGames",
                            games: 2,
                            loggedMinutes: null,
                        },
                    ],
                },
            },
        },
    });
    await page.goto("/coach?section=training");
    const progress = page.getByTestId("training-task-progress");
    await expect(progress).toHaveText(["Games: 1 of 1 · 4 min logged", "Games: 0 of 2"]);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await expect(page.getByTestId("training-day-card")).toHaveScreenshot(
        "coach-training-task-games-row.png",
        { stylePath: scrollbarFreeScreenshot },
    );

    await page.getByTestId("training-task-row").nth(1).getByTestId("training-task-edit").click();
    await expect(page.getByTestId("training-task-title-input")).toBeFocused();
    await expect(page.getByTestId("training-task-games-input")).toHaveValue("2");
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(page.getByTestId("training-task-dialog")).toHaveScreenshot(
        "coach-training-task-games-dialog.png",
        { stylePath: scrollbarFreeScreenshot },
    );
});

test("Coach Training Calendar: stepping through the days and months never blanks the card or moves what is below", async ({
    page,
    mockScenario,
}, testInfo) => {
    test.skip(
        testInfo.project.name !== "coach-page",
        "The Calendar flow is pinned in the desktop light project",
    );
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    // One task on every day, so every day's card has the same height.
    const tasks = Array.from({ length: 60 }, (_, index) => {
        const date = new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10);
        return { ...calendarSunday.tasks[1], id: `daily-${date}`, date, activity: null };
    });
    const calendar = { events: [], occurrences: [], tasks, trained: [], truncated: false };
    await mockScenario({
        commands: {
            notebook_get_training_plan: { result: { plan: null, setupDismissed: true } },
            notebook_list_calendar: { delay: 80, calendar },
            notebook_list_session_notes: { delay: 80, result: { notes: [], total: 0 } },
        },
    });
    await page.goto("/coach?section=training");
    await expect(page.getByTestId("training-week-summary")).toBeVisible();
    // Leaves today, whose heading has no Today button.
    await page.getByTestId("training-day-next").click();
    await expect(page.getByTestId("training-day-title")).toContainText("30");

    /** Runs `steps` and returns every different state the painted frames had meanwhile. */
    const framesDuring = async (steps: () => Promise<void>) => {
        const sampler = await page.evaluateHandle(() => {
            const seen = new Set<string>();
            let live = true;
            const sample = () => {
                const count = (selector: string) => document.querySelectorAll(selector).length;
                const below = document
                    .querySelector('[data-testid="training-period-switch"]')!
                    .getBoundingClientRect().top;
                seen.add(
                    `rows ${count('[data-testid="training-task-row"]')}, loaders ${count('[data-testid$="-loading"]')}, below at ${Math.round(below)}`,
                );
                if (live) requestAnimationFrame(sample);
            };
            sample();
            return { seen, stop: () => (live = false) };
        });
        await steps();
        return sampler.evaluate(({ seen, stop }) => {
            stop();
            return [...seen];
        });
    };

    const days = await framesDuring(async () => {
        for (const day of [
            "Dec 1",
            "Dec 2",
            "Dec 3",
            "Dec 4",
            "Dec 5",
            "Dec 6",
            "Dec 7",
            "Dec 8",
        ]) {
            await page.getByTestId("training-day-next").click();
            await expect(page.getByTestId("training-day-title")).toContainText(`${day},`);
        }
    });
    expect(days).toEqual([expect.stringMatching(/^rows 1, loaders 0, /)]);

    await page.getByTestId("training-period-switch").getByText("Month").click();
    await expect(page.getByTestId("training-month-grid")).toBeVisible();
    const months = await framesDuring(async () => {
        await page.getByTestId("training-month-next").click();
        await expect(page.getByTestId("training-month-day").first()).toHaveAttribute(
            "data-day",
            "2026-12-28",
        );
    });
    expect(months).toEqual([expect.stringMatching(/^rows 1, loaders 0, /)]);
});

const CHAT_PICTURE = `data:image/jpeg;base64,${readFileSync(
    new URL("./book-page.jpg", import.meta.url),
).toString("base64")}`;

test("Personal Coach: a picture attached to a question is sent with that question only and stays above it", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-29T12:00:00Z"));
    await page.addInitScript((noticeKey) => {
        localStorage.setItem(noticeKey, JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    }, PERSONAL_COACH_NOTICE_KEY);
    const shoot = ["coach-page", "coach-page-320"].includes(testInfo.project.name);
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            coach_chat_choose_pictures: {
                result: { photos: [{ dataUrl: CHAT_PICTURE }], skipped: 0, failed: 0 },
            },
            personal_turn: {
                result: {
                    type: "completed",
                    text: "That is a diagram from a chess book.",
                    segments: [{ type: "text", text: "That is a diagram from a chess book." }],
                },
                delay: 400,
            },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");

    // A picture dragged over the start screen shows that it can be dropped there.
    await expect(panel.getByTestId("personal-coach-empty")).toBeVisible();
    const box = (await panel.boundingBox())!;
    const position = { window: "main", x: box.x + box.width / 2, y: box.y + box.height / 3 };
    await emitTauriEvent({
        event: "pgn-file-drag",
        payload: { kind: "enter", carriesPgn: false, carriesPictures: true, position },
    });
    const hint = panel.getByTestId("chat-drop-hint");
    await expect(hint).toHaveText("Drop pictures here");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    if (shoot) await expect(panel).toHaveScreenshot("coach-personal-drop-hint.png");
    await emitTauriEvent({ event: "pgn-file-drag", payload: { kind: "leave" } });
    await expect(hint).toHaveCount(0);

    await panel.getByRole("button", { name: "Attach pictures" }).click();
    await expect(panel.getByTestId("ai-composer-picture")).toHaveCount(1);
    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("What does this diagram show?");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    if (shoot) await expect(panel).toHaveScreenshot("coach-personal-composer-picture.png");

    const turns = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "personal_turn")
                .map(({ args }) => args),
        ) as Promise<
            {
                turn: {
                    question: string;
                    pictures?: string[] | null;
                    history: { role: string; pictures?: number | null }[];
                };
            }[]
        >;

    await composer.press("Enter");
    await expect.poll(async () => (await turns()).length).toBe(1);
    expect((await turns())[0]!.turn.pictures).toEqual([CHAT_PICTURE]);
    await expect(panel.getByTestId("ai-composer-picture")).toHaveCount(0);
    await expect(panel.getByTestId("personal-coach-answer")).toContainText(
        "That is a diagram from a chess book.",
    );
    await expect(panel.getByTestId("chat-question-picture")).toHaveCount(1);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    if (shoot) await expect(panel).toHaveScreenshot("coach-personal-question-picture.png");

    // The next question sends no picture; its history says the earlier question had one.
    await composer.fill("And what should White play?");
    await composer.press("Enter");
    await expect.poll(async () => (await turns()).length).toBe(2);
    const second = (await turns())[1]!.turn;
    expect(second.pictures ?? []).toEqual([]);
    expect(second.history.find((message) => message.role === "user")?.pictures).toBe(1);
});

test("Personal Coach: the speaker under an answer offers the speech program and the answer language's voice when they are missing", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    await mockScenario({
        commands: {
            ...personalCoachMockCommands(),
            // The bundled speech catalog's signature is checked natively.
            verify_signed_bytes: { result: null },
            speech_detect_language: { result: "de" },
            get_progress: { result: null },
            personal_turn: {
                result: {
                    type: "completed",
                    text: "Nach 30.Tc2 war die Stellung gewonnen.",
                    segments: [{ type: "text", text: "Nach 30.Tc2 war die Stellung gewonnen." }],
                },
            },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("Wie stand die Partie nach dem 30. Zug?");
    await composer.press("Enter");

    const answer = panel.getByTestId("personal-coach-answer");
    await answer.getByRole("button", { name: "Read aloud", exact: true }).click();
    const downloads = answer.getByTestId("coach-read-aloud-downloads");
    await expect(downloads).toBeVisible();
    // Nothing is installed: this system's speech program and the German voice, nothing else.
    await expect(downloads.getByTestId("speech-entry-row")).toHaveCount(2);
    expect(
        await downloads
            .locator("[data-speech-entry]")
            .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-speech-entry"))),
    ).toEqual(["helper-linux", "voice-de-thorsten"]);
    await assertNoHorizontalOverflow();
    // The speaker's tooltip is not part of what the snapshot pins.
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(answer).toHaveScreenshot("coach-read-aloud-downloads.png");
});

test("Personal Coach: while an answer is read its sentence is marked and a bar above the composer holds the controls", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertNoHorizontalOverflow,
    assertAccessible,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    const text =
        "The warning tells you that a game does not match your names. It does not say **which game**.\n\nA list of those games would help.";
    const catalog = JSON.parse(readFileSync("src/catalogs/speech.json", "utf8")) as {
        id: string;
        sha256: string;
    }[];
    const everything = catalog.map(({ id, sha256 }) => ({ id, sha256 }));
    const installed = everything.filter(({ id }) => id !== "voice-en-us-joe");
    const commands: NonNullable<MockScenario["commands"]> = {
        ...personalCoachMockCommands(),
        verify_signed_bytes: { result: null },
        speech_detect_language: { result: "en" },
        speech_installed: { result: installed },
        get_progress: { result: null },
        speech_play: { result: null },
        speech_playback_control: { result: true },
        personal_turn: {
            result: { type: "completed", text, segments: [{ type: "text", text }] },
        },
    };
    await mockScenario({ commands });
    const calls = (command: string) => invocationArgs(page, command);

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const panel = page.getByTestId("coach-dock");
    const composer = panel.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("What does the warning mean?");
    await composer.press("Enter");
    const answer = panel.getByTestId("personal-coach-answer");
    await answer.getByRole("button", { name: "Read aloud", exact: true }).click();
    await expect.poll(async () => (await calls("speech_play")).length).toBe(1);
    const [{ job }] = (await calls("speech_play")) as {
        job: { jobId: string; voice: { id: string } };
    }[];
    // A man's voice reads by default (Felix, 2026-12-22).
    expect(job.voice.id).toBe("voice-en-us-norman");
    await emitTauriEvent({
        event: "speech-playback",
        payload: { jobId: job.jobId, kind: { type: "chunkStarted", index: 1 } },
    });
    await expect(answer.locator("[data-spoken]")).toHaveText([
        "It does not say ",
        "which game",
        ".",
    ]);
    const bar = panel.getByTestId("coach-reading-bar");
    await expect(bar.getByRole("button", { name: "Pause reading" })).toBeEnabled();
    await assertNoHorizontalOverflow();
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await assertAccessible();
    await expect(panel).toHaveScreenshot("coach-reading-bar.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await bar.getByRole("textbox", { name: "Coach voice speed" }).click();
    await page.getByRole("option", { name: "3×", exact: true }).click();
    await expect
        .poll(() => calls("speech_playback_control"))
        .toEqual([{ jobId: job.jobId, control: { setSpeed: 3 } }]);

    // Another installed voice reads the answer again at once.
    const voice = bar.getByRole("textbox", { name: "Coach voice", exact: true });
    await voice.click();
    await page.getByRole("option", { name: "John, male" }).click();
    await expect.poll(async () => (await calls("speech_play")).length).toBe(2);
    const again = (await calls("speech_play"))[1] as { job: { jobId: string } };
    expect(again).toMatchObject({ job: { voice: { id: "voice-en-us-john" }, speed: 3 } });
    await emitTauriEvent({
        event: "speech-playback",
        payload: { jobId: again.job.jobId, kind: { type: "chunkStarted", index: 1 } },
    });

    // One that is not installed is offered; the present one stays and reads on.
    await voice.click();
    const joe = page.getByRole("option", { name: /^Joe, male · \d+ MB$/ });
    await expect(joe).toBeVisible();
    await joe.click();
    const offer = panel.getByTestId("coach-voice-offer");
    await expect(offer).toContainText("Joe, male: this voice needs a download first");
    await expect(voice).toHaveValue("John, male");
    await expect(bar.getByRole("button", { name: "Pause reading" })).toBeEnabled();
    expect(await calls("speech_play")).toHaveLength(2);
    await assertNoHorizontalOverflow();
    await page.mouse.move(0, 0);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(panel).toHaveScreenshot("coach-voice-offer.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    // Closing the Coach ends the reading, not the choice still to be made.
    await panel.getByRole("button", { name: "Close Coach" }).click();
    await expect(panel).toHaveCount(0);
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    await offer.getByRole("button", { name: "Keep John" }).click();
    await expect(offer).toHaveCount(0);
    expect(await calls("speech_play")).toHaveLength(2);
    expect(await page.evaluate(() => localStorage.getItem("coach-voices"))).not.toContain("joe");

    // After its download it reads the answer again.
    await answer.getByRole("button", { name: "Read aloud", exact: true }).click();
    await expect.poll(async () => (await calls("speech_play")).length).toBe(3);
    await voice.click();
    await joe.click();
    await page.evaluate(
        ([scenario, installed, everything]) =>
            window.__E2E_TAURI__.configure({
                commands: {
                    ...scenario,
                    speech_installed: { results: [installed], result: everything },
                    prepare_download: { result: "voice-ticket" },
                    release_download: { result: null },
                    speech_install: { result: null },
                },
            }),
        [commands, installed, everything] as const,
    );
    await offer.getByRole("button", { name: "Install" }).click();
    await expect.poll(async () => (await calls("speech_play")).length).toBe(4);
    expect((await calls("speech_play"))[3]).toMatchObject({
        job: { voice: { id: "voice-en-us-joe" }, speed: 3 },
    });
    expect(await calls("speech_install")).toHaveLength(1);
    await expect(offer).toHaveCount(0);
    await expect(voice).toHaveValue("Joe, male");

    // Escape closes an open list and the answer reads on; only the next one stops the reading.
    const controls = (await calls("speech_playback_control")).length;
    for (const field of [bar.getByRole("textbox", { name: "Coach voice speed" }), voice]) {
        await field.click();
        await expect(page.getByRole("listbox")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("listbox")).toHaveCount(0);
        await expect(bar).toBeVisible();
        expect(await calls("speech_playback_control")).toHaveLength(controls);
    }
    const { job: last } = (await calls("speech_play"))[3] as { job: { jobId: string } };
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    expect((await calls("speech_playback_control")).slice(controls)).toEqual([
        { jobId: last.jobId, control: "stop" },
    ]);
});

test("the Coach page shows the ChessDB check with Resume and Stop", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem("chessdb-check-notice-accepted", "true");
        localStorage.setItem(
            "repertoire-check",
            JSON.stringify({
                version: 1,
                id: "check-1",
                workspace: "library",
                scope: { files: ["Openings / Najdorf"], chapters: null, color: null },
                startedAt: 1,
                reuseSince: 0,
                status: "paused",
                failed: 0,
                partial: false,
            }),
        );
    });
    await mockScenario({ commands: personalCoachMockCommands() });
    await page.goto("/coach");
    const line = page.getByTestId("repertoire-check-line");
    await expect(line).toContainText("ChessDB check (Najdorf): Paused.");
    await expect(line.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
    await assertNoHorizontalOverflow();
    await page.mouse.move(10, 10);
    await expect(line).toHaveScreenshot("coach-page-chessdb-check.png");
    await line.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(line).toHaveCount(0);
});

test("the Coach page shows the Coach's job with its reason and what it left out", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    const job = {
        id: "job-1",
        title: "Translate the comments of my Najdorf repertoire into English",
        status: "paused",
        pause: "usageLimit",
        connection: "conn-1",
        workspace: "library",
        total: 124,
        done: 57,
        pending: [58, 59],
        exceptions: [
            { label: "Najdorf, 6. Bg5 main line", reason: "coach", note: "It has no comments." },
            { label: "Najdorf, English Attack", reason: "notEditable", note: "" },
        ],
        changes: 57,
    };
    await mockScenario({
        commands: { ...personalCoachMockCommands(), coach_job: { result: job } },
    });
    await page.goto("/coach");
    const line = page.getByTestId("coach-job-line");
    await expect(line).toHaveCount(1);
    await expect(line).toContainText("57 of 124 done");
    for (const name of ["Resume", "Undo all", "Stop"]) {
        await expect(line.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await line.getByRole("button", { name: "Left out: 2", exact: true }).click();
    await expect(line).toContainText("Najdorf, 6. Bg5 main line It has no comments.");
    await assertNoHorizontalOverflow();
    await page.mouse.move(10, 10);
    await expect(line).toHaveScreenshot("coach-page-job.png");
});
