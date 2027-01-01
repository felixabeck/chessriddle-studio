import type { LessonReview, NotebookEntry } from "../src/bindings/generated";
import en from "../src/translation/en-US.json" with { type: "json" };
import {
    waitForAnalysisRequest,
    bestMovesPayload,
    expect,
    expectCurrentMoveFrameFits,
    narrowTrainingPanelBesideBoard,
    playOrientedBoardMove,
    seedAnalysisEngines,
    test,
    waitForTransitionsSettled,
    chooseColorScheme,
    expectColorScheme,
    contrastRatio,
    paintedText,
} from "./fixtures";
import type { Page } from "@playwright/test";

const text = en.translation;

const lesson: NotebookEntry = {
    id: "lesson-restrict",
    kind: "lesson",
    writer: "user",
    title: "Fight for d4 at once",
    body: "Against 1. e4, c5 takes the d4 square under control from the side and keeps the position unbalanced. After Nf3, d6 prepares Nf6 without allowing e5.",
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

const stored: LessonReview = {
    due: 1_900_000_000_000,
    stability: 3,
    difficulty: 5,
    elapsedDays: 0,
    scheduledDays: 3,
    reps: 1,
    lapses: 0,
    state: "review",
    lastReview: 1_800_000_000_000,
    updatedAt: 1_800_000_000_000,
};

/** Opens the lessons from the New Tab page. */
async function openLessons(page: Page) {
    await page.goto("/");
    await page
        .locator("[data-home-actions]")
        .getByRole("button", { name: text["Home.Card.Puzzle.Title"], exact: true })
        .click();
    await page
        .locator(".mantine-SegmentedControl-label")
        .filter({ hasText: new RegExp(`${text["Puzzle.Source.Lessons"]}$`) })
        .click();
}

test("lesson training: hidden title, one move, reveal, self-rating", async ({
    page,
    mockScenario,
    assertNoHorizontalOverflow,
}) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockScenario({
        commands: {
            chessriddle_training_available: { result: false },
            notebook_lesson_training_items: {
                result: { items: [{ entry: lesson, review: null }], groups: ["Openings"] },
            },
            notebook_record_lesson_review: { result: stored },
        },
    });
    await openLessons(page);

    await expect(page.getByRole("group", { name: /^Chessboard, / })).toBeFocused();
    const card = page.locator("[data-lesson-training-card]");
    await expect(card.getByText(text["LessonTraining.HiddenTitle"], { exact: true })).toBeVisible();
    await expect(card.getByText(lesson.title)).toHaveCount(0);
    const reveal = page.getByRole("button", { name: text["LessonTraining.Reveal"], exact: true });
    await expect(reveal).toBeDisabled();
    await assertNoHorizontalOverflow();
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("lesson-training-thinking.png");
    const revealIcon = reveal.locator(".mantine-Button-section");
    await expect(revealIcon).toBeVisible();
    await narrowTrainingPanelBesideBoard(page, page.locator("[data-lesson-training]"));
    await expect(revealIcon).toBeHidden();
    await assertNoHorizontalOverflow();
    await page.setViewportSize({ width: 1440, height: 900 });

    const board = page.locator("#left cg-board");
    await playOrientedBoardMove(page, board, "c7", "c5");
    await expect(page.locator("[data-lesson-training-committed]")).toBeVisible();
    // One move only: a second move is not taken until Reveal.
    const committed = page.locator("[data-lesson-training-committed]");
    await expect(committed).toContainText("c5");
    // After c5 White is to move; with the board locked a White move is not taken either.
    const knight = page.locator("#left cg-board piece.knight.white");
    const before = await knight.evaluateAll((pieces) =>
        pieces.map((piece) => piece.getAttribute("style")),
    );
    await playOrientedBoardMove(page, board, "g1", "f3");
    expect(
        await knight.evaluateAll((pieces) => pieces.map((piece) => piece.getAttribute("style"))),
    ).toEqual(before);
    await expect(committed).toContainText("c5");
    await reveal.click();

    await expect(card.getByText(lesson.title, { exact: true })).toBeVisible();
    await expect(page.locator('[data-lesson-training-same="true"]')).toBeVisible();
    await expect(page.getByText(en.translation["Board.Practice.Correct"])).toHaveCount(0);
    await assertNoHorizontalOverflow();
    await waitForTransitionsSettled(page);
    // The rating buttons show fuzzed intervals (ts-fsrs), which differ from run to run.
    await expect(page).toHaveScreenshot("lesson-training-revealed.png", {
        mask: [page.getByRole("button", { name: /^(Again|Hard|Good|Easy)/ })],
    });

    // A second reply makes a branch: the next move is then chosen on the board.
    const lineStep = (key: "PreviousPosition" | "NextPosition") =>
        card.getByRole("button", { name: text[`Training.${key}`], exact: true });
    const current = card.locator('[data-notation-current="true"] button');
    await card.getByRole("button", { name: "c5" }).click();
    await expectCurrentMoveFrameFits(card);
    await playOrientedBoardMove(page, board, "d2", "d4");
    await expect(current).toHaveText("d4");
    await expectCurrentMoveFrameFits(card);
    await lineStep("PreviousPosition").click();
    await lineStep("NextPosition").click();
    const chooser = page.getByRole("listbox", {
        name: text["Common.MoveControls.ChooseVariation"],
    });
    await expect(chooser.getByRole("option")).toHaveCount(2);
    await chooser.getByRole("option", { name: "2. d4" }).click();
    await expect(chooser).toHaveCount(0);
    await expect(current).toHaveText("d4");

    await page.getByRole("button", { name: new RegExp(`^${text["Board.Practice.Good"]}`) }).click();
    await expect(page.locator("[data-lesson-training-caught-up]")).toBeVisible();
    const calls = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    expect(
        calls.find((call) => call.command === "notebook_record_lesson_review")?.args,
    ).toMatchObject({ input: { entryId: lesson.id, reps: 1 }, base: { kind: "nothing" } });
});

