import { readFileSync } from "node:fs";
import type {
    CoachChangeRecord,
    PersonalTurnInput,
    PersonalTurnUpdate,
    PracticePuzzleRecord,
} from "../src/bindings/generated";
import {
    expect,
    filesWorkspaceFixture,
    gameContentId,
    type MockScenario,
    playBoardMove,
    scrollbarFreeScreenshot,
    seedAnalysisEngines,
    test,
    waitForFontsSettled,
    waitForTransitionsSettled,
    releaseHeld,
} from "./fixtures";
import type { Locator, Page } from "@playwright/test";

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
        { type: "line", san: ["e5", "Nf3", "Nc6"], uci: ["e7e5", "g1f3", "b8c6"], startFen: null },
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
                counts: {
                    principles: 0,
                    lessons: 0,
                    notes: 0,
                    gameNotes: 0,
                    coachNotes: 1,
                    procedures: 0,
                },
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

/** Accepts the Coach notice for the mocked connection, selects its model and seeds one engine. */
async function prepareCoach(page: Page) {
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v29", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    await seedAnalysisEngines(page, [
        { id: "coach-engine", name: "Coach Stockfish", handleId: "coach-engine-handle" },
    ]);
}

/** Opens a new analysis board, plays `moves` and shows its Coach panel. */
async function openBoardCoach(page: Page, moves: readonly (readonly [string, string])[]) {
    await page.getByRole("button", { name: "New Tab", exact: true }).click();
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const board = page.locator("cg-board").first();
    await expect(board).toBeVisible();
    for (const [from, to] of moves) await playBoardMove(page, board, from, to);
    await page.getByRole("tab", { name: "Coach", exact: true }).click();
    const body = page.getByTestId("personal-coach-body");
    await expect(body).toBeVisible();
    return body;
}

const composerOf = (body: Locator) =>
    body.getByRole("textbox", { name: "Ask your Coach about your training, games or plan" });

/** Sends `question` from the Coach composer inside `body`. */
async function askCoach(body: Locator, question: string) {
    await composerOf(body).fill(question);
    await composerOf(body).press("Enter");
}

test("the board's Coach panel is the one Coach: the conversation begun on the Coach page, a turn with the board and its line inserted", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}, testInfo) => {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await prepareCoach(page);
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
    const body = await openBoardCoach(page, [["e2", "e4"]]);
    await expect(body.getByTestId("personal-coach-question")).toHaveText(
        "Where do I lose most points?",
    );
    await expect(body.getByTestId("personal-coach-answer")).toContainText(
        "you lose most points in rook endgames",
    );

    await askCoach(body, "What should Black play here?");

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
        // own height and the panel scrolls (f-20261130-01). A finished answer brings the
        // conversation into view with the answer's end; the composer stays one scroll away.
        const transcript = await body.locator(".mantine-ScrollArea-root").first().boundingBox();
        expect(transcript?.height ?? 0).toBeGreaterThanOrEqual(10 * 32);
        await expect(answer.getByTestId("personal-coach-changes")).toBeInViewport();
    }

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(body).toHaveScreenshot("coach-board-one-coach.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    if (testInfo.project.name === "coach-board-scaled") {
        // The composer stays in reach: one scroll away from the answer.
        const composer = composerOf(body);
        await composer.scrollIntoViewIfNeeded();
        await expect(composer).toBeInViewport();
    }

    // "Insert as variation" puts the line into the game at the position the question was about.
    await line.getByRole("button", { name: "Insert as variation" }).click();
    const notation = page.locator("#bottomRight");
    await expect(notation).toContainText("e5");
    await expect(notation).toContainText("f3");
    await expect(notation).toContainText("c6");
});

const OWN_DATABASE = { id: { id: "db-own-1" }, kind: "database" };
/** The player's stored game 1.e4 e5 2.Nf3 Nc6. */
const OWN_GAME = {
    id: 3,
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
    ply_count: 4,
    moves: "1. e4 e5 2. Nf3 Nc6 0-1",
    stamp: "a".repeat(64),
};

