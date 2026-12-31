import { INITIAL_FEN } from "chessops/fen";
import type { Locator, Page } from "@playwright/test";
import type {
    AccountError,
    TrainingPuzzle,
    TrainingVerdict,
    TrainingSettings,
} from "../src/bindings/generated";
import en from "../src/translation/en-US.json" with { type: "json" };
import de from "../src/translation/de-DE.json" with { type: "json" };
import { deserializeStorageValue } from "../src/state/store/debouncedStorage";
import {
    conversionExplanation,
    conversionPuzzle,
    evaluationPuzzle,
    missedEstimate,
    openingBlunderPuzzle,
    trainingOpenings,
    piecelessPuzzle,
    preMovesPuzzle,
} from "../src/tests/trainingFixtures";
import {
    CURRENT_MOVE_FILL,
    activeWorkspaceTab,
    waitForAnalysisRequest,
    bestMovesPayload,
    closeSelectedWorkspaceTab,
    expect,
    expectCurrentMoveFrameFits,
    narrowTrainingPanelBesideBoard,
    playOrientedBoardMove as playBoardMove,
    preserveStorageForReload,
    scrollbarFreeScreenshot,
    seedAnalysisEngines,
    splitTextWords,
    test,
    waitForFontsSettled,
    waitForTransitionsSettled,
    type MockScenario,
} from "./fixtures";

const puzzle: TrainingPuzzle = {
    id: 1,
    source: "tactics",
    preEntranceFen: INITIAL_FEN,
    entranceMove: "e2e4",
    decisionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    sideToMove: "black",
    puzzleRating: 1500,
    solutionPlyCount: 3,
    kind: "tactic",
    game: null,
    ratedPin: null,
};
const verdict: TrainingVerdict = {
    isCorrect: true,
    tooShort: false,
    ratingChange: 8,
    playerRating: 1508,
    puzzleRating: 1500,
    rated: true,
    ratingPending: false,
    feedback: { code: "correct" },
    correctVariation: ["e7e5", "g1f3", "b8c6"],
    incorrectMove: null,
    correctMove: null,
    incorrectMovePath: null,
};
// As in `src-tauri/src/chessriddle_training_samples/verdict_too_short.json`.
const tooShortVerdict: TrainingVerdict = {
    ...verdict,
    isCorrect: false,
    tooShort: true,
    ratingChange: 0,
    playerRating: null,
    feedback: { code: "lineTooShort" },
    correctVariation: [],
};
const settings: TrainingSettings = {
    difficulty: 0,
    motif: null,
    showTimer: false,
    showMoveCounter: false,
    timerMode: "up",
    timerDuration: 300,
    ratedDefault: true,
    // The board follows the entered moves in these scenarios; the still board has its own test.
    showMoves: true,
    showEntranceMove: true,
    positionalPercentage: 50,
    preMoves: 3,
    pieces: 6,
    openingMoves: 8,
    showOpeningMoves: false,
    voiceOutput: false,
    voiceSpeed: 100,
};
const commands: NonNullable<MockScenario["commands"]> = {
    chessriddle_training_available: { result: true },
    chessriddle_training_next: { result: puzzle },
    chessriddle_mistake_count: { result: 2 },
    chessriddle_training_submit: { result: verdict },
    // Sent before the next submission once a too short verdict has fixed the puzzle as rated.
    chessriddle_training_solving_aid: { result: null },
    chessriddle_open_page: { result: null },
    chessriddle_training_settings: { result: settings },
    chessriddle_training_motifs: { result: ["fork", "pin", "mateIn2"] },
    chessriddle_training_openings: { result: trainingOpenings },
    chessriddle_account: { result: { status: "disconnected" } },
    connect_chessriddle: {
        result: {
            status: "connected",
            account: { handle: "account", user_id: "user-account", username: "Alex", plan: "gold" },
            durability_uncertain: false,
        },
    },
};

const connectedCommands = {
    ...commands,
    chessriddle_training_settings: { result: settings },
    chessriddle_training_motifs: { result: ["fork", "pin", "mateIn2"] },
    chessriddle_account: {
        result: {
            status: "connected",
            account: {
                handle: "account",
                user_id: "user-account",
                username: "Alex",
                plan: "gold",
                tactic_rating: 1500,
            },
            durability_uncertain: false,
        },
    },
};

/** Waits until a loaded puzzle has left its start position and the entrance move has slid in. */
async function waitForEntrance(page: Page) {
    // The row's first button is "Start" in every language.
    const start = page.locator("[data-training-entrance] button").first();
    if ((await start.count()) > 0) await expect(start).not.toHaveAttribute("aria-current", "true");
    await expect(page.locator("#left piece.anim")).toHaveCount(0);
}

/** A board move; on a puzzle that has just loaded it waits for the entrance move first. */
async function playOrientedBoardMove(page: Page, board: Locator, from: string, to: string) {
    await expect(board).toBeVisible();
    await waitForEntrance(page);
    await playBoardMove(page, board, from, to);
}

for (const locale of ["en-US", "de-DE"] as const) {
    const text = locale === "de-DE" ? de.translation : en.translation;
    test.describe(`${locale} settings`, () => {
        test.use({ appLocale: locale });
        for (const layout of ["desktop", "window", "narrow"] as const) {
            test(`${layout}: settings save and apply to the next puzzle`, async ({
                page,
                mockScenario,
                assertNoHorizontalOverflow,
            }) => {
                const countdown = locale === "en-US" && layout === "desktop";
                const dialogSettings = {
                    ...settings,
                    showTimer: countdown,
                    timerMode: countdown ? "down" : "up",
                };
                await page.setViewportSize({
                    width: layout === "narrow" ? 320 : layout === "window" ? 800 : 1440,
                    height: layout === "window" ? 648 : 900,
                });
                await mockScenario({
                    commands: {
                        ...connectedCommands,
                        chessriddle_training_settings: { result: dialogSettings },
                        chessriddle_training_motifs: {
                            result: [
                                "fork",
                                "pin",
                                "mateIn2",
                                "bishopEndgame",
                                "opening",
                                "promotion",
                                "futureMotif42",
                            ],
                        },
                        chessriddle_save_training_settings: {
                            outcomes: [
                                { result: { ...dialogSettings, difficulty: 250 } },
                                { result: { ...dialogSettings, difficulty: 250, motif: "fork" } },
                            ],
                            result: {
                                ...dialogSettings,
                                difficulty: 250,
                                motif: "fork",
                                showMoveCounter: true,
                            },
                        },
                    },
                });
                await page.goto("/");
                await expect(page.locator("html")).toHaveAttribute("lang", locale);
                await page
                    .getByRole("button", { name: text["Home.Card.Puzzle.Title"], exact: true })
                    .click();
                const panel = page.locator("[data-training-panel]");
                await panel
                    .getByRole("button", { name: text["Training.Settings.Title"], exact: true })
                    .click();
                const dialog = page.getByRole("dialog", {
                    name: text["Training.Settings.Title"],
                    exact: true,
                });
                await dialog
                    .getByLabel(text["Training.Settings.Difficulty"], { exact: true })
                    .click();
                await expect(page.getByRole("option")).toHaveText([
                    `♙${text["Training.Difficulty.Easiest"]}`,
                    `♘${text["Training.Difficulty.Easier"]}`,
                    `♗${text["Training.Difficulty.Normal"]}`,
                    `♖${text["Training.Difficulty.Harder"]}`,
                    `♕${text["Training.Difficulty.Hardest"]}`,
                ]);
                await page
                    .getByRole("option", { name: text["Training.Difficulty.Harder"], exact: true })
                    .click();
                await expect(
                    dialog.getByLabel(text["Training.Settings.Difficulty"], { exact: true }),
                ).toHaveValue(text["Training.Difficulty.Harder"]);
                await dialog
                    .getByRole("button", {
                        name: `${text["Training.Settings.Motif"]} ${text["Training.Settings.AllMotifs"]}`,
                        exact: true,
                    })
                    .click();
                const motifs = page.getByRole("dialog", {
                    name: text["Training.Settings.Motif"],
                    exact: true,
                });
                const categories = motifs.getByRole("radiogroup", {
                    name: text["Training.Settings.Motif"],
                    exact: true,
                });
                await expect(categories.getByRole("radio")).toHaveCount(7);
                await expect
                    .poll(() =>
                        categories.evaluate(
                            (element) => element.scrollWidth <= element.clientWidth,
                        ),
                    )
                    .toBe(true);
                // The radios themselves have no size; their labels are what is seen and clicked.
                const categoryLabels = categories.locator("label");
                await expect(categoryLabels).toHaveCount(7);
                await expect(categories.locator("svg")).toHaveCount(0);
                for (const label of await categoryLabels.all()) {
                    await expect(label).toBeVisible();
                    await expect(label).toBeInViewport({ ratio: 1 });
                }
                const other = categories.getByRole("radio", {
                    name: text["Training.Settings.Categories.Other"],
                    exact: true,
                });
                await captureTraining(page, motifs, `${locale}-${layout}-motifs.png`, false);
                await categories
                    .getByText(text["Training.Settings.Categories.Other"], { exact: true })
                    .click();
                await expect(other).toBeChecked();
                await expect(
                    motifs.getByRole("button", { name: "Future Motif 42", exact: true }),
                ).toBeVisible();
                await other.press("ArrowLeft");
                await expect(
                    categories.getByRole("radio", {
                        name: text["Training.Settings.Categories.Position"],
                        exact: true,
                    }),
                ).toBeChecked();
                await page.keyboard.press("ArrowRight");
                await expect(other).toBeFocused();
                await expect(other).toBeChecked();
                await expect(categories.getByRole("radio", { checked: true })).toHaveCount(1);
                await motifs
                    .getByText(text["Training.Settings.Categories.Tactics"], { exact: true })
                    .click();
                await expect(
                    motifs.getByRole("radio", {
                        name: text["Training.Settings.Categories.Tactics"],
                        exact: true,
                    }),
                ).toBeChecked();
                await expect(
                    motifs.getByRole("button", {
                        name: text["Training.Motif.mateIn2"],
                        exact: true,
                    }),
                ).toHaveCount(0);
                const fork = motifs.getByRole("button", {
                    name: text["Training.Motif.fork"],
                    exact: true,
                });
                await fork.hover();
                const tooltip = page.getByRole("tooltip");
                await expect(tooltip).toHaveText(text["Training.MotifDescription.fork"]);
                // In front of the picker it explains, not behind it.
                await expect
                    .poll(() =>
                        tooltip.evaluate((node) => {
                            node.style.pointerEvents = "auto";
                            const box = node.getBoundingClientRect();
                            return node.contains(
                                document.elementFromPoint(
                                    box.x + box.width / 2,
                                    box.y + box.height / 2,
                                ),
                            );
                        }),
                    )
                    .toBe(true);
                await tooltip.evaluate((node) => (node.style.pointerEvents = ""));
                await fork.click();
                await expect(
                    dialog.getByRole("button", {
                        name: `${text["Training.Settings.Motif"]} ${text["Training.Motif.fork"]}`,
                        exact: true,
                    }),
                ).toBeVisible();
                await dialog
                    .getByRole("switch", {
                        name: text["Training.Settings.ShowSolutionLength"],
                        exact: true,
                    })
                    .click();
                await expect
                    .poll(async () =>
                        page.evaluate(
                            () =>
                                window.__E2E_TAURI__
                                    .invocations()
                                    .filter(
                                        (call) =>
                                            call.command === "chessriddle_save_training_settings",
                                    ).length,
                        ),
                    )
                    .toBe(3);
                await expect(
                    dialog.getByRole("switch", {
                        name: text["Training.Settings.ShowSolutionLength"],
                        exact: true,
                    }),
                ).toBeChecked();
                await expect(
                    dialog.getByRole("switch", { name: text["Training.Settings.ShowTimer"] }),
                ).toBeChecked({ checked: countdown });
                await expect(
                    dialog.getByLabel(text["Training.Settings.TimerMode"], { exact: true }),
                ).toHaveValue(
                    countdown ? text["Training.Settings.Down"] : text["Training.Settings.Up"],
                );
                await expect(
                    dialog.getByLabel(text["Training.Settings.Duration"], { exact: true }),
                ).toHaveCount(countdown ? 1 : 0);
                await captureTraining(page, dialog, `${locale}-${layout}-settings.png`, false);
                await assertNoHorizontalOverflow();
                await page.keyboard.press("Escape");
                expect(
                    await page.evaluate(
                        () =>
                            window.__E2E_TAURI__
                                .invocations()
                                .filter((call) => call.command === "chessriddle_training_next")
                                .length,
                    ),
                    // The first puzzle, then one new puzzle each for the new difficulty and motif.
                ).toBe(3);
                await panel
                    .getByRole("button", { name: text["Training.ShowSolution"], exact: true })
                    .click();
                await expect(panel.locator("[data-training-rating]")).toContainText("1508");
                await panel
                    .getByRole("button", { name: text["Training.Next"], exact: true })
                    .click();
                const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
                expect(
                    calls
                        .filter((call) => call.command === "chessriddle_save_training_settings")
                        .at(-1)?.args,
                ).toMatchObject({
                    change: {
                        settings: {
                            ...dialogSettings,
                            difficulty: 250,
                            motif: "fork",
                            showMoveCounter: true,
                        },
                        fields: ["showMoveCounter"],
                    },
                });
                expect(
                    calls.filter((call) => call.command === "chessriddle_training_next").at(-1)
                        ?.args,
                ).toMatchObject({
                    request: { source: "tactics", difficulty: 250, motif: "fork" },
                });
                // The motif change loaded a new puzzle, so the first answer already belongs to it.
                expect(
                    calls.find((call) => call.command === "chessriddle_training_submit")?.args,
                ).toMatchObject({ request: { motif: "fork" } });
            });
        }
    });
}

for (const [locale, text] of [
    ["en-US", en.translation],
    ["de-DE", de.translation],
] as const) {
    test.describe(`${locale} mode menu`, () => {
        test.use({ appLocale: locale });
        test("groups the modes as on the website and marks the current one", async ({
            page,
            mockScenario,
            assertNoHorizontalOverflow,
        }) => {
            await mockScenario({ commands: connectedCommands });
            await page.goto("/");
            await page
                .getByRole("button", { name: text["Home.Card.Puzzle.Title"], exact: true })
                .click();
            await page.locator("button[data-training-mode]").click();
            const menu = page.getByRole("menu");
            await expect(
                menu
                    .getByRole("group", { name: text["Training.PuzzleModes"], exact: true })
                    .locator("[data-training-mode-item] .mantine-Menu-itemLabel"),
            ).toHaveText([
                text["Training.Tactics"],
                text["Training.Mixed"],
                text["Training.Positional"],
                text["Training.Evaluation.Mode"],
                text["Training.Conversion.Mode"],
                text["Training.Resistance.Mode"],
            ]);
            await expect(
                menu
                    .getByRole("group", { name: text["Training.VisualizationModes"], exact: true })
                    .locator("[data-training-mode-item] .mantine-Menu-itemLabel"),
            ).toHaveText([
                text["Training.PreMoves"],
                text["Training.Pieceless"],
                text["Training.OpeningBlunder"],
            ]);
            await expect(menu.locator('[role="menuitem"][aria-current="true"]')).toHaveText(
                new RegExp(text["Training.Tactics"]),
            );
            const marked = menu.locator('[role="menuitem"][aria-current="true"]');
            await expect(marked.locator(".mantine-Menu-itemSection svg")).toHaveCount(1);
            await expect(menu.locator(".mantine-Menu-label")).toHaveText([
                text["Training.PuzzleModes"],
                text["Training.VisualizationModes"],
            ]);
            // After the nine modes: Mistakes, then the link to the website.
            const items = menu.getByRole("menuitem");
            await expect(items).toHaveCount(11);
            await expect(items.nth(9)).toContainText(text["Training.Mistakes"]);
            await expect(items.last()).toHaveText(text["Training.Website"]);
            await captureTraining(page, menu, `${locale}-desktop-modes.png`, false);
            await assertNoHorizontalOverflow();
            await items.nth(9).click();
            await page.locator("button[data-training-mode]").click();
            await expect(marked).toHaveCount(1);
            await expect(marked).toContainText(text["Training.Mistakes"]);
            await expect(marked.locator(".mantine-Menu-itemSection svg")).toHaveCount(1);
        });
    });
}

/** The computed form of a CSS color, comparable with a computed style. */
function resolvedColor(page: Page, color: string) {
    return page.evaluate((value) => {
        const element = document.createElement("span");
        element.style.color = value;
        document.body.append(element);
        const resolved = getComputedStyle(element).color;
        element.remove();
        return resolved;
    }, color);
}

/** Two moves a row: Black's move stands in the third cell of the row its number heads. */
async function expectBlackMoveOfRow(notation: Locator, move: RegExp, number: string) {
    const row = notation
        .locator("tr")
        .filter({ has: notation.page().getByRole("button", { name: move }) });
    await expect(row.locator("td").first()).toHaveText(number);
    await expect(row.locator("td").nth(2).getByRole("button", { name: move })).toBeVisible();
}

