import type { Page } from "@playwright/test";
import type { TrainingRun, TrainingSettings, TrainingVerdict } from "../src/bindings/generated";
import de from "../src/translation/de-DE.json" with { type: "json" };
import en from "../src/translation/en-US.json" with { type: "json" };
import { piecelessPuzzle } from "../src/tests/trainingFixtures";
import { trainingPlan, trainingRun } from "../src/tests/trainingRunFixtures";
import { expect, test, waitForTransitionsSettled, type MockScenario } from "./fixtures";

const text = en.translation;
const verdict: TrainingVerdict = {
    isCorrect: true,
    tooShort: false,
    ratingChange: 8,
    playerRating: 1508,
    puzzleRating: 1480,
    rated: false,
    ratingPending: false,
    feedback: { code: "correct" },
    correctVariation: ["b2b1q"],
    incorrectMove: null,
    correctMove: null,
    incorrectMovePath: null,
};
const settings: TrainingSettings = {
    difficulty: 0,
    motif: null,
    showTimer: false,
    showMoveCounter: false,
    timerMode: "up",
    timerDuration: 300,
    ratedDefault: true,
    showMoves: false,
    showEntranceMove: true,
    positionalPercentage: 50,
    preMoves: 3,
    pieces: 6,
    openingMoves: 8,
    showOpeningMoves: false,
    voiceOutput: false,
    voiceSpeed: 100,
    lastQuickstart: { minutes: 45, focus: "tactics", difficulty: "easy", motif: "fork" },
};
const run = trainingRun({
    sections: trainingRun().sections.map((section, index) =>
        index === 0 && section.content.kind === "fixed"
            ? {
                  ...section,
                  content: {
                      kind: "fixed" as const,
                      exercises: [
                          {
                              ...section.content.exercises[0],
                              mode: "pieceless" as const,
                              pieces: 5,
                          },
                      ],
                  },
              }
            : section,
    ),
});
const summary = (patch: Partial<TrainingRun> = {}) => ({
    ...run,
    status: "aborted" as const,
    results: [
        {
            sectionIndex: 0,
            phase: "warmup" as const,
            correct: true,
            skipped: false,
            seconds: 42,
        },
        { sectionIndex: 1, phase: "main" as const, correct: null, skipped: false, seconds: 60 },
        {
            sectionIndex: 2,
            phase: "cooldown" as const,
            correct: null,
            skipped: true,
            seconds: 0.1,
        },
    ],
    // One rating up, one down, one unchanged: each colour of the change.
    ratingsBefore: { tactic: 1500, positional: 1400, visualization: 2014, evaluation: 1020 },
    ratingsAfter: { tactic: 1508, positional: 1388, visualization: 2035, evaluation: 1020 },
    ...patch,
});

const connected = {
    status: "connected",
    account: {
        handle: "account",
        user_id: "user-account",
        username: "Alex",
        plan: "gold",
        tactic_rating: 1500,
    },
    durability_uncertain: false,
};

function scenario(patch: MockScenario["commands"] = {}): MockScenario {
    return {
        commands: {
            chessriddle_account: { result: connected },
            chessriddle_training_available: { result: true },
            chessriddle_training_settings: { result: settings },
            chessriddle_training_motifs: { result: ["fork", "pin", "mateIn2"] },
            chessriddle_training_next: { result: piecelessPuzzle },
            chessriddle_training_submit: { result: verdict },
            chessriddle_active_run: { result: null },
            chessriddle_training_plans: {
                result: [
                    trainingPlan,
                    {
                        ...trainingPlan,
                        id: "00000000-0000-4000-8000-000000000002",
                        name: "Opening blunders and visualization before the league match",
                        minimumMinutes: 20,
                        isComplete: false,
                        accuracy: null,
                    },
                ],
            },
            chessriddle_start_run: { result: run },
            chessriddle_read_run: { result: run },
            chessriddle_submit_run: {
                result: { sectionIndex: 1, exerciseIndex: 0, results: 1, completed: false },
            },
            chessriddle_abort_run: { result: summary() },
            chessriddle_run_feedback: { result: summary({ hasFeedback: true }) },
            chessriddle_open_page: { result: null },
            coach_practice_session_append: { result: { stored: 1, cut: false, lastNumber: 1 } },
            ...patch,
        },
    };
}

/** Opens a session the way a player does: from the puzzles, in a tab of its own. */
async function openTab(page: Page, catalogue: typeof text = text) {
    await page.goto("/");
    await page
        .locator("[data-home-actions]")
        .getByRole("button", { name: catalogue["Home.Card.Puzzle.Title"], exact: true })
        .click();
    await page
        .locator("[data-training-topbar]")
        .getByRole("button", { name: catalogue["TrainingRun.Title"], exact: true })
        .click();
    await expect(
        page.getByRole("tab", { name: catalogue["Home.PuzzleTraining"], exact: true }),
    ).toBeVisible();
    const panel = page.locator("[data-training-run]");
    await expect(panel).toBeVisible();
    return panel;
}