/** The Library with the database that holds `OWN_GAME`. */
function ownDatabaseCommands() {
    return {
        list_workspace_databases: {
            result: {
                entries: [
                    { handle: OWN_DATABASE, filename: "my-games.db3", availability: "available" },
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
        get_games: { result: { data: [OWN_GAME], count: 1 } },
        write_db_game: { result: "b".repeat(64) },
        get_db_game: { result: { kind: "found", game: OWN_GAME } },
        // The opened game's moves, read by the native PGN reader.
        lex_pgn: {
            pgnTokens: {
                [OWN_GAME.moves]: [
                    { type: "San", value: "e4" },
                    { type: "San", value: "e5" },
                    { type: "San", value: "Nf3" },
                    { type: "San", value: "Nc6" },
                    { type: "Outcome", value: "0-1" },
                ],
            },
        },
    };
}

test("a game link in a board panel's answer opens the game in another tab and leaves the board's tab as it was (step 9)", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await prepareCoach(page);
    const contentId = await gameContentId(OWN_GAME);
    const linkedAnswer: PersonalTurnUpdate = {
        type: "completed",
        text: `Black usually answers [[e5]], as in your game against Elena [[game:${contentId.slice(0, 12)}]].`,
        segments: [
            { type: "text", text: "Black usually answers " },
            { type: "line", san: ["e5"], uci: ["e7e5"], startFen: null },
            { type: "text", text: ", as in your game against Elena " },
            {
                type: "game",
                game: {
                    sourceId: "database:my-games.db3",
                    contentId,
                    rowNumberHint: 3,
                    players: "Felix – Elena",
                    dateKey: "20261127",
                },
            },
            { type: "text", text: "." },
        ],
        board: { failedLines: 0 },
    };
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [linkedAnswer], delay: 300 },
            notebook_list_coach_changes: { result: [] },
            ...ownDatabaseCommands(),
        },
    });

    await page.goto("/");
    const body = await openBoardCoach(page, [["e2", "e4"]]);
    await askCoach(body, "What should Black play here?");

    const answer = body.getByTestId("personal-coach-answer");
    const link = answer.getByRole("button", {
        name: "Open the game Felix – Elena, Nov 27, 2026",
        exact: true,
    });
    await expect(link).toBeVisible();
    await expect(answer.getByTestId("coach-line")).toHaveCount(1);
    await expect(answer).not.toContainText("[[");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(body).toHaveScreenshot("coach-board-game-link.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    const boardTab = page.locator("button[data-tab-id][aria-selected='true']");
    const boardTabId = await boardTab.getAttribute("data-tab-id");
    const before = await page.locator("button[data-tab-id]").count();
    await link.click();
    // Another tab opens with its Review panel in front; the board's tab stays, with its game.
    await expect(page.locator("button[data-tab-id]")).toHaveCount(before + 1);
    const opened = page.locator("button[data-tab-id][aria-selected='true']");
    await expect(opened).not.toHaveAttribute("data-tab-id", boardTabId!);
    await expect(page.getByRole("tab", { name: "Report", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await page.locator(`button[data-tab-id="${boardTabId}"]`).click();
    await expect(page.locator("#bottomRight")).toContainText("e4");
    await expect(page.locator("#bottomRight")).not.toContainText("Nf3");
});

/** A repertoire file with one chapter, whose position after 1. d4 f5 has an arrow and a square. */
const DUTCH_FILE = {
    ...filesWorkspaceFixture.pgnFile,
    name: "Schw_Holländisch",
    metadata: { type: "repertoire", tags: [] },
    readError: null,
};
const DUTCH_DRAWINGS = "[%csl Ye4][%cal Yg7g6]";
const DUTCH_CHAPTER = `[Event "fertig"]\n[White "1.d4 mit g3"]\n[Black "6.c4, 7.Sc3"]\n[Orientation "black"]\n[Result "*"]\n\n1. d4 f5 {${DUTCH_DRAWINGS}} 2. g3 Nf6 *`;

function repertoireCommands() {
    return {
        list_file_workspace: { result: { entries: [DUTCH_FILE], unread: [] } },
        file_revision: { result: "dutch-revision" },
        count_pgn_games: { result: 1 },
        read_game: {
            result: {
                pgn: DUTCH_CHAPTER,
                stamp: "d".repeat(64),
                revision: "dutch-revision",
                present: true,
            },
        },
        lex_pgn: {
            pgnTokens: {
                [DUTCH_CHAPTER]: [
                    { type: "Header", value: { tag: "Event", value: "fertig" } },
                    { type: "Header", value: { tag: "White", value: "1.d4 mit g3" } },
                    { type: "Header", value: { tag: "Black", value: "6.c4, 7.Sc3" } },
                    { type: "Header", value: { tag: "Orientation", value: "black" } },
                    { type: "Header", value: { tag: "Result", value: "*" } },
                    { type: "San", value: "d4" },
                    { type: "San", value: "f5" },
                    { type: "Comment", value: DUTCH_DRAWINGS },
                    { type: "San", value: "g3" },
                    { type: "San", value: "Nf6" },
                    { type: "Outcome", value: "*" },
                ],
            },
        },
    };
}

/** Opens a board whose Coach answers with a link to a place of the repertoire and to one gone. */
async function answerWithRepertoireLinks(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
) {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await prepareCoach(page);
    await page.addInitScript(
        (workspace) => localStorage.setItem("file-workspace", JSON.stringify(workspace)),
        filesWorkspaceFixture.workspace,
    );
    const link = (line: string[]) => ({
        type: "repertoire" as const,
        link: {
            fileKey: DUTCH_FILE.handle.id.id,
            fileName: DUTCH_FILE.name,
            chapter: {
                number: 1,
                title: "1.d4 mit g3 – 6.c4, 7.Sc3",
                line,
                path: [0, 0],
                halfMoves: 2,
                fen: "rnbqkbnr/ppppp1pp/8/5p2/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2",
                orientation: "black" as const,
            },
        },
    });
    const answer: PersonalTurnUpdate = {
        type: "completed",
        text: "You have prepared this [[rep:aaaa:1:2:bbbb]]. Older: [[rep:aaaa:1:9:cccc]].",
        segments: [
            { type: "text", text: "You have prepared this " },
            link(["d4", "f5"]),
            { type: "text", text: ". Older: " },
            link(["d4", "e6"]),
            { type: "text", text: "." },
        ],
        board: { failedLines: 0 },
    };
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [answer], delay: 300 },
            notebook_list_coach_changes: { result: [] },
            ...repertoireCommands(),
        },
    });

    await page.goto("/");
    const body = await openBoardCoach(page, [["e2", "e4"]]);
    await askCoach(body, "What have I prepared here?");
    const shown = body.getByTestId("personal-coach-answer");
    const name = "Open in your repertoire: Schw_Holländisch › 1.d4 mit g3 – 6.c4, 7.Sc3 › 1...f5";
    const there = shown.getByRole("button", { name, exact: true });
    await expect(there).toBeVisible();
    return { body, shown, name, there };
}

test("a repertoire link opens the chapter at its position with its arrows and leaves the board's tab", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    const { body, shown, name, there } = await answerWithRepertoireLinks(page, mockScenario);
    await expect(shown).not.toContainText("[[");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(body).toHaveScreenshot("coach-board-repertoire-link.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    const tabs = page.locator("button[data-tab-id]");
    const active = page.locator("button[data-tab-id][aria-selected='true']");
    const boardTabId = await active.getAttribute("data-tab-id");
    const before = await tabs.count();

    // Pointing at the link shows the position from Black's side.
    const preview = page.getByTestId("engine-line-preview");
    await there.hover();
    await expect(preview).toBeVisible();
    await expect(preview.locator(".cg-wrap")).toHaveClass(/orientation-black/);
    await page.mouse.move(10, 10);
    await expect(preview).toBeHidden();

    // A line the chapter no longer plays: told, and nothing opens.
    await shown.getByRole("button", { name: /1\.\.\.e6$/ }).click();
    await expect(page.getByText("Your repertoire no longer has this place.")).toBeVisible();
    await expect(tabs).toHaveCount(before);

    await there.click();
    await expect(tabs).toHaveCount(before + 1);
    await expect(active).not.toHaveAttribute("data-tab-id", boardTabId!);
    const board = page.locator(".cg-wrap").first();
    await expect(board.locator("svg.cg-shapes g[cgHash] line")).toHaveCount(1);
    await expect(board.locator("svg.cg-shapes g[cgHash] rect.cg-square-mark")).toHaveCount(1);
    await expect(board).toHaveClass(/orientation-black/);

    // The board's tab holds its own game; a second click shows the chapter's tab again.
    await page.locator(`button[data-tab-id="${boardTabId}"]`).click();
    await expect(page.locator("#bottomRight")).toContainText("e4");
    await page
        .getByTestId("personal-coach-body")
        .getByRole("button", { name, exact: true })
        .click();
    await expect(active).not.toHaveAttribute("data-tab-id", boardTabId!);
    await expect(tabs).toHaveCount(before + 1);
});