test("unknown motifs appear under Other and All motifs resets the saved selection", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_motifs: {
                result: [
                    "fork",
                    "mateIn2",
                    "opening",
                    "bishopEndgame",
                    "promotion",
                    "futureMotif42",
                ],
            },
            chessriddle_save_training_settings: {
                outcomes: [
                    { result: { ...settings, motif: "futureMotif42" } },
                    { result: settings },
                ],
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    await page.getByRole("button", { name: "Training settings", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Training settings", exact: true });
    const trigger = dialog.getByRole("button", { name: /^Motif / });
    await expect(trigger).toHaveAccessibleName("Motif All motifs");
    await trigger.click();
    const picker = page.getByRole("dialog", { name: "Motif", exact: true });
    await expect(picker.getByRole("radio")).toHaveCount(7);
    const other = picker.getByRole("radio", { name: "Other", exact: true });
    await picker.getByText("Other", { exact: true }).click();
    await expect(other).toBeChecked();
    const unknown = picker.getByRole("button", { name: "Future Motif 42", exact: true });
    await expect(unknown).toContainText("•");
    await expect(picker.getByRole("button")).toHaveCount(1);
    await assertNoHorizontalOverflow();
    await unknown.click();
    await expect(trigger).toContainText("•");
    await expect(trigger).toHaveAccessibleName("Motif Future Motif 42");
    const saves = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter((call) => call.command === "chessriddle_save_training_settings")
                .map((call) => call.args),
        );
    const motifSave = { settings: { ...settings, motif: "futureMotif42" }, fields: ["motif"] };
    await expect.poll(saves).toEqual([{ change: motifSave }]);
    await trigger.click();
    await picker.getByText("All", { exact: true }).click();
    await expect(picker.getByRole("radio", { name: "All", exact: true })).toBeChecked();
    await expect(picker.getByRole("button", { name: "Pin", exact: true })).toHaveCount(0);
    await picker.getByRole("button", { name: "All motifs", exact: true }).click();
    await expect(trigger).toHaveAccessibleName("Motif All motifs");
    await expect
        .poll(saves)
        .toEqual([{ change: motifSave }, { change: { settings, fields: ["motif"] } }]);
});

test("solution length switch reverts after a refused save through the settings error path", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_save_training_settings: { error: "server" },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    await page.getByRole("button", { name: "Training settings", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Training settings", exact: true });
    const toggle = dialog.getByRole("switch", { name: "Show solution length", exact: true });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(dialog.getByRole("alert")).toHaveText(en.translation["Training.Error.Server"]);
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeEnabled();
    const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(
        calls
            .filter((call) => call.command === "chessriddle_save_training_settings")
            .map((call) => call.args),
    ).toEqual([
        {
            change: {
                settings: { ...settings, showMoveCounter: true },
                fields: ["showMoveCounter"],
            },
        },
    ]);
    expect(calls.filter((call) => call.command === "chessriddle_training_settings")).toHaveLength(
        2,
    );
});

test("settings refused by the backend keeps tactics usable", async ({ page, mockScenario }) => {
    await mockScenario({
        commands: { ...commands, chessriddle_training_settings: { error: "updateRequired" } },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    await expect(
        page.locator("[data-training-panel]").getByText("Black to move", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Training settings", exact: true })).toHaveCount(
        0,
    );
    await expect(page.locator("[data-training-filters]")).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page
        .locator("[data-training-panel]")
        .getByRole("button", { name: "Show solution", exact: true })
        .click();
    await expect(
        page.locator("[data-training-panel]").getByText("Correct! Well analysed!", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Training settings", exact: true })).toHaveCount(
        0,
    );
    await expect(page.locator("[data-training-filters]")).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
});

test("long active filters truncate while the settings button describes them in full", async ({
    page,
    mockScenario,
}) => {
    const motif = "aVeryLongMotifIdentifierRepeatedBeyondTheHeading";
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_settings: { result: { ...settings, motif } },
            chessriddle_training_motifs: { result: [motif] },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    const filters = panel.locator("[data-training-filters]");
    await expect(filters).toBeVisible();
    const fullText = await filters.textContent();
    const button = panel.getByRole("button", { name: "Training settings", exact: true });
    await expect(button).toHaveAccessibleDescription(fullText!);
    await button.hover();
    await expect(page.getByRole("tooltip")).toHaveText(`Training settings\n${fullText}`);
    await page.mouse.move(0, 0);
    const geometry = await filters.evaluate((element) => ({
        width: element.clientWidth,
        content: element.scrollWidth,
        ellipsis: getComputedStyle(element).textOverflow,
    }));
    expect(geometry.content).toBeGreaterThan(geometry.width);
    expect(geometry.ellipsis).toBe("ellipsis");
});

test("each timer control saves its changed value", async ({ page, mockScenario }) => {
    const shown = { ...settings, showTimer: true };
    const countdown = { ...shown, timerMode: "down" };
    const duration = { ...countdown, timerDuration: 600 };
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_save_training_settings: {
                outcomes: [{ result: shown }, { result: countdown }, { result: duration }],
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    await page.getByRole("button", { name: "Training settings", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const saves = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter((call) => call.command === "chessriddle_save_training_settings")
                .map((call) => call.args),
        );
    await dialog.getByRole("switch", { name: "Show timer" }).click();
    const saved = (value: TrainingSettings, field: string) => ({
        change: { settings: value, fields: [field] },
    });
    await expect.poll(saves).toEqual([saved(shown, "showTimer")]);
    await dialog.getByLabel("Timer mode", { exact: true }).click();
    await page.getByRole("option", { name: "Count down", exact: true }).click();
    await expect.poll(saves).toEqual([saved(shown, "showTimer"), saved(countdown, "timerMode")]);
    await dialog.getByLabel("Duration", { exact: true }).click();
    await page.getByRole("option", { name: "10 min", exact: true }).click();
    await expect
        .poll(saves)
        .toEqual([
            saved(shown, "showTimer"),
            saved(countdown, "timerMode"),
            saved(duration, "timerDuration"),
        ]);
});

test("profile read errors show in the training panel and Retry restores it", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_account: {
                outcomes: [{ result: { status: "statusUnreadable", error: "network" } }],
                result: connectedCommands.chessriddle_account.result,
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    await expect(panel.locator("[data-training-rating]")).toContainText("—");
    await expect(panel.getByRole("alert")).toHaveText(en.translation["Training.Error.Network"]);
    await assertNoHorizontalOverflow();
    await testInfo.attach("profile-read-error", {
        body: await panel.screenshot(),
        contentType: "image/png",
    });
    await panel.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(panel.locator("[data-training-rating]")).toContainText("1500");
});

for (const showTimer of [true, false]) {
    test(`countdown duration remains editable with timer shown=${showTimer}`, async ({
        page,
        mockScenario,
    }) => {
        await mockScenario({
            commands: {
                ...connectedCommands,
                chessriddle_training_settings: {
                    result: { ...settings, showTimer, timerMode: "down", timerDuration: 90 },
                },
            },
        });
        await page.goto("/");
        await page.getByRole("button", { name: "Puzzles", exact: true }).click();
        await page
            .locator("[data-training-panel]")
            .getByRole("button", { name: "Training settings", exact: true })
            .click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByRole("switch", { name: "Show timer" })).toBeChecked({
            checked: showTimer,
        });
        const duration = dialog.getByLabel("Duration", { exact: true });
        await expect(duration).toBeVisible();
        await expect(duration).toHaveValue("90 seconds");
        await duration.click();
        await expect(page.getByRole("option")).toHaveText([
            "1 min",
            "90 seconds",
            "3 min",
            "5 min",
            "10 min",
        ]);
    });
}

test("keyboard submit, navigation, ignored keys, next and Analyse", async ({
    page,
    mockScenario,
}) => {
    await page.addInitScript(() =>
        localStorage.setItem("board-animation-speed", JSON.stringify("off")),
    );
    await mockScenario({ commands: connectedCommands });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    await expect(panel.getByText("Black to move", { exact: true })).toBeVisible();
    const board = page.locator("#left cg-board");
    for (const [from, to] of [
        ["e7", "e5"],
        ["g1", "f3"],
        ["b8", "c6"],
    ])
        await playOrientedBoardMove(page, board, from, to);
    await panel.click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("ArrowLeft");
    await expect(
        page.locator(
            '[data-training-tree] [data-notation-current="true"] button[aria-current="true"]',
        ),
    ).toHaveText(/[N♘]f3/);
    await page.keyboard.press("ArrowRight");
    await expect(
        page.locator(
            '[data-training-tree] [data-notation-current="true"] button[aria-current="true"]',
        ),
    ).toHaveText(/[N♘]c6/);
    for (const key of ["Control+Enter", "Meta+Enter", "Alt+a", "h"]) await page.keyboard.press(key);
    await page.evaluate(() =>
        document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
                key: "Enter",
                code: "Enter",
                repeat: true,
                bubbles: true,
            }),
        ),
    );
    await page.keyboard.press("?");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("a");
    await expect(page.getByRole("dialog").locator("kbd")).toHaveText([
        "Enter",
        "A",
        "←",
        "→",
        "Delete",
        "?",
    ]);
    await expect(page.getByRole("dialog")).not.toContainText("arrowleft");
    await captureTraining(page, page.getByRole("dialog"), "en-US-desktop-shortcuts.png", false);
    await page.keyboard.press("Escape");
    await panel.getByRole("button", { name: "Training settings", exact: true }).click();
    const settingsDialog = page.getByRole("dialog", { name: "Training settings", exact: true });
    const motifButton = settingsDialog.getByRole("button", {
        name: "Motif All motifs",
        exact: true,
    });
    const motifPicker = page.getByRole("dialog", { name: "Motif", exact: true });
    await motifButton.click();
    await page.keyboard.press("Escape");
    await expect(motifPicker).toBeHidden();
    await expect(settingsDialog).toBeVisible();
    await motifButton.click();
    await expect(motifPicker.getByRole("radio", { name: "All", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(motifPicker).toBeVisible();
    expect(
        await page.evaluate(
            () =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter((call) => call.command === "chessriddle_training_submit").length,
        ),
    ).toBe(0);
    await page.keyboard.press("Escape");
    await expect(motifPicker).toBeHidden();
    await expect(settingsDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settingsDialog).toBeHidden();
    // While solving the training column has the whole height; the engine appears with the verdict
    // and is gone again on the next puzzle.
    const area = page.locator("#bottomRight");
    const engineCard = area.locator("[data-training-engine]");
    const columnHeight = async () => (await panel.boundingBox())!.height;
    await expect(area).toBeHidden();
    const solvingHeight = await columnHeight();
    await page.locator("[data-training-panel]").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Enter");
    await expect(panel.getByText("Correct! Well analysed!", { exact: true })).toBeVisible();
    await expect(area).toBeVisible();
    expect(await columnHeight()).toBeLessThan(solvingHeight * 0.8);
    await expect(
        engineCard.getByRole("button", { name: "Manage Engines", exact: true }),
    ).toBeVisible();
    await expect(panel.locator("[data-training-rating]")).toHaveText("You 1508 (+8)");
    await expect(panel.locator("[data-training-tree]")).toHaveAttribute("data-result", "correct");
    await page.keyboard.press("a");
    await expect(panel.getByText("Black to move", { exact: true })).toBeVisible();
    await expect(area).toBeHidden();
    await panel.getByRole("button", { name: "Show solution", exact: true }).click();
    await page.getByRole("button", { name: "Open in analysis tab", exact: true }).click();
    expect((await activeWorkspaceTab(page))?.type).toBe("analysis");
    await expect(page.locator("#left .cg-wrap")).toHaveClass(/orientation-black/);
    await expect(page.locator("#bottomRight")).toContainText("c6");
});

test("after the verdict Space plays the engine's best move and X shows the threat", async ({
    page,
    mockScenario,
    emitTauriEvent,
}) => {
    await seedAnalysisEngines(page, [
        { id: "training-engine", name: "Training Stockfish", handleId: "training-handle" },
    ]);
    await page.addInitScript(() =>
        localStorage.setItem("board-animation-speed", JSON.stringify("off")),
    );
    await mockScenario({ commands: connectedCommands });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    await expect(panel.getByText("Black to move", { exact: true })).toBeVisible();
    const board = page.locator("#left cg-board");
    await playOrientedBoardMove(page, board, "e7", "e5");
    const current = panel.locator('[data-training-tree] button[aria-current="true"]');
    // While solving there is no engine, so Space gives nothing away.
    await expect(page.locator("[data-training-engine]")).toHaveCount(0);
    await page.keyboard.press("Space");
    await expect(current).toHaveText("e5");
    await playOrientedBoardMove(page, board, "g1", "f3");
    await expect(current).toHaveText(/[N♘]f3/);
    await playOrientedBoardMove(page, board, "b8", "c6");
    await expect(current).toHaveText(/[N♘]c6/);
    await page.keyboard.press("Enter");
    await expect(panel.getByText("Correct! Well analysed!", { exact: true })).toBeVisible();

    const engine = page.locator('[data-engine-card-id="training-engine"]');
    // The verdict brings the board back to the puzzle position, the root of the tree.
    await emitTauriEvent({
        event: "best-moves-payload",
        payload: bestMovesPayload(await waitForAnalysisRequest(page, []), ["c5"], ["c7c5"], 34),
    });
    await expect(engine.getByRole("button", { name: "c5", exact: true })).toBeVisible();
    await page.keyboard.press("Space");
    await expect(current).toHaveText("c5");

    const badge = engine.getByTestId("threat-badge");
    await page.keyboard.press("x");
    await expect(badge).toBeVisible();
    await page.keyboard.press("x");
    await expect(badge).toHaveCount(0);

    await page.keyboard.press("?");
    await expect(page.getByRole("dialog").locator("kbd")).toHaveText(
        ["Enter", "A", "←", "→", "Delete", "Space", "X", "?"],
        { useInnerText: true },
    );
});

test("account solution length setting shows deepest branch plies and gates submission", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_settings: { result: { ...settings, showMoveCounter: true } },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left cg-board");
    await expect(panel.locator("[data-training-move-count]")).toHaveText("0 / 3");
    await playOrientedBoardMove(page, board, "e7", "e5");
    await expect(panel.locator("[data-training-move-count]")).toHaveText("1 / 3");
    await expect(
        panel.getByRole("button", { name: "Submit solution", exact: true }),
    ).toBeDisabled();
    await playOrientedBoardMove(page, board, "g1", "f3");
    await playOrientedBoardMove(page, board, "b8", "c6");
    await expect(panel.locator("[data-training-move-count]")).toHaveText("3 / 3");
    await expect(panel.getByRole("button", { name: "Submit solution", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "First position", exact: true }).click();
    await expect(panel.locator("[data-training-move-count]")).toHaveText("3 / 3");
});

test("with Show moves off the board keeps the puzzle position until the verdict", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_settings: { result: { ...settings, showMoves: false } },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    const input = page.locator("#left [data-puzzle-input-layer] cg-board");
    await playOrientedBoardMove(page, input, "e7", "e5");
    await playOrientedBoardMove(page, input, "g1", "f3");
    // Both moves are in the Variation Tree (Nf3 shows with a piece icon).
    await expect(panel).toContainText("e5");
    await expect(panel).toContainText("f3");
    // The board that takes the moves shows no piece of its own.
    expect(
        await input.evaluate((board) =>
            [...board.querySelectorAll("piece")].every(
                (piece) => getComputedStyle(piece).opacity === "0",
            ),
        ),
    ).toBe(true);
    await captureTraining(page, page.locator("#left"), "still-board-solving.png", false);
    await panel.getByRole("button", { name: "Show solution", exact: true }).click();
    await expect(page.locator("#left [data-puzzle-input-layer]")).toHaveCount(0);
    await expect(page.locator("#left cg-board")).toHaveCount(1);
});

for (const showMoves of [true, false]) {
    test(`several next moves are offered on the board, Show moves ${showMoves}`, async ({
        page,
        mockScenario,
        assertAccessible,
    }) => {
        await mockScenario({
            commands: {
                ...connectedCommands,
                chessriddle_training_settings: { result: { ...settings, showMoves } },
            },
        });
        await page.goto("/");
        await page.getByRole("button", { name: "Puzzles", exact: true }).click();
        const panel = page.locator("[data-training-panel]");
        const board = page.locator(
            showMoves ? "#left cg-board" : "#left [data-puzzle-input-layer] cg-board",
        );
        const current = page.locator(
            '[data-training-tree] [data-notation-current="true"] button[aria-current="true"]',
        );
        const back = panel.getByRole("button", {
            name: en.translation["Training.PreviousPosition"],
            exact: true,
        });
        const forward = panel.getByRole("button", {
            name: en.translation["Training.NextPosition"],
            exact: true,
        });
        await playOrientedBoardMove(page, board, "e7", "e5");
        // Several replies of the opponent to one move.
        for (const [from, to] of [
            ["d2", "d4"],
            ["f2", "f4"],
            ["c2", "c4"],
        ]) {
            await expect(current).toHaveText("e5");
            await playOrientedBoardMove(page, board, from, to);
            await expect(current).toHaveText(to);
            await back.click();
        }
        const chooser = page.getByRole("listbox", {
            name: en.translation["Common.MoveControls.ChooseVariation"],
        });
        await forward.click();
        await expect(chooser.getByRole("option")).toHaveText(["2. d4", "2. f4", "2. c4"]);
        await page.keyboard.press("ArrowDown");
        await expect(chooser.getByRole("option", { selected: true })).toHaveText("2. f4");
        // Only a board that follows the line points at the moves.
        await expect(page.locator("#left svg.cg-shapes line")).toHaveCount(showMoves ? 3 : 0);
        await assertAccessible();
        await captureTraining(
            page,
            page,
            `en-US-desktop-variation-chooser${showMoves ? "" : "-still-board"}.png`,
        );
        await page.keyboard.press("Enter");
        await expect(chooser).toHaveCount(0);
        await expect(current).toHaveText("f4");
        expect(await submittedRequests(page)).toEqual([]);
        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("ArrowRight");
        await chooser.getByRole("option", { name: "2. c4" }).click();
        await expect(current).toHaveText("c4");
        // With the result, Enter on the focused "next puzzle" button still plays the choice.
        await panel.getByRole("button", { name: "Show solution", exact: true }).click();
        const next = panel.locator("[data-training-actions]").getByRole("button").first();
        await expect(page.locator("#bottomRight [data-training-engine]")).toBeVisible();
        await page.locator("[data-training-tree]").getByRole("button", { name: "e5" }).click();
        await expect(current).toContainText("e5");
        const loads = (await nextRequests(page)).length;
        await next.focus();
        await page.keyboard.press("ArrowRight");
        await expect(chooser).toBeVisible();
        await page.keyboard.press("Enter");
        await expect(chooser).toHaveCount(0);
        await expect(current).not.toContainText("e5");
        expect(await nextRequests(page)).toHaveLength(loads);
    });
}

for (const showMoves of [true, false]) {
    test(`a puzzle opens before the opponent's move, which then slides in, Show moves ${showMoves}`, async ({
        page,
        mockScenario,
    }) => {
        await mockScenario({
            commands: {
                ...connectedCommands,
                chessriddle_training_settings: { result: { ...settings, showMoves } },
            },
        });
        await page.goto("/");
        // Chessground marks a piece with `anim` only while it slides.
        await page.evaluate(() => {
            new MutationObserver(() => {
                if (document.querySelector("#left piece.white.pawn.anim"))
                    document.documentElement.dataset.entranceSlid = "true";
            }).observe(document.body, {
                subtree: true,
                childList: true,
                attributes: true,
                attributeFilter: ["class"],
            });
        });
        await page.getByRole("button", { name: "Puzzles", exact: true }).click();
        const row = page.locator("[data-training-entrance]");
        const visibleBoard = page.locator("#left cg-board").first();
        await expect(row.getByRole("button", { name: "Start", exact: true })).toHaveAttribute(
            "aria-current",
            "true",
        );
        await expect(visibleBoard.locator("square.last-move:visible")).toHaveCount(0);
        await expect(row.getByRole("button", { name: "e4" })).toHaveAttribute(
            "aria-current",
            "true",
        );
        await expect(visibleBoard.locator("square.last-move:visible")).toHaveCount(2);
        await expect(page.locator("html")).toHaveAttribute("data-entrance-slid", "true");
    });
}

test("an account that hides the opponent's move starts at the puzzle position without a trace of it", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_settings: { result: { ...settings, showEntranceMove: false } },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left cg-board");
    await expect(board).toBeVisible();
    await expect(page.locator("[data-training-entrance]")).toHaveCount(0);
    await expect(board.locator("square.last-move:visible")).toHaveCount(0);
    await playOrientedBoardMove(page, board, "e7", "e5");
    await expect(board.locator("square.last-move:visible")).toHaveCount(2);
    await panel.getByRole("button", { name: "Show solution", exact: true }).click();
    await expect(page.locator("[data-training-entrance]")).toBeVisible();
});

/** Width of the strip around a board that holds its border and outside coordinates (1rem). */
const BOARD_STRIP_PX = 16;

for (const showMoves of [true, false]) {
    test(`a border with outside coordinates fits the puzzle board and takes moves, Show moves ${showMoves}`, async ({
        page,
        mockScenario,
    }, testInfo) => {
        await page.addInitScript(() => {
            localStorage.setItem("board-border", "true");
            localStorage.setItem("show-coordinates-v2", JSON.stringify("outside"));
        });
        await mockScenario({
            commands: {
                ...connectedCommands,
                chessriddle_training_settings: { result: { ...settings, showMoves } },
            },
        });
        await page.goto("/");
        await page.getByRole("button", { name: "Puzzles", exact: true }).click();
        const surround = page.locator("#left [data-board-surround='border']");
        await expect(surround.locator("[data-outside-files] > span").first()).toHaveText("h");
        // Every board layer (one, or the still board and its input layer) fills the border exactly.
        const boards = page.locator("#left cg-container");
        await expect(boards).toHaveCount(showMoves ? 1 : 2);
        const outer = (await surround.boundingBox())!;
        for (const layer of await boards.all()) {
            const inner = (await layer.boundingBox())!;
            expect(inner.x - outer.x).toBeCloseTo(BOARD_STRIP_PX, 0);
            expect(inner.y - outer.y).toBeCloseTo(BOARD_STRIP_PX, 0);
            expect(outer.width - inner.width).toBeCloseTo(2 * BOARD_STRIP_PX, 0);
            expect(outer.height - inner.height).toBeCloseTo(2 * BOARD_STRIP_PX, 0);
        }
        await expect(page.locator("#left coords")).toHaveCount(0);
        await playOrientedBoardMove(page, page.locator("#left cg-board").last(), "e7", "e5");
        await expect(page.locator("[data-training-panel]")).toContainText("e5");
        await testInfo.attach("puzzle-board-surround", {
            body: await page.screenshot({ path: testInfo.outputPath("puzzle-board-surround.png") }),
            contentType: "image/png",
        });
    });
}

test("with Show moves off a Black king in check is marked, also after a move", async ({
    page,
    mockScenario,
}, testInfo) => {
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_settings: { result: { ...settings, showMoves: false } },
            chessriddle_training_next: {
                result: {
                    ...puzzle,
                    preEntranceFen: "8/7p/5kpP/p4p2/8/2bR4/P2p1PP1/6K1 w - - 0 44",
                    entranceMove: "d3d6",
                    decisionFen: "8/7p/3R1kpP/p4p2/8/2b5/P2p1PP1/6K1 b - - 1 44",
                },
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const still = page.locator("#left cg-board:not([data-puzzle-input-layer] cg-board)");
    const input = page.locator("#left [data-puzzle-input-layer] cg-board");
    const check = still.locator("square.check");
    const expectBlackKingMarked = async () => {
        await expect(check).toHaveCount(1);
        await expect
            .poll(async () => {
                const king = await still.locator("piece.king.black").boundingBox();
                const square = await check.boundingBox();
                return (
                    king !== null &&
                    square !== null &&
                    Math.abs(king.x - square.x) < 1 &&
                    Math.abs(king.y - square.y) < 1
                );
            })
            .toBe(true);
    };
    await expectBlackKingMarked();
    await playOrientedBoardMove(page, input, "f6", "e5");
    await expect(page.locator("[data-training-panel]")).toContainText("e5");
    await expectBlackKingMarked();
    await testInfo.attach("still-board-black-in-check", {
        body: await page.screenshot({
            path: testInfo.outputPath("still-board-black-in-check.png"),
        }),
        contentType: "image/png",
    });
});

test("solution length changes immediately on the current puzzle and preserves deeper moves", async ({
    page,
    mockScenario,
}, testInfo) => {
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_settings: { result: { ...settings, showMoveCounter: true } },
            chessriddle_save_training_settings: {
                outcomes: [false, true, false, true, false].map((showMoveCounter) => ({
                    result: { ...settings, showMoveCounter },
                })),
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left cg-board");
    const submit = panel.getByRole("button", { name: "Submit solution", exact: true });
    const counter = panel.locator("[data-training-move-count]");
    await expect(counter).toHaveText("0 / 3");
    await playOrientedBoardMove(page, board, "e7", "e5");
    await expect(submit).toBeDisabled();
    await changeSolutionLength(page, false);
    await expect(counter).toHaveCount(0);
    await expect(submit).toBeEnabled();
    await changeSolutionLength(page, true);
    await expect(counter).toHaveText("1 / 3");
    await expect(submit).toBeDisabled();
    await playOrientedBoardMove(page, board, "g1", "f3");
    await playOrientedBoardMove(page, board, "b8", "c6");
    await expect(submit).toBeEnabled();
    await playOrientedBoardMove(page, board, "f1", "c4");
    await expect(counter).toHaveText("3 / 3");
    await expect(
        panel.getByText(en.translation["Training.InputLimit"], { exact: true }),
    ).toBeVisible();
    await changeSolutionLength(page, false);
    await playOrientedBoardMove(page, board, "f1", "c4");
    await changeSolutionLength(page, true);
    await expect(counter).toHaveText("4 / 3");
    await expect(
        page.locator(
            '[data-training-tree] [data-notation-current="true"] button[aria-current="true"]',
        ),
    ).toHaveText(/[B♗]c4/);
    await playOrientedBoardMove(page, board, "g8", "f6");
    await expect(counter).toHaveText("4 / 3");
    await expect(
        panel.getByText(en.translation["Training.InputLimit"], { exact: true }),
    ).toBeVisible();
    await testInfo.attach("solution-length-on-preserves-deeper-tree", {
        body: await page.screenshot(),
        contentType: "image/png",
    });
    await changeSolutionLength(page, false);
    for (const [from, to] of [
        ["g8", "f6"],
        ["d2", "d3"],
        ["f8", "c5"],
    ])
        await playOrientedBoardMove(page, board, from, to);
    await playOrientedBoardMove(page, board, "c2", "c3");
    await expect(counter).toHaveCount(0);
    await expect(
        page.locator(
            '[data-training-tree] [data-notation-current="true"] button[aria-current="true"]',
        ),
    ).toHaveText(/[B♗]c5/);
    await expect(
        panel.getByText(en.translation["Training.InputLimit"], { exact: true }),
    ).toBeVisible();
    await testInfo.attach("solution-length-off-relaxes-cap", {
        body: await page.screenshot(),
        contentType: "image/png",
    });
    expect(
        await page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter((call) => call.command === "chessriddle_training_next"),
        ),
    ).toHaveLength(1);
});

test("solution length toggles preserve too-short recovery and require a changed tree", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_settings: { result: { ...settings, showMoveCounter: true } },
            chessriddle_save_training_settings: {
                outcomes: [false, true].map((showMoveCounter) => ({
                    result: { ...settings, showMoveCounter },
                })),
            },
            chessriddle_training_submit: {
                outcomes: [{ result: tooShortVerdict }],
                result: verdict,
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left cg-board");
    const submit = panel.getByRole("button", { name: "Submit solution", exact: true });
    for (const [from, to] of [
        ["e7", "e5"],
        ["g1", "f3"],
        ["b8", "c6"],
    ])
        await playOrientedBoardMove(page, board, from, to);
    await submit.click();
    await expect(
        panel.getByText(en.translation["Training.TooShort"], { exact: true }),
    ).toBeVisible();
    for (const showLength of [false, true]) {
        await changeSolutionLength(page, showLength);
        await expect(submit).toBeDisabled();
    }
    const savedSettings = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter((call) => call.command === "chessriddle_save_training_settings")
                .map((call) => call.args),
        );
    await expect.poll(savedSettings).toEqual([
        {
            change: {
                settings: { ...settings, showMoveCounter: false },
                fields: ["showMoveCounter"],
            },
        },
        {
            change: {
                settings: { ...settings, showMoveCounter: true },
                fields: ["showMoveCounter"],
            },
        },
    ]);
    await playOrientedBoardMove(page, board, "f1", "c4");
    await expect(panel.locator("[data-training-move-count]")).toHaveText("4 / 3");
    await expect(submit).toBeEnabled();
    for (let i = 0; i < 3; i++)
        await panel.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(panel.locator("[data-training-move-count]")).toHaveText("1 / 3");
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(panel.getByText("Correct! Well analysed!", { exact: true })).toBeVisible();
    const sent = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => call.command === "chessriddle_training_submit")
            .map((call) => (call.args as { request: { idempotencyKey: string } }).request),
    );
    expect(sent).toHaveLength(2);
    expect(sent[1].idempotencyKey).not.toBe(sent[0].idempotencyKey);
    expect(sent[1]).toMatchObject({ tree: { move: "e7e5", children: [] } });
});

async function changeSolutionLength(page: Page, checked: boolean) {
    await page.getByRole("button", { name: "Training settings", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Training settings", exact: true });
    const toggle = dialog.getByRole("switch", { name: "Show solution length", exact: true });
    await expect(dialog).toBeVisible();
    await waitForTransitionsSettled(page);
    await expect(toggle).toBeEnabled();
    await toggle.click({ trial: true });
    await expect(toggle).toBeChecked({ checked: !checked });
    await expect(async () => {
        if ((await toggle.isChecked()) !== checked) await toggle.click();
        await expect(toggle).toBeChecked({ checked, timeout: 0 });
    }).toPass({ timeout: 1_000, intervals: [100, 250] });
    await expect(page.locator("[data-training-move-count]")).toHaveCount(checked ? 1 : 0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
}

test("a line ending on an opponent move submits at once and stays open when it is too short", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_submit: {
                outcomes: [{ result: tooShortVerdict }],
                result: verdict,
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left cg-board");
    const submit = panel.getByRole("button", { name: "Submit solution", exact: true });
    await playOrientedBoardMove(page, board, "e7", "e5");
    await playOrientedBoardMove(page, board, "g1", "f3");
    await submit.click();
    await expect(
        panel.getByText(en.translation["Training.TooShort"], { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await submittedRequests(page)).toMatchObject([
        { request: { tree: { move: "e7e5", children: [{ move: "g1f3", children: [] }] } } },
    ]);
    // The line stays as entered: the solver adds the missing move and submits again.
    await expect(submit).toBeDisabled();
    await playOrientedBoardMove(page, board, "b8", "c6");
    await submit.click();
    await expect(panel.getByText("Correct! Well analysed!", { exact: true })).toBeVisible();
    const sent = await submittedRequests(page);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
        request: {
            tree: {
                move: "e7e5",
                children: [{ move: "g1f3", children: [{ move: "b8c6", children: [] }] }],
            },
        },
    });
});

for (const layout of ["desktop", "scaled"] as const) {
    test(`${layout}: solving with timer`, async ({
        page,
        mockScenario,
        assertNoHorizontalOverflow,
    }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.addInitScript(
            (scale) => localStorage.setItem("font-size", String(scale)),
            layout === "scaled" ? 200 : 100,
        );
        await mockScenario({
            commands: {
                ...connectedCommands,
                chessriddle_training_settings: {
                    result: { ...settings, showTimer: true, timerMode: "down", timerDuration: 600 },
                },
            },
        });
        // The timer measures from the fake performance.now() it read at mount, so pause before the
        // Puzzles tab mounts it and advance an exact second: the shown value cannot depend on how
        // long a runner stalls. The pause target lies far enough ahead that startup never passes it.
        const clockStart = new Date("2026-11-10T12:00:00Z").getTime();
        await page.clock.install({ time: clockStart });
        await page.goto("/");
        const puzzles = page.getByRole("button", { name: "Puzzles", exact: true });
        await expect(puzzles).toBeVisible();
        await page.clock.pauseAt(clockStart + 10 * 60_000);
        await puzzles.click();
        await expect(page.getByRole("timer")).toHaveText("10:00");
        await page.clock.runFor(1000);
        await expect(page.getByRole("timer")).toHaveText("9:59");
        // That second played the entrance move; its slide ends within the same shown second.
        await page.clock.runFor(500);
        await page.getByRole("timer").scrollIntoViewIfNeeded();
        await assertNoHorizontalOverflow();
        await captureTraining(page, page, `en-US-${layout}-timer.png`);
    });
}

async function captureTraining(
    page: Page,
    target: Page | Locator,
    name: string,
    scrollToBottom = true,
) {
    if (/(solving|verdict|too-short|daily-limit|engine-timeout|timer)\.png$/.test(name)) {
        const panel = page.locator("[data-training-panel]");
        const catalogue = name.startsWith("de-DE") ? de.translation : en.translation;
        await expect(
            panel.getByRole("button", { name: catalogue["Training.Settings.Title"], exact: true }),
        ).toHaveCount(1);
        await expect(panel.locator("[data-training-filters]")).toBeVisible();
        await expect(panel.locator("[data-training-filters]")).toContainText(
            catalogue["Training.Settings.AllMotifs"],
        );
    }
    await waitForEntrance(page);
    await page.mouse.move(0, 0);
    // Park the pointer off the row so no tab shows its hover state or tooltip in the capture.
    await expect(page.locator("[data-tab-strip]")).toBeVisible();
    await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
    });
    await waitForTransitionsSettled(page);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    // The verdict steps through the solution, which scrolls the notation at 200% font size; its
    // hover scrollbar can still be fading in at the capture (scrollbarFreeScreenshot).
    const options = name.endsWith("verdict.png") ? { stylePath: scrollbarFreeScreenshot } : {};
    if (target !== page) {
        const element = target as Locator;
        if (scrollToBottom)
            await element.evaluate((node) => {
                node.scrollTop = node.scrollHeight;
            });
        await element.scrollIntoViewIfNeeded();
        await expect.soft(element).toHaveScreenshot(name, options);
    } else {
        await expect.soft(page).toHaveScreenshot(name, options);
    }
}

/** Picks Tactics, Positional, Mixed or Mistakes in the top bar's mode menu, as on the website. */
async function chooseTrainingMode(page: Page, name: string | RegExp) {
    await page.locator("[data-training-mode]").click();
    await page.getByRole("menuitem", { name, exact: typeof name === "string" }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
}

async function assertControlLabelsFit(panel: Locator) {
    const labels = panel.locator(".mantine-Button-label, .mantine-SegmentedControl-label");
    const split = await splitTextWords(labels);
    const geometry = split.length
        ? await labels.evaluateAll((elements) =>
              elements.map((element) => ({
                  text: element.textContent,
                  width: element.clientWidth,
                  font: getComputedStyle(element).fontSize,
                  parentFont: getComputedStyle(element.parentElement!).fontSize,
                  parent: element.parentElement!.className,
              })),
          )
        : [];
    expect(
        split,
        `button labels must fit without splitting words: ${JSON.stringify(geometry)}`,
    ).toEqual([]);
    const clipped = await labels.evaluateAll((elements) =>
        elements
            .filter((label) => label.scrollWidth > label.clientWidth + 1)
            .map((label) => label.textContent ?? ""),
    );
    expect(clipped, "button labels must fit without clipping").toEqual([]);
}

for (const layout of ["desktop", "narrow"] as const) {
    test(`${layout}: switching sources retains the tab and both puzzle sessions`, async ({
        page,
        mockScenario,
        assertNoHorizontalOverflow,
    }) => {
        await page.setViewportSize({ width: layout === "narrow" ? 320 : 1440, height: 900 });
        await page.addInitScript(() => {
            localStorage.setItem("puzzle-db", JSON.stringify({ id: "offline-puzzles" }));
            localStorage.setItem("board-animation-speed", JSON.stringify("off"));
            localStorage.setItem("track-puzzle-time", "false");
        });
        await mockScenario({
            commands: {
                ...commands,
                list_puzzle_databases: {
                    result: {
                        databases: [
                            {
                                title: "Offline.db3",
                                description: "Offline",
                                puzzleCount: 1,
                                storageSize: "1024",
                                path: { id: "offline-puzzles" },
                            },
                        ],
                        unusable: [],
                    },
                },
                get_puzzle_themes: { result: [] },
                get_themes_for_puzzle: { result: [] },
                get_puzzle: {
                    result: {
                        id: 7,
                        fen: INITIAL_FEN,
                        moves: "e2e4 e7e5 g1f3 b8c6",
                        rating: 1200,
                        rating_deviation: 50,
                        popularity: 1,
                        nb_plays: 1,
                    },
                },
            },
        });
        await page.goto("/");
        await page.getByRole("button", { name: "Puzzles", exact: true }).click();
        await expect(
            page.locator("[data-training-panel]").getByText("Black to move", { exact: true }),
        ).toBeVisible();
        const owner = (await activeWorkspaceTab(page))!;
        await playOrientedBoardMove(page, page.locator("#left cg-board"), "e7", "e5");
        await page
            .locator(".mantine-SegmentedControl-label")
            .filter({ hasText: /Offline databases$/ })
            .click();
        await page.getByRole("button", { name: "New Puzzle", exact: true }).click();
        await expect(page.locator("#left cg-board piece")).toHaveCount(32);
        await expect(page.getByRole("group", { name: /^Chessboard, / })).toBeFocused();
        const offlinePanel = page.locator("#topRight .mantine-Paper-root").first();
        await expect(
            offlinePanel.getByRole("radio", { name: "Offline databases", exact: true }),
        ).toBeChecked();
        await assertControlLabelsFit(offlinePanel);
        await assertNoHorizontalOverflow();
        await captureTraining(page, page, `en-US-${layout}-offline.png`);
        await playOrientedBoardMove(page, page.locator("#left cg-board"), "e7", "e5");
        const offlineMove = page.locator("#bottomRight").getByText("e5", { exact: true });
        await expect(offlineMove).toBeVisible();
        await page
            .locator(".mantine-SegmentedControl-label")
            .filter({ hasText: /ChessRiddle$/ })
            .click();
        await expect(
            page.locator("[data-training-tree]").getByRole("button", { name: "e5", exact: true }),
        ).toBeVisible();
        await page
            .locator(".mantine-SegmentedControl-label")
            .filter({ hasText: /Offline databases$/ })
            .click();
        await expect(page.locator("#left cg-board piece")).toHaveCount(32);
        await expect(offlineMove).toBeVisible();
        expect((await activeWorkspaceTab(page))!.value).toBe(owner.value);
        await expect(
            offlinePanel.getByRole("radio", { name: "Offline databases", exact: true }),
        ).toBeChecked();
        await assertControlLabelsFit(offlinePanel);
        await assertNoHorizontalOverflow();
        expect(
            await page.evaluate(() =>
                window.__E2E_TAURI__.invocations().filter((call) => call.command === "get_puzzle"),
            ),
        ).toHaveLength(1);
        expect(
            await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter((call) => call.command === "chessriddle_training_next"),
            ),
        ).toHaveLength(1);
    });
}

test("offline puzzles wait for the chosen reply speed, set in the puzzle settings", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
        localStorage.setItem("puzzle-db", JSON.stringify({ id: "offline-puzzles" }));
        localStorage.setItem("board-animation-speed", JSON.stringify("off"));
        localStorage.setItem("track-puzzle-time", "false");
    });
    await mockScenario({
        commands: {
            ...commands,
            list_puzzle_databases: {
                result: {
                    databases: [
                        {
                            title: "Offline.db3",
                            description: "Offline",
                            puzzleCount: 1,
                            storageSize: "1024",
                            path: { id: "offline-puzzles" },
                        },
                    ],
                    unusable: [],
                },
            },
            get_puzzle_themes: { result: [] },
            get_themes_for_puzzle: { result: [] },
            get_puzzle: {
                result: {
                    id: 7,
                    fen: INITIAL_FEN,
                    moves: "e2e4 e7e5 g1f3 b8c6",
                    rating: 1200,
                    rating_deviation: 50,
                    popularity: 1,
                    nb_plays: 1,
                },
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    await page
        .locator(".mantine-SegmentedControl-label")
        .filter({ hasText: /Offline databases$/ })
        .click();
    const offlinePanel = page.locator("#topRight .mantine-Paper-root").first();
    await offlinePanel.getByRole("button", { name: "Settings", exact: true }).click();
    const slow = offlinePanel.getByRole("radio", { name: "Slow", exact: true });
    await expect(offlinePanel.getByText("Reply speed", { exact: true })).toBeVisible();
    await expect(offlinePanel.getByRole("radio", { name: "Normal", exact: true })).toBeChecked();
    // Until the panel has finished opening, Mantine keeps `will-change: height` on it and the
    // controls inside still move away from a click.
    await expect(offlinePanel.locator(".mantine-Accordion-panel")).toHaveCSS("will-change", "auto");
    await offlinePanel
        .locator(".mantine-SegmentedControl-label")
        .filter({ hasText: /^Slow$/ })
        .click();
    await expect(slow).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem("endgame-reply-pace"))).toBe(
        JSON.stringify("slow"),
    );
    await captureTraining(page, offlinePanel, "offline-reply-speed-settings.png");
    await page.getByRole("button", { name: "New Puzzle", exact: true }).click();
    await expect(page.locator("#left cg-board piece")).toHaveCount(32);
    const notation = page.locator("#bottomRight");
    await playOrientedBoardMove(page, page.locator("#left cg-board"), "e7", "e5");
    await expect(notation.getByText("e5", { exact: true })).toBeVisible();
    // Slow waits 1.5 s: the reply is still missing right after the move, then arrives.
    // The notation draws the knight as a figurine, so the reply reads as "f3".
    await expect(notation).not.toContainText("f3");
    await expect(notation).toContainText("f3", { timeout: 5000 });
});

test("a narrow panel beside the board uses the narrow layout, a wide one does not", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockScenario({
        commands: {
            ...commands,
            chessriddle_training_next: {
                outcomes: [{ error: "notConnected" }],
                result: puzzle,
            },
        },
    });
    await page.goto("/");
    await page
        .locator("[data-home-actions]")
        .getByRole("button", { name: en.translation["Home.Card.Puzzle.Title"], exact: true })
        .click();
    const panel = page.locator("[data-training-panel]");
    const secondaryActions = page.locator("[data-training-secondary-actions]");
    const actions = panel.locator(secondaryActions);
    await expect(actions).toHaveCSS("flex-direction", "row");
    const connectCard = panel.locator(":scope > *").filter({ has: secondaryActions });
    await expect(connectCard).toHaveCSS("padding-left", "16px");
    await narrowTrainingPanelBesideBoard(page, panel);
    await expect(actions).toHaveCSS("flex-direction", "column");
    await expect(connectCard).toHaveCSS("padding-left", "10px");
    await assertControlLabelsFit(panel);
    await assertNoHorizontalOverflow();

    // The puzzle itself: the dock drops its button icon, the Rated switch takes its own line.
    await actions
        .getByRole("button", { name: en.translation["Training.TryAgain"], exact: true })
        .click();
    const submitIcon = panel.locator("[data-training-actions] .mantine-Button-section");
    await expect(submitIcon).toHaveCount(1);
    await expect(submitIcon).toBeHidden();
    const rated = panel.getByRole("radiogroup", {
        name: en.translation["Training.RatedChoice"],
        exact: true,
    });
    await expect(rated).toHaveCSS("flex-basis", "100%");
    await assertControlLabelsFit(panel);
    await assertNoHorizontalOverflow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(submitIcon).toBeVisible();
    await expect(rated).toHaveCSS("flex-basis", "auto");
});

for (const locale of ["en-US", "de-DE"] as const) {
    test.describe(`room in the training column, ${locale}`, () => {
        test.use({ appLocale: locale });
        for (const scale of [100, 150]) {
            test(`the session button adds no line and the sources stack only when they must, font ${scale}`, async ({
                page,
                mockScenario,
            }) => {
                const catalogue = (locale === "de-DE" ? de : en).translation;
                await page.addInitScript(
                    (size) => localStorage.setItem("font-size", String(size)),
                    scale,
                );
                await mockScenario({ commands: connectedCommands });
                await page.goto("/");
                await page
                    .locator("[data-home-actions]")
                    .getByRole("button", { name: catalogue["Home.Card.Puzzle.Title"], exact: true })
                    .click();
                await expect(page.locator("[data-training-filters]")).not.toBeEmpty();
                const seen = { compact: 0, full: 0, stacked: 0, row: 0 };
                for (let width = 800; width <= 2000; width += 50) {
                    await page.setViewportSize({ width, height: 900 });
                    let shown = { compact: false, row: false };
                    // The sizes are measured a few frames after the window changed.
                    await expect(async () => {
                        const layout = await page.evaluate(() => {
                            const bar =
                                document.querySelector<HTMLElement>("[data-training-topbar]")!;
                            const button = bar.querySelector<HTMLElement>(
                                "[data-training-session-open]",
                            )!;
                            const slot = button.parentElement!;
                            const filters =
                                bar.querySelector<HTMLElement>("[data-training-filters]")!;
                            const height = bar.offsetHeight;
                            const compact = button.hasAttribute("data-compact");
                            const clipped = button.scrollWidth > button.clientWidth;
                            const outside =
                                button.getBoundingClientRect().left <
                                slot.getBoundingClientRect().left - 1;
                            // The bar as it was without the button.
                            slot.style.display = "none";
                            filters.style.flexBasis = "6rem";
                            const heightWithout = bar.offsetHeight;
                            slot.style.display = "";
                            filters.style.flexBasis = "";
                            const control = document.querySelector<HTMLElement>(
                                "[data-training-panel] .mantine-SegmentedControl-root",
                            )!;
                            const labels = [
                                ...control.querySelectorAll<HTMLElement>(
                                    ".mantine-SegmentedControl-label",
                                ),
                            ];
                            const boxes = labels.map((label) => label.getBoundingClientRect());
                            // What the labels need side by side, measured on the real ones.
                            const oneLine = labels.map((label) => {
                                const copy = label.cloneNode(true) as HTMLElement;
                                copy.style.cssText =
                                    "position:absolute;width:max-content;white-space:nowrap";
                                label.parentElement!.append(copy);
                                const { width, height } = copy.getBoundingClientRect();
                                copy.remove();
                                return { width, height };
                            });
                            const style = getComputedStyle(control);
                            return {
                                height,
                                heightWithout,
                                compact,
                                clipped,
                                outside,
                                row: new Set(boxes.map((box) => box.top)).size === 1,
                                wrapped: boxes.some((box, i) => box.height > oneLine[i].height + 1),
                                needed:
                                    Math.max(...oneLine.map((box) => box.width)) * labels.length,
                                available:
                                    control.clientWidth -
                                    Number.parseFloat(style.paddingLeft) -
                                    Number.parseFloat(style.paddingRight),
                            };
                        });
                        const where = `${width}px: ${JSON.stringify(layout)}`;
                        expect(layout.height, where).toBeLessThanOrEqual(layout.heightWithout);
                        expect(layout.clipped || layout.outside, where).toBe(false);
                        expect(layout.wrapped, where).toBe(false);
                        // Rounding may decide within a pixel of the limit.
                        if (Math.abs(layout.available - layout.needed) > 1)
                            expect(layout.row, where).toBe(layout.available > layout.needed);
                        shown = layout;
                    }).toPass({ timeout: 5_000 });
                    seen[shown.compact ? "compact" : "full"]++;
                    seen[shown.row ? "row" : "stacked"]++;
                }
                const open = page.locator("[data-training-session-open]");
                const description = catalogue["TrainingRun.Desc"];
                for (const [width, hint] of [
                    [1440, `${catalogue["TrainingRun.Title"]}\n${description}`],
                    [2400, description],
                ] as const) {
                    await page.setViewportSize({ width: (width * scale) / 100, height: 900 });
                    await page.mouse.move(0, 0);
                    await open.hover();
                    await expect(page.getByRole("tooltip")).toHaveText(hint, {
                        useInnerText: true,
                    });
                }
                // The sweep saw both sides of both decisions.
                for (const count of Object.values(seen)) expect(count).toBeGreaterThan(0);
            });
        }
    });
}

test("unavailable connection keeps the existing offline Puzzles entry and view", async ({
    page,
}) => {
    await page.goto("/");
    await expect(page.locator("[data-home-action]")).toHaveCount(9);
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    await expect(page.getByPlaceholder("Select database")).toBeVisible();
    await expect(page.getByRole("radio", { name: "ChessRiddle", exact: true })).toHaveCount(0);
    expect((await activeWorkspaceTab(page))!.puzzleSource).toBeUndefined();
    // Two sources need less room than three: here they fit on one line, where three would not.
    await page.setViewportSize({ width: 1000, height: 900 });
    const sources = page.getByRole("radiogroup", { name: en.translation["Puzzle.Source.Label"] });
    await expect(sources).toHaveAttribute("data-orientation", "horizontal");
});

for (const locale of ["en-US", "de-DE"] as const) {
    const catalogue = locale === "de-DE" ? de.translation : en.translation;
    const text = (key: keyof typeof en.translation) => catalogue[key];
    test.describe(locale, () => {
        test.use({ appLocale: locale });
        for (const layout of ["desktop", "narrow", "scaled"] as const) {
            test(`${layout}: connect inside Puzzles`, async ({
                page,
                mockScenario,
                assertNoHorizontalOverflow,
            }) => {
                await page.setViewportSize({
                    width: layout === "narrow" ? 320 : 1440,
                    height: 900,
                });
                await page.addInitScript(
                    (scale) => localStorage.setItem("font-size", String(scale)),
                    layout === "scaled" ? 200 : 100,
                );
                await mockScenario({
                    commands: {
                        ...commands,
                        chessriddle_training_next: {
                            outcomes: [{ error: "notConnected" }],
                            result: puzzle,
                        },
                    },
                });
                await page.goto("/");
                await page
                    .locator("[data-home-actions]")
                    .getByRole("button", { name: text("Home.Card.Puzzle.Title"), exact: true })
                    .click();
                const panel = page.locator("[data-training-panel]");
                await expect(panel.getByText(text("Training.ConnectPrompt"))).toBeVisible();
                await expect(
                    panel.getByRole("button", {
                        name: text("Home.ChessRiddle.Connect"),
                        exact: true,
                    }),
                ).toBeVisible();
                await assertControlLabelsFit(panel);
                await assertNoHorizontalOverflow();
                await panel.evaluate((node) => {
                    node.scrollTop = 0;
                });
                await expect(
                    panel.getByRole("radiogroup", {
                        name: text("Puzzle.Source.Label"),
                        exact: true,
                    }),
                ).toBeInViewport();
                await expect(
                    panel.getByRole("heading", {
                        name: text("Training.VariationTree"),
                        exact: true,
                    }),
                ).toHaveCount(0);
                await expect(
                    panel.getByRole("button", { name: text("Training.Tactics"), exact: true }),
                ).toHaveCount(0);
                await expect(panel.locator('button[data-variant="filled"]')).toHaveCount(1);
                await expect(
                    panel.getByRole("button", { name: text("Training.TryAgain"), exact: true }),
                ).toHaveAttribute("data-variant", "default");
                const geometry = await panel.evaluate((node) => ({
                    scrollHeight: node.scrollHeight,
                    clientHeight: node.clientHeight,
                    scrollTop: node.scrollTop,
                }));
                const panelBox = (await panel.boundingBox())!;
                const connectBox = (await panel
                    .getByRole("button", { name: text("Home.ChessRiddle.Connect"), exact: true })
                    .boundingBox())!;
                console.log(
                    "CONNECT_PROMPT_GEOMETRY",
                    JSON.stringify({
                        locale,
                        layout,
                        ...geometry,
                        connectBottom: connectBox.y + connectBox.height - panelBox.y,
                    }),
                );
                if (layout === "desktop") {
                    expect(
                        geometry.scrollHeight,
                        `whole prompt must fit: ${JSON.stringify(geometry)}`,
                    ).toBeLessThanOrEqual(geometry.clientHeight + 1);
                }
                await captureTraining(page, page, `${locale}-${layout}-connect.png`);
                expect(await panel.evaluate((node) => node.scrollTop)).toBe(0);
                const owner = await activeWorkspaceTab(page);
                await panel
                    .getByRole("button", { name: text("Home.ChessRiddle.Connect"), exact: true })
                    .click();
                await expect(panel.getByText(text("Training.BlackToMove"))).toBeVisible();
                expect((await activeWorkspaceTab(page))!.value).toBe(owner!.value);
                const calls = await page.evaluate(() =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter((call) => call.command === "chessriddle_training_next"),
                );
                expect(calls).toHaveLength(2);
            });
            test(`${layout}: solving, verdict and tab ownership`, async ({
                page,
                mockScenario,
                assertNoHorizontalOverflow,
            }) => {
                await page.setViewportSize({
                    width: layout === "narrow" ? 320 : 1440,
                    height: 900,
                });
                await page.addInitScript(
                    (scale) => {
                        localStorage.setItem("font-size", JSON.stringify(scale));
                        localStorage.setItem("board-animation-speed", JSON.stringify("off"));
                    },
                    layout === "scaled" ? 200 : 100,
                );
                await mockScenario({
                    commands: {
                        ...connectedCommands,
                        chessriddle_training_submit: {
                            result: {
                                ...verdict,
                                isCorrect: false,
                                feedback: { code: "opponentDefenseWeak", sans: ["Nf6"] },
                                // 3.Bb5 is a stored solution move the solver did not enter. It
                                // stays hidden: only "Show solution" reveals the stored line.
                                correctVariation: ["e7e5", "g1f3", "b8c6", "f1b5"],
                                incorrectMove: "g8f6",
                                correctMove: "b8c6",
                                incorrectMovePath: [1, 0],
                            },
                        },
                    },
                });
                await page.goto("/");
                const homeActions = page.locator("[data-home-actions]");
                await expect(homeActions.locator("[data-home-action]")).toHaveCount(9);
                const trainingButton = homeActions.getByRole("button", {
                    name: text("Home.Card.Puzzle.Title"),
                    exact: true,
                });
                if (layout !== "desktop") await trainingButton.scrollIntoViewIfNeeded();
                await expect(trainingButton).toBeVisible();
                await assertControlLabelsFit(homeActions);
                await assertNoHorizontalOverflow();
                await captureTraining(page, page, `${locale}-${layout}-home.png`);
                await trainingButton.click();
                const panel = page.locator("[data-training-panel]");
                await expect(panel.getByText(text("Training.BlackToMove"))).toBeVisible();
                await expect(
                    panel.getByRole("button", {
                        name: text("Training.Settings.Title"),
                        exact: true,
                    }),
                ).toBeVisible();
                await expect(panel.locator("[data-training-filters]")).toContainText(
                    text("Training.Settings.AllMotifs"),
                );
                await expect(panel.locator("[data-training-rating]")).toHaveText(
                    `${text("Training.You")} 1500`,
                );
                const board = page.locator("#left cg-board");
                await expect(page.locator("#left .cg-wrap")).toHaveClass(/orientation-black/);
                await expect(board.locator("square.last-move")).toHaveCount(2);
                await expect(
                    panel.getByRole("button", {
                        name: text("Training.SubmitSolution"),
                        exact: true,
                    }),
                ).toBeDisabled();
                await assertControlLabelsFit(panel);
                if (layout === "desktop") {
                    const submit = await panel
                        .getByRole("button", { name: text("Training.SubmitSolution"), exact: true })
                        .boundingBox();
                    const bounds = await panel.boundingBox();
                    expect(await panel.evaluate((element) => element.scrollTop)).toBe(0);
                    expect(submit!.y + submit!.height).toBeLessThanOrEqual(
                        bounds!.y + bounds!.height,
                    );
                }
                await captureTraining(page, page, `${locale}-${layout}-solving.png`);
                await playOrientedBoardMove(page, board, "e7", "e5");
                await playOrientedBoardMove(page, board, "g1", "f3");
                await playOrientedBoardMove(page, board, "b8", "c6");
                // "Start" and the entrance move 1.e4 lead the entered line, as on the website.
                const entranceRow = page.locator("[data-training-tree] [data-training-entrance]");
                await expect(entranceRow).toHaveText(`1${text("Training.Start")}e4`);
                const start = entranceRow.getByRole("button", {
                    name: text("Training.Start"),
                    exact: true,
                });
                await start.click();
                // The start position is the one before the entrance move, and it is not playable.
                await expect(start).toHaveAttribute("aria-current", "true");
                // A click on White's e2 pawn, the side to move there, selects nothing.
                const box = (await board.boundingBox())!;
                await board.click({
                    position: { x: (box.width * 3.5) / 8, y: (box.height * 1.5) / 8 },
                });
                await expect(board.locator("square.selected:visible")).toHaveCount(0);
                await expect(board.locator("square.move-dest:visible")).toHaveCount(0);
                // Chessground hides unused highlight squares rather than removing them.
                await expect(board.locator("square.last-move:visible")).toHaveCount(0);
                await expect(page.locator("#left piece.white.pawn")).toHaveCount(8);
                await expect(
                    panel.getByRole("button", { name: text("Training.Hint"), exact: true }),
                ).toBeDisabled();
                // The entrance move returns to the decision position, playable again.
                await entranceRow.getByRole("button", { name: "e4" }).click();
                await expect(entranceRow.getByRole("button", { name: "e4" })).toHaveAttribute(
                    "aria-current",
                    "true",
                );
                await expect(start).not.toHaveAttribute("aria-current", "true");
                await expect(board.locator("square.last-move:visible")).toHaveCount(2);
                await playOrientedBoardMove(page, board, "c7", "c5");
                await expect(
                    panel.getByText(text("Training.OnlyOneMoveAllowed"), { exact: true }),
                ).toBeVisible();
                await playOrientedBoardMove(page, board, "e7", "e5");
                await expect(
                    page.locator(
                        '[data-training-tree] [data-notation-current="true"] button[aria-current="true"]',
                    ),
                ).toHaveText("e5");
                await playOrientedBoardMove(page, board, "f1", "c4");
                await playOrientedBoardMove(page, board, "g8", "f6");
                const notation = page.locator("[data-training-tree]");
                await expect(notation).toContainText("1...");
                await expect(notation).toContainText("2.");
                const sideLine = notation
                    .locator('[class*="sideLine"]')
                    .filter({ hasText: /[B♗]c4/ });
                await expect(sideLine).toBeVisible();
                // The entrance move stands in the column of Black's moves, at every
                // text size.
                const expectEntranceInBlackColumn = async () => {
                    const left = (cell: Locator) =>
                        cell.evaluate((element) => element.getBoundingClientRect().left);
                    const entranceMove = entranceRow.getByRole("button", { name: "e4" });
                    const blackMove = notation.locator("td button").filter({ hasText: /^e5/ });
                    expect(
                        Math.abs((await left(entranceMove)) - (await left(blackMove))),
                    ).toBeLessThan(1);
                };
                await expectEntranceInBlackColumn();
                await expectCurrentMoveFrameFits(sideLine);
                await expectBlackMoveOfRow(notation, /^[N♘]c6$/, "2");
                expect(
                    await sideLine.evaluate((element) => getComputedStyle(element).paddingLeft),
                ).not.toBe("0px");
                await expect(panel.locator("[data-training-move-count]")).toHaveCount(0);
                const owner = (await activeWorkspaceTab(page))!;
                await page.getByRole("button", { name: /^(New Tab|Neuer Tab)$/ }).click();
                await page
                    .getByRole("tab", { name: text("Home.PuzzleTraining"), exact: true })
                    .click();
                await expect(
                    page.locator("[data-training-tree]").getByRole("button", { name: /^[N♘]c6$/ }),
                ).toBeVisible();
                // Returning to an overflowing tab can retain scrollIntoView's 4px inset scroll.
                // Capture the overview from the tab strip's start, as in the solving capture.
                const trainingTab = page.getByRole("tab", {
                    name: text("Home.PuzzleTraining"),
                    exact: true,
                });
                await trainingTab.evaluate((tab) => {
                    tab.closest('[role="tablist"]')?.scrollTo({
                        left: 0,
                        behavior: "instant",
                    });
                });
                expect(
                    await trainingTab.evaluate(
                        (tab) => tab.closest('[role="tablist"]')?.scrollLeft,
                    ),
                ).toBe(0);
                await panel
                    .getByRole("button", { name: text("Training.SubmitSolution"), exact: true })
                    .click();
                await expect(
                    panel.getByText(text("Training.Incorrect"), { exact: true }),
                ).toBeVisible();
                await expect(
                    page.locator("[data-training-tree]").getByRole("heading", {
                        name: text("Training.VariationTree"),
                        exact: true,
                    }),
                ).toBeVisible();
                // At 200% text the card grows to its header, result, moves and step buttons and
                // the column scrolls: a clipped card hides them from the wheel (f-20261219-05).
                const clipped = await page.locator("[data-training-tree]").evaluate((card) => {
                    const box = card.getBoundingClientRect();
                    const rows = card
                        .querySelector("[data-notation-rows]")!
                        .closest(".mantine-ScrollArea-root")!;
                    return {
                        clientHeight: card.clientHeight,
                        scrollHeight: card.scrollHeight,
                        movesHeight: rows.getBoundingClientRect().height,
                        rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
                        stepsOutside: [...card.querySelectorAll("button[aria-label]")]
                            .map((button) => button.getBoundingClientRect())
                            .filter((rect) => rect.bottom > box.bottom + 1).length,
                    };
                });
                expect(clipped.scrollHeight, JSON.stringify(clipped)).toBeLessThanOrEqual(
                    clipped.clientHeight + 1,
                );
                expect(clipped.stepsOutside, JSON.stringify(clipped)).toBe(0);
                // The list keeps its readable floor of 5rem, less its frame.
                expect(clipped.movesHeight, JSON.stringify(clipped)).toBeGreaterThanOrEqual(
                    4.5 * clipped.rem,
                );
                await expect(
                    page.locator("[data-training-tree]").getByRole("button", {
                        name: text("Training.LastPosition"),
                        exact: true,
                    }),
                ).toBeVisible();
                // Solution marks as on chessriddle.com, never "!" or "?" NAGs: the moves before
                // the mistake are correct, the mistake is wrong and its correction a solution move.
                const solutionMark = (mark: string) =>
                    page.locator(`[data-training-tree] [data-notation-solution-mark="${mark}"]`);
                await expect(
                    page.locator("[data-training-tree]").getByRole("button", {
                        name: new RegExp(`^[N♘]f6 ${text("Notation.SolutionMark.Incorrect")}$`),
                    }),
                ).toBeVisible();
                await expect(solutionMark("incorrect")).toHaveCount(1);
                await expect(solutionMark("correction")).toHaveText(
                    new RegExp(`^[N♘]c6 ${text("Notation.SolutionMark.Solution")}$`),
                );
                // The 2.Nf3 Nc6 branch was not checked before the mistake, so it carries no mark.
                await expectBlackMoveOfRow(notation, /^[N♘]c6$/, "2");
                await expect(solutionMark("correct")).toHaveCount(2);
                // Only the move the solver should have entered shows; the stored line stays out.
                await expect(solutionMark("revealed")).toHaveCount(0);
                await expect(notation.getByRole("button", { name: /^[B♗]b5/ })).toHaveCount(0);
                await expect(page.locator("[data-training-tree]")).not.toContainText(/[!?]/);
                // The website's sentence on why the answer is wrong.
                await expect(panel.locator("[data-training-feedback]")).toHaveText(
                    text("Training.Feedback.OpponentDefenseWeak").replace(
                        "{{moves}}",
                        await solutionMark("incorrect").evaluate(
                            (cell) => cell.querySelector("span")?.firstChild?.textContent ?? "",
                        ),
                    ),
                );
                const ring = (mark: string) =>
                    solutionMark(mark).evaluate((cell) => getComputedStyle(cell).boxShadow);
                // Each mark is a chip around its own move, never a fill across the table cell, and
                // the side line has no surface that would cut through them.
                const chips = await page
                    .locator("[data-training-tree] td [data-notation-solution-mark]")
                    .evaluateAll((cells) =>
                        cells.map((cell) => {
                            const row = cell.closest("tr")!.getBoundingClientRect();
                            const chip = cell.getBoundingClientRect();
                            return {
                                share: chip.width / cell.closest("td")!.clientWidth,
                                grow: getComputedStyle(cell).flexGrow,
                                gap: Math.min(chip.top - row.top, row.bottom - chip.bottom),
                                radius: getComputedStyle(cell).borderRadius,
                            };
                        }),
                    );
                expect(chips.length).toBeGreaterThan(0);
                for (const chip of chips) {
                    expect(chip.grow).toBe("0");
                    // A narrow or enlarged cell is hardly wider than its move.
                    if (layout === "desktop") expect(chip.share).toBeLessThan(0.6);
                    expect(chip.gap).toBeGreaterThanOrEqual(1.5);
                    expect(chip.radius).toBe("4px");
                }
                expect(
                    await sideLine.evaluate((row) => {
                        const { backgroundColor, boxShadow } = getComputedStyle(row);
                        return { backgroundColor, boxShadow };
                    }),
                ).toEqual({ backgroundColor: "rgba(0, 0, 0, 0)", boxShadow: "none" });
                await expectEntranceInBlackColumn();
                // A current accepted move is solid gold.
                await solutionMark("correct").first().click();
                expect(
                    await solutionMark("correct")
                        .first()
                        .evaluate((cell) => {
                            const { backgroundColor, color, boxShadow } = getComputedStyle(cell);
                            return { backgroundColor, color, boxShadow };
                        }),
                ).toEqual({
                    backgroundColor: await resolvedColor(page, "var(--cf-primary)"),
                    color: await resolvedColor(page, "var(--cf-primary-foreground)"),
                    boxShadow: "none",
                });
                // A current wrong move keeps its own hue instead of the gold, as does the correction.
                await solutionMark("incorrect").click();
                expect(await ring("incorrect")).toContain(
                    await resolvedColor(page, "var(--cf-move-incorrect)"),
                );
                await solutionMark("correction").click();
                expect(await ring("correction")).toContain(
                    await resolvedColor(page, "var(--cf-move-correct)"),
                );
                await page
                    .getByRole("button", { name: text("Training.FirstPosition"), exact: true })
                    .click();
                await page
                    .getByRole("button", { name: text("Training.NextPosition"), exact: true })
                    .click();
                await expect(page.locator("#left piece.black.pawn")).toHaveCount(8);
                await assertNoHorizontalOverflow();
                const overlappingSummaryValues = await panel
                    .locator("[data-training-topbar]")
                    .evaluate((summary) => {
                        const rects = [...summary.children]
                            .filter((element) => !element.hasAttribute("data-training-filters"))
                            .map((element) => element.getBoundingClientRect());
                        return rects.some((rect, index) =>
                            rects
                                .slice(index + 1)
                                .some(
                                    (other) =>
                                        rect.left < other.right &&
                                        rect.right > other.left &&
                                        rect.top < other.bottom &&
                                        rect.bottom > other.top,
                                ),
                        );
                    });
                expect(overlappingSummaryValues).toBe(false);
                if (layout === "desktop") {
                    const next = (await panel
                        .getByRole("button", { name: text("Training.Next"), exact: true })
                        .boundingBox())!;
                    const bounds = (await panel.boundingBox())!;
                    // The card keeps its readable list, so the short column may scroll; the dock
                    // stays at its foot with Next in view (f-20261219-05).
                    expect(next.y).toBeGreaterThanOrEqual(bounds.y);
                    expect(next.y + next.height).toBeLessThan(bounds.y + bounds.height);
                }
                // Clicking the marks scrolled the areas around the list too, by an amount that depends
                // on how far the list's own page turn had come. Only the list's offset is the app's.
                await page.locator("[data-training-tree]").evaluate((tree) => {
                    const list = tree.querySelector("[data-notation-rows]")!;
                    const viewport = list.closest(".mantine-ScrollArea-viewport")!;
                    for (
                        let area = viewport.parentElement;
                        area && area !== document.body;
                        area = area.parentElement
                    ) {
                        area.scrollTop = 0;
                    }
                    viewport.scrollIntoView({ block: "center", behavior: "instant" });
                });
                await captureTraining(page, page, `${locale}-${layout}-verdict.png`);
                const storedTree = await page.evaluate(
                    (id) => sessionStorage.getItem(id),
                    owner.value,
                );
                const tree = storedTree ? deserializeStorageValue(storedTree) : null;
                expect(JSON.stringify(tree)).not.toContain("correctVariation");
                expect(JSON.stringify(tree)).not.toContain("decisionFen");
                expect(owner).toMatchObject({ type: "puzzles", puzzleSource: "chessriddle" });
                const sent = await page.evaluate(() =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter((call) => call.command === "chessriddle_training_submit"),
                );
                expect(sent).toHaveLength(1);
                expect(sent[0].args).toMatchObject({
                    request: {
                        tree: {
                            move: "e7e5",
                            children: [
                                { move: "g1f3", children: [{ move: "b8c6", children: [] }] },
                                { move: "f1c4", children: [{ move: "g8f6", children: [] }] },
                            ],
                        },
                        solutionShown: false,
                    },
                });
                await preserveStorageForReload(page);
                await expect(
                    page.locator("[data-training-panel]").getByRole("button", {
                        name: text("Training.SubmitSolution"),
                        exact: true,
                    }),
                ).toBeDisabled();
                await closeSelectedWorkspaceTab(page);
                await expect(page.locator("[data-training-panel]")).toHaveCount(0);
            });
        }

        test("states and recovery at narrow width and enlarged fonts", async ({
            page,
            mockScenario,
            assertNoHorizontalOverflow,
        }) => {
            test.setTimeout(120_000);
            await page.setViewportSize({ width: 320, height: 900 });
            await page.addInitScript(() => localStorage.setItem("font-size", "200"));
            await mockScenario({
                commands: {
                    ...commands,
                    chessriddle_training_next: { result: puzzle, delay: 1200 },
                },
            });
            await page.goto("/");
            await page
                .locator("[data-home-actions]")
                .getByRole("button", { name: text("Home.Card.Puzzle.Title"), exact: true })
                .click();
            const panel = page.locator("[data-training-panel]");
            await expect(panel.getByText(text("Training.Loading"), { exact: true })).toBeVisible();
            await expect(
                panel.getByRole("button", { name: text("Training.ShowSolution"), exact: true }),
            ).toBeVisible();
            await assertControlLabelsFit(panel);
            const shortPuzzle = { ...puzzle, solutionPlyCount: 1 };
            await page.evaluate((commands) => window.__E2E_TAURI__.configure({ commands }), {
                ...commands,
                chessriddle_training_next: { result: shortPuzzle },
                chessriddle_training_submit: {
                    outcomes: [
                        {
                            result: tooShortVerdict,
                        },
                        {
                            result: {
                                ...verdict,
                                isCorrect: false,
                                ratingChange: -8,
                                feedback: { code: "incorrect" },
                            },
                        },
                    ],
                },
            });
            await chooseTrainingMode(page, text("Training.Tactics"));
            const board = page.locator("#left cg-board");
            await playOrientedBoardMove(page, board, "e7", "e5");
            await panel
                .getByRole("button", { name: text("Training.SubmitSolution"), exact: true })
                .click();
            await expect(panel.getByText(text("Training.TooShort"))).toBeVisible();
            await captureTraining(page, panel, `${locale}-too-short.png`);
            await playOrientedBoardMove(page, board, "g1", "f3");
            await playOrientedBoardMove(page, board, "b8", "c6");
            await panel
                .getByRole("button", { name: text("Training.SubmitSolution"), exact: true })
                .click();
            await expect(
                panel.getByText(text("Training.Incorrect"), { exact: true }),
            ).toBeVisible();
            const submissions = await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter((call) => call.command === "chessriddle_training_submit")
                    .map((call) => (call.args as { request: { idempotencyKey: string } }).request),
            );
            expect(submissions[0].idempotencyKey).not.toBe(submissions[1].idempotencyKey);

            const errors: [AccountError, keyof typeof en.translation][] = [
                ["notConnected", "Training.ConnectPrompt"],
                ["invalidGrant", "Training.ConnectPrompt"],
                ["authentication", "Training.ConnectPrompt"],
                ["dailyLimit", "Training.Error.DailyLimit"],
                ["updateRequired", "Training.Error.UpdateRequired"],
                ["rateLimited", "Training.Error.RateLimited"],
                ["engineTimeout", "Training.Error.EngineTimeout"],
                ["evaluationPending", "Training.Error.EvaluationPending"],
                ["evaluationUnverifiable", "Training.Error.EvaluationUnverifiable"],
                ["engineBusy", "Training.Error.EngineBusy"],
                ["engineUnavailable", "Training.Error.EngineUnavailable"],
                ["network", "Training.Error.Network"],
                ["server", "Training.Error.Server"],
                ["submissionInProgress", "Training.Error.SubmissionInProgress"],
            ];
            for (const [error, key] of errors) {
                await page.evaluate(
                    ({ commands, puzzle, error }) =>
                        window.__E2E_TAURI__.configure({
                            commands: {
                                ...commands,
                                chessriddle_training_next: {
                                    result: { ...puzzle, source: "mistakes" },
                                },
                                chessriddle_training_submit: { error },
                            },
                        }),
                    { commands, puzzle, error },
                );
                // The sign-in prompt's own button: in German it is called the same as Retry.
                const tryAgain = panel
                    .locator("[data-training-secondary-actions]")
                    .getByRole("button", { name: text("Training.TryAgain"), exact: true });
                if (await tryAgain.count()) await tryAgain.click();
                else await chooseTrainingMode(page, /^(Mistakes|Fehler)/);
                await panel
                    .getByRole("button", { name: text("Training.ShowSolution"), exact: true })
                    .click();
                await expect(panel.getByText(text(key), { exact: true })).toBeVisible();
                await expect(
                    panel.getByRole("button", {
                        name: text("Training.SubmitSolution"),
                        exact: true,
                    }),
                ).toHaveCount(0);
                await assertControlLabelsFit(panel);
                if (
                    [
                        "engineBusy",
                        "engineUnavailable",
                        "network",
                        "server",
                        "rateLimited",
                        "submissionInProgress",
                    ].includes(error)
                ) {
                    await page.evaluate(
                        ({ commands, verdict }) =>
                            window.__E2E_TAURI__.configure({
                                commands: {
                                    ...commands,
                                    chessriddle_training_submit: {
                                        result: { ...verdict, rated: false, ratingPending: true },
                                    },
                                },
                            }),
                        { commands, verdict },
                    );
                    const before = await page.evaluate(
                        () =>
                            window.__E2E_TAURI__
                                .invocations()
                                .filter((call) => call.command === "chessriddle_training_submit")
                                .at(-1)?.args,
                    );
                    await panel
                        .getByRole("button", { name: text("Training.Retry"), exact: true })
                        .click();
                    await expect(panel.getByText(text("Training.Unrated"))).toBeVisible();
                    await expect(panel.getByText(text("Training.RatingPending"))).toBeVisible();
                    const after = await page.evaluate(
                        () =>
                            window.__E2E_TAURI__
                                .invocations()
                                .filter((call) => call.command === "chessriddle_training_submit")
                                .at(-1)?.args,
                    );
                    expect(after).toEqual(before);
                } else if (
                    ["engineTimeout", "evaluationPending", "evaluationUnverifiable"].includes(error)
                ) {
                    await expect(
                        panel.getByRole("button", { name: text("Training.Retry"), exact: true }),
                    ).toHaveCount(error === "engineTimeout" ? 1 : 0);
                    // Waiting for the website is a status, not a failure.
                    await expect(
                        panel.getByRole("alert").filter({ hasText: text(key) }),
                    ).toHaveCount(error === "evaluationPending" ? 0 : 1);
                    await expect(
                        panel.getByRole("status").filter({ hasText: text(key) }),
                    ).toHaveCount(error === "evaluationPending" ? 1 : 0);
                    const name = error.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
                    await captureTraining(page, panel, `${locale}-${name}.png`);
                    await page.evaluate(
                        (commands) => window.__E2E_TAURI__.configure({ commands }),
                        commands,
                    );
                    await panel
                        .getByRole("button", { name: text("Training.Next"), exact: true })
                        .click();
                    const next = await page.evaluate(
                        () =>
                            window.__E2E_TAURI__
                                .invocations()
                                .filter((call) => call.command === "chessriddle_training_next")
                                .at(-1)?.args,
                    );
                    expect(next).toMatchObject({
                        request: { source: "mistakes", excludeIds: [puzzle.id] },
                    });
                } else if (error === "dailyLimit") {
                    await expect(
                        panel.getByRole("button", { name: text("Training.Retry"), exact: true }),
                    ).toBeVisible();
                    await captureTraining(page, panel, `${locale}-daily-limit.png`);
                    await panel
                        .getByRole("button", { name: text("Training.Upgrade"), exact: true })
                        .click();
                    const upgrade = await page.evaluate(() =>
                        window.__E2E_TAURI__
                            .invocations()
                            .filter((call) => call.command === "chessriddle_open_page"),
                    );
                    expect(upgrade).toHaveLength(1);
                    expect(upgrade[0].args).toEqual({ page: { page: "upgrade" } });
                } else if (error === "notConnected") {
                    await expect(
                        panel.getByRole("button", {
                            name: text("Home.ChessRiddle.Connect"),
                            exact: true,
                        }),
                    ).toBeVisible();
                    await panel.evaluate((node) => {
                        node.scrollTop = 0;
                    });
                    await captureTraining(page, panel, `${locale}-not-connected.png`, false);
                    expect(await panel.evaluate((node) => node.scrollTop)).toBe(0);
                }
                await assertNoHorizontalOverflow();
            }
            await page.evaluate(
                (commands) =>
                    window.__E2E_TAURI__.configure({
                        commands: { ...commands, chessriddle_training_next: { result: null } },
                    }),
                commands,
            );
            await chooseTrainingMode(page, /^(Mistakes|Fehler)/);
            await expect(panel.getByText(text("Training.NoMistakes"))).toBeVisible();
        });
    });
}

test("the bin beside the last move of the line deletes it, while solving only", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: connectedCommands });
    await page.goto("/");
    await page.getByRole("button", { name: "Puzzles", exact: true }).click();
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left cg-board");
    const tree = page.locator("[data-training-tree]");
    const bin = tree.getByRole("button", { name: en.translation["Menu.DeleteMove"] });
    const binMove = bin.locator("..").getByRole("button").first();
    await expect(bin).toHaveCount(0);
    await playOrientedBoardMove(page, board, "e7", "e5");
    await playOrientedBoardMove(page, board, "g1", "f3");
    // One bin, on the end of the line, also while the cursor is further back.
    await expect(bin).toHaveCount(1);
    await expect(binMove).toHaveText(/^[N♘]f3$/);
    await panel
        .getByRole("button", { name: en.translation["Training.PreviousPosition"], exact: true })
        .click();
    await expect(binMove).toHaveText(/^[N♘]f3$/);
    await bin.click();
    await expect(tree.getByRole("button", { name: /^[N♘]f3$/ })).toHaveCount(0);
    await expect(binMove).toHaveText("e5");
    await playOrientedBoardMove(page, board, "g1", "f3");
    await panel.getByRole("button", { name: "Show solution", exact: true }).click();
    await expect(page.locator("#bottomRight [data-training-engine]")).toBeVisible();
    await expect(bin).toHaveCount(0);
});