/** Masks the run bar's clock text and progress bar, which follow the wall clock that a loaded
 * shard advances further before a screenshot. Even with tabular numerals some times render a
 * pixel wider ("0:21"), and a mask covers its element's box, so the clock's box is made to fill
 * the row's free space: the mask no longer depends on the text. Playwright measures masks before
 * it applies a screenshot's `style`, so the rule goes on the page. */
async function maskRunTime(page: Page) {
    await page.addStyleTag({ content: "[data-training-run-clock] { flex: 1 1 auto; }" });
    const bar = page.locator("[data-training-run-bar]");
    return {
        mask: [bar.locator("[data-training-run-clock]"), bar.locator(".mantine-Progress-root")],
    };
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

test("a Quickstart session from the setup to its summary, through a failed save", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(
        scenario({
            chessriddle_submit_run: {
                outcomes: [
                    { error: "rateLimited" },
                    {
                        result: { sectionIndex: 1, exerciseIndex: 0, results: 1, completed: false },
                    },
                ],
            },
        }),
    );
    const panel = await openTab(page);
    await expect(panel.locator("[data-training-run-quickstart]")).toBeVisible();
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("setup-quickstart.png");

    await panel.locator("[data-training-run-start]").click();
    const bar = page.locator("[data-training-run-bar]");
    await expect(bar.locator("[data-training-run-phase]")).toHaveText(
        `☀️${text["TrainingRun.Phase.Warmup"]}`,
    );
    await expect(page.locator("[data-training-pieces]")).toHaveCount(2);
    // The board in view is empty; the one that takes the moves lies over it, invisible.
    const shown = page.locator("#left cg-board:not([data-puzzle-input-layer] cg-board)");
    await expect(shown.locator("piece")).toHaveCount(0);
    const clock = await maskRunTime(page);
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("session-puzzle.png", clock);

    await page.getByRole("button", { name: text["Training.ShowSolution"] }).click();
    const next = page.getByRole("button", { name: text["TrainingRun.Next"] });
    await next.click();
    const problem = page.locator("[data-training-run-problem]");
    await expect(problem).toContainText(text["Training.Error.RateLimited"]);
    await waitForTransitionsSettled(page);
    await expect(bar).toHaveScreenshot("session-not-saved.png", clock);
    await problem.getByRole("button", { name: text["Common.Retry"] }).click();
    await expect(problem).toHaveCount(0);
    const submitted = await calls(page, "chessriddle_submit_run");
    expect(submitted).toHaveLength(2);
    expect(submitted[1]).toEqual(submitted[0]);

    await expect(bar.locator("[data-training-run-phase]")).toHaveText(
        `💪${text["TrainingRun.Phase.Main"]}`,
    );
    const round = page.locator("[data-coordinates-panel]");
    await expect(round).toHaveAttribute("data-coordinates-phase", "idle");
    await expect(page.locator("[data-coordinates-settings]")).toHaveCount(0);
    await waitForTransitionsSettled(page);
    await expect(page.locator("#topRight")).toHaveScreenshot("session-coordinates.png", clock);

    await bar.getByRole("button", { name: text["TrainingRun.End"] }).click();
    await page.getByRole("dialog").getByRole("button", { name: text["TrainingRun.End"] }).click();
    await expect(page.locator("[data-training-run-status]")).toHaveText(
        text["TrainingRun.EndedEarly"],
    );
    await expect(page.locator("[data-training-run-accuracy]")).toHaveText("100% (1 / 1)");
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("summary.png");
    await page.getByRole("button", { name: text["TrainingRun.Feedback.Send"] }).click();
    await expect(page.locator("[data-training-run-thanks]")).toBeVisible();
});