test("a wheel click on a repertoire link opens the chapter behind the board, at its position", async ({
    page,
    mockScenario,
}) => {
    const { shown, there } = await answerWithRepertoireLinks(page, mockScenario);
    const tabs = page.locator("button[data-tab-id]");
    const active = page.locator("button[data-tab-id][aria-selected='true']");
    const boardTabId = await active.getAttribute("data-tab-id");
    const before = await tabs.count();
    // A place that is gone is told as on a click.
    await shown.getByRole("button", { name: /1\.\.\.e6$/ }).click({ button: "middle" });
    await expect(page.getByText("Your repertoire no longer has this place.")).toBeVisible();
    await expect(tabs).toHaveCount(before);

    // The wheel opens the chapter behind the shown board, once, and lights its tab up.
    const lit = page.locator("[data-opened-in-background]");
    await there.click({ button: "middle" });
    await expect(tabs).toHaveCount(before + 1);
    await expect(lit).toHaveCount(1);
    await expect(lit.locator("[data-tab-id]")).not.toHaveAttribute("data-tab-id", boardTabId!);
    // Its label has the shown tab's text color, not the dimmed one.
    const color = (tab: Locator) => tab.evaluate((element) => getComputedStyle(element).color);
    expect(await color(lit.locator("[data-tab-id]"))).toBe(await color(active));
    await expect(active).toHaveAttribute("data-tab-id", boardTabId!);
    await expect(page.locator("#bottomRight")).toContainText("e4");
    await expect(lit).toHaveCount(0);
    await there.click({ modifiers: ["Control"] });
    await expect(lit).toHaveCount(1);
    await expect(tabs).toHaveCount(before + 1);
    await expect(active).toHaveAttribute("data-tab-id", boardTabId!);

    // The tab stands at the linked position when the player goes there.
    await tabs.last().click();
    await expect(active).not.toHaveAttribute("data-tab-id", boardTabId!);
    const board = page.locator(".cg-wrap").first();
    await expect(board).toHaveClass(/orientation-black/);
    await expect(board.locator("svg.cg-shapes g[cgHash] line")).toHaveCount(1);
    await expect(tabs).toHaveCount(before + 1);
});

test("a move and a line of another game open that game there, and the line goes into it", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await prepareCoach(page);
    const contentId = await gameContentId(OWN_GAME);
    const id = contentId.slice(0, 12);
    const game = {
        game: {
            sourceId: "database:my-games.db3",
            contentId,
            rowNumberHint: 3,
            players: "Felix – Elena",
            dateKey: "20261127",
            analysisKey: null,
        },
        orientation: "black" as const,
    };
    const afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const afterE5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    const answerWithMoves: PersonalTurnUpdate = {
        type: "completed",
        text: `Against Elena you met [[move:${id}:1...e5]] with 2.Nf3; [[at:${id}:2. Nc3 Nf6]] was an idea.`,
        segments: [
            { type: "text", text: "Against Elena you met " },
            { type: "gameMove", halfMoves: 2, san: "e5", startFen: afterE4, fen: afterE5, game },
            { type: "text", text: " with 2.Nf3; " },
            {
                type: "line",
                san: ["Nc3", "Nf6"],
                uci: ["b1c3", "g8f6"],
                startFen: afterE5,
                game,
                atFen: afterE5,
            },
            { type: "text", text: " was an idea." },
        ],
        board: { failedLines: 0 },
    };
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [answerWithMoves], delay: 300 },
            notebook_list_coach_changes: { result: [] },
            ...ownDatabaseCommands(),
        },
    });

    await page.goto("/");
    // The board's own game: 1.d4.
    const body = await openBoardCoach(page, [["d2", "d4"]]);
    await askCoach(body, "How did I meet 1...e5 last time?");
    const answer = body.getByTestId("personal-coach-answer");
    const move = answer.getByRole("button", {
        name: "Open the game Felix – Elena, Nov 27, 2026 at move 1...e5",
        exact: true,
    });
    await expect(move).toBeVisible();
    await expect(
        answer.getByRole("button", {
            name: "Open the game Felix – Elena, Nov 27, 2026 where this line starts",
        }),
    ).toBeVisible();
    const insert = { name: "Insert as variation", exact: true };
    await expect(answer.getByRole("button", insert)).toHaveCount(0);

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(body).toHaveScreenshot("coach-board-other-game.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Pointing at the move shows the other game's position; the board keeps its own.
    const notation = page.locator("#bottomRight");
    const boardTabId = await page
        .locator("button[data-tab-id][aria-selected='true']")
        .getAttribute("data-tab-id");
    await move.hover();
    await expect(page.getByTestId("engine-line-preview").locator("square.last-move")).toHaveCount(
        2,
    );
    await expect(notation).toContainText("d4");

    // The click opens the game on that move.
    await move.click();
    await expect(page.locator("button[data-tab-id][aria-selected='true']")).not.toHaveAttribute(
        "data-tab-id",
        boardTabId!,
    );
    await expect(notation.getByRole("button", { name: "e5", exact: true })).toHaveAttribute(
        "aria-current",
        "true",
    );
    // Opening it changed nothing; beside its own game the line can be inserted.
    await expect(notation.getByRole("button", { name: "♘c3", exact: true })).toHaveCount(0);
    await page.getByRole("tab", { name: "Coach", exact: true }).click();
    await page.getByTestId("personal-coach-answer").getByRole("button", insert).click();
    await expect(notation.getByRole("button", { name: "♘c3", exact: true })).toBeVisible();
    // The first board is as it was.
    await page.locator(`button[data-tab-id="${boardTabId}"]`).click();
    await expect(notation).toContainText("d4");
    await expect(notation).not.toContainText("e5");
});