for (const scale of [100, 200]) {
    test(`move numbers of two and three digits fit their column on one line, font ${scale}`, async ({
        page,
        mockScenario,
    }, testInfo) => {
        await page.addInitScript((size) => localStorage.setItem("font-size", String(size)), scale);
        await mockScenario({
            commands: {
                ...connectedCommands,
                chessriddle_training_next: {
                    result: {
                        ...puzzle,
                        preEntranceFen: "3kn1R1/8/1P1r4/2K5/2P5/8/8/8 b - - 0 98",
                        entranceMove: "d8d7",
                        decisionFen: "4n1R1/3k4/1P1r4/2K5/2P5/8/8/8 w - - 1 99",
                        sideToMove: "white",
                    },
                },
            },
        });
        await page.goto("/");
        await page.getByRole("button", { name: "Puzzles", exact: true }).click();
        const board = page.locator("#left cg-board");
        await playOrientedBoardMove(page, board, "g8", "e8");
        await playOrientedBoardMove(page, board, "d7", "e8");
        await playOrientedBoardMove(page, board, "c5", "d6");
        const tree = page.locator("[data-training-tree]");
        // The Start row's number and the table's, which share one column.
        const numbers = tree.locator(
            "[data-training-entrance] > span:first-child, [data-notation-table] td:first-child",
        );
        await expect(numbers).toHaveText(["98", "99", "100"]);
        await waitForFontsSettled(page);
        const layout = await numbers.evaluateAll((cells) =>
            cells.map((cell) => {
                const range = document.createRange();
                range.selectNodeContents(cell);
                const text = range.getBoundingClientRect();
                const box = cell.getBoundingClientRect();
                const style = getComputedStyle(cell);
                return {
                    lines: range.getClientRects().length,
                    // Within the padding too: a number that fits only by running into it is off centre.
                    fits:
                        text.left >= box.left + parseFloat(style.paddingLeft) &&
                        text.right <= box.right - parseFloat(style.paddingRight),
                };
            }),
        );
        expect(layout).toEqual(Array(3).fill({ lines: 1, fits: true }));
        await tree.screenshot({ path: testInfo.outputPath(`late-move-numbers-${scale}.png`) });
    });
}

