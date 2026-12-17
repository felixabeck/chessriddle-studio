import type { Page } from "@playwright/test";
import type { PersonalTurnInput, Token } from "../src/bindings/generated";
import {
    activeWorkspaceTab,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    playBoardMove,
    seedAnalysisEngines,
    seedBoardLayouts,
    selectFilesTreeRow,
    test,
} from "./fixtures";

// f-20261212-03: a Practice session with one wrong answer, one retry and the shown answer is
// stored attempt by attempt, and "Feedback from the Coach" on the board starts a Coach turn that
// carries that session.

const REVISION = "e2e-practice-coach-feedback-rev-1";

const repertoireFile = {
    ...filesWorkspaceFixture.pgnFile,
    handle: { id: { id: "practice-coach-feedback" }, kind: "fileWorkspace" as const },
    name: "Queen's Gambit",
    metadata: { type: "repertoire" as const, tags: [] },
    gameCount: 1,
};

// White's repertoire: one card, 2. c4 after 1. d4 d5.
const pgn =
    '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "Repertoire"]\n[Black "?"]\n[Result "*"]\n\n' +
    "1. d4 d5 2. c4 *";

const tokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "Repertoire" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    { type: "San", value: "d4" },
    { type: "San", value: "d5" },
    { type: "San", value: "c4" },
    { type: "Outcome", value: "*" },
];

function buildCommands() {
    const chapters = [{ pgn, stamp: "d".repeat(64), revision: REVISION, present: true }];
    return filesWorkspaceCommands([[repertoireFile]], {
        count_pgn_games: { result: 1 },
        read_games: { pgnGames: chapters },
        read_game: { pgnGames: chapters },
        file_revision: { result: REVISION },
        lex_pgn: { pgnTokens: { [pgn]: tokens } },
        coach_practice_session_append: { result: { stored: 1, cut: false, lastNumber: 1 } },
        coach_practice_session_end: { result: true },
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
        notebook_list_coach_changes: { result: [] },
        // A board turn holds the tab's analysis reservation.
        prepare_analysis: { result: "analysis-ticket" },
        cancel_analysis: { result: null },
        prepare_native_read: { result: "read-ticket" },
        cancel_native_read: { result: null },
        personal_turn: {
            results: [
                {
                    type: "completed",
                    text: "You found 2. c4 only after two tries.",
                    segments: [{ type: "text", text: "You found 2. c4 only after two tries." }],
                    board: { failedLines: 0 },
                },
            ],
        },
    });
}

async function openPractice(page: Page) {
    await seedBoardLayouts(page);
    await seedAnalysisEngines(page, [
        { id: "stockfish", name: "Stockfish 17", handleId: "engine-handle" },
    ]);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("auto-save", "false");
        localStorage.setItem("personal-coach-notice-accepted-v21", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await page.locator('[data-line-index="0"] [role="button"]').dblclick();
    await expect(page).toHaveURL("/");
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ gameNumber: 0 });
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
}

function invocations(page: Page, command: string) {
    return page.evaluate(
        (name) =>
            window.__E2E_TAURI__
                .invocations()
                .filter((invocation) => invocation.command === name)
                .map(({ args }) => args),
        command,
    );
}

test("practice-coach-feedback: the session's attempts are stored and the board's Coach gets the session", async ({
    page,
    mockScenario,
}) => {
    test.setTimeout(90_000);
    await mockScenario({ commands: buildCommands() });
    await openPractice(page);
    const board = page.locator("cg-board").first();

    await page.getByRole("button", { name: /Practice Full Repertoire/ }).click();
    await expect(page.getByText("Make your move on the board...", { exact: true })).toBeVisible();
    // The card asks 2. c4 after 1. d4 d5. One wrong answer, then the retry: a second wrong move
    // shows the answer, which is then played; the session ends with its summary.
    await expect(page.getByText("1 left", { exact: false })).toBeVisible();
    await playBoardMove(page, board, "e2", "e4");
    await playBoardMove(page, board, "g1", "f3");
    await expect(
        page.getByText("Play c4 on the board, or press Space", { exact: true }),
    ).toBeVisible();
    await playBoardMove(page, board, "c2", "c4");
    const offer = page.locator("[data-practice-coach-feedback]");
    await expect(offer).toBeVisible();

    const appended = (await invocations(page, "coach_practice_session_append")) as {
        session: { id: string; surface: string; subject: string };
        attempts: {
            fen: string;
            result: string;
            expected: string | null;
            moves: string[];
            retries: number;
            solutionShown: boolean;
            responseMs: number;
        }[];
    }[];
    expect(appended).toHaveLength(1);
    const session = appended[0].session;
    expect(session).toMatchObject({
        surface: "practice",
        subject: "Queen's Gambit, chapter 1, all cards",
    });
    expect(appended[0].attempts[0]).toMatchObject({
        fen: "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2",
        result: "wrong",
        expected: "c4",
        moves: ["e4", "Nf3", "c4"],
        retries: 1,
        solutionShown: true,
    });
    expect(appended[0].attempts[0].responseMs).toBeGreaterThan(0);
    await expect
        .poll(async () => (await invocations(page, "coach_practice_session_end")).length)
        .toBe(1);
    expect((await invocations(page, "coach_practice_session_end"))[0]).toEqual({ id: session.id });

    await offer.getByRole("button", { name: "Feedback from the Coach", exact: true }).click();
    await expect(page.getByTestId("personal-coach-body")).toBeVisible();
    await expect.poll(async () => (await invocations(page, "personal_turn")).length).toBe(1);
    const sent = (await invocations(page, "personal_turn"))[0] as { turn: PersonalTurnInput };
    expect(sent.turn.work).toBe("practiceFeedback");
    expect(sent.turn.practiceSession).toBe(session.id);
    expect(sent.turn.question).toBe("Give me feedback on this practice session.");
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});