test("a puzzle link in an answer opens the recorded attempt on an analysis board", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    await prepareCoach(page);
    const linkedAnswer: PersonalTurnUpdate = {
        type: "completed",
        text: "Let's look at it again: [[puzzle:run-1:4]].",
        segments: [
            { type: "text", text: "Let's look at it again: " },
            { type: "puzzle", puzzle: { session: "run-1", attempt: 4, puzzleId: 770261 } },
            { type: "text", text: "." },
        ],
        board: { failedLines: 0 },
    };
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [linkedAnswer], delay: 300 },
            notebook_list_coach_changes: { result: [] },
            coach_practice_puzzle: {
                result: {
                    puzzleId: 770261,
                    fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                    puzzle: {
                        kind: "tactic",
                        classifiedAs: null,
                        difficulty: 0,
                        playerRatingBefore: 1500,
                        tree: {
                            move: "e7e5",
                            children: [
                                { move: "g1f3", children: [{ move: "b8c6", children: [] }] },
                                { move: "d2d4", children: [{ move: "e5d4", children: [] }] },
                            ],
                        },
                        verdict: {
                            isCorrect: false,
                            tooShort: false,
                            ratingChange: -8,
                            playerRating: 1492,
                            puzzleRating: 1800,
                            rated: true,
                            ratingPending: false,
                            feedback: { code: "opponentDefenseWeak", sans: ["Nf3"] },
                            correctVariation: ["e7e5", "b1c3", "g8f6"],
                            incorrectMove: "g1f3",
                            correctMove: "f1c4",
                            incorrectMovePath: [0],
                        },
                    },
                } satisfies PracticePuzzleRecord,
            },
        },
    });
    await page.goto("/");
    const body = await openBoardCoach(page, []);
    await askCoach(body, "Which puzzle should I look at?");
    const answer = body.getByTestId("personal-coach-answer");
    const link = answer.getByRole("button", { name: "Open Puzzle #770261", exact: true });
    await expect(link).toBeVisible();
    await expect(answer).not.toContainText("[[");
    const before = await page.locator("button[data-tab-id]").count();
    await link.click();
    await expect(page.locator("button[data-tab-id]")).toHaveCount(before + 1);
    await expect(page.locator("button[data-tab-id][aria-selected='true']")).toContainText(
        "Puzzle #770261",
    );
    const notation = page.locator("#bottomRight");
    await expect(notation).toContainText(
        "Puzzle #770261 · Puzzle rating: 1800 · Incorrect · Nf3 is not the opponent's best defense.",
    );
    // Both submitted branches, the correction and the solution.
    for (const text of ["exd4", "Correct move", "Solution", "c6"])
        await expect(notation).toContainText(text);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(notation).toHaveScreenshot("coach-board-recorded-puzzle.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("a move of the board's game in an answer puts the board on that move, and the answer can be selected", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await prepareCoach(page);
    const movesAnswer: PersonalTurnUpdate = {
        type: "completed",
        text: "Black's [[move:1...e5]] keeps the centre balanced; after [[move:2.Nf3]] the knight hits it.",
        segments: [
            { type: "text", text: "Black's " },
            {
                type: "gameMove",
                halfMoves: 2,
                san: "e5",
                startFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
            },
            { type: "text", text: " keeps the centre balanced; after " },
            {
                type: "gameMove",
                halfMoves: 3,
                san: "Nf3",
                startFen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
                fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2",
            },
            { type: "text", text: " the knight hits it." },
        ],
        board: { failedLines: 0 },
    };
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [movesAnswer], delay: 300 },
            notebook_list_coach_changes: { result: [] },
        },
    });

    await page.goto("/");
    const body = await openBoardCoach(page, [
        ["e2", "e4"],
        ["e7", "e5"],
        ["g1", "f3"],
    ]);
    await askCoach(body, "What was the idea of my first moves?");

    const answer = body.getByTestId("personal-coach-answer");
    const goToE5 = answer.getByRole("button", { name: "Go to move 1...e5", exact: true });
    await expect(goToE5).toBeVisible();
    await expect(answer.getByTestId("coach-game-move")).toHaveCount(2);
    await expect(answer).not.toContainText("[[");

    // Questions and answers can be marked and copied, the moves included.
    for (const part of [
        body.getByTestId("personal-coach-question"),
        answer.getByText("keeps the centre balanced"),
        goToE5,
    ]) {
        expect(await part.evaluate((element) => getComputedStyle(element).userSelect)).toBe("text");
    }

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(body).toHaveScreenshot("coach-board-game-move.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    const notation = page.locator("#bottomRight");
    const notationMove = (san: string) => notation.getByRole("button", { name: san, exact: true });
    await expect(notationMove("♘f3")).toHaveAttribute("aria-current", "true");
    // Pointing at the move previews it, marked, and leaves the board on 2.Nf3.
    const preview = page.getByTestId("engine-line-preview");
    await goToE5.hover();
    await expect(preview.locator("square.last-move")).toHaveCount(2);
    await expect(preview.locator("piece")).toHaveCount(32);
    await expect(goToE5).toHaveAttribute("data-previewed", "true");
    await expect(notationMove("♘f3")).toHaveAttribute("aria-current", "true");
    // The click shows it on the board instead of the preview.
    await goToE5.click();
    await expect(preview).toHaveCount(0);
    await expect(notationMove("e5")).toHaveAttribute("aria-current", "true");
    // Only the cursor moved: the game keeps its three moves.
    await expect(notationMove("♘f3")).toBeVisible();
});

test("lines from later moments of the game preview from their own start while the board stays (f-20261215-19)", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    await prepareCoach(page);
    // Byrne - Fischer 1956, asked about with the board at the start.
    const line = (startFen: string, ...san: string[]) => ({
        type: "line" as const,
        san,
        uci: [],
        startFen,
    });
    const text = (value: string) => ({ type: "text" as const, text: value });
    const wholeGame: PersonalTurnUpdate = {
        type: "completed",
        text: "Better was [[at:11. Be2 Nfd7]]. Not [[at:18. Bxe6 Qb5+ Kg1 Ne2+]]. Later [[at:25... Rxa2]] was also good, and at the start [[at:2... d6]]",
        segments: [
            text("Better was "),
            line(
                "r2q1rk1/pp2ppbp/1np2np1/2Q5/3PPBb1/2N2N2/PP3PPP/3RKB1R w K - 5 11",
                "Be2",
                "Nfd7",
            ),
            text(". Not "),
            line(
                "r3r1k1/pp3pbp/1qp1b1p1/2B5/2BP4/Q1n2N2/P4PPP/3R1K1R w - - 4 18",
                "Bxe6",
                "Qb5+",
                "Kg1",
                "Ne2+",
            ),
            text(". Later "),
            line("4r1k1/1p3pbp/1Qp3p1/8/r1b5/2n2N2/P4PPP/3R2KR b - - 0 25", "Rxa2"),
            text(" was also good, and at the start "),
            line("rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2", "d6"),
        ],
        board: { failedLines: 0 },
    };
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [wholeGame], delay: 300 },
            notebook_list_coach_changes: { result: [] },
        },
    });

    await page.goto("/");
    const body = await openBoardCoach(page, [
        ["e2", "e4"],
        ["e7", "e5"],
        ["g1", "f3"],
    ]);
    await page.getByRole("button", { name: "Go to start", exact: true }).click();
    const notation = page.locator("#bottomRight");
    const playedMoves = (await notation.innerText()).trim();
    await askCoach(body, "Analyse my whole game.");
    const lines = body.getByTestId("personal-coach-answer").getByTestId("coach-line");
    await expect(lines).toHaveCount(4);
    // The board stands at the start: no move is the current one.
    await expect(notation.locator("[aria-current='true']")).toHaveCount(0);

    const preview = page.getByTestId("engine-line-preview");
    // [line, the number it starts with, its move to point at, the pieces on the preview then]
    for (const [index, number, move, count] of [
        [0, "11.", 1, 30],
        [1, "18.", 1, 24],
        [2, "25...", 0, 19],
    ] as const) {
        const button = lines.nth(index).getByRole("button").nth(move);
        await expect(lines.nth(index)).toContainText(number);
        await button.scrollIntoViewIfNeeded();
        await button.hover();
        await expect(preview).toBeVisible();
        await expect(preview.locator("piece")).toHaveCount(count);
        await expect(preview.locator("square.last-move")).toHaveCount(2);
        // The whole preview board stays in the window.
        await expect(preview).toBeInViewport({ ratio: 1 });
        await page.mouse.move(2, 2);
        await expect(preview).toHaveCount(0);
    }
    // Previewing changed neither the board nor the game.
    await expect(notation.locator("[aria-current='true']")).toHaveCount(0);
    expect((await notation.innerText()).trim()).toBe(playedMoves);
    // This board's game does not reach the first three positions: nothing can be inserted there.
    const unavailable = lines.getByRole("button", {
        name: "The position this line starts from is not in the game",
    });
    await expect(unavailable).toHaveCount(3);
    for (const button of await unavailable.all()) await expect(button).toBeDisabled();

    // The keyboard opens the preview too, and moving on closes it.
    await composerOf(body).focus();
    await page.keyboard.press("Shift+Tab");
    for (let step = 0; step < 12 && (await preview.count()) === 0; step += 1) {
        await page.keyboard.press("Shift+Tab");
    }
    await expect(preview).toBeVisible();
    await composerOf(body).focus();
    await expect(preview).toHaveCount(0);
    await assertAccessible();

    // The last line goes into the game at its own start, after 2.Nf3.
    await lines.nth(3).getByRole("button", { name: "Insert as variation" }).click();
    await expect(notation.getByRole("button", { name: "d6", exact: true })).toHaveAttribute(
        "aria-current",
        "true",
    );
});