test("a hint marks the piece to move, and Show solution reveals the stored line", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() =>
        localStorage.setItem("board-animation-speed", JSON.stringify("off")),
    );
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_hint: {
                outcomes: [{ result: "g1" }, { result: null }, { error: "rateLimited" }],
            },
            chessriddle_training_submit: {
                result: {
                    ...verdict,
                    isCorrect: false,
                    rated: false,
                    ratingChange: 0,
                    correctVariation: ["e7e5", "g1f3", "b8c6", "f1b5"],
                },
            },
        },
    });
    await page.goto("/");
    await page
        .locator("[data-home-actions]")
        .getByRole("button", { name: en.translation["Home.Card.Puzzle.Title"], exact: true })
        .click();
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left cg-board");
    await expect(panel.getByText(en.translation["Training.BlackToMove"])).toBeVisible();
    await playOrientedBoardMove(page, board, "e7", "e5");
    const hint = panel.getByRole("button", { name: en.translation["Training.Hint"], exact: true });
    await hint.click();
    await expect(panel.locator("[data-training-hint-used]")).toHaveText(
        en.translation["Training.HintUsed"],
    );
    const calls = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => call.command === "chessriddle_training_hint"),
    );
    expect(calls.map((call) => call.args)).toEqual([
        { request: { puzzleId: 1, decisionFen: puzzle.decisionFen, moves: ["e7e5"] } },
    ]);
    const squareMark = page.locator("#left svg.cg-shapes rect.cg-square-mark");
    await expect(squareMark).toHaveCount(1);
    await captureTraining(page, page, "en-US-desktop-hint.png");
    // The hint belongs to its position: a move takes it off the board.
    await playOrientedBoardMove(page, board, "g1", "f3");
    await expect(squareMark).toHaveCount(0);
    // A position without a hint says so; a refused hint shows its error and the puzzle goes on.
    await hint.click();
    await expect(panel.locator("[data-training-no-hint]")).toHaveText(
        en.translation["Training.NoHint"],
    );
    await expect(squareMark).toHaveCount(0);
    await hint.click();
    await expect(panel.locator("[data-training-no-hint]")).toHaveCount(0);
    await expect(panel.getByRole("alert")).toBeVisible();
    await expect(panel.locator("[data-training-hint-used]")).toBeVisible();
    await panel
        .getByRole("button", { name: en.translation["Training.ShowSolution"], exact: true })
        .click();
    await expect(
        panel.getByText(en.translation["Training.Incorrect"], { exact: true }),
    ).toBeVisible();
    const revealed = page.locator('[data-training-tree] [data-notation-solution-mark="revealed"]');
    await expect(revealed).toHaveCount(2);
    await expect(revealed.last()).toHaveText(
        new RegExp(`^[B♗]b5 ${en.translation["Notation.SolutionMark.Solution"]}$`),
    );
    // A current revealed move keeps the quiet gold fill and its success ring.
    await revealed.last().click();
    const look = await revealed.last().evaluate((cell) => {
        const { backgroundColor, boxShadow } = getComputedStyle(cell);
        return { backgroundColor, boxShadow };
    });
    expect(look.backgroundColor).toBe(await resolvedColor(page, CURRENT_MOVE_FILL));
    expect(look.boxShadow).toContain(await resolvedColor(page, "var(--cf-move-correct)"));
    await expect(panel.locator("[data-training-hint-used]")).toHaveCount(0);
    await expect(squareMark).toHaveCount(0);
});

