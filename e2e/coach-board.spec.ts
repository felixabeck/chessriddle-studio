import type {
    CoachChangeRecord,
    PersonalTurnInput,
    PersonalTurnUpdate,
} from "../src/bindings/generated";
import {
    expect,
    playBoardMove,
    scrollbarFreeScreenshot,
    seedAnalysisEngines,
    test,
    waitForTransitionsSettled,
} from "./fixtures";

/**
 * The one Coach at the board (Coach platform step 4): for a player who has turned the personal
 * coach on, the board's Coach panel shows the window's one conversation, and a question asked
 * there carries what the board shows.
 */

const dockAnswer: PersonalTurnUpdate = {
    type: "completed",
    text: "Your last games show that you lose most points in rook endgames.",
    segments: [
        { type: "text", text: "Your last games show that you lose most points in rook endgames." },
    ],
};

const boardAnswer: PersonalTurnUpdate = {
    type: "completed",
    text: "Black usually answers [[e5 Nf3 Nc6]]. As in your rook endgames, keep the plan simple.",
    segments: [
        { type: "text", text: "Black usually answers " },
        { type: "line", san: ["e5", "Nf3", "Nc6"], uci: ["e7e5", "g1f3", "b8c6"] },
        { type: "text", text: ". As in your rook endgames, keep the plan simple." },
    ],
    board: { failedLines: 1 },
};

const noted: CoachChangeRecord = {
    id: "change-1",
    changedAt: Date.parse("2026-11-30T10:00:00Z"),
    turnId: "board-turn",
    action: "written",
    entryId: "entry-1",
    entryKind: "coachNote",
    entryTitle: "Plays 1. e4",
    undone: false,
    canUndo: true,
};

function commands() {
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
                models: [
                    {
                        id: "gpt-test",
                        name: "GPT Test",
                        effortLevels: [],
                        defaultEffort: null,
                        supportsTools: true,
                    },
                ],
                truncated: false,
            },
        },
        review_cache_query_reviewed_window: { result: { rows: [], cut: false } },
        notebook_list_entries: {
            result: {
                entries: [],
                total: 1,
                counts: { principles: 0, lessons: 0, notes: 0, gameNotes: 0, coachNotes: 1 },
                focusCount: 0,
                groups: [],
                latestBackupDate: null,
            },
        },
        prepare_native_read: { result: "read-ticket" },
        cancel_native_read: { result: null },
        prepare_analysis: { result: "analysis-ticket" },
        cancel_analysis: { result: null },
        personal_turn: { results: [dockAnswer, boardAnswer], delay: 300 },
        notebook_list_coach_changes: { results: [[], [noted]] },
    };
}

test("the board's Coach panel is the one Coach: the conversation begun on the Coach page, a turn with the board and its line inserted", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v9", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    await seedAnalysisEngines(page, [
        { id: "coach-engine", name: "Coach Stockfish", handleId: "coach-engine-handle" },
    ]);
    await mockScenario({ commands: commands() });

    await page.goto("/coach");
    if (testInfo.project.name === "coach-board-scaled") {
        await expect
            .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).fontSize))
            .toBe("32px");
    }

    // The conversation begins in the dock on the Coach page.
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const dock = page.getByTestId("assistant-panel");
    await expect(dock).toHaveAttribute("data-mode", "coach");
    const dockComposer = dock.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await dockComposer.fill("Where do I lose most points?");
    await dockComposer.press("Enter");
    await expect(dock.getByTestId("personal-coach-answer")).toContainText(
        "you lose most points in rook endgames",
    );

    // On a narrow window the dock lies over the page; it is closed before the board is opened.
    if (await dock.getAttribute("data-overlay")) {
        await dock.getByRole("button", { name: "Close Coach" }).click();
        await expect(dock).toBeHidden();
    }

    // An analysis board: the dock does not show the Coach there; the board's Coach panel does.
    await page.getByRole("button", { name: "New Tab", exact: true }).click();
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const board = page.locator("cg-board").first();
    await expect(board).toBeVisible();
    await playBoardMove(page, board, "e2", "e4");
    await page.getByRole("tab", { name: "Coach", exact: true }).click();
    const body = page.getByTestId("personal-coach-body");
    await expect(body).toBeVisible();
    await expect(body.getByTestId("personal-coach-question")).toHaveText(
        "Where do I lose most points?",
    );
    await expect(body.getByTestId("personal-coach-answer")).toContainText(
        "you lose most points in rook endgames",
    );

    const composer = body.getByRole("textbox", {
        name: "Ask your Coach about your training, games or plan",
    });
    await composer.fill("What should Black play here?");
    await composer.press("Enter");

    // The question carries the board part under the tab's analysis reservation.
    let sent: { ticket: string; turn: PersonalTurnInput } | undefined;
    await expect
        .poll(async () => {
            const calls = await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter(({ command }) => command === "personal_turn")
                    .map(({ args }) => args),
            );
            sent = calls[1] as never;
            return sent?.ticket;
        })
        .toBe("analysis-ticket");
    expect(sent!.turn.page).toBe("board");
    expect(sent!.turn.board).toMatchObject({ moves: ["e2e4"], engineId: "coach-engine" });
    expect(sent!.turn.board?.game).toContain("1. e4");

    const answers = body.getByTestId("personal-coach-answer");
    await expect(answers).toHaveCount(2);
    const answer = answers.nth(1);
    await expect(answer).toContainText("keep the plan simple");
    await expect(answer).toContainText(
        "Some lines in this answer could not be verified. They are shown as plain text.",
    );
    await expect(answer.getByTestId("personal-coach-changes")).toContainText("Plays 1. e4");
    const line = answer.getByTestId("coach-line");
    await expect(line).toHaveCount(1);

    if (testInfo.project.name === "coach-board-scaled") {
        // At 200 % text the composer alone is as high as the panel; the conversation keeps its
        // own height and the panel scrolls, the composer staying in reach (f-20261130-01).
        const transcript = await body.locator(".mantine-ScrollArea-root").first().boundingBox();
        expect(transcript?.height ?? 0).toBeGreaterThanOrEqual(10 * 32);
        await expect(composer).toBeInViewport();
    }

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(body).toHaveScreenshot("coach-board-one-coach.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // "Insert as variation" puts the line into the game at the position the question was about.
    await line.getByRole("button", { name: "Insert as variation" }).click();
    const notation = page.locator("#bottomRight");
    await expect(notation).toContainText("e5");
    await expect(notation).toContainText("f3");
    await expect(notation).toContainText("c6");
});