/**
 * How long a check waits for the app's deferred focus move: it runs one macrotask after a pointer
 * release, so this is ample.
 */
const FOCUS_SETTLE_MS = 150;

test("a question marked by a drag in the board's Coach panel stays marked after the release, and the move keys still step", async ({
    page,
    mockScenario,
}) => {
    const firstMoveAnswer: PersonalTurnUpdate = {
        type: "completed",
        text: "You opened with 1. e4.",
        segments: [{ type: "text", text: "You opened with 1. e4." }],
        board: { failedLines: 0 },
    };
    await prepareCoach(page);
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [firstMoveAnswer], delay: 300 },
            notebook_list_coach_changes: { result: [] },
        },
    });

    await page.goto("/");
    const body = await openBoardCoach(page, [["e2", "e4"]]);
    await askCoach(body, "What was my first move in this game?");
    const answer = body.getByTestId("personal-coach-answer");
    await expect(answer).toContainText("You opened with 1. e4.");
    const chessboard = page.getByRole("group", { name: /^Chessboard, / });
    const markedText = () => page.evaluate(() => document.getSelection()?.toString() ?? "");

    // Drag across the question, as a user marks it to copy it.
    const question = body.getByTestId("personal-coach-question");
    await question.scrollIntoViewIfNeeded();
    const box = (await question.boundingBox())!;
    // From the start of its first line to the end of its last: it wraps in narrow windows.
    await page.mouse.move(box.x + 4, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 4, box.y + box.height - 12, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(FOCUS_SETTLE_MS);
    expect(await markedText()).toContain("What was my first move");
    await expect(chessboard).not.toBeFocused();

    // Focus stays on the page, where the move keys still step the game.
    const notation = page.locator("#bottomRight");
    const e4 = notation.getByRole("button", { name: "e4", exact: true });
    await expect(e4).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(e4).not.toHaveAttribute("aria-current", "true");

    // A plain click in the answer unmarks the text and hands the move keys back to the board.
    await answer.click();
    await page.waitForTimeout(FOCUS_SETTLE_MS);
    expect(await markedText()).toBe("");
    await expect(chessboard).toBeFocused();
});

/** A completed answer of `paragraphs` paragraphs, long enough to fill the transcript quickly. */
function longAnswer(topic: string, paragraphs: number): PersonalTurnUpdate {
    const text = Array.from(
        { length: paragraphs },
        (_, index) =>
            `${topic}, point ${index + 1}: compare the candidate moves, check the opponent's forcing replies first, and only then decide on the plan you want to follow.`,
    ).join("\n\n");
    return { type: "completed", text, segments: [{ type: "text", text }] };
}

test("the Coach's transcript keeps its end in view: a sent question at once, notebook changes loaded after the answer, and a way back for a reader who scrolled up", async ({
    page,
    mockScenario,
}) => {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await prepareCoach(page);
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: {
                results: [
                    longAnswer("Time management", 8),
                    longAnswer("Quiet positions", 8),
                    longAnswer("Classical games", 3),
                ],
                hold: true,
            },
            // The changes of an answer arrive after the answer itself, as from the notebook store.
            notebook_list_coach_changes: { results: [[], [], [noted]], delay: 600 },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const dock = page.getByTestId("assistant-panel");
    await expect(dock).toHaveAttribute("data-mode", "coach");
    const transcript = dock
        .locator(".mantine-ScrollArea-viewport")
        .filter({ has: page.getByTestId("personal-coach-answer") });
    const distanceFromEnd = () =>
        transcript.evaluate((element) =>
            Math.round(element.scrollHeight - element.scrollTop - element.clientHeight),
        );

    const answered = async (question: string, count: number) => {
        await askCoach(dock, question);
        await expect(dock.getByTestId("personal-coach-running")).toBeVisible();
        await releaseHeld(page, "personal_turn");
        await expect(dock.getByTestId("personal-coach-answer")).toHaveCount(count);
    };
    await answered("How should I use my clock?", 1);
    await answered("What keeps me thinking in quiet positions?", 2);
    // The transcript is taller than its frame now.
    expect(
        await transcript.evaluate((element) => element.scrollHeight > element.clientHeight),
    ).toBe(true);

    // The question shows the moment it is sent, while nothing has been streamed yet.
    const question = "I play 90 minutes for 40 moves plus 30 minutes, with 30 seconds a move.";
    await askCoach(dock, question);
    const asked = transcript.getByText(question, { exact: true });
    await expect(asked).toBeInViewport();
    await expect.poll(distanceFromEnd).toBeLessThanOrEqual(1);

    // The answer ends; its notebook change arrives later and is brought into view too.
    await releaseHeld(page, "personal_turn");
    const change = dock.getByTestId("personal-coach-changes");
    await expect(change).toContainText("Plays 1. e4");
    await expect(change).toBeInViewport();
    await expect.poll(distanceFromEnd).toBeLessThanOrEqual(1);
    const latest = dock.getByRole("button", { name: "Latest", exact: true });
    await expect(latest).toHaveCount(0);

    // A reader who scrolls up stays there and is offered the way back to the end.
    await transcript.evaluate((element) => {
        element.scrollTop = 0;
    });
    // It stays over the transcript's visible part, not at the transcript's far end.
    await expect(latest).toBeInViewport();
    await expect(change).not.toBeInViewport();
    await latest.click();
    await expect(change).toBeInViewport();
    await expect.poll(distanceFromEnd).toBeLessThanOrEqual(1);
    await expect(latest).toHaveCount(0);
});

/** A paragraph of a board answer, long enough to wrap, with a line from the position after 1. e4. */
const linedParagraph = (topic: string, index: number) =>
    `${topic} ${index}: after [[e5 Nf3 Nc6 Bb5 a6]] compare the candidate moves, check the forcing replies first, and only then decide on the plan.`;