const positionalPuzzle: TrainingPuzzle = {
    ...puzzle,
    id: 2,
    puzzleRating: 1610,
    solutionPlyCount: 1,
    kind: "positional",
};
const maskedPuzzle: TrainingPuzzle = {
    ...positionalPuzzle,
    puzzleRating: null,
    solutionPlyCount: 0,
    kind: null,
};

async function openTraining(page: Page) {
    await page.goto("/");
    await page
        .locator("[data-home-actions]")
        .getByRole("button", { name: en.translation["Home.Card.Puzzle.Title"], exact: true })
        .click();
    await expect(
        page.locator("[data-training-panel]").getByText(en.translation["Training.BlackToMove"]),
    ).toBeVisible();
}

test("Positional takes one move and is submitted as a positional puzzle", async ({
    page,
    mockScenario,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_next: {
                outcomes: [{ result: puzzle }, { result: positionalPuzzle }],
            },
            chessriddle_training_submit: {
                result: { ...verdict, puzzleRating: 1610, correctVariation: ["e7e5"] },
            },
        },
    });
    await openTraining(page);
    await chooseTrainingMode(page, en.translation["Training.Positional"]);
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left cg-board");
    await expect(page.locator("[data-training-mode]")).toContainText(
        en.translation["Training.Positional"],
    );
    await playOrientedBoardMove(page, board, "e7", "e5");
    await playOrientedBoardMove(page, board, "g1", "f3");
    await expect(panel.getByText(en.translation["Training.OneDecisionMove"])).toBeVisible();
    await panel
        .getByRole("button", { name: en.translation["Training.SubmitSolution"], exact: true })
        .click();
    await expect(panel.locator("[data-training-verdict]")).toBeVisible();
    const calls = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) =>
                ["chessriddle_training_next", "chessriddle_training_submit"].includes(call.command),
            ),
    );
    expect(calls.map((call) => call.args)).toEqual([
        { request: expect.objectContaining({ mode: "tactic" }) },
        {
            request: expect.objectContaining({
                mode: "positional",
                motif: null,
                positionalPercentage: null,
            }),
        },
        {
            request: expect.objectContaining({
                kind: "positional",
                classifiedAs: null,
                tree: { move: "e7e5", children: [] },
            }),
        },
    ]);
});