test("the summary hands the whole session to the Coach", async ({ page, mockScenario }) => {
    await mockScenario(
        scenario({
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
                    models: [
                        {
                            id: "gpt-test",
                            name: "GPT Test",
                            effortLevels: [],
                            defaultEffort: null,
                        },
                    ],
                    truncated: false,
                },
            },
            coach_practice_session_run: { result: true },
            coach_practice_session_end: { result: true },
            review_cache_query_reviewed_window: { result: { rows: [], cut: false } },
            notebook_list_coach_changes: { result: [] },
            personal_turn: {
                results: [
                    {
                        type: "completed",
                        text: "A solid session.",
                        segments: [{ type: "text", text: "A solid session." }],
                    },
                ],
            },
        }),
    );
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    const panel = await openTab(page);
    await panel.locator("[data-training-run-start]").click();
    await page.getByRole("button", { name: text["Training.ShowSolution"] }).click();
    await page.getByRole("button", { name: text["TrainingRun.Next"] }).click();
    const bar = page.locator("[data-training-run-bar]");
    await bar.getByRole("button", { name: text["TrainingRun.End"] }).click();
    await page.getByRole("dialog").getByRole("button", { name: text["TrainingRun.End"] }).click();
    const ask = page.getByRole("button", { name: text["Training.CoachFeedback"] });
    await expect(ask).toBeVisible();
    await waitForTransitionsSettled(page);
    await expect(page.locator("#topRight")).toHaveScreenshot("summary-coach.png");
    const [appended] = await calls(page, "coach_practice_session_append");
    expect(appended.session).toMatchObject({ id: "run-7", surface: "chessriddle" });
    expect(await calls(page, "coach_practice_session_run")).toMatchObject([
        { id: "run-7", run: { completed: false, plannedMinutes: 30 } },
    ]);
    await ask.click();
    await expect(page.getByText("A solid session.")).toBeVisible();
    const [turn] = await calls(page, "personal_turn");
    expect(JSON.stringify(turn)).toContain('"practiceSession":"run-7"');
});

test("an open session is offered first, and plans start from their list", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario({ chessriddle_active_run: { result: run } }));
    const panel = await openTab(page);
    await expect(panel.locator("[data-training-run-resume]")).toBeVisible();
    await panel.getByText(text["TrainingRun.MyPlans"], { exact: true }).click();
    await expect(panel.locator("[data-training-run-plan]")).toHaveCount(2);
    await waitForTransitionsSettled(page);
    await expect(panel).toHaveScreenshot("setup-plans.png");
    await panel
        .locator("[data-training-run-plan]")
        .first()
        .getByRole("button", { name: text["TrainingRun.EditPlan"] })
        .click();
    expect(await calls(page, "chessriddle_open_page")).toEqual([
        { page: { page: "trainingPlan", planId: trainingPlan.id } },
    ]);
    await panel.getByRole("button", { name: text["TrainingRun.Resume"] }).click();
    await expect(page.locator("[data-training-run-bar]")).toBeVisible();
    // The session goes on from the setup after Pause.
    await page.getByRole("button", { name: text["TrainingRun.Pause"], exact: true }).click();
    await expect(panel.locator("[data-training-run-resume]")).toBeVisible();
    expect(await calls(page, "chessriddle_abort_run")).toEqual([]);
});

test("a free account sees what the sessions need", async ({ page, mockScenario }) => {
    await mockScenario(
        scenario({
            chessriddle_active_run: { error: "goldRequired" },
            chessriddle_training_plans: { error: "goldRequired" },
        }),
    );
    const panel = await openTab(page);
    const note = panel.locator("[data-training-run-gold]");
    await expect(note).toContainText(text["TrainingRun.Gold"]);
    await expect(panel.locator("[data-training-run-start]")).toHaveCount(0);
    await expect(panel).toHaveScreenshot("setup-gold.png");
    await note.getByRole("button", { name: text["TrainingRun.GoldLink"] }).click();
    expect(await calls(page, "chessriddle_open_page")).toEqual([{ page: { page: "upgrade" } }]);
});

test.describe("German in a small window", () => {
    test.use({ appLocale: "de-DE" });
    test("every step fits without a horizontal scroll bar", async ({
        page,
        mockScenario,
        assertNoHorizontalOverflow,
    }) => {
        await page.setViewportSize({ width: 800, height: 640 });
        await mockScenario(scenario({ chessriddle_submit_run: { error: "busy" } }));
        const german = de.translation;
        const panel = await openTab(page, german);
        await expect(panel.locator("[data-training-run-quickstart]")).toBeVisible();
        await assertNoHorizontalOverflow();
        await panel.locator("[data-training-run-start]").click();
        await page.getByRole("button", { name: german["Training.ShowSolution"] }).click();
        await page.getByRole("button", { name: german["TrainingRun.Next"] }).click();
        await expect(page.locator("[data-training-run-problem]")).toBeVisible();
        await assertNoHorizontalOverflow();
        await waitForTransitionsSettled(page);
        await expect(page).toHaveScreenshot("small-not-saved.png", await maskRunTime(page));
        await page.getByRole("button", { name: german["TrainingRun.EndWithout"] }).click();
        await expect(page.locator("[data-training-run-status]")).toBeVisible();
        await assertNoHorizontalOverflow();
    });
});