const linedText = (topic: string, paragraphs: number) =>
    Array.from({ length: paragraphs }, (_, index) => linedParagraph(topic, index + 1)).join("\n\n");

/** What the native side makes of the line in every `linedParagraph`. */
const linedMarks: PersonalTurnUpdate = {
    type: "marks",
    marks: [
        {
            written: "e5 Nf3 Nc6 Bb5 a6",
            segment: {
                type: "line",
                san: ["e5", "Nf3", "Nc6", "Bb5", "a6"],
                uci: [],
                startFen: null,
            },
        },
    ],
};

/** The finished board answer whose text `linedText` streamed. */
function linedAnswer(topic: string, paragraphs: number): PersonalTurnUpdate {
    const text = linedText(topic, paragraphs);
    const segments = text
        .split(/\[\[|\]\]/)
        .map((part, index) =>
            index % 2 === 0
                ? { type: "text" as const, text: part }
                : { type: "line" as const, san: part.split(" "), uci: [], startFen: null },
        );
    return { type: "completed", text, segments, board: { failedLines: 0 } };
}

/** The turn id of the conversation's question number `count`, once it has been sent. */
async function turnOfQuestion(page: Page, count: number): Promise<string> {
    const ids = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "personal_turn")
                .map(({ args }) => String(args.id)),
        );
    await expect.poll(async () => (await ids()).length).toBe(count);
    return (await ids())[count - 1];
}

/** How far the paragraph that begins with `start` is below the transcript's upper edge. */
const paragraphOffset = (transcript: Locator, start: string) =>
    transcript.evaluate((viewport, start) => {
        const walker = document.createTreeWalker(viewport, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode;
            const at = node.textContent?.indexOf(start) ?? -1;
            if (at < 0) continue;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + start.length);
            return range.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        }
        throw new Error(`"${start}" is not in the transcript`);
    }, start);

/** Scrolls as the reader does until the paragraph that begins with `start` is near the top. */
async function readFrom(transcript: Locator, start: string) {
    // The figurine font loads with the first answer and wraps its lines anew. The transcript keeps
    // the reader's line in place then, but only to a pixel.
    await waitForFontsSettled(transcript.page());
    const offset = await paragraphOffset(transcript, start);
    await transcript.evaluate((viewport, by) => {
        viewport.scrollTop += by;
    }, offset - 12);
    await expect
        .poll(async () => Math.round(await paragraphOffset(transcript, start)))
        .toBeGreaterThanOrEqual(11);
}

const transcriptOf = (body: Locator) =>
    body
        .locator(".mantine-ScrollArea-viewport")
        .filter({ has: body.page().locator("[data-transcript-message]") });

test("a reader who scrolled up keeps the paragraph in place: at the finish, across a new round, and after another tab (f-20261215-16)", async ({
    page,
    mockScenario,
    emitTauriEvent,
}) => {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await prepareCoach(page);
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [linedAnswer("First", 14), dockAnswer], hold: true },
            notebook_list_coach_changes: { result: [] },
        },
    });
    await page.goto("/");
    const body = await openBoardCoach(page, [["e2", "e4"]]);
    const transcript = transcriptOf(body);
    const latest = body.getByRole("button", { name: "Latest", exact: true });
    let turn = "";
    const stream = (update: PersonalTurnUpdate) =>
        emitTauriEvent({ event: "personal-turn-event", payload: { turn, update } });
    const expectInPlace = async (start: string, offset: number) => {
        // Two frames: a wrong position would be painted by then.
        await page.evaluate(
            () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        expect(Math.abs((await paragraphOffset(transcript, start)) - offset)).toBeLessThanOrEqual(
            3,
        );
        await expect(latest).toBeVisible();
    };

    await askCoach(body, "Which plan does Black have?");
    turn = await turnOfQuestion(page, 1);

    // While it is written a closed line is a line, and an unclosed one is not shown yet.
    await stream(linedMarks);
    const firstText = linedText("First", 14);
    await stream({ type: "text", delta: `${firstText.slice(0, firstText.lastIndexOf(" a6]]"))}` });
    const running = body.getByTestId("personal-coach-running");
    await expect(running.getByTestId("coach-line")).toHaveCount(13);
    await expect(running).not.toContainText("[[");
    await stream({ type: "text", delta: firstText.slice(firstText.lastIndexOf(" a6]]")) });
    await expect(running.getByTestId("coach-line")).toHaveCount(14);

    await readFrom(transcript, "First 6:");
    let offset = await paragraphOffset(transcript, "First 6:");
    await releaseHeld(page, "personal_turn");
    await expect(body.getByTestId("personal-coach-answer")).toHaveCount(1);
    await expectInPlace("First 6:", offset);

    // Another tab and back: the same paragraph.
    await page.getByRole("button", { name: "New Tab", exact: true }).click();
    await expect(body).toBeHidden();
    await page
        .getByRole("tab", { name: /Analysis Board/ })
        .first()
        .click();
    await expect(body).toBeVisible();
    await expectInPlace("First 6:", offset);

    // A text written before a look-up stays when the next round begins.
    await askCoach(body, "And for White?");
    turn = await turnOfQuestion(page, 2);
    await stream(linedMarks);
    await stream({ type: "text", delta: linedText("Second", 12) });
    await expect(running).toContainText("Second 12:");
    await readFrom(transcript, "Second 5:");
    offset = await paragraphOffset(transcript, "Second 5:");
    await stream({ type: "reset" });
    await expectInPlace("Second 5:", offset);
    await stream({ type: "text", delta: linedText("Third", 12) });
    await expect(running).toContainText("Third 12:");
    await expectInPlace("Second 5:", offset);
});