for (const [name, width, height, scale] of [
    ["a short window", 1440, 500, 100],
    ["a narrow window at 200% text", 320, 900, 200],
] as const)
    test(`the type answers stay whole and in reach in ${name}`, async ({ page, mockScenario }) => {
        await page.setViewportSize({ width, height });
        await page.addInitScript((size) => localStorage.setItem("font-size", String(size)), scale);
        await mockScenario({
            commands: {
                ...connectedCommands,
                chessriddle_training_next: {
                    outcomes: [{ result: puzzle }, { result: maskedPuzzle }],
                },
            },
        });
        await openTraining(page);
        await chooseTrainingMode(page, en.translation["Training.Mixed"]);
        const tree = page.locator("[data-training-tree]");
        const answers = tree.locator("[data-training-classify-choice]");
        await expect(answers).toHaveCount(2);
        await assertControlLabelsFit(tree);
        const submit = page
            .locator("[data-training-actions]")
            .getByRole("button", { name: en.translation["Training.SubmitSolution"] });
        await expect(submit).toBeDisabled();
        // Beside the board the dock sticks to the column's end; below it the whole page scrolls.
        if (width > 320) await expect(submit).toBeInViewport({ ratio: 1 });
        const question = tree.getByText(en.translation["Training.Classify.Prompt"]);
        for (const type of ["tactic", "positional"]) {
            const answer = tree.locator(`[data-training-classify-choice="${type}"]`);
            await answer.evaluate((node) => node.scrollIntoView({ block: "center" }));
            const cut = await answer.evaluate((node) => {
                const rect = node.getBoundingClientRect();
                const card = node.closest("[data-training-tree]")!;
                const cardContent = node.closest("[data-training-classify]")!.parentElement!;
                const dockTop = document
                    .querySelector("[data-training-actions]")!
                    .getBoundingClientRect().top;
                return {
                    // The card grows to its content, so only the column scrolls.
                    byCard: card.scrollHeight - card.clientHeight,
                    byContent: cardContent.scrollHeight - cardContent.clientHeight,
                    // The sticky dock never covers an answer that is scrolled to.
                    byDock: rect.bottom - dockTop,
                };
            });
            for (const [edge, pixels] of Object.entries(cut))
                expect(pixels, `${type} cut ${edge}: ${JSON.stringify(cut)}`).toBeLessThanOrEqual(
                    1,
                );
            await expect(answer).toBeInViewport({ ratio: 1 });
        }
        const [text, first] = [await question.boundingBox(), await answers.first().boundingBox()];
        expect(first!.y).toBeGreaterThanOrEqual(text!.y + text!.height);
        // Aligned with the question's text where the column is wide enough.
        if (width > 320) expect(Math.abs(first!.x - text!.x)).toBeLessThanOrEqual(1);
    });

test("Mixed asks for the puzzle type before the first move", async ({ page, mockScenario }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_training_next: { outcomes: [{ result: puzzle }, { result: maskedPuzzle }] },
            chessriddle_training_classify: {
                result: {
                    classifiedAs: "tactic",
                    resolvedType: "positional",
                    correct: false,
                    puzzle: positionalPuzzle,
                },
            },
        },
    });
    await openTraining(page);
    await chooseTrainingMode(page, en.translation["Training.Mixed"]);
    const panel = page.locator("[data-training-panel]");
    const tree = page.locator("[data-training-tree]");
    await expect(tree.locator("[data-training-classify]")).toContainText(
        en.translation["Training.Classify.Question"],
    );
    await expect(
        panel.getByRole("button", { name: en.translation["Training.Hint"], exact: true }),
    ).toHaveCount(0);
    await captureTraining(page, page, "en-US-desktop-mixed-classify.png");
    await playOrientedBoardMove(page, page.locator("#left cg-board"), "e7", "e5");
    await expect(panel.getByText(en.translation["Training.ClassifyFirst"])).toBeVisible();
    await tree.locator('[data-training-classify-choice="tactic"]').click();
    await expect(tree.locator('[data-training-classification="wrong"]')).toContainText(
        en.translation["Training.Classify.WrongPositional"],
    );
    await expect(
        panel.getByRole("button", { name: en.translation["Training.Hint"], exact: true }),
    ).toBeVisible();
    await captureTraining(page, page, "en-US-desktop-mixed-wrong-guess.png");
    const calls = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) =>
                ["chessriddle_training_next", "chessriddle_training_classify"].includes(
                    call.command,
                ),
            ),
    );
    expect(calls.map((call) => call.args)).toEqual([
        { request: expect.objectContaining({ mode: "tactic" }) },
        {
            request: expect.objectContaining({
                mode: "mixed",
                motif: null,
                positionalPercentage: 50,
            }),
        },
        { request: { puzzleId: 2, decisionFen: puzzle.decisionFen, guess: "tactic" } },
    ]);
});

for (const layout of ["desktop", "window"] as const) {
    test(`${layout}: "What happened?" keeps a note about a wrong puzzle for the Coach`, async ({
        page,
        mockScenario,
        assertAccessible,
        assertNoHorizontalOverflow,
    }) => {
        await page.setViewportSize(
            layout === "desktop" ? { width: 1440, height: 900 } : { width: 800, height: 648 },
        );
        await mockScenario({
            commands: {
                ...connectedCommands,
                coach_available: { result: true },
                coach_connection_handles: { result: ["conn-1"] },
                coach_practice_session_append: {
                    result: { stored: 1, cut: false, lastNumber: 1 },
                },
                coach_practice_attempt_note: { result: null },
                coach_practice_attempt_note_read: { result: null },
                notebook_list_mistake_categories: {
                    result: [
                        { id: "c1", name: "Calculation error", sortOrder: 0 },
                        { id: "c2", name: "Opponent's candidate move missed", sortOrder: 1 },
                    ],
                },
                chessriddle_training_submit: {
                    result: {
                        ...verdict,
                        isCorrect: false,
                        ratingChange: -8,
                        playerRating: 1492,
                        feedback: { code: "opponentDefenseWeak", sans: ["Nf3"] },
                        incorrectMove: "g1f3",
                        correctMove: "f1c4",
                        incorrectMovePath: [0],
                    },
                },
            },
        });
        await openTraining(page);
        const panel = page.locator("[data-training-panel]");
        const board = page.locator("#left cg-board");
        for (const [from, to] of [
            ["e7", "e5"],
            ["g1", "f3"],
            ["b8", "c6"],
        ] as const)
            await playOrientedBoardMove(page, board, from, to);
        await expect(panel.locator("[data-training-note]")).toHaveCount(0);
        await panel
            .getByRole("button", { name: en.translation["Training.SubmitSolution"], exact: true })
            .click();
        const open = panel.getByRole("button", { name: "What happened?", exact: true });
        // In the smallest window the column scrolls, the Coach's buttons at its end.
        await open.scrollIntoViewIfNeeded();
        // The column scrolls to a whole pixel while its content may end a fraction lower, so the
        // button may lie up to a pixel past the column's foot and still shows whole.
        const [button, column] = await Promise.all([open.boundingBox(), panel.boundingBox()]);
        expect(button!.y).toBeGreaterThanOrEqual(column!.y);
        expect(button!.y + button!.height).toBeLessThanOrEqual(column!.y + column!.height + 1);
        await page.mouse.move(1, 1);
        await waitForTransitionsSettled(page);
        await assertNoHorizontalOverflow();
        await assertAccessible();
        await expect(panel).toHaveScreenshot(`chessriddle-training-note-${layout}.png`, {
            stylePath: scrollbarFreeScreenshot,
        });
        await open.click();
        const dialog = page.getByRole("dialog", { name: "What happened?", exact: true });
        await dialog.getByLabel("Kind of mistake", { exact: true }).click();
        await page
            .getByRole("option", { name: "Opponent's candidate move missed", exact: true })
            .click();
        await dialog.getByLabel("In your own words", { exact: true }).fill("I only saw Nf3.");
        await waitForTransitionsSettled(page);
        await assertAccessible();
        await expect(dialog).toHaveScreenshot(`chessriddle-training-note-dialog-${layout}.png`);
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(
            panel.getByRole("button", { name: "Edit your note", exact: true }),
        ).toBeVisible();
        const [append, read, note] = await page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter((call) => call.command.startsWith("coach_practice"))
                .map((call) => call.args),
        );
        const { session } = append as { session: { id: string } };
        expect(read).toEqual({ session: session.id, attempt: 1 });
        expect(note).toEqual({
            session: session.id,
            attempt: 1,
            note: { category: "Opponent's candidate move missed", text: "I only saw Nf3." },
            base: { kind: "nothing" },
        });
    });
}

