import type { Page } from "@playwright/test";
import en from "../src/translation/en-US.json" with { type: "json" };
import {
    expect,
    holdZeroDelayTimers,
    test,
    waitForTransitionsSettled,
    type MockScenario,
} from "./fixtures";

const text = en.translation;

function scenario(best: number | null): MockScenario {
    return {
        commands: {
            chessriddle_account: {
                result: {
                    status: "connected",
                    account: {
                        handle: "account",
                        user_id: "user-account",
                        username: "Alex",
                        plan: "free",
                        tactic_rating: 1500,
                        positional_rating: null,
                        visualization_rating: null,
                        evaluation_rating: null,
                        best_find_square_score: best,
                        best_name_square_score: null,
                    },
                    durability_uncertain: false,
                },
            },
            chessriddle_coordinates_submit: {
                outcomes: [{ error: "updateRequired" }, { result: { newRecord: true } }],
            },
            coach_practice_session_append: {
                result: { stored: 1, cut: false, lastNumber: 1 },
            },
        },
    };
}

async function openTrainer(page: Page) {
    // The same squares on every run. The values still differ: the controls' ids need that.
    await page.addInitScript(() => {
        let state = 7;
        Math.random = () => {
            state = (state * 16807) % 2147483647;
            return state / 2147483647;
        };
    });
    await page.goto("/");
    await page.getByRole("button", { name: text["Coordinates.Title"], exact: true }).click();
    const panel = page.locator("[data-coordinates-panel]");
    await expect(panel).toHaveAttribute("data-coordinates-phase", "idle");
    return panel;
}

/** Clicks the middle of a square of the painted board, seen from White's side. */
async function clickSquare(page: Page, square: string) {
    const painted = (await page.locator("#left cg-board").boundingBox())!;
    const size = painted.width / 8;
    await page.mouse.click(
        painted.x + (square.charCodeAt(0) - 97 + 0.5) * size,
        painted.y + (8 - Number(square[1]) + 0.5) * size,
    );
}

const calls = (page: Page, command: string) =>
    page.evaluate(
        (name) =>
            window.__E2E_TAURI__
                .invocations()
                .filter((call) => call.command === name)
                .map((call) => call.args as Record<string, unknown>),
        command,
    );

test("Find plays a 30-second round, keeps it when saving fails and saves it on Retry", async ({
    page,
    mockScenario,
}) => {
    await page.clock.install();
    await mockScenario(scenario(2));
    const panel = await openTrainer(page);
    await expect(panel.locator("[data-coordinates-best]")).toContainText("2");
    await expect(page.locator("#left cg-board piece")).toHaveCount(32);
    // Nothing of a round is notation: the panel has the whole column.
    await expect(page.locator("#bottomRight")).toBeHidden();
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("coordinates-idle.png");

    await page.keyboard.press("Enter");
    const name = page.locator("[data-coordinates-target]");
    for (let score = 1; score <= 3; score++) {
        await clickSquare(page, (await name.textContent())!);
        await expect(panel.locator("[data-coordinates-score]")).toHaveText(String(score));
    }
    const asked = (await name.textContent())!;
    const other = asked === "a8" ? "b8" : "a8";
    await clickSquare(page, other);
    await clickSquare(page, other);
    await expect(page.locator("#left square.coordinate-solution")).toHaveCount(1);
    await expect(page.locator("#left square.coordinate-wrong")).toHaveCount(1);
    await expect(page.locator("#left")).toHaveScreenshot("coordinates-find-shown.png");

    await page.clock.runFor(31_000);
    await expect(panel.locator("[data-coordinates-final-score]")).toHaveText("3");
    const unsaved = panel.locator("[data-coordinates-unsaved]");
    await expect(unsaved).toContainText(text["Training.Error.UpdateRequired"]);
    await unsaved.getByRole("button", { name: text["Common.Retry"] }).click();
    await expect(unsaved).toHaveCount(0);
    await expect(panel.locator("[data-coordinates-record]")).toBeVisible();
    await waitForTransitionsSettled(page);
    await expect(panel).toHaveScreenshot("coordinates-record.png");

    const submitted = await calls(page, "chessriddle_coordinates_submit");
    expect(submitted).toHaveLength(2);
    expect(submitted[1]).toEqual(submitted[0]);
    expect(submitted[0]).toMatchObject({ request: { mode: "findSquare", score: 3 } });
    const [record] = await calls(page, "coach_practice_session_append");
    expect(record).toMatchObject({
        session: { surface: "coordinates" },
        attempts: [
            { result: "finished", round: { seconds: 30, score: 3, mistakes: 2, missed: [asked] } },
        ],
    });
});