test("moves, lines and links of an answer work while it is still written, and stay when it is stopped", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await prepareCoach(page);
    const written =
        "**[[move:1.e4]]** was fine. Against it try [[at:1... c5 Nf3]], as in your file [[rep:k3f9]].\n\nNext";
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [{ type: "cancelled", text: written }], hold: true },
            notebook_list_coach_changes: { result: [] },
        },
    });
    await page.goto("/");
    const body = await openBoardCoach(page, [
        ["e2", "e4"],
        ["e7", "e5"],
    ]);
    await askCoach(body, "What else could Black play?");
    const turn = await turnOfQuestion(page, 1);
    const stream = (update: PersonalTurnUpdate) =>
        emitTauriEvent({ event: "personal-turn-event", payload: { turn, update } });
    const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    await stream({
        type: "marks",
        marks: [
            {
                written: "move:1.e4",
                segment: {
                    type: "gameMove",
                    halfMoves: 1,
                    san: "e4",
                    startFen: start,
                    fen: afterE4,
                },
            },
            {
                written: "at:1... c5 Nf3",
                segment: {
                    type: "line",
                    san: ["c5", "Nf3"],
                    uci: [],
                    startFen: afterE4,
                    atFen: afterE4,
                },
            },
        ],
    });
    await stream({ type: "text", delta: written });

    const running = body.getByTestId("personal-coach-running");
    const move = running.getByTestId("coach-game-move");
    const line = running.getByTestId("coach-line");
    await expect(move).toHaveText("1.e4");
    await expect(running).not.toContainText("**");
    await expect(line).toContainText("c5");
    const insert = line.getByRole("button", { name: "Insert as variation" });
    await expect(insert).toBeEnabled();

    // A link that needed a look-up comes while the text goes on.
    const link = running.getByRole("button", { name: /Sicilian/ });
    await expect(link).toHaveCount(0);
    await stream({
        type: "marks",
        marks: [
            {
                written: "rep:k3f9",
                segment: {
                    type: "repertoire",
                    link: { fileKey: "file-1", fileName: "Sicilian", chapter: null },
                },
            },
        ],
    });
    await expect(link).toBeVisible();

    // A click puts the board on the move while the answer is still being written.
    const pawns = page.locator("cg-board").first().locator("piece.pawn.black");
    const rows = () =>
        pawns.evaluateAll((all) => new Set(all.map((pawn) => pawn.getBoundingClientRect().y)).size);
    await expect.poll(rows).toBe(2);
    await move.click();
    await expect.poll(rows, "the black pawn is back on e7").toBe(1);
    await expect(insert).toBeEnabled();
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(body).toHaveScreenshot("coach-board-live-marks.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Stopped here, the answer keeps what it had.
    await releaseHeld(page, "personal_turn");
    const answer = body.getByTestId("personal-coach-answer");
    await expect(answer.getByTestId("coach-game-move")).toHaveText("1.e4");
    await expect(answer.getByTestId("coach-line")).toHaveCount(1);
    await expect(answer.getByRole("button", { name: /Sicilian/ })).toBeVisible();
});

test("a long answer offers the way back to its question (f-20261215-20)", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await prepareCoach(page);
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: {
                results: [linedAnswer("First", 14), dockAnswer, dockAnswer],
                hold: true,
            },
            notebook_list_coach_changes: { result: [] },
        },
    });
    await page.goto("/");
    const body = await openBoardCoach(page, [["e2", "e4"]]);
    const transcript = transcriptOf(body);
    const latest = body.getByRole("button", { name: "Latest", exact: true });
    const toQuestion = body.getByRole("button", { name: "My question", exact: true });
    // At 200 % text the panel around the transcript scrolls too: what counts is the transcript.
    const atTop = (question: string) =>
        expect
            .poll(async () => Math.abs(await paragraphOffset(transcript, question)))
            .toBeLessThanOrEqual(32);

    await askCoach(body, "Which plan does Black have?");
    await releaseHeld(page, "personal_turn");
    await expect(body.getByTestId("personal-coach-answer")).toHaveCount(1);
    await expect(toQuestion).toBeVisible();
    await expect(latest).toHaveCount(0);
    // It does not cover the end of the answer, which cannot be scrolled out from under it.
    const answerEnd = (await body.getByTestId("personal-coach-answer").boundingBox())!;
    expect((await toQuestion.boundingBox())!.y).toBeGreaterThanOrEqual(
        answerEnd.y + answerEnd.height,
    );
    await toQuestion.click();
    await atTop("Which plan does Black have?");
    await expect(toQuestion).toHaveCount(0);
    await latest.click();
    await expect(toQuestion).toBeVisible();

    // In the middle of the answer both ways are offered, side by side.
    await readFrom(transcript, "First 6:");
    await expect(toQuestion).toBeVisible();
    await expect(latest).toBeVisible();
    const [up, down] = [await toQuestion.boundingBox(), await latest.boundingBox()];
    expect(
        up!.x + up!.width <= down!.x || up!.y + up!.height <= down!.y,
        "the two buttons do not cover each other",
    ).toBe(true);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(body).toHaveScreenshot("coach-board-ways.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // A short answer needs no way back.
    await askCoach(body, "Thanks?");
    await releaseHeld(page, "personal_turn");
    await expect(body.getByTestId("personal-coach-answer")).toHaveCount(2);
    await expect(toQuestion).toHaveCount(0);

    // While an answer is written it works too, and what follows leaves the reader there.
    await askCoach(body, "What about the endgame?");
    const turn = await turnOfQuestion(page, 3);
    const stream = (delta: string) =>
        emitTauriEvent({
            event: "personal-turn-event",
            payload: { turn, update: { type: "text", delta } },
        });
    await stream(linedText("Endgame", 12));
    await toQuestion.click();
    await atTop("What about the endgame?");
    await stream(`\n\n${linedText("Later", 12)}`);
    await expect(body.getByTestId("personal-coach-running")).toContainText("Later 12:");
    await atTop("What about the endgame?");
});

const PAGE_PICTURE = `data:image/jpeg;base64,${readFileSync(
    new URL("./book-page.jpg", import.meta.url),
).toString("base64")}`;

test("a question's text and picture are still there after another tab", async ({
    page,
    mockScenario,
}) => {
    await prepareCoach(page);
    await mockScenario({
        commands: {
            ...commands(),
            coach_chat_choose_pictures: {
                result: {
                    photos: [
                        {
                            dataUrl: PAGE_PICTURE,
                        },
                    ],
                    skipped: 0,
                    failed: 0,
                },
            },
        },
    });
    await page.goto("/");
    const body = await openBoardCoach(page, [["e2", "e4"]]);
    const field = body.locator("textarea").first();
    await field.fill("What is this position?");
    await body.getByRole("button", { name: "Attach pictures" }).click();
    await expect(body.getByTestId("ai-composer-picture")).toHaveCount(1);

    await page.getByRole("button", { name: "New Tab", exact: true }).click();
    await expect(body).toHaveCount(0);
    await page
        .getByRole("tab", { name: /Analysis/ })
        .first()
        .click();
    await expect(body).toBeVisible();
    await expect(field).toHaveValue("What is this position?");
    await expect(body.getByTestId("ai-composer-picture")).toHaveCount(1);
    await body.getByRole("button", { name: "Remove picture" }).click();
    await expect(body.getByTestId("ai-composer-picture")).toHaveCount(0);
});