for (const layout of ["desktop", "window"] as const) {
    test(`${layout}: with the setting on, Enter after a wrong puzzle asks for the note first`, async ({
        page,
        mockScenario,
        assertAccessible,
        assertNoHorizontalOverflow,
    }) => {
        await page.setViewportSize(
            layout === "desktop" ? { width: 1440, height: 900 } : { width: 800, height: 648 },
        );
        await mockScenario({
            commands: {
                ...connectedCommands,
                coach_available: { result: true },
                coach_connection_handles: { result: ["conn-1"] },
                coach_practice_session_append: { result: { stored: 1, cut: false, lastNumber: 1 } },
                coach_practice_attempt_note_read: { result: null },
                notebook_list_mistake_categories: {
                    result: [{ id: "c1", name: "Calculation error", sortOrder: 0 }],
                },
                chessriddle_training_submit: { result: { ...verdict, isCorrect: false } },
            },
        });
        await openTraining(page);
        const panel = page.locator("[data-training-panel]");
        await panel
            .getByRole("button", { name: en.translation["Training.Settings.Title"], exact: true })
            .click();
        const settings = page.getByRole("dialog", {
            name: en.translation["Training.Settings.Title"],
            exact: true,
        });
        const ask = settings.getByRole("switch", {
            name: "Ask what happened after a wrong puzzle",
        });
        await expect(ask).not.toBeChecked();
        await ask.check();
        await waitForTransitionsSettled(page);
        await assertAccessible();
        await assertNoHorizontalOverflow();
        await expect(settings).toHaveScreenshot(`chessriddle-training-ask-setting-${layout}.png`);
        await page.keyboard.press("Escape");
        await expect(settings).toBeHidden();
        await panel
            .getByRole("button", { name: en.translation["Training.ShowSolution"], exact: true })
            .click();
        await expect(
            panel.getByRole("button", { name: "What happened?", exact: true }),
        ).toBeVisible();
        const dialog = page.getByRole("dialog", { name: "What happened?", exact: true });
        // The verdict alone opens nothing over the solution.
        await expect(dialog).toBeHidden();
        const requests = () =>
            page.evaluate(
                () =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter((call) => call.command === "chessriddle_training_next").length,
            );
        const before = await requests();
        await page.keyboard.press("Enter");
        const words = dialog.getByLabel("In your own words", { exact: true });
        await expect(words).toBeFocused();
        await expect(words).toHaveValue("");
        await waitForTransitionsSettled(page);
        await assertAccessible();
        await expect(dialog).toHaveScreenshot(`chessriddle-training-asked-note-${layout}.png`);
        // Escape stays at the puzzle; Enter asks again and Skip goes on.
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        expect(await requests()).toBe(before);
        await page.keyboard.press("Enter");
        await dialog.getByRole("button", { name: "Skip", exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect.poll(requests).toBe(before + 1);
    });
}

test("a solved puzzle takes a note with the keyboard alone, then Enter goes on", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockScenario({
        commands: {
            ...connectedCommands,
            coach_available: { result: true },
            coach_connection_handles: { result: ["conn-1"] },
            coach_practice_session_append: { result: { stored: 1, cut: false, lastNumber: 1 } },
            coach_practice_attempt_note: { result: null },
            coach_practice_attempt_note_read: { result: null },
            chessriddle_training_submit: { result: verdict },
        },
    });
    await openTraining(page);
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left cg-board");
    for (const [from, to] of [
        ["e7", "e5"],
        ["g1", "f3"],
        ["b8", "c6"],
    ] as const)
        await playOrientedBoardMove(page, board, from, to);
    await panel
        .getByRole("button", { name: en.translation["Training.SubmitSolution"], exact: true })
        .click();
    const open = panel.getByRole("button", { name: "Add a note", exact: true });
    await expect(open).toBeVisible();
    await page.keyboard.press("?");
    const shortcuts = page.getByRole("dialog");
    await expect(
        shortcuts.getByText("Write a note about the judged puzzle; ctrl+Enter saves it", {
            exact: true,
        }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shortcuts).toBeHidden();
    await page.keyboard.press("n");
    const dialog = page.getByRole("dialog", { name: "Add a note", exact: true });
    const words = dialog.getByLabel("In your own words", { exact: true });
    await expect(words).toBeFocused();
    await expect(words).toHaveValue("");
    await page.keyboard.type("Only a guess.");
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(dialog).toHaveScreenshot("chessriddle-training-note-solved-dialog.png");
    await page.keyboard.press("Control+Enter");
    await expect(dialog).toBeHidden();
    await expect(panel.getByRole("button", { name: "Edit your note", exact: true })).toBeVisible();
    const called = (command: string) =>
        page.evaluate(
            (name) =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter((call) => call.command === name)
                    .map((call) => call.args),
            command,
        );
    expect(await called("coach_practice_attempt_note")).toEqual([
        expect.objectContaining({ attempt: 1, note: { category: null, text: "Only a guess." } }),
    ]);
    const before = (await called("chessriddle_training_next")).length;
    await page.keyboard.press("Enter");
    await expect
        .poll(async () => (await called("chessriddle_training_next")).length)
        .toBe(before + 1);
});

// ---- Pre-moves, Pieceless and Opening blunder ----

/** Opens ChessRiddle Training on `served`, in its own mode, with the website's still board. */
async function openOwnMode(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    served: TrainingPuzzle,
    mode: string,
    answer: Partial<TrainingVerdict>,
    values: Partial<TrainingSettings> = {},
    more: MockScenario["commands"] = {},
) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
        localStorage.setItem("board-animation-speed", JSON.stringify("off"));
    });
    const own = { ...settings, showMoves: false, ...values };
    await mockScenario({
        commands: {
            ...connectedCommands,
            chessriddle_account: {
                result: {
                    status: "connected",
                    account: {
                        handle: "account",
                        user_id: "user-account",
                        username: "Alex",
                        plan: "gold",
                        tactic_rating: 1500,
                        positional_rating: 1330,
                        visualization_rating: 1210,
                        evaluation_rating: 1430,
                    },
                    durability_uncertain: false,
                },
            },
            chessriddle_training_settings: { result: own },
            chessriddle_save_training_settings: {
                outcomes: [
                    { result: { ...own, preMoves: 2, pieces: 5, openingMoves: 7 } },
                    { result: { ...own, openingMoves: 7, showOpeningMoves: true } },
                ],
            },
            chessriddle_training_next: {
                outcomes: [{ result: puzzle }, { result: served }, { result: served }],
            },
            chessriddle_training_submit: { result: { ...verdict, ...answer } },
            chessriddle_training_hint: { result: "a7" },
            ...more,
        },
    });
    await openTraining(page);
    // A tactic has nothing to show under the training column before its verdict.
    await expect(page.locator("#bottomRight")).toBeHidden();
    await chooseTrainingMode(page, mode);
}
/** Opens one of the three visualization modes and its panel. */
async function openVisualization(...args: Parameters<typeof openOwnMode>) {
    const [page, , served] = args;
    await openOwnMode(...args);
    const card = page.locator("#bottomRight [data-training-visualization]");
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-training-visualization", served.kind!);
    await expect(page.locator("[data-training-rating]")).toContainText("1210");
    return {
        card,
        panel: page.locator("[data-training-panel]"),
        still: page.locator("#left cg-board:not([data-puzzle-input-layer] cg-board)"),
        input: page.locator("#left [data-puzzle-input-layer] cg-board"),
    };
}
/** Submits the entered line: the engine card takes the panel's place. */
async function submitVisualization(page: Page) {
    await page
        .locator("[data-training-panel]")
        .getByRole("button", { name: en.translation["Training.SubmitSolution"], exact: true })
        .click();
    await expect(page.locator("[data-training-verdict]")).toBeVisible();
    await expect(page.locator("[data-training-visualization]")).toHaveCount(0);
    await expect(page.locator("#bottomRight [data-training-engine]")).toBeVisible();
}
const submittedRequests = (page: Page) =>
    page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => call.command === "chessriddle_training_submit")
            .map((call) => call.args),
    );
const nextRequests = (page: Page) =>
    page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => call.command === "chessriddle_training_next")
            .map((call) => call.args),
    );

test("Pre-moves lists the announced moves over the position before them", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const { card, still, input } = await openVisualization(
        page,
        mockScenario,
        preMovesPuzzle,
        en.translation["Training.PreMoves"],
        { correctVariation: ["a7a6"] },
    );
    // The last three half-moves: 2.Nf3 Nc6 3.Bb5, so the knight still stands on g1.
    await expect(card.locator("[data-training-move-list]")).toHaveText("2.♘f3♘c63.♗b5");
    await expect(still.locator("piece")).toHaveCount(32);
    await expect(still.locator("square.last-move")).toHaveCount(2);
    await assertAccessible();
    await captureTraining(page, page, "en-US-desktop-pre-moves.png");
    await card.getByRole("textbox", { name: en.translation["Training.PreMovesCount"] }).click();
    await page.getByRole("option", { name: "2", exact: true }).click();
    await expect(card.locator("[data-training-move-list]")).toHaveText("2.…♘c63.♗b5");
    expect(await nextRequests(page)).toHaveLength(2);
    // The board does not show the position, so the hint names its square.
    await page
        .locator("[data-training-panel]")
        .getByRole("button", { name: en.translation["Training.Hint"], exact: true })
        .click();
    await expect(page.locator("[data-training-hint-square]")).toHaveText(
        "Hint: move the piece on a7.",
    );
    await playOrientedBoardMove(page, input, "a7", "a6");
    await expect(page.locator("[data-training-tree]")).toContainText("a6");
    await submitVisualization(page);
    expect(await submittedRequests(page)).toEqual([
        {
            request: expect.objectContaining({
                kind: "preMoves",
                decisionFen: preMovesPuzzle.decisionFen,
                tree: { move: "a7a6", children: [] },
                opening: null,
                rated: false,
            }),
        },
    ]);
});

test("Pieceless hides the pieces until they are shown, which costs the rating", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const { card, still, input, panel } = await openVisualization(
        page,
        mockScenario,
        piecelessPuzzle,
        en.translation["Training.Pieceless"],
        { correctVariation: ["b2b1q"] },
    );
    await expect(card.locator('[data-training-pieces="white"]')).toHaveText("♔e1, ♖a7");
    await expect(card.locator('[data-training-pieces="black"]')).toHaveText("♔e8, ♘c6, b2");
    await expect(still).toBeVisible();
    await expect(still.locator("piece")).toHaveCount(0);
    await assertAccessible();
    await captureTraining(page, page, "en-US-desktop-pieceless.png");
    // Another number of pieces is another puzzle.
    await card.getByRole("textbox", { name: en.translation["Training.PiecesCount"] }).click();
    await page.getByRole("option", { name: "5", exact: true }).click();
    await expect.poll(async () => (await nextRequests(page)).length).toBe(3);
    expect((await nextRequests(page)).at(-1)).toMatchObject({
        request: { mode: "pieceless", pieces: 5, openingMoves: null },
    });
    await expect(panel.getByRole("radio", { name: "Rated", exact: true })).toBeChecked();
    await card.getByRole("switch", { name: en.translation["Training.ShowPieces"] }).click();
    await expect(still.locator("piece")).toHaveCount(5);
    await expect(panel.getByRole("radio", { name: "Unrated", exact: true })).toBeChecked();
    await playOrientedBoardMove(page, input, "c6", "a7");
    await expect(page.locator("[data-training-tree]")).toContainText("♘xa7");
    await submitVisualization(page);
    expect(await submittedRequests(page)).toEqual([
        { request: expect.objectContaining({ kind: "pieceless", rated: false }) },
    ]);
});

test("the training keys work after a click on a switch or a menu", async ({
    page,
    mockScenario,
}) => {
    const text = en.translation;
    const { card, still, input } = await openVisualization(
        page,
        mockScenario,
        piecelessPuzzle,
        text["Training.Pieceless"],
        { correctVariation: ["b2b1q"] },
    );
    const board = page.getByRole("group", { name: /^Chessboard, / });
    const count = card.getByRole("textbox", { name: text["Training.PiecesCount"] });
    // An open list keeps the keyboard, a closed one hands it to the board.
    const chosen = await count.inputValue();
    await count.click();
    const current = page.getByRole("option", { name: chosen, exact: true });
    await expect(current).toBeVisible();
    await expect(count).toBeFocused();
    await current.click();
    await expect(board).toBeFocused();
    // A list a click opened and a key closed does so too.
    await count.click();
    await page.keyboard.press("Escape");
    await expect(board).toBeFocused();
    // Reached with the keyboard, the menu stays the user's: the arrows walk it, Enter chooses.
    // The first Tab only says that the keyboard navigates now; the last one reaches the menu.
    await page.keyboard.press("Tab");
    await count.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(count).not.toBeFocused();
    await page.keyboard.press("Tab");
    await expect(count).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(current).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(count).not.toHaveValue(chosen);
    await expect(count).toBeFocused();
    await card.getByRole("switch", { name: text["Training.ShowPieces"] }).click();
    await expect(still.locator("piece")).toHaveCount(5);
    await expect(board).toBeFocused();
    await playOrientedBoardMove(page, input, "c6", "a7");
    await expect(page.locator("[data-training-tree]")).toContainText("♘xa7");
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-training-verdict]")).toBeVisible();
    expect(await submittedRequests(page)).toHaveLength(1);
});

test("Opening blunder wants the mistake first and then its refutation", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const { card, still, input, panel } = await openVisualization(
        page,
        mockScenario,
        openingBlunderPuzzle,
        en.translation["Training.OpeningBlunder"],
        {
            isCorrect: false,
            ratingChange: -9,
            playerRating: 1201,
            feedback: {
                code: "wrongPosition",
                actual: 2,
                selected: 3,
                moveNumber: 3,
                black: false,
                san: "Nxe5",
            },
            correctVariation: ["f3e5", "f6e5", "d1h5"],
            correctMove: "f3e5",
        },
    );
    await expect(card.locator("[data-training-move]")).toHaveCount(11);
    // No row may name the move that led to the position: it is the blunder.
    await expect(page.locator("[data-training-entrance]")).toHaveCount(0);
    // Another length is another puzzle.
    await card.getByRole("textbox", { name: en.translation["Training.OpeningLength"] }).click();
    await page.getByRole("option", { name: "7", exact: true }).click();
    await expect.poll(async () => (await nextRequests(page)).length).toBe(3);
    expect((await nextRequests(page)).at(-1)).toMatchObject({
        request: { mode: "openingBlunder", openingMoves: 7, pieces: null },
    });
    await playOrientedBoardMove(page, input, "e2", "e4");
    await expect(
        panel.getByText(en.translation["Training.SelectOpeningMove"], { exact: true }),
    ).toBeVisible();
    await card.locator('[data-training-move="4"]').click();
    await playOrientedBoardMove(page, input, "d2", "d4");
    // The submit button has just turned active and is still fading in.
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await captureTraining(page, page, "en-US-desktop-opening-blunder.png");
    // The board shows neither the opening nor the line.
    await expect(still.locator("square.last-move")).toHaveCount(0);
    // A move after another half-move replaces the line once that is confirmed.
    await card.locator('[data-training-move="6"]').click();
    await playOrientedBoardMove(page, input, "e1", "g1");
    const dialog = page.getByRole("dialog", {
        name: en.translation["Training.ReplaceLineTitle"],
    });
    await dialog
        .getByRole("button", { name: en.translation["Training.ReplaceLineAction"], exact: true })
        .click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("[data-training-tree]")).toContainText("O-O");
    await expect(page.locator("[data-training-tree]")).not.toContainText("d4");
    // The hint names the blunder.
    await panel.getByRole("button", { name: en.translation["Training.Hint"], exact: true }).click();
    await expect(panel.locator("[data-training-blunder-hint]")).toHaveText(
        "The blunder was: 2...f6",
    );
    // Shown on the board, the opening follows the list and the attempt is unrated.
    await card.getByRole("switch", { name: en.translation["Training.ShowOpeningMoves"] }).click();
    await expect(still.locator("square.last-move")).toHaveCount(2);
    await expect(panel.getByRole("radio", { name: "Unrated", exact: true })).toBeChecked();
    await submitVisualization(page);
    await expect(page.locator("[data-training-feedback]")).toHaveText(
        "Blunder was at move 2, not 3. Solution: 3.♘xe5",
    );
    await captureTraining(page, page, "en-US-desktop-opening-blunder-answer.png");
    expect(await submittedRequests(page)).toEqual([
        {
            request: expect.objectContaining({
                kind: "openingBlunder",
                tree: { move: "e1g1", children: [] },
                opening: { selectedPly: 6, solutionFen: openingBlunderPuzzle.decisionFen },
                rated: false,
            }),
        },
    ]);
});