test("Enter starts a round after clicks on the choices, and a name keeps the keyboard", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario(null));
    const panel = await openTrainer(page);
    for (const choice of ["Coordinates.Name", "Endgames.Black"] as const)
        await panel.getByText(text[choice], { exact: true }).click();
    // The board takes the keyboard back only after the click.
    await expect(page.getByRole("group", { name: /^Chessboard, / })).toBeFocused();
    await page.keyboard.press("Enter");
    const names = page.locator("[data-coordinates-choice]");
    await expect(names.first()).toBeFocused();
    await names.nth(1).click();
    await expect(names.nth(1)).toBeFocused();
});

test("keys pressed before the focus is back on the board leave the choice and start a round", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario(null));
    const panel = await openTrainer(page);
    await panel.getByText(text["Coordinates.Name"], { exact: true }).click();
    const board = page.getByRole("group", { name: /^Chessboard, / });
    await expect(board).toBeFocused();
    await holdZeroDelayTimers(page);
    const side = panel.locator('input[type="radio"][value="black"]');
    const choose = async () => {
        await panel.getByText(text["Endgames.Black"], { exact: true }).click();
        await expect(side).toBeFocused();
    };
    await choose();
    await page.keyboard.press("ArrowLeft");
    await expect(board).toBeFocused();
    await expect(side).toBeChecked();
    await choose();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-coordinates-choice]").first()).toBeVisible();
});

test("Name marks a square from Black's side without pieces or coordinates", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario(null));
    const panel = await openTrainer(page);
    for (const choice of [
        text["Coordinates.Name"],
        text["Coordinates.Unlimited"],
        text["Endgames.Black"],
    ])
        await panel.getByText(choice, { exact: true }).click();
    for (const shown of [text["Coordinates.ShowCoordinates"], text["Coordinates.ShowPieces"]])
        await panel.getByRole("switch", { name: shown }).click();
    await expect(page.locator("#left cg-board piece")).toHaveCount(0);
    await expect(page.locator("#left coords")).toHaveCount(0);
    await panel.locator("[data-coordinates-start]").click();
    const names = page.locator("[data-coordinates-choice]");
    await expect(names).toHaveCount(6);
    await expect(names.first()).toBeFocused();
    await expect(page.locator("#left square.coordinate-asked")).toHaveCount(1);
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("coordinates-name.png", {
        mask: [panel.locator("[data-coordinates-clock]")],
    });
    await panel.getByRole("button", { name: text["Common.Stop"], exact: true }).click();
    await expect(panel.locator("[data-coordinates-final-score]")).toHaveText("0");
    // Nobody answered, so the round leaves no trace.
    expect(await calls(page, "coach_practice_session_append")).toEqual([]);
    expect(await calls(page, "chessriddle_coordinates_submit")).toEqual([]);
});

test("the trainer fits a small window, names included", async ({ page, mockScenario }) => {
    await page.setViewportSize({ width: 800, height: 600 });
    await mockScenario(scenario(null));
    const panel = await openTrainer(page);
    await panel.getByText(text["Coordinates.Name"], { exact: true }).click();
    await panel.getByText(text["Coordinates.Unlimited"], { exact: true }).click();
    await panel.locator("[data-coordinates-start]").click();
    const last = page.locator("[data-coordinates-choice]").last();
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#left cg-board")).toBeInViewport({ ratio: 1 });
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("coordinates-small.png", {
        mask: [panel.locator("[data-coordinates-clock]")],
    });
});

test("the choices show their icons on a dark card, the black king outlined", async ({
    page,
    mockScenario,
}) => {
    await page.addInitScript(() => localStorage.setItem("mantine-color-scheme", "dark"));
    await mockScenario(scenario(null));
    const panel = await openTrainer(page);
    await waitForTransitionsSettled(page);
    // The kings are images, yet their row is no taller than the ones with emoji.
    const heights = await panel
        .locator("[data-coordinates-settings] .mantine-SegmentedControl-root")
        .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));
    expect(heights).toHaveLength(3);
    expect(new Set(heights).size).toBe(1);
    await expect(panel.locator("[data-coordinates-settings]")).toHaveScreenshot(
        "coordinates-choices-dark.png",
    );
});