test("a question sent while the Coach answers waits, comes back with ↑ to edit, and goes out when the answer ends", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00Z"));
    await prepareCoach(page);
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: {
                results: [longAnswer("Time management", 2), longAnswer("Quiet positions", 2)],
                hold: true,
            },
        },
    });

    await page.goto("/coach");
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const dock = page.getByTestId("assistant-panel");
    await expect(dock).toHaveAttribute("data-mode", "coach");

    await askCoach(dock, "How should I use my clock?");
    await expect(dock.getByTestId("personal-coach-running")).toBeVisible();
    // Send stays beside Stop; the next question waits for the answer.
    await expect(dock.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await askCoach(dock, "And what about quiet positions?");
    const waiting = dock.getByTestId("personal-coach-waiting");
    await expect(waiting).toContainText("And what about quiet positions?");
    await expect(waiting).toContainText("Sent when the answer ends");
    await expect(composerOf(dock)).toHaveValue("");

    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await expect(dock).toHaveScreenshot("coach-board-waiting-question.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // ↑ in the empty field brings it back to edit; Enter lets it wait again.
    await composerOf(dock).press("ArrowUp");
    await expect(waiting).toHaveCount(0);
    await expect(composerOf(dock)).toHaveValue("And what about quiet positions?");
    await composerOf(dock).press("End");
    await composerOf(dock).pressSequentially(" With 30 seconds a move.");
    await composerOf(dock).press("Enter");
    await expect(waiting).toContainText("With 30 seconds a move.");

    // The answer ends: the waiting question goes out by itself.
    await releaseHeld(page, "personal_turn");
    await expect(dock.getByTestId("personal-coach-answer")).toHaveCount(1);
    await expect(waiting).toHaveCount(0);
    await expect(dock.getByTestId("personal-coach-running")).toBeVisible();
    await expect(
        dock.getByText("And what about quiet positions? With 30 seconds a move.", { exact: true }),
    ).toBeVisible();
    await releaseHeld(page, "personal_turn");
    await expect(dock.getByTestId("personal-coach-answer")).toHaveCount(2);
});

// A Windows user's window of about 800×630 left the Coach panel shorter than its transcript
// and composer together. The panel scrolled, stayed at the composer, and her question with the
// provider's refusal sat above it unseen (2026-12-05). At 200 % text the transcript's own minimum
// height is taller than the panel, so showing the transcript's lower edge is not enough.
for (const { name, width, height, fontScale } of [
    { name: "a short window", width: 800, height: 630, fontScale: 100 },
    { name: "a panel shorter than the transcript", width: 1440, height: 900, fontScale: 200 },
]) {
    test(`in ${name} the board's Coach scrolls its newest message into view`, async ({
        page,
        mockScenario,
    }) => {
        await page.setViewportSize({ width, height });
        await page.addInitScript((scale) => {
            localStorage.setItem("font-size", JSON.stringify(scale));
        }, fontScale);
        await prepareCoach(page);
        const refused: PersonalTurnUpdate = { type: "failed", error: "rateLimited", text: "" };
        await mockScenario({ commands: { ...commands(), personal_turn: { result: refused } } });
        await page.goto("/");
        const body = await openBoardCoach(page, []);
        await askCoach(body, "When did I make a mistake?");

        const refusal = body
            .getByRole("alert")
            .filter({ hasText: "The service is limiting requests." });
        await expect(body.getByText("When did I make a mistake?")).toBeInViewport({ ratio: 1 });
        await expect(refusal).toBeInViewport({ ratio: 1 });
    });
}

test("a ChessDB check asks nothing before its notice is accepted, then runs, pauses and finishes", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    await prepareCoach(page);
    await page.addInitScript(
        (workspace) => localStorage.setItem("file-workspace", JSON.stringify(workspace)),
        filesWorkspaceFixture.workspace,
    );
    await mockScenario({
        commands: {
            ...commands(),
            personal_turn: { results: [dockAnswer], hold: true },
            personal_tool_answer: { result: null },
            notebook_list_coach_changes: { result: [] },
            coach_chessdb_answers: { result: [] },
            coach_chessdb_answer_save: { result: null },
            ...repertoireCommands(),
        },
    });
    const asked: URL[] = [];
    // The first position is answered; after it ChessDB is at its limit until the check resumes.
    let limited = true;
    await page.route("https://www.chessdb.cn/**", async (route) => {
        asked.push(new URL(route.request().url()));
        if (limited && asked.length > 1) {
            await route.fulfill({ json: { status: "rate limit exceeded" } });
            return;
        }
        const black = asked.at(-1)!.searchParams.get("board")!.includes("3P4/8/PPP1PPPP");
        await route.fulfill({
            json: {
                status: "ok",
                moves: [
                    {
                        uci: black ? "g8f6" : "g7g6",
                        san: black ? "Nf6" : "g6",
                        score: 5,
                        rank: 2,
                        note: "!",
                    },
                ],
            },
        });
    });

    await page.goto("/");
    const body = await openBoardCoach(page, [["e2", "e4"]]);
    await askCoach(body, "Check my repertoire with ChessDB");
    const turn = await turnOfQuestion(page, 1);
    const answerOf = (call: string) =>
        page.evaluate(
            (id) =>
                window.__E2E_TAURI__
                    .invocations()
                    .find(
                        ({ command, args }) =>
                            command === "personal_tool_answer" && args.call === id,
                    )?.args.outcome,
            call,
        );
    let calls = 0;
    const check = async (request: object) => {
        const call = `call-${(calls += 1)}`;
        await emitTauriEvent({
            event: "personal-tool-request",
            payload: { turn, call, request: { kind: "checkRepertoire", request } },
        });
        await expect.poll(() => answerOf(call), { timeout: 10_000 }).toMatchObject({ kind: "ok" });
        return ((await answerOf(call)) as { text: string }).text;
    };
    const start = {
        action: "start",
        part: { file: null, chapters: null, color: null },
        reuseDays: 30,
    };
    const line = body.page().getByTestId("repertoire-check-line");
    const notice = page.getByRole("dialog", { name: "Check your repertoire with ChessDB" });

    expect(await check(start)).toContain("nothing is sent before they accept it");
    await expect(notice).toBeVisible();
    await waitForTransitionsSettled(page);
    await assertAccessible();
    await expect(notice).toHaveScreenshot("coach-board-chessdb-notice.png");
    await notice.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(notice).toBeHidden();
    expect(await check({ action: "status" })).toBe("There is no check.");
    await expect(line).toHaveCount(0);
    expect(asked).toHaveLength(0);

    await check(start);
    await notice.getByRole("button", { name: "Accept and start", exact: true }).click();
    await expect(line).toContainText("1 of 2 positions");
    await expect(line).toContainText("ChessDB takes no more questions");
    await line.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(line).toContainText("Paused.");
    await assertNoHorizontalOverflow();
    await page.mouse.move(10, 10);
    await expect(line).toHaveScreenshot("coach-board-chessdb-paused.png");
    const before = asked.length;
    await page.waitForTimeout(1_500);
    expect(asked).toHaveLength(before);
    limited = false;
    await line.getByRole("button", { name: "Resume", exact: true }).click();
    await expect(line).toContainText("Finished.", { timeout: 15_000 });
    // Two positions with Black to move, and only their moves were asked for.
    expect(new Set(asked.map((url) => url.searchParams.get("board"))).size).toBe(2);
    expect(asked.every((url) => url.searchParams.get("action") === "queryall")).toBe(true);
    await line.getByRole("button", { name: "Hide", exact: true }).click();
    await expect(line).toHaveCount(0);
    await releaseHeld(page, "personal_turn");
});