test("one opening or variation can be chosen by name and by its moves", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const { card } = await openVisualization(
        page,
        mockScenario,
        openingBlunderPuzzle,
        en.translation["Training.OpeningBlunder"],
        {},
        {},
        {
            chessriddle_training_next: {
                outcomes: [
                    { result: puzzle },
                    ...Array.from({ length: 4 }, () => ({ result: openingBlunderPuzzle })),
                ],
            },
            get_opening_from_fens: { result: "Sicilian Defense: Najdorf Variation" },
        },
    );
    const text = en.translation;
    const trigger = card.locator("[data-training-opening]");
    const picker = page.getByRole("dialog", { name: text["Training.Opening.Label"] });
    const asked = async () => ((await nextRequests(page)).at(-1) as { request: unknown }).request;
    await expect(trigger).toHaveText(new RegExp(text["Training.Opening.All"]));
    await trigger.click();
    await expect(picker.getByRole("textbox")).toBeFocused();
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await captureTraining(page, page, "en-US-desktop-opening-filter.png");
    const sicilian = picker.getByRole("button", { name: /^Sicilian Defense/ });
    // The training's keys rest: "?" would show its shortcuts.
    await sicilian.press("?");
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await sicilian.press("Enter");
    await picker.getByRole("button", { name: /^Najdorf Variation 260/ }).press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(trigger).toHaveText(/Sicilian Defense: Najdorf Variation/);
    await expect.poll(asked).toMatchObject({
        opening: { opening: "sicilian-defense", variation: "najdorf-variation" },
    });
    await trigger.click();
    await picker.getByText(text["Training.Opening.ByMoves"], { exact: true }).click();
    const board = picker.locator("cg-board");
    await playBoardMove(page, board, "e2", "e4");
    await playBoardMove(page, board, "c7", "c5");
    await expect(picker.locator("[data-training-opening-moves]")).toHaveText("1.e4 c5");
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await captureTraining(page, page, "en-US-desktop-opening-filter-moves.png");
    await picker.getByRole("button", { name: /^Sicilian Defense 1,200/ }).click();
    await expect
        .poll(asked)
        .toMatchObject({ opening: { opening: "sicilian-defense", variation: null } });
    await trigger.click();
    await picker.getByRole("button", { name: text["Training.Opening.All"], exact: true }).click();
    await expect.poll(asked).toMatchObject({ opening: null });
});

test("with Show moves on, the board follows the opening and does not mark the blunder", async ({
    page,
    mockScenario,
}) => {
    const { card } = await openVisualization(
        page,
        mockScenario,
        openingBlunderPuzzle,
        en.translation["Training.OpeningBlunder"],
        {},
        { showMoves: true },
    );
    const board = page.locator("#left cg-board");
    await expect(board).toHaveCount(1);
    await expect(board.locator("piece")).toHaveCount(32);
    await expect(board.locator("square.last-move")).toHaveCount(0);
    await card.locator('[data-training-move="4"]').click();
    await expect(board.locator("square.last-move")).toHaveCount(2);
});

/** The announcements asked for: the ones spoken, and each next one, downloaded ahead. */
const spokenTexts = (page: Page) =>
    page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => call.command === "prepare_voice_clips")
            .map((call) => (call.args as { text: string }).text),
    );
const voiceCommands: MockScenario["commands"] = {
    // An announcement without a recording ends at once: these tests need no sound.
    get_sound_server_port: { result: 1 },
    prepare_voice_clips: { result: [] },
    chessriddle_save_training_settings: {
        outcomes: [true, false].map((voiceOutput) => ({
            result: { ...settings, showMoves: false, voiceOutput },
        })),
    },
};

test("the voice steps through the pieces and marks the one it reads", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const t = en.translation;
    const { card, input } = await openVisualization(
        page,
        mockScenario,
        piecelessPuzzle,
        t["Training.Pieceless"],
        {},
        {},
        voiceCommands,
    );
    await card.getByRole("button", { name: t["Training.Voice.TurnOn"] }).click();
    const controls = card.locator("[data-training-voice]");
    await controls.getByRole("button", { name: t["Training.Voice.Next"] }).click();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(card.locator("[data-spoken]")).toHaveText("♖a7");
    // The keys belong to the voice alone: the board does not go back to the start position.
    await page.keyboard.press("ArrowLeft");
    await expect(card.locator("[data-spoken]")).toHaveText("♔e1");
    await expect(page.locator("[data-training-entrance] button").first()).not.toHaveAttribute(
        "aria-current",
        "true",
    );
    await page.keyboard.press("ArrowRight");
    await expect(card.locator("[data-spoken]")).toHaveText("♖a7");
    expect(await spokenTexts(page)).toEqual(
        expect.arrayContaining(["White", "king e1", "rook a7"]),
    );
    await assertAccessible();
    await captureTraining(page, page, "en-US-desktop-pieceless-voice.png");
    // With a move entered, the arrow keys step through the line again.
    await playOrientedBoardMove(page, input, "c6", "a7");
    await expect(page.locator("[data-training-tree]")).toContainText("♘xa7");
    await page.keyboard.press("ArrowLeft");
    await expect(card.locator("[data-spoken]")).toHaveText("♖a7");
    // With two replies, the next key offers the choice, and Space waits while it is open.
    await page.keyboard.press("ArrowRight");
    for (const square of ["e2", "d2"]) {
        await playOrientedBoardMove(page, input, "e1", square);
        await expect(page.locator("[data-training-tree]")).toContainText(`♔${square}`);
        await page.keyboard.press("ArrowLeft");
    }
    await page.keyboard.press("ArrowRight");
    const choice = page.getByRole("listbox", { name: t["Common.MoveControls.ChooseVariation"] });
    await expect(choice).toBeVisible();
    await page.keyboard.press("Space");
    await expect(controls.getByRole("button", { name: t["Training.Voice.Play"] })).toBeVisible();
    await expect(choice).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(choice).toHaveCount(0);
    await page.keyboard.press("Space");
    await expect(card.locator("[data-spoken]")).not.toHaveText("♖a7");
    // On a switch reached with Tab, Space is the switch's and not the voice's.
    const pieces = card.getByRole("switch", { name: t["Training.ShowPieces"] });
    await page.keyboard.press("Tab");
    await pieces.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(pieces).toBeFocused();
    await page.keyboard.press("Space");
    await expect(pieces).toBeChecked();
    await expect(pieces).toBeFocused();
    await card.getByRole("button", { name: t["Training.Voice.TurnOff"] }).click();
    await expect(controls).toHaveCount(0);
    await expect(card.locator("[data-spoken]")).toHaveCount(0);
});

// All five moves start with the game, yet offer no "Start"; three start after its second half-move.
for (const preMoves of [5, 3])
    test(`the voice reads a clicked pre-move of ${preMoves}, and Space plays and pauses`, async ({
        page,
        mockScenario,
    }) => {
        const t = en.translation;
        const { card, still } = await openVisualization(
            page,
            mockScenario,
            preMovesPuzzle,
            t["Training.PreMoves"],
            {},
            { preMoves },
            {
                ...voiceCommands,
                chessriddle_save_training_settings: {
                    result: { ...settings, showMoves: false, preMoves, voiceOutput: true },
                },
            },
        );
        await expect(card.locator("[data-training-move]")).toHaveCount(0);
        await card.getByRole("button", { name: t["Training.Voice.TurnOn"] }).click();
        await expect(card.locator("[data-training-move]")).toHaveCount(preMoves);
        const board = () =>
            still
                .locator("piece, square")
                .evaluateAll((nodes) =>
                    nodes
                        .map((node) => `${node.className} ${(node as HTMLElement).style.transform}`)
                        .sort(),
                );
        const before = await board();
        await card.locator('[data-training-move="3"]').click();
        const current = card.locator('[data-training-move][aria-current="true"]');
        await expect(current).toHaveText("♘f3");
        expect(await spokenTexts(page)).toContain("knight f3");
        // The board keeps the position before the announced moves.
        expect(await board()).toEqual(before);
        await page.keyboard.press("Space");
        await expect(card.getByRole("button", { name: t["Training.Voice.Pause"] })).toBeVisible();
        await expect(current).toHaveText("♘c6");
        await page.keyboard.press("Space");
        await expect(card.getByRole("button", { name: t["Training.Voice.Play"] })).toBeVisible();
        // After a click on a button Space still plays, and does not press that button again.
        await card.getByRole("button", { name: t["Training.Voice.Previous"] }).click();
        await expect(page.getByRole("group", { name: /^Chessboard, / })).toBeFocused();
        await page.keyboard.press("Space");
        await expect(card.getByRole("button", { name: t["Training.Voice.Pause"] })).toBeVisible();
    });

test("the voice reads a clicked opening move and moves the selection along", async ({
    page,
    mockScenario,
}) => {
    const t = en.translation;
    const { card } = await openVisualization(
        page,
        mockScenario,
        openingBlunderPuzzle,
        t["Training.OpeningBlunder"],
        {},
        {},
        voiceCommands,
    );
    await card.getByRole("button", { name: t["Training.Voice.TurnOn"] }).click();
    await card.locator('[data-training-move="3"]').click();
    expect(await spokenTexts(page)).toContain("knight f3");
    await page.keyboard.press("ArrowRight");
    await expect(card.locator('[data-training-move="4"]')).toHaveAttribute("aria-current", "true");
    expect(await spokenTexts(page)).toContain("f6");
    // At the end a move key says nothing: the two requests are the click, and the download ahead
    // once the step back reads the move before it.
    await card.locator('[data-training-move="10"]').click();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await expect(card.locator('[data-training-move="9"]')).toHaveAttribute("aria-current", "true");
    expect((await spokenTexts(page)).filter((text) => text === "bishop g4")).toHaveLength(2);
});

test("narrow: a visualization panel stacks under the training column", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    const { card } = await openVisualization(
        page,
        mockScenario,
        openingBlunderPuzzle,
        en.translation["Training.OpeningBlunder"],
        {},
    );
    await page.setViewportSize({ width: 360, height: 800 });
    await card.scrollIntoViewIfNeeded();
    await expect(card).toBeVisible();
    await assertNoHorizontalOverflow();
    await captureTraining(page, card, "en-US-narrow-opening-blunder.png", false);
});

// ---- Evaluation ----

test("Evaluation is answered with the bar or the number and compared with the engine", async ({
    page,
    mockScenario,
}) => {
    const t = en.translation;
    await openOwnMode(
        page,
        mockScenario,
        evaluationPuzzle,
        t["Training.Evaluation.Mode"],
        {
            isCorrect: false,
            ratingChange: -9,
            playerRating: 1421,
            feedback: { code: "incorrect" },
            correctVariation: [],
            evaluation: missedEstimate,
        },
        { showMoves: true },
    );
    const panel = page.locator("[data-training-panel]");
    const card = page.locator("#bottomRight [data-training-evaluation]");
    const bar = page.getByRole("slider", { name: t["Training.Evaluation.Guess"], exact: true });
    const field = card.getByRole("textbox", { name: t["Training.Evaluation.Value"] });
    await expect(card).toBeVisible();
    await expect(page.locator("[data-training-rating]")).toContainText("1430");
    await expect(panel.getByRole("radio", { name: "Rated", exact: true })).toBeChecked();
    await expect(panel.getByRole("button", { name: t["Training.Hint"], exact: true })).toHaveCount(
        0,
    );
    // The bar is as high as the board and stays inside its column.
    const board = (await page.locator("#left cg-board").first().boundingBox())!;
    const column = (await page.locator("#left").boundingBox())!;
    const barBox = (await page.locator("[data-training-evaluation-bar]").boundingBox())!;
    expect(barBox.x).toBeGreaterThanOrEqual(board.x + board.width);
    expect(barBox.x + barBox.width).toBeLessThanOrEqual(column.x + column.width + 1);
    expect(Math.abs(barBox.height - board.height)).toBeLessThanOrEqual(40);
    // Black is at the bottom: up is better for Black.
    await bar.focus();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("PageUp");
    await expect(field).toHaveValue("-1.1");
    await expect(card.locator("[data-evaluation-words]")).toHaveText(
        t["Training.Evaluation.BlackBetter"],
    );
    // A click keeps the keyboard on the bar as well.
    await bar.click();
    await expect(bar).toBeFocused();
    const clicked = await bar.getAttribute("aria-valuenow");
    await page.keyboard.press("ArrowUp");
    await expect(bar).not.toHaveAttribute("aria-valuenow", clicked!);
    await field.fill("-0,4");
    await expect(bar).toHaveAttribute("aria-valuenow", "-0.4");
    await captureTraining(page, page, "en-US-desktop-evaluation.png");
    await card.getByRole("button", { name: t["Training.Evaluation.Ranges"] }).click();
    await expect(card.getByRole("table")).toBeVisible();
    await captureTraining(page, card, "en-US-desktop-evaluation-ranges.png", false);
    expect(await page.evaluate(() => localStorage.getItem("training-evaluation-ranges-open"))).toBe(
        "true",
    );
    // Enter in the field takes the number over, the next one submits it.
    await field.focus();
    await page.keyboard.press("Enter");
    await expect(field).toBeVisible();
    await page.keyboard.press("Enter");
    const result = page.locator("[data-training-evaluation-result]");
    await expect(result).toContainText("-0.4");
    await expect(result).toContainText("+1.8");
    await expect(result).toContainText("Accepted range: +1.1 to +2.5");
    await expect(card).toHaveCount(0);
    await expect(page.locator("#bottomRight [data-training-engine]")).toBeVisible();
    await captureTraining(page, page, "en-US-desktop-evaluation-answer.png");
    expect(await submittedRequests(page)).toEqual([
        {
            request: expect.objectContaining({
                kind: "evaluation",
                tree: { move: "", children: [] },
                evaluationGuess: -0.4,
                rated: true,
                solutionShown: false,
            }),
        },
    ]);
});

test("the evaluation number keeps its size once the Coach has loaded", async ({
    page,
    mockScenario,
}) => {
    const t = en.translation;
    await openOwnMode(
        page,
        mockScenario,
        evaluationPuzzle,
        t["Training.Evaluation.Mode"],
        {},
        {},
        {
            coach_available: { result: true },
            coach_connection_handles: { result: ["conn-1"] },
            coach_connections: { result: [] },
        },
    );
    const field = page
        .locator("[data-training-evaluation]")
        .getByRole("textbox", { name: t["Training.Evaluation.Value"] });
    await expect(field).toHaveCSS("font-size", "24px");
    // The chat's styles load after the training's, and must not restyle the app's fields.
    await page.getByRole("button", { name: t["Navigation.AskCoach"], exact: true }).click();
    await expect(
        page.getByTestId("coach-dock").getByText(t["PersonalCoach.NoConnection"]),
    ).toBeVisible();
    await expect(field).toHaveCSS("font-size", "24px");
});

test("narrow: the evaluation bar stays beside the board without overflow", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await openOwnMode(
        page,
        mockScenario,
        evaluationPuzzle,
        en.translation["Training.Evaluation.Mode"],
        {},
    );
    await page.setViewportSize({ width: 360, height: 800 });
    const board = page.locator("#left");
    await board.scrollIntoViewIfNeeded();
    await expect(page.locator("[data-training-evaluation-bar]")).toBeVisible();
    await assertNoHorizontalOverflow();
    await captureTraining(page, board, "en-US-narrow-evaluation.png", false);
});

// ---- Conversion, Resistance and the written explanation ----

test("Conversion names its task, takes one move and explains the solution", async ({
    page,
    mockScenario,
}) => {
    const t = en.translation;
    await openOwnMode(page, mockScenario, conversionPuzzle, t["Training.Conversion.Mode"], {
        isCorrect: false,
        ratingChange: -7,
        playerRating: 1323,
        feedback: { code: "playerMoveNotBest", san: "d4" },
        correctVariation: ["f3e5"],
        incorrectMove: "d2d4",
        correctMove: "f3e5",
        incorrectMovePath: [-1],
        explanation: conversionExplanation,
    });
    const panel = page.locator("[data-training-panel]");
    const board = page.locator("#left [data-puzzle-input-layer] cg-board");
    await expect(panel.getByText(t["Training.Conversion.Objective"])).toBeVisible();
    await expect(page.locator("[data-training-rating]")).toContainText("1330");
    await expect(
        panel.getByRole("button", { name: t["Training.Hint"], exact: true }),
    ).toBeVisible();
    await captureTraining(page, page, "en-US-desktop-conversion.png");
    await playOrientedBoardMove(page, board, "d2", "d4");
    await playOrientedBoardMove(page, board, "e5", "d4");
    await expect(panel.getByText(t["Training.OneDecisionMove"])).toBeVisible();
    await panel.getByRole("button", { name: t["Training.SubmitSolution"], exact: true }).click();
    const card = page.locator("#bottomRight [data-training-explanation]");
    await expect(card).toContainText(t["Training.Explanation.OneSolution"]);
    await expect(card).toContainText("rook on h8");
    // The engine keeps at least half of the area.
    const area = (await page.locator("#bottomRight").boundingBox())!;
    const engine = (await page.locator("#bottomRight [data-training-engine]").boundingBox())!;
    expect(engine.height).toBeGreaterThanOrEqual(area.height * 0.45);
    await captureTraining(page, page, "en-US-desktop-explanation.png");
    await card.getByRole("button").click();
    await expect(panel.locator('[data-notation-current="true"]')).toContainText("xe5");
    expect(await submittedRequests(page)).toEqual([
        {
            request: expect.objectContaining({
                kind: "conversion",
                tree: { move: "d2d4", children: [] },
                language: "en-US",
            }),
        },
    ]);
});

test("narrow: Resistance and a long explanation stay without overflow", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    const t = en.translation;
    await openOwnMode(
        page,
        mockScenario,
        { ...conversionPuzzle, kind: "resistance" },
        t["Training.Resistance.Mode"],
        {
            correctVariation: ["f3e5"],
            explanation: {
                ...conversionExplanation,
                text: Array(12).fill(conversionExplanation.text).join("\n\n"),
            },
        },
    );
    const panel = page.locator("[data-training-panel]");
    await expect(panel.getByText(t["Training.Resistance.Objective"])).toBeVisible();
    const board = page.locator("#left [data-puzzle-input-layer] cg-board");
    await playOrientedBoardMove(page, board, "f3", "e5");
    await panel.getByRole("button", { name: t["Training.SubmitSolution"], exact: true }).click();
    await page.setViewportSize({ width: 360, height: 800 });
    const card = page.locator("[data-training-explanation]");
    await card.scrollIntoViewIfNeeded();
    await expect(card).toContainText(t["Training.Explanation.OwnMove"]);
    await assertNoHorizontalOverflow();
    const text = card.getByRole("region", { name: t["Training.Explanation.Title"] });
    expect(await text.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
    await captureTraining(page, card, "en-US-narrow-explanation.png", false);
});