for (const scheme of ["light", "dark", "dim"] as const) {
    test(`the rating buttons read at 4.5:1 at rest and under the pointer in ${scheme}`, async ({
        page,
        mockScenario,
    }, testInfo) => {
        await chooseColorScheme(page, scheme);
        await mockScenario({
            commands: {
                chessriddle_training_available: { result: false },
                notebook_lesson_training_items: {
                    result: { items: [{ entry: lesson, review: null }], groups: ["Openings"] },
                },
            },
        });
        await openLessons(page);
        await expectColorScheme(page, scheme);
        await playOrientedBoardMove(page, page.locator("#left cg-board"), "c7", "c5");
        await page
            .getByRole("button", { name: text["LessonTraining.Reveal"], exact: true })
            .click();

        const below: string[] = [];
        for (const rating of ["Again", "Hard", "Good", "Easy"] as const) {
            const name = text[`Board.Practice.${rating}`];
            const button = page.getByRole("button", { name: new RegExp(`^${name}`) });
            const label = button.getByText(name, { exact: true });
            const measure = async (state: string) => {
                await waitForTransitionsSettled(page);
                const paint = await paintedText(label);
                const ratio = contrastRatio(paint.color, paint.layers);
                if (ratio < 4.5) below.push(`${rating} ${state}: ${ratio.toFixed(2)}`);
            };
            const hovered = () => button.evaluate((element) => element.matches(":hover"));
            await page.mouse.move(0, 0);
            await expect.poll(hovered).toBe(false);
            await measure("at rest");
            await button.hover();
            await expect.poll(hovered).toBe(true);
            await measure("under the pointer");
        }
        await page.mouse.move(0, 0);
        await page.screenshot({ path: testInfo.outputPath(`ratings-${scheme}.png`) });
        expect(below).toEqual([]);
    });
}

test("Space plays the engine's best move once the lesson is revealed", async ({
    page,
    mockScenario,
    emitTauriEvent,
}) => {
    await seedAnalysisEngines(page, [
        { id: "lesson-engine", name: "Lesson Stockfish", handleId: "lesson-handle" },
    ]);
    await mockScenario({
        commands: {
            chessriddle_training_available: { result: false },
            notebook_lesson_training_items: {
                result: { items: [{ entry: lesson, review: null }], groups: ["Openings"] },
            },
        },
    });
    await openLessons(page);
    const board = page.locator("#left cg-board");
    await playOrientedBoardMove(page, board, "c7", "c5");
    await page.getByRole("button", { name: text["LessonTraining.Reveal"], exact: true }).click();
    const card = page.locator("[data-lesson-training-card]");
    await card.getByRole("button", { name: "c5" }).click();
    await playOrientedBoardMove(page, board, "d2", "d4");
    const current = card.locator('[data-notation-current="true"] button');
    await expect(current).toHaveText("d4");
    await emitTauriEvent({
        event: "best-moves-payload",
        payload: bestMovesPayload(
            await waitForAnalysisRequest(page, ["c7c5", "d2d4"]),
            ["cxd4"],
            ["c5d4"],
            20,
        ),
    });
    await expect(
        page
            .locator('[data-engine-card-id="lesson-engine"]')
            .getByRole("button", { name: "cxd4", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Space");
    await expect(current).toHaveText("cxd4");
});
