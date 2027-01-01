import {
    contrastRatio,
    expect,
    test,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    gameReportCommands,
    gotoPreservingStorage,
    narrowTrainingPanelBesideBoard,
    paintedText,
    pgnFileCommands,
    scrollbarFreeScreenshot,
    seedAnalysisEngines,
    selectFilesTreeRow,
    type GameReportFixture,
    type MockScenario,
    waitForTransitionsSettled,
    releaseHeld,
} from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import type { PersonalTurnInput, PersonalTurnUpdate } from "../src/bindings/generated";

// 1.e4 e5 2.Qh5 Nc6 3.Bc4 Nf6 4.Qxf7#
const GAME: { san: string; clk: string }[] = [
    { san: "e4", clk: "[%clk 0:04:58]" },
    { san: "e5", clk: "[%clk 0:04:55]" },
    { san: "Qh5", clk: "[%clk 0:04:40]" },
    { san: "Nc6", clk: "[%clk 0:04:45]" },
    { san: "Bc4", clk: "[%clk 0:04:30]" },
    { san: "Nf6", clk: "[%clk 0:00:25]" },
    { san: "Qxf7#", clk: "[%clk 0:04:25]" },
];

const BASE_SNAPSHOT_PROJECTS = new Set(["game-report", "game-report-dark", "game-report-narrow"]);

const POPULATED_SNAPSHOT_PROJECTS = new Set([
    ...BASE_SNAPSHOT_PROJECTS,
    "game-report-wide",
    "game-report-dim",
]);

const DUAL_JUDGEMENT_SNAPSHOT_PROJECTS = new Set([
    "game-report-wide",
    "game-report-320",
    "game-report-dark",
]);

function line(uciMoves: string[], score: { type: "cp" | "mate"; value: number }, multipv = 1) {
    return {
        depth: 18,
        multipv,
        nodes: 1_000_000,
        nps: 2_000_000,
        score: { value: score, wdl: null },
        sanMoves: uciMoves,
        uciMoves,
    };
}
const cp = (value: number) => ({ type: "cp" as const, value });
const evaluated = (...best: ReturnType<typeof line>[]) => ({
    best,
    terminal: null,
    isSacrifice: false,
});

/** Positions root first, White-relative: 2.Qh5 drops a little (?!), 3...Nf6 allows mate (??). */
const REPORT: GameReportFixture = {
    positions: [
        evaluated(line(["e2e4"], cp(20)), line(["d2d4"], cp(18), 2)),
        evaluated(line(["e7e5"], cp(25)), line(["c7c5"], cp(30), 2)),
        evaluated(line(["g1f3", "b8c6"], cp(30)), line(["b1c3"], cp(20), 2)),
        evaluated(line(["b8c6"], cp(-60)), line(["g8f6"], cp(-80), 2)),
        evaluated(line(["f1c4"], cp(-40)), line(["d2d3"], cp(-60), 2)),
        evaluated(line(["g7g6", "h5f3"], cp(-50)), line(["d8e7"], cp(-40), 2)),
        evaluated(line(["h5f7"], { type: "mate", value: 1 }), line(["h5f5"], cp(200), 2)),
        { best: [], terminal: "checkmate", isSacrifice: false },
    ],
    novelty: { kind: "notRequested" },
};

async function assertReportHasNoHorizontalOverflow(panel: Locator) {
    const scroll = panel.getByTestId("report-scroll");
    await expect(scroll).toBeVisible();
    const { scrollWidth, clientWidth } = await scroll.evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
    }));
    expect(
        scrollWidth,
        `report scroll container horizontal overflow: ${scrollWidth}px > ${clientWidth}px`,
    ).toBeLessThanOrEqual(clientWidth);
}

/** Stored analysis document matching the 7-move game (8 mainline positions), for O10. */
const STORED_ANALYSIS_DOCUMENT = JSON.stringify({
    rulesVersion: 1,
    engine: "Stockfish 17",
    goMode: { t: "Time", c: 500 },
    analyzedAt: Date.UTC(2026, 10, 20, 12, 0, 0),
    derived: {
        evaluations: [
            { score: { value: { type: "cp", value: 20 }, wdl: null }, depth: 18 },
            { score: { value: { type: "cp", value: 25 }, wdl: null }, depth: 18 },
            { score: { value: { type: "cp", value: 30 }, wdl: null }, depth: 18 },
            { score: { value: { type: "cp", value: -60 }, wdl: null }, depth: 18 },
            { score: { value: { type: "cp", value: -40 }, wdl: null }, depth: 18 },
            { score: { value: { type: "cp", value: -50 }, wdl: null }, depth: 18 },
            { score: { value: { type: "mate", value: 1 }, wdl: null }, depth: 18 },
            { score: null, depth: null },
        ],
        marks: [null, null, null, "?!", null, null, "??", null],
        facts: [
            { mainlineIndex: 3, kind: "decisive", betterLine: ["Nf3", "Nc6"] },
            { mainlineIndex: 6, kind: "allowsMate", betterLine: ["g6", "Qf3"] },
        ],
        missingEvaluations: 0,
    },
});

type EvaluatedGame = { fen: string; moves: [san: string, pawns: number][] };

/** Eight pieces at the start, so a middlegame, and six after the queens come off on the last move.
 * The evaluations fill the chart behind both labels. */
const MIDDLEGAME_TO_ENDGAME: EvaluatedGame = {
    fen: "r2qr1k1/ppp2ppp/2n5/8/8/2N5/PPP2PPP/R2QR1K1 w - - 0 1",
    moves: [
        ["h3", 12],
        ["h6", 12],
        ["Qxd8", 12],
        ["Raxd8", -12],
    ],
};

/** A rook ending from its first move. */
const ENDGAME_START: EvaluatedGame = {
    fen: "4r1k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1",
    moves: [
        ["h3", 0.2],
        ["h6", 0.1],
        ["Ra7", 0.4],
        ["Kh7", 0.3],
    ],
};

async function openReportTab(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
    {
        engine,
        analyzeDelay,
        storedAnalysisJson,
        keepStorage,
        moveNags,
        ownNames,
        reportMarks,
        extraCommands,
        evaluatedGame,
    }: {
        engine: boolean;
        /** Commands beside the report's, such as the Coach's for a debrief. */
        extraCommands?: NonNullable<MockScenario["commands"]>;
        analyzeDelay?: number;
        storedAnalysisJson?: string;
        /** Keep what the test stored before, such as a choice made in Settings. */
        keepStorage?: boolean;
        /** Optional PGN NAG tokens (e.g. `"$1"`, `"$7"`) keyed by 0-based ply index in `GAME`. */
        moveNags?: Record<number, string[]>;
        /** Optional own player names to seed in `own-games-identity`. */
        ownNames?: string[];
        /** Optional stored `report-settings.marks` mode to seed before opening. */
        reportMarks?: "unmarked" | "unannotated" | "all" | "none";
        /** Opens this game, which carries evaluations of its own, instead of `GAME`. */
        evaluatedGame?: EvaluatedGame;
    },
) {
    if (test.info().project.name === "game-report-dim") {
        await page.addInitScript(() => {
            localStorage.setItem("theme-variant", JSON.stringify("dim"));
        });
    }
    if (ownNames) {
        await page.addInitScript((names: string[]) => {
            localStorage.setItem(
                "own-games-identity",
                JSON.stringify({ names, sources: [], excluded: [] }),
            );
        }, ownNames);
    }
    if (reportMarks) {
        await page.addInitScript((marks: string) => {
            localStorage.setItem("report-settings", JSON.stringify({ marks }));
        }, reportMarks);
    }
    if (engine)
        await seedAnalysisEngines(page, [
            { id: "stockfish", name: "Stockfish 17", handleId: "engine-handle" },
        ]);
    await mockScenario({
        commands: filesWorkspaceCommands([[filesWorkspaceFixture.pgnFile]], {
            ...pgnFileCommands,
            ...gameReportCommands(REPORT),
            list_file_workspace: {
                result: { entries: [filesWorkspaceFixture.pgnFile], unread: [] },
            },
            get_opening_from_fens: { result: "King's Pawn Game" },
            ...(analyzeDelay ? { analyze_game: { result: REPORT, delay: analyzeDelay } } : {}),
            ...(storedAnalysisJson !== undefined
                ? { review_cache_get_analysis: { result: storedAnalysisJson } }
                : {}),
            write_game: { result: { stamp: "e".repeat(64), revision: "e2e-pgn-revision" } },
            ...extraCommands,
            lex_pgn: {
                result: [
                    { type: "Header", value: { tag: "White", value: "Weiss" } },
                    { type: "Header", value: { tag: "WhiteElo", value: "1850" } },
                    { type: "Header", value: { tag: "Black", value: "Schwarz" } },
                    { type: "Header", value: { tag: "BlackElo", value: "1810" } },
                    { type: "Header", value: { tag: "TimeControl", value: "300+3" } },
                    { type: "Header", value: { tag: "Result", value: "1-0" } },
                    ...(evaluatedGame
                        ? [
                              { type: "Header", value: { tag: "SetUp", value: "1" } },
                              { type: "Header", value: { tag: "FEN", value: evaluatedGame.fen } },
                              ...evaluatedGame.moves.flatMap(([san, pawns]) => [
                                  { type: "San", value: san },
                                  { type: "Comment", value: `[%eval ${pawns}]` },
                              ]),
                          ]
                        : GAME.flatMap(({ san, clk }, index) => [
                              { type: "San", value: san },
                              ...(moveNags?.[index] ?? []).map((value) => ({
                                  type: "Nag",
                                  value,
                              })),
                              { type: "Comment", value: clk },
                          ])),
                    { type: "Outcome", value: "1-0" },
                ],
            },
        }),
    });
    // The provenance line shows the report's date.
    await page.clock.setFixedTime(new Date("2026-11-22T10:00:00Z"));
    if (keepStorage) {
        // The kept storage already holds the files folder the first load chose.
        await gotoPreservingStorage(page, "/library");
    } else {
        await page.goto("/library");
        await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    }
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
    await page.getByRole("button", { name: "Open game", exact: true }).click();
    await page.getByRole("tab", { name: "Report", exact: true }).click();
    const panel = page.getByRole("tabpanel", { name: "Report", exact: true });
    // A game with evaluations and a stored review show by themselves; otherwise the tab offers the report.
    if (evaluatedGame) await expect(panel.locator(".recharts-wrapper").first()).toBeVisible();
    else if (storedAnalysisJson === undefined)
        await expect(panel.getByText(/This game has no evaluations yet/)).toBeVisible();
    else await expect(panel.getByTestId("report-provenance")).toBeVisible();
    await expect(panel.getByText("Opening: King's Pawn Game")).toBeVisible();
    if (test.info().project.name === "game-report-dim") {
        await expect(page.locator("html")).toHaveAttribute("data-cf-theme-variant", "dim");
    }
    return panel;
}

/** Whether a field shows its whole value, without an ellipsis. */
function fitsItsField(field: Locator) {
    return field.evaluate((input: HTMLInputElement) => input.scrollWidth <= input.clientWidth);
}

/** Asserts the Scoreboard count buttons match `STORED_ANALYSIS_DOCUMENT` (1 White `?!`, 1 Black `??`). */
async function assertEngineScoreboardCounts(panel: Locator) {
    const table = panel.getByRole("table");
    await expect(table.getByRole("button", { name: /^Go to (White|Black)'s next / })).toHaveCount(
        2,
    );
    await expect(
        table.getByRole("button", { name: "Go to White's next Dubious (1 total)", exact: true }),
    ).toHaveText("1");
    await expect(
        table.getByRole("button", { name: "Go to Black's next Blunder (1 total)", exact: true }),
    ).toHaveText("1");
}

/**
 * Asserts the two separate judgement entries on a key-moment row exactly: the game's mark, labelled
 * "You" only where the player is known to have set, changed or removed it, else "Game", then the
 * engine's.
 */
async function assertDualJudgement(
    moment: Locator,
    { game, engine, byPlayer = false }: { game: string; engine: string; byPlayer?: boolean },
) {
    const entries = moment.getByTestId("report-key-moment-judgements").locator(":scope > span");
    await expect(entries).toHaveCount(2);
    await expect(entries.nth(0).locator(":scope > span")).toHaveText([
        byPlayer ? "You" : "Game",
        game,
    ]);
    await expect(entries.nth(1).locator(":scope > span")).toHaveText(["Engine", engine]);
}

async function assertClockAndTabContrast(page: Page) {
    const clocks = page.locator('[class*="whiteClock"], [class*="blackClock"]');
    await expect(clocks).toHaveCount(2);
    await expect(clocks.getByRole("progressbar")).toHaveCount(0);
    for (const clock of await clocks.all()) {
        const digits = clock.locator(".mantine-Text-root").first();
        const style = await clock.evaluate((element) => {
            const opacities: string[] = [];
            for (let node: Element | null = element; node; node = node.parentElement) {
                opacities.push(getComputedStyle(node).opacity);
            }
            return { opacities };
        });
        expect(style.opacities, "clock opacity chain").toEqual(style.opacities.map(() => "1"));
        const { color, layers } = await paintedText(digits);
        expect(contrastRatio(color, layers)).toBeGreaterThanOrEqual(4.5);
    }
    const reportTab = page.getByRole("tab", { name: "Report", exact: true });
    await expect(reportTab).toHaveAttribute("aria-selected", "true");
    const { color, layers } = await paintedText(reportTab);
    expect(contrastRatio(color, layers)).toBeGreaterThanOrEqual(4.5);
}

test("game report: an empty Report tab offers the report and the dialog says what it will do", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const projectName = test.info().project.name;
    const panel = await openReportTab(page, mockScenario, { engine: true });
    await assertReportHasNoHorizontalOverflow(panel);
    if (BASE_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(panel).toHaveScreenshot("report-empty.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
    await assertAccessible();
    await assertClockAndTabContrast(page);

    await panel.getByRole("button", { name: "Generate report", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Generate report" });
    // The marks choice starts at the default and says what it does to the game.
    await expect(dialog.getByRole("textbox", { name: "Mark moves" })).toHaveValue(
        "Only moves I have not marked",
    );
    await expect(dialog.getByText("Your own marks stay.", { exact: false })).toBeVisible();
    // Without a reference database the novelty option is off and says how to get one.
    await expect(dialog.getByRole("checkbox", { name: "Mark the novelty" })).toBeDisabled();
    await expect(dialog.getByRole("link", { name: "Library" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Analyze", exact: true })).toBeEnabled();
    if (BASE_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(dialog).toHaveScreenshot("report-dialog.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
    await assertAccessible();
});

test("game report: the dialog without an engine points to the engines page", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const projectName = test.info().project.name;
    test.skip(
        !BASE_SNAPSHOT_PROJECTS.has(projectName),
        "Dialog snapshot is pinned on base projects",
    );
    const panel = await openReportTab(page, mockScenario, { engine: false });
    await panel.getByRole("button", { name: "Generate report", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Generate report" });
    await expect(dialog.getByRole("link", { name: "Add an engine" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Analyze", exact: true })).toBeDisabled();
    await expect(dialog).toHaveScreenshot("report-dialog-no-engine.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await assertAccessible();
});

test("game report: a run fills the Report tab from the native result", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const projectName = test.info().project.name;
    const panel = await openReportTab(page, mockScenario, { engine: true });
    await panel.getByRole("button", { name: "Generate report", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Generate report" });
    await dialog.getByRole("button", { name: "Analyze", exact: true }).click();
    await expect(dialog).toBeHidden();

    // Accuracy, marks, summary, time strip and provenance come from the fixture and native payload.
    await expect(panel.getByTestId("report-accuracy")).toHaveCount(2);
    await expect(panel.getByTestId("report-provenance")).toHaveText(
        "Analyzed by Stockfish 17, 0.5 s per position, on Nov 22, 2026.",
    );
    await expect(panel.getByRole("button", { name: "Regenerate", exact: true })).toBeVisible();
    await expect(panel.getByTestId("report-summary")).toContainText("White took the lead after");
    await expect(panel.getByText("Average centipawn loss")).toBeVisible();
    await expect(panel.getByText(/\bACPL\b/)).toHaveCount(0);
    await expect(panel.getByText("Weiss")).toBeVisible();
    await expect(panel.getByText("(1850)")).toBeVisible();
    await expect(panel.getByText("Schwarz")).toBeVisible();
    await expect(panel.getByText("(1810)")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Evaluation", exact: true })).toBeVisible();
    await expect(panel.getByRole("radio", { name: "Evaluation" })).toHaveCount(0);
    await expect(panel.getByText("Win chance", { exact: true })).toHaveCount(0);
    await expect(panel.getByTestId("report-time-strip")).toBeVisible();
    await expect(panel.getByTestId("report-time-bar")).toHaveCount(7);
    await expect(panel.getByText("Opening: King's Pawn Game")).toBeVisible();

    const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    const analyze = invocations.find(({ command }) => command === "analyze_game");
    expect(analyze?.args).toMatchObject({
        id: "report_e2e-tab_operation",
        engineId: "stockfish",
        goMode: { t: "Time", c: 500 },
        options: { annotateNovelties: false },
    });
    expect((analyze!.args as { options: { moves: string[] } }).options.moves).toHaveLength(7);

    const moments = panel.getByTestId("report-key-moment");
    await expect(moments).toHaveCount(2);
    await expect(moments.nth(0)).toContainText("2. ♕h5?!");
    await expect(moments.nth(0)).toContainText("Better: ♘f3");
    await expect(moments.nth(1)).toContainText("3... ♘f6??");
    await expect(moments.nth(1)).toContainText("Allows mate");
    await expect(moments.nth(1)).toContainText("Turning point");
    await expect(moments.nth(1)).toContainText("Time trouble");
    await expect(moments.nth(1)).toContainText("Better: g6");

    await assertReportHasNoHorizontalOverflow(panel);

    if (projectName === "game-report-wide") {
        // From 48rem the scoreboard stands beside the chart and time strip.
        const scoreboardBox = await panel.getByRole("table").boundingBox();
        const chartToggleBox = await panel.getByText("Evaluation", { exact: true }).boundingBox();
        expect(scoreboardBox).not.toBeNull();
        expect(chartToggleBox).not.toBeNull();
        expect(chartToggleBox!.x).toBeGreaterThanOrEqual(scoreboardBox!.x + scoreboardBox!.width);
    }

    // The pointer still rests where Analyze was; a chart tooltip would land in the picture.
    await page.mouse.move(0, 0);
    if (POPULATED_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(panel).toHaveScreenshot("report-populated.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
    const keyMoments = panel.getByRole("list", { name: "Key moments" });
    await keyMoments.scrollIntoViewIfNeeded();
    if (BASE_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(keyMoments).toHaveScreenshot("report-key-moments.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
    await assertAccessible();
    await assertClockAndTabContrast(page);
    // The move-quality table writes marks in their hue; verify >= 4.5:1 contrast.
    const table = panel.getByRole("table");
    for (const cell of [
        table.getByRole("rowheader", { name: /Dubious/ }),
        table.getByRole("rowheader", { name: /Blunder/ }),
        table.getByRole("button", { name: /Dubious/ }),
        table.getByRole("button", { name: /Blunder/ }),
    ]) {
        const { color, layers } = await paintedText(cell);
        expect(contrastRatio(color, layers)).toBeGreaterThanOrEqual(4.5);
    }

    // Focusing a key moment goes to the position before the move (D4) and marks the row current.
    await moments.nth(1).getByRole("button").first().click();
    await expect(moments.nth(1)).toHaveAttribute("data-current", "true");
    await expect(page.locator('[data-notation-current="true"] button')).toContainText("c4");

    // Previous moment walks back to 2. Qh5?! (position before it is 1... e5).
    await panel.getByRole("button", { name: "Previous moment", exact: true }).click();
    await expect(moments.nth(0)).toHaveAttribute("data-current", "true");
    await expect(page.locator('[data-notation-current="true"] button')).toContainText("e5");

    // Side filter narrows the list to one side and restores both.
    await panel.getByText("Black", { exact: true }).click();
    await expect(moments).toHaveCount(1);
    await expect(moments.nth(0)).toContainText("3... ♘f6??");
    await panel.getByText("Both", { exact: true }).click();
    await expect(moments).toHaveCount(2);
});

test("game report: practice mistakes finds a better move on the position before the mistake", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    const snapshots = new Set(["game-report", "game-report-dark", "game-report-320"]).has(
        test.info().project.name,
    );
    const panel = await openReportTab(page, mockScenario, { engine: true });
    await panel.getByRole("button", { name: "Generate report", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Generate report" });
    await dialog.getByRole("button", { name: "Analyze", exact: true }).click();
    await expect(panel.getByTestId("report-provenance")).toBeVisible();

    // Neither player is known, so the side is chosen; White made no mistake or blunder.
    await panel.getByTestId("report-practice-mistakes").click();
    await expect(page.getByRole("menuitem", { name: "White's mistakes (0)" })).toBeDisabled();
    await page.getByRole("menuitem", { name: "Black's mistakes (1)" }).click();

    const practice = page.getByTestId("mistake-practice");
    await expect(practice).toContainText("♘f6 was played. Find a better move.");
    await expect(practice).not.toContainText("g6");
    // The exercise replaces the board's panels: no notation, engine or report beside it.
    await expect(page.getByRole("tab", { name: "Report", exact: true })).toHaveCount(0);
    await expect(page.locator("[data-notation-rows]")).toHaveCount(0);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await page.mouse.move(0, 0);
    if (snapshots)
        await expect(page.locator("[data-board-layout]")).toHaveScreenshot(
            "mistake-practice-solving.png",
            { stylePath: scrollbarFreeScreenshot },
        );

    const board = page.locator("#left cg-board");
    const play = async (from: string, to: string) => {
        await board.scrollIntoViewIfNeeded();
        const box = (await board.boundingBox())!;
        // Black's side is at the bottom.
        const at = (square: string) => ({
            x: (("h".charCodeAt(0) - square.charCodeAt(0) + 0.5) * box.width) / 8,
            y: ((Number(square[1]) - 0.5) * box.height) / 8,
        });
        await board.click({ position: at(from) });
        await board.click({ position: at(to) });
    };
    await play("g8", "f6");
    const verdict = practice.getByTestId("mistake-practice-verdict");
    await expect(verdict).toContainText("♘f6 is not good enough. Try another move.");
    await play("g7", "g6");
    await expect(verdict).toContainText("g6 is a good move.");
    await expect(practice.getByTestId("mistake-practice-solution")).toContainText(
        "Engine's choice: g6 4. ♕f3",
    );
    await assertAccessible();
    await page.mouse.move(0, 0);
    if (snapshots)
        await expect(page.locator("[data-board-layout]")).toHaveScreenshot(
            "mistake-practice-found.png",
            { stylePath: scrollbarFreeScreenshot },
        );

    const nextButton = practice.getByRole("button", { name: "Next", exact: true });
    if (test.info().project.name === "game-report") {
        const viewport = page.viewportSize()!;
        const nextIcon = nextButton.locator(".mantine-Button-section");
        await expect(nextIcon).toBeVisible();
        await narrowTrainingPanelBesideBoard(page, practice);
        await expect(nextIcon).toBeHidden();
        await assertNoHorizontalOverflow();
        await page.setViewportSize(viewport);
    }
    await nextButton.click();
    await expect(practice.getByTestId("mistake-practice-summary")).toHaveText(
        "You found a better move in 1 of 1 positions.",
    );

    // A good move that is not the engine's first choice counts too: the engine judges it.
    await practice.getByRole("button", { name: "Practice again", exact: true }).click();
    await play("d8", "e7");
    await expect(verdict).toContainText("♕e7 is a good move.");
    const checks = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "analyze_game")
            .map(({ args }) => args),
    );
    expect(checks).toHaveLength(2);
    expect(checks[1]).toMatchObject({
        engineId: "stockfish",
        goMode: { t: "Time", c: 500 },
        options: {
            annotateNovelties: false,
            fen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3",
            moves: ["d8e7"],
        },
    });
    await practice.getByRole("button", { name: "Back to the game", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Report", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
    );
    await expect(page.locator("[data-notation-rows]")).toContainText("♕xf7#");
});

test("game report: the running label stays readable over the bar and its track", async ({
    page,
    mockScenario,
}) => {
    // The native run stays open for the whole test, so the button holds its running state.
    const panel = await openReportTab(page, mockScenario, { engine: true, analyzeDelay: 600_000 });
    await panel.getByRole("button", { name: "Generate report", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Generate report" });
    await dialog.getByRole("button", { name: "Analyze", exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.evaluate(() =>
        window.__E2E_TAURI__.emit("progress-event", {
            id: "report_e2e-tab_operation",
            generation: "1",
            state: "running",
            progress: 50,
            finished: false,
            cleared: false,
        }),
    );
    const button = panel.getByRole("button", { name: "Generating report" });
    const fill = button.getByRole("progressbar");
    await expect(fill).toHaveAttribute("aria-valuenow", "50");
    // The label paints above the bar, so the bar is a layer under it, not over it.
    const label = button.getByText("Generating report");
    expect(
        await label.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return top !== null && element.contains(top);
        }),
    ).toBe(true);
    // A disabled button is dimmed as a whole, which the layers below cannot see.
    await expect(button).toHaveCSS("opacity", "1");

    // Dim is a variant of dark with a lighter track, the tightest case for the bar.
    const variants = test.info().project.use.colorScheme === "dark" ? [null, "dim"] : [null];
    for (const variant of variants) {
        // The button fades its background, so measure only once the switch has settled.
        await button.evaluate(async (element, value) => {
            if (value) document.documentElement.setAttribute("data-cf-theme-variant", value);
            await Promise.all(element.getAnimations().map((animation) => animation.finished));
        }, variant);
        const { color, layers } = await paintedText(label);
        const fillColor = await fill.evaluate(
            (element) => getComputedStyle(element).backgroundColor,
        );
        const scheme = variant ?? test.info().project.use.colorScheme;
        expect
            .soft(contrastRatio(color, layers), `${scheme}: label over the track`)
            .toBeGreaterThanOrEqual(4.5);
        expect
            .soft(contrastRatio(color, [...layers, fillColor]), `${scheme}: label over the bar`)
            .toBeGreaterThanOrEqual(4.5);
    }
});

test("game report: the marks choice set in Settings governs a stored review and shows in the dialog", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
    capture,
}) => {
    await page.goto("/settings");
    await page.getByRole("tab", { name: "Analysis & notation", exact: true }).click();
    const row = page.locator('[data-setting-id="review-marks"]');
    await row.scrollIntoViewIfNeeded();
    await expect(row).toContainText("Move marks from a game review");
    const choice = row.getByRole("textbox", { name: "Move marks from a game review" });
    await expect(choice).toHaveValue("Only moves I have not marked");
    // The default option fits its control (the longest one is checked below). Only the 320px
    // window is narrower than the text; there the field ends in an ellipsis like every Settings
    // field, and the open list below shows the options in full.
    if (test.info().project.name !== "game-report-320") {
        expect(await fitsItsField(choice), "the chosen option is not cut off").toBe(true);
    }
    await assertNoHorizontalOverflow();
    await assertAccessible();
    await capture("review-marks-setting-settings");

    await choice.click();
    await expect(page.getByRole("option")).toHaveText([
        "Only moves I have not marked",
        "Only in games I have not annotated",
        "All moves",
        "None",
    ]);
    await capture("review-marks-setting-open");
    await page
        .getByRole("option", { name: "Only in games I have not annotated", exact: true })
        .click();
    await expect(choice).toHaveValue("Only in games I have not annotated");
    if (test.info().project.name !== "game-report-320") {
        expect(await fitsItsField(choice), "the longest option is not cut off").toBe(true);
    }
    await choice.click();
    await page.getByRole("option", { name: "None", exact: true }).click();
    await expect(choice).toHaveValue("None");

    // A stored review opens by itself and follows the stored choice: no marks written to notation,
    // while the Review panel still shows the engine's key moments from the review's judgement.
    const panel = await openReportTab(page, mockScenario, {
        engine: true,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
        keepStorage: true,
    });
    await expect(panel.getByTestId("report-accuracy")).toHaveCount(2);
    await assertEngineScoreboardCounts(panel);
    const storedMoments = panel.getByTestId("report-key-moment");
    await expect(storedMoments).toHaveCount(2);
    await expect(storedMoments.nth(0)).toContainText("2. ♕h5?!");
    await expect(storedMoments.nth(1)).toContainText("3... ♘f6??");
    const notation = page.locator("[data-notation-rows]");
    await expect(notation.getByRole("button", { name: /^[Q♕]h5$/ })).toBeVisible();
    await expect(notation.getByRole("button", { name: /^[N♘]f6$/ })).toBeVisible();
    await expect(notation.getByRole("button", { name: /[!?]/ })).toHaveCount(0);

    // The dialog shows the same stored choice; a report run with "All moves" writes the marks.
    await panel.getByRole("button", { name: "Regenerate", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Generate report" });
    const dialogChoice = dialog.getByRole("textbox", { name: "Mark moves" });
    await expect(dialogChoice).toHaveValue("None");
    await expect(
        dialog.getByText("Writes no marks into the game.", { exact: false }),
    ).toBeVisible();
    await dialogChoice.click();
    await expect(page.getByRole("option")).toHaveText([
        "Only moves I have not marked",
        "Only in games I have not annotated",
        "All moves",
        "None",
    ]);
    await capture("review-marks-setting-dialog");
    await page.getByRole("option", { name: "All moves", exact: true }).click();
    await expect(dialog.getByText("your own included", { exact: false })).toBeVisible();
    await assertAccessible();
    await dialog.getByRole("button", { name: "Analyze", exact: true }).click();
    await expect(dialog).toBeHidden();
    const moments = panel.getByTestId("report-key-moment");
    await expect(moments).toHaveCount(2);
    await expect(moments.nth(1)).toContainText("3... ♘f6??");
    await expect(notation.getByRole("button", { name: /^[Q♕]h5\?!$/ })).toBeVisible();
    await expect(notation.getByRole("button", { name: /^[N♘]f6\?\?$/ })).toBeVisible();
    await assertReportHasNoHorizontalOverflow(panel);

    // The dialog stored the choice when the report started.
    expect(
        await page.evaluate(() => JSON.parse(localStorage.getItem("report-settings")!).marks),
    ).toBe("all");
});

test.describe("in German", () => {
    test.use({ appLocale: "de-DE" });

    test("game report: the longest marks option fits its Settings field in German", async ({
        page,
    }) => {
        test.skip(
            test.info().project.name === "game-report-320",
            "The 320px window is narrower than the option; the field ends in an ellipsis there",
        );
        await page.goto("/settings");
        await page.getByRole("tab", { name: "Analyse & Notation", exact: true }).click();
        const row = page.locator('[data-setting-id="review-marks"]');
        await row.scrollIntoViewIfNeeded();
        const choice = row.getByRole("textbox", { name: "Zugzeichen aus der Partieanalyse" });
        await expect(choice).toHaveValue("Nur Züge, die ich nicht markiert habe");
        expect(await fitsItsField(choice), "the chosen option is not cut off").toBe(true);
        await choice.click();
        await expect(page.getByRole("option")).toHaveText([
            "Nur Züge, die ich nicht markiert habe",
            "Nur in Partien, die ich nicht kommentiert habe",
            "Alle Züge",
            "Keine",
        ]);
        await page
            .getByRole("option", {
                name: "Nur in Partien, die ich nicht kommentiert habe",
                exact: true,
            })
            .click();
        await expect(choice).toHaveValue("Nur in Partien, die ich nicht kommentiert habe");
        expect(await fitsItsField(choice), "the longest option is not cut off").toBe(true);
    });
});

test("game report: a stored review opens by itself, marks included, without running an engine or changing the game", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const panel = await openReportTab(page, mockScenario, {
        engine: false,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
    });

    await expect(panel.getByTestId("report-provenance")).toHaveText(
        "Analyzed by Stockfish 17, 0.5 s per position, on Nov 20, 2026.",
    );
    await expect(panel.getByTestId("report-accuracy")).toHaveCount(2);
    await expect(panel.getByTestId("report-summary")).toContainText("White took the lead after");
    const moments = panel.getByTestId("report-key-moment");
    await expect(moments).toHaveCount(2);
    await expect(moments.nth(0)).toContainText("2. ♕h5?!");
    await expect(moments.nth(0)).toContainText("Better: ♘f3");
    await expect(moments.nth(1)).toContainText("3... ♘f6??");
    await expect(moments.nth(1)).toContainText("Allows mate");
    await expect(moments.nth(1)).toContainText("Better: g6");

    const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    const lookup = invocations.find(({ command }) => command === "review_cache_get_analysis");
    expect(lookup?.args).toMatchObject({
        analysisKey: expect.stringMatching(/^[0-9a-f]{64}$/),
        rulesVersion: 1,
    });
    expect(invocations.filter(({ command }) => command === "analyze_game")).toHaveLength(0);

    await expect(
        page.locator("[data-notation-rows]").getByRole("button", { name: /^[N♘]f6\?\?$/ }),
    ).toBeVisible();
    // Nothing was saved; the player's own mark is, and the review's marks and numbers are not.
    const written = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "write_game")
                .map(({ args }) => JSON.stringify(args)),
        );
    expect(await written()).toEqual([]);
    await page.locator("[data-notation-rows]").getByRole("button", { name: /^e4$/ }).click();
    await page.keyboard.press("2");
    await expect.poll(async () => (await written()).length).toBe(1);
    const [saved] = await written();
    expect(saved).toContain("e4!");
    expect(saved).not.toContain("f6??");
    expect(saved).not.toContain("%eval");
    await expect(
        page.locator("[data-notation-rows]").getByRole("button", { name: /^[N♘]f6\?\?$/ }),
    ).toBeVisible();

    await expect(panel.getByRole("button", { name: "Regenerate", exact: true })).toHaveAttribute(
        "data-tooltip",
        "Analyze the game again. You choose the engine and the time first. The new report replaces this one.",
    );

    await assertReportHasNoHorizontalOverflow(panel);
    await assertAccessible();
});

test("game report: a shown review's better lines carry an engine icon, can be hidden, and Save to game writes them", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const projectName = test.info().project.name;
    const panel = await openReportTab(page, mockScenario, {
        engine: false,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
    });
    const notation = page.locator("[data-notation-rows]");
    const icons = notation.locator('[data-notation-report-line="shown"]');
    await expect(icons).toHaveCount(2);
    await expect(icons.first()).toHaveAttribute(
        "data-tooltip",
        "Engine line from the report, not saved in the game",
    );
    const save = panel.getByRole("button", { name: "Save to game", exact: true });
    await expect(save).toBeVisible();
    await assertAccessible();
    await assertReportHasNoHorizontalOverflow(panel);
    if (BASE_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(notation).toHaveScreenshot("report-shown-lines.png", {
            stylePath: scrollbarFreeScreenshot,
        });
        await expect(panel).toHaveScreenshot("report-save-to-game.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }

    // The arrow key follows the game past the better line, without a list to choose from.
    await notation.getByRole("button", { name: /^e5$/ }).click();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("listbox", { name: "Choose a continuation" })).toHaveCount(0);
    await expect(notation.locator('[data-notation-current="true"]')).toContainText("h5");

    const openView = () => page.getByRole("button", { name: "View options", exact: true }).click();
    await openView();
    if (BASE_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(page.getByRole("menu")).toHaveScreenshot("notation-view-options.png");
    }
    await page.getByRole("menuitemcheckbox", { name: "Show engine lines", exact: true }).click();
    await expect(icons).toHaveCount(0);
    await page.getByRole("menuitemcheckbox", { name: "Show engine marks", exact: true }).click();
    await expect(notation.getByRole("button", { name: /^[N♘]f6$/ })).toBeVisible();
    await expect(notation.getByRole("button", { name: /^[N♘]f6\?\?$/ })).toHaveCount(0);
    await page.getByRole("menuitemcheckbox", { name: "Show engine lines", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Show engine marks", exact: true }).click();
    await expect(icons).toHaveCount(2);
    await page.keyboard.press("Escape");

    await save.click();
    await expect(save).toHaveCount(0);
    await expect(notation.locator('[data-notation-report-line="saved"]')).toHaveCount(2);
    const written = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "write_game")
                .map(({ args }) => JSON.stringify(args)),
        );
    await expect.poll(async () => (await written()).length).toBe(1);
    const [saved] = await written();
    expect(saved).toContain("f6??");
    expect(saved).toContain("%eval");
    expect(saved).toMatch(/\( ?2\. Nf3/);
});

/**
 * The stored review with engine win/draw/loss numbers on 1. e4 only, and 2...Nc6 never evaluated,
 * so the chart has a gap there.
 */
function storedAnalysisWithGap() {
    const document = JSON.parse(STORED_ANALYSIS_DOCUMENT);
    document.derived.evaluations[1].score.wdl = [400, 450, 150];
    document.derived.evaluations[4] = { score: null, depth: null };
    document.derived.missingEvaluations = 1;
    return JSON.stringify(document);
}

test("game report: hovering the Evaluation chart shows each side's winning chances, and a gap says it is not analysed", async ({
    page,
    mockScenario,
}) => {
    const panel = await openReportTab(page, mockScenario, {
        engine: false,
        storedAnalysisJson: storedAnalysisWithGap(),
    });
    await expect(panel.getByTestId("report-provenance")).toBeVisible();

    const chart = panel.locator(".recharts-wrapper").first();
    await expect(chart).toBeVisible();
    const box = (await chart.boundingBox())!;
    // Seven plotted moves span the width; the first is 1. e4 at +0.25 with the engine's numbers.
    await chart.hover({ position: { x: 4, y: box.height / 2 } });
    await expect(panel.getByText("Advantage: +0.25", { exact: true })).toBeVisible();
    await expect(panel.getByText("White: 40%", { exact: true })).toBeVisible();
    await expect(panel.getByText("Draw: 45%", { exact: true })).toBeVisible();
    await expect(panel.getByText("Black: 15%", { exact: true })).toBeVisible();

    // 1... e5 at +0.30 has no engine numbers: White's and Black's chances come from the evaluation.
    await chart.hover({ position: { x: box.width / 6, y: box.height / 2 } });
    await expect(panel.getByText("Advantage: +0.30", { exact: true })).toBeVisible();
    await expect(panel.getByText("White: 52.8%", { exact: true })).toBeVisible();
    await expect(panel.getByText("Black: 47.2%", { exact: true })).toBeVisible();
    await expect(panel.getByText(/^Draw:/)).toHaveCount(0);

    // The unevaluated move sits in the middle; its tooltip still shows and offers no chances.
    await chart.hover({ position: { x: box.width / 2, y: box.height / 2 } });
    await expect(panel.getByText("2... ♘c6", { exact: true })).toBeVisible();
    await expect(panel.getByText("Not analysed", { exact: true })).toBeVisible();
    await expect(panel.getByText(/^White:/)).toHaveCount(0);
});

test("game report: the chart's phase labels are readable and not cut off at the sides", async ({
    page,
    mockScenario,
}) => {
    const panel = await openReportTab(page, mockScenario, {
        engine: false,
        evaluatedGame: MIDDLEGAME_TO_ENDGAME,
    });
    const chart = panel.locator(".recharts-wrapper").first();
    const labels = chart.locator(".recharts-label");
    await expect(labels).toHaveText(["Middlegame", "Endgame"]);
    const chartBox = (await chart.boundingBox())!;
    for (const label of await labels.all()) {
        // The label reads against its own outline, whatever the evaluation fills behind it.
        const { fill, stroke, strokeWidth, paintOrder } = await label.evaluate((element) => {
            const style = getComputedStyle(element);
            return {
                fill: style.fill,
                stroke: style.stroke,
                strokeWidth: style.strokeWidth,
                paintOrder: style.paintOrder,
            };
        });
        expect(paintOrder).toMatch(/^stroke/);
        expect(Number.parseFloat(strokeWidth)).toBeGreaterThanOrEqual(4);
        expect(contrastRatio(fill, [stroke])).toBeGreaterThanOrEqual(4.5);
        const box = (await label.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(chartBox.x);
        expect(box.x + box.width).toBeLessThanOrEqual(chartBox.x + chartBox.width);
    }
    await chart.screenshot({ path: test.info().outputPath("two-phases.png") });
});

test("game report: a game that starts in an endgame has one phase label", async ({
    page,
    mockScenario,
}) => {
    const panel = await openReportTab(page, mockScenario, {
        engine: false,
        evaluatedGame: ENDGAME_START,
    });
    const chart = panel.locator(".recharts-wrapper").first();
    await expect(chart.locator(".recharts-label")).toHaveText(["Endgame"]);
    await chart.screenshot({ path: test.info().outputPath("endgame-start.png") });
});

test("game report: a key-moment Note action opens the game note dialog with a prefilled takeaway", async ({
    page,
    mockScenario,
}) => {
    const panel = await openReportTab(page, mockScenario, {
        engine: false,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
    });

    const moments = panel.getByTestId("report-key-moment");
    await expect(moments).toHaveCount(2);

    // First key moment (2. Qh5?!, better Nf3): opens dialog prefilled with played + better move.
    await moments.nth(0).getByRole("button", { name: "Note", exact: true }).click();
    const dialog = page.getByTestId("game-note-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("game-note-takeaway-move-0")).toHaveValue("2. ♕h5");
    await expect(dialog.getByTestId("game-note-takeaway-text-0")).toHaveValue(
        "Played 2. Qh5; better was Nf3.",
    );

    // Dismiss unsaved draft and open Note on the second key moment (3... Nf6??, better g6).
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByTestId("game-note-discard-confirm").click();
    await expect(dialog).toBeHidden();

    await moments.nth(1).getByRole("button", { name: "Note", exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("game-note-takeaway-move-0")).toHaveValue("3... ♘f6");
    await expect(dialog.getByTestId("game-note-takeaway-text-0")).toHaveValue(
        "Played 3... Nf6; better was g6.",
    );
});

test("game report: differing game marks and an opponent blunder show both judgements and the reply statement", async ({
    page,
    mockScenario,
    assertAccessible,
    capture,
}) => {
    const projectName = test.info().project.name;
    // Weiss is the user; the loaded game marks 1. e4□ and 2. Qh5! (origin unknown, so the rows
    // say "Game", not "You") while the engine marks 2. Qh5?! and
    // Black's 3... Nf6?? (which White punished with 4. Qxf7#). With marks set to "None", 3... Nf6
    // stays unmarked in the notation while the Review panel still lists it.
    const panel = await openReportTab(page, mockScenario, {
        engine: false,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
        ownNames: ["Weiss"],
        moveNags: { 0: ["$7"], 2: ["$1"] },
        reportMarks: "none",
    });
    await expect(panel.getByTestId("report-provenance")).toBeVisible();
    await assertEngineScoreboardCounts(panel);

    const moments = panel.getByTestId("report-key-moment");
    await expect(moments).toHaveCount(3);
    await expect(moments.nth(0)).toContainText("1. e4");
    await assertDualJudgement(moments.nth(0), { game: "□", engine: "no mark" });

    await expect(moments.nth(1)).toContainText("2. ♕h5");
    await assertDualJudgement(moments.nth(1), { game: "!", engine: "?!" });

    await expect(moments.nth(2)).toContainText("3... ♘f6");
    await assertDualJudgement(moments.nth(2), { game: "no mark", engine: "??" });
    await expect(moments.nth(2).getByTestId("report-key-moment-opponent")).toHaveText("Opponent");
    await expect(moments.nth(2).getByTestId("report-key-moment-reply")).toHaveText(
        "You punished it",
    );

    const notation = page.locator("[data-notation-rows]");
    await expect(notation.getByRole("button", { name: /^e4□$/ })).toBeVisible();
    await expect(notation.getByRole("button", { name: /^[Q♕]h5!$/ })).toBeVisible();
    await expect(notation.getByRole("button", { name: /^[N♘]f6$/ })).toBeVisible();
    await expect(notation.getByRole("button", { name: /^[N♘]f6\?\?$/ })).toHaveCount(0);

    await assertReportHasNoHorizontalOverflow(panel);
    await page.mouse.move(0, 0);

    const keyMomentsSection = panel.getByRole("list", { name: "Key moments" }).locator("..");
    if (projectName === "game-report-320") {
        // In stacked 320px mode the tabs slot is capped at 32rem with an internal scroll pane,
        // which is shorter than the three-row Key moments card. Expand the slot height for this
        // capture only so the whole card frames unclipped at its real 320px width.
        await page.setViewportSize({ width: 320, height: 1200 });
        await panel.evaluate((el) => {
            const slot = el.closest("[data-board-slot]");
            if (slot instanceof HTMLElement) slot.style.height = "auto";
        });
    }
    await keyMomentsSection.scrollIntoViewIfNeeded();
    if (DUAL_JUDGEMENT_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(keyMomentsSection).toHaveScreenshot("report-key-moments-dual.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
    await capture("review-key-moments-dual-none");
    await assertAccessible();
});

const KEY_MOMENTS_HEAD_SNAPSHOT_PROJECTS = new Set([
    "game-report",
    "game-report-dark",
    "game-report-dim",
    "game-report-320",
]);

test("game report: the Inaccuracies switch in the Key moments head hides inaccuracy-only rows and only the list", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const projectName = test.info().project.name;
    // The stored review marks 2. Qh5?! (an inaccuracy) and 3... Nf6??.
    const panel = await openReportTab(page, mockScenario, {
        engine: false,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
        reportMarks: "unmarked",
    });
    const moments = panel.getByTestId("report-key-moment");
    await expect(moments).toHaveCount(2);
    await page.mouse.move(0, 0);

    const toggle = panel.getByRole("switch", { name: "Inaccuracies (?!)", exact: true });
    await expect(toggle).toBeChecked();
    const head = panel.locator('[class*="keyMomentsToolbar"]');
    await head.scrollIntoViewIfNeeded();
    if (KEY_MOMENTS_HEAD_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(head).toHaveScreenshot("report-key-moments-head-on.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }

    await toggle.click({ force: true });
    await expect(toggle).not.toBeChecked();
    await expect(moments).toHaveCount(1);
    await expect(moments.nth(0)).toContainText("3... ♘f6??");
    // The notation and the counts keep the inaccuracy.
    await expect(
        page.locator("[data-notation-rows]").getByRole("button", { name: /^[Q♕]h5\?!$/ }),
    ).toBeVisible();
    await assertEngineScoreboardCounts(panel);
    await assertReportHasNoHorizontalOverflow(panel);
    await page.mouse.move(0, 0);
    if (KEY_MOMENTS_HEAD_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(head).toHaveScreenshot("report-key-moments-head-off.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
    expect(await page.evaluate(() => localStorage.getItem("key-moments-inaccuracies"))).toBe(
        "false",
    );
    await assertAccessible();
});

test("game report: changing and then removing a review mark in the notation updates the Key moments", async ({
    page,
    mockScenario,
}) => {
    // The stored review marks 2. Qh5?! and 3... Nf6??; with "Only moves I have not marked" both
    // marks are shown in the notation as the review's.
    const panel = await openReportTab(page, mockScenario, {
        engine: false,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
        reportMarks: "unmarked",
    });
    const moments = panel.getByTestId("report-key-moment");
    await expect(moments).toHaveCount(2);
    await page.mouse.move(0, 0);
    const keyMomentsSection = panel.getByRole("list", { name: "Key moments" }).locator("..");
    const shot = async (name: string) => {
        await keyMomentsSection.scrollIntoViewIfNeeded();
        await keyMomentsSection.screenshot({ path: test.info().outputPath(`${name}.png`) });
    };
    await shot("report-key-moments-flow-before");

    const notation = page.locator("[data-notation-rows]");
    // Case B: the player changes the review's ?? to ? ("5" toggles the mistake mark,
    // ANNOTATION_MISTAKE); the row stays and shows both marks.
    await notation.getByRole("button", { name: /^[N♘]f6\?\?$/ }).click();
    await page.keyboard.press("5");
    await expect(notation.getByRole("button", { name: /^[N♘]f6\?$/ })).toBeVisible();
    await expect(moments).toHaveCount(2);
    await assertDualJudgement(moments.nth(1), { game: "?", engine: "??", byPlayer: true });
    // 2. Qh5?! carries the review's mark untouched: one mark, no "You … Engine …".
    await expect(moments.nth(0)).toContainText("2. ♕h5?!");
    await expect(moments.nth(0).getByTestId("report-key-moment-judgements")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await shot("report-key-moments-flow-changed");

    // Case C: the player removes the mark; the move is no longer a key moment.
    await page.keyboard.press("5");
    await expect(notation.getByRole("button", { name: /^[N♘]f6$/ })).toBeVisible();
    await expect(moments).toHaveCount(1);
    await expect(moments.nth(0)).toContainText("2. ♕h5");
    await page.mouse.move(0, 0);
    await shot("report-key-moments-flow-removed");
});

/** The Coach's commands for a debrief: one connection, one model, and scripted turns. */
function debriefCoachCommands(): NonNullable<MockScenario["commands"]> {
    const debriefAnswer: PersonalTurnUpdate = {
        type: "completed",
        text: "You judged the opening well. The game turned on 3... Nf6, which allowed mate. I added this to the game's note.",
        segments: [
            {
                type: "text",
                text: "You judged the opening well. The game turned on 3... Nf6, which allowed mate. I added this to the game's note.",
            },
        ],
        board: { failedLines: 0 },
    };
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
        // The debrief added to the player's game note directly (area 1): one change, undoable.
        notebook_list_coach_changes: { result: [DEBRIEF_NOTE_CHANGE] },
        cancel_analysis: { result: null },
        prepare_native_read: { result: "read-ticket" },
        cancel_native_read: { result: null },
        // Held, so the running turn's activity line can be seen (step 11b, T3).
        personal_turn: { results: [debriefAnswer], hold: true },
        // The player's own note already has a takeaway on 3... Nf6 (step 11b, T5).
        notebook_get_game_note: { result: PLAYERS_NOTE },
    };
}

/** The change the debrief's write left in the Coach's change log (area 1). */
const DEBRIEF_NOTE_CHANGE = {
    id: "change-1",
    changedAt: 1700000000000,
    turnId: "turn-1",
    action: "changed" as const,
    entryId: "0".repeat(64),
    entryKind: "gameNote" as const,
    entryTitle: "Weiss – Schwarz",
    undone: false,
    canUndo: true,
};

/** The game note the player wrote before the debrief: one takeaway on 3... Nf6. */
const PLAYERS_NOTE = {
    analysisKey: "0".repeat(64),
    white: "Weiss",
    black: "Schwarz",
    date: "2026.11.20",
    dateKey: "2026-11-20",
    result: "1-0",
    event: "",
    mainlinePlies: 7,
    startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    orientation: "black" as const,
    mainlineSan: GAME.map((move) => move.san),
    conclusion: "",
    principleMarks: [],
    takeaways: [
        {
            id: "t-1",
            movesBefore: 5,
            positionFen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3",
            moveSan: "Nf6",
            moveLabel: "3... Nf6",
            categoryId: "cat-2",
            text: "I did not see that Qxf7 is mate.",
        },
    ],
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
};

test("game report: Debrief with the Coach starts the debrief in the board's Coach panel, and its note change shows under the answer", async ({
    page,
    mockScenario,
    emitTauriEvent,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    // Six states, each with an axe scan and a snapshot: 10-12 s locally, but 30-46 s on CI runners
    // before it timed out at 48-53 s on slower ones (f-20261202-08).
    test.setTimeout(120_000);
    const projectName = test.info().project.name;
    await acceptCoachBefore(page);
    const panel = await openReportTab(page, mockScenario, {
        engine: true,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
        ownNames: ["Schwarz"],
        extraCommands: debriefCoachCommands(),
    });
    await panel.getByTestId("report-debrief").click();

    // The board's Coach panel is shown and the debrief starts at once: the conversation is empty.
    const body = page.getByTestId("personal-coach-body");
    await expect(body).toBeVisible();
    const sent = await expect
        .poll(async () => {
            const calls = await page.evaluate(() =>
                window.__E2E_TAURI__
                    .invocations()
                    .filter(({ command }) => command === "personal_turn")
                    .map(({ args }) => args),
            );
            return calls.length;
        })
        .toBe(1)
        .then(() =>
            page.evaluate(
                () =>
                    window.__E2E_TAURI__
                        .invocations()
                        .find(({ command }) => command === "personal_turn")!.args as {
                        id: string;
                        turn: PersonalTurnInput;
                    },
            ),
        );
    expect(sent.turn.board?.debrief).toBe(true);
    // The game's main line goes with the turn, so a check can start from a move of it (step 11b).
    expect(sent.turn.board?.mainline).toEqual([
        "e2e4",
        "e7e5",
        "d1h5",
        "b8c6",
        "f1c4",
        "g8f6",
        "h5f7",
    ]);

    // A check from a move of the game: one short line, numbered from the move it starts at.
    const running = body.getByTestId("personal-coach-running");
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: sent.id,
            update: {
                type: "activity",
                source: "database",
                text: null,
                line: [],
                startHalfMoves: 5,
                beforeMove: "Nf6",
            },
        },
    });
    await expect(running).toContainText(
        "Looking up the position before 3...♘f6 in the reference database",
    );
    await emitTauriEvent({
        event: "personal-turn-event",
        payload: {
            turn: sent.id,
            update: {
                type: "activity",
                source: "engine",
                text: null,
                line: ["Nf6", "Qxf7#"],
                startHalfMoves: 5,
            },
        },
    });
    await expect(running).toContainText("The engine is checking 3...♘f6 4.♕xf7#");
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    if (BASE_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(running).toHaveScreenshot("coach-debrief-checking-at.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
    await releaseHeld(page, "personal_turn");
    await expect(body.getByTestId("personal-coach-question")).toHaveText(
        "Go through this game with me.",
    );
    expect(sent.turn.board?.analysisKey).toMatch(/^[0-9a-f]{64}$/);
    expect(sent.turn.board?.reviewPacket).toContain("The player's side: Black.");
    expect(sent.turn.board?.reviewPacket).toContain("Key moments, in the order of the game:");

    // The board's game goes with the turn, so the Coach can write its note (area 1), and the
    // write switch is on by default.
    expect(sent.turn.writesGameNotes).toBe(true);
    expect(sent.turn.board?.noteGame).toMatchObject({
        white: "Weiss",
        black: "Schwarz",
    });

    // The note change shows under the answer with its kind and an undo; no proposal card.
    const change = body.getByTestId("coach-change-line-change-1");
    await expect(change).toBeVisible();
    await expect(body.getByTestId("coach-change-kind-change-1")).toHaveText("Game note");
    await expect(body.getByTestId("coach-change-undo-change-1")).toBeVisible();
    await expect(body.getByTestId("personal-coach-game-note-proposal")).toHaveCount(0);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertNoHorizontalOverflow();
    await assertAccessible();
    if (BASE_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(change).toHaveScreenshot("coach-debrief-note-change.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }

    // At 200 % text the default board layout leaves the conversation no height (f-20261130-01),
    // so the second start is proven in the other projects.
    if (projectName === "game-report-scaled") return;

    // A second debrief asks first, with three answers; "Not now" leaves everything as it was.
    await page.getByRole("tab", { name: "Report", exact: true }).click();
    await panel.getByTestId("report-debrief").click();
    const question = page.getByRole("dialog", { name: "Start a new conversation?" });
    await expect(question).toBeVisible();
    await expect(question.getByTestId("personal-coach-start-new")).toBeVisible();
    await expect(question.getByTestId("personal-coach-start-continue")).toBeVisible();
    await expect(question.getByTestId("personal-coach-start-not-now")).toBeVisible();
    await waitForTransitionsSettled(page);
    await assertAccessible();
    if (BASE_SNAPSHOT_PROJECTS.has(projectName)) {
        await expect(question).toHaveScreenshot("coach-debrief-start-question.png", {
            stylePath: scrollbarFreeScreenshot,
        });
    }
    await question.getByTestId("personal-coach-start-not-now").click();
    await expect(question).toBeHidden();
    await expect(body.getByTestId("personal-coach-question")).toHaveCount(1);
    expect(await personalTurnCount(page)).toBe(1);

    // The same conversation in the dock on the Coach page lists the same change.
    await page.getByRole("navigation").getByRole("link", { name: "Coach", exact: true }).click();
    await page.getByRole("button", { name: "Ask the Coach", exact: true }).click();
    const dock = page.getByTestId("coach-dock");
    await expect(dock.getByTestId("coach-change-line-change-1")).toBeVisible();
});

/** The notice and the chosen connection and model of a Coach that was set up before. */
async function acceptCoachBefore(page: Page) {
    await page.addInitScript(() => {
        localStorage.setItem("personal-coach-notice-accepted-v31", JSON.stringify(["conn-1"]));
        localStorage.setItem(
            "coach-selection",
            JSON.stringify({ connection: "conn-1", model: "gpt-test", effort: null }),
        );
    });
}

function personalTurnCount(page: Page) {
    return page.evaluate(
        () =>
            window.__E2E_TAURI__.invocations().filter(({ command }) => command === "personal_turn")
                .length,
    );
}

test("game report: Debrief with the Coach is sent from an empty Coach tab whose model list was loaded before (plan 13, T1)", async ({
    page,
    mockScenario,
}) => {
    // The behaviour, not a picture: one project is enough.
    test.skip(test.info().project.name !== "game-report", "the behaviour is proven once");
    await acceptCoachBefore(page);
    const commands = debriefCoachCommands();
    const panel = await openReportTab(page, mockScenario, {
        engine: true,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
        ownNames: ["Schwarz"],
        extraCommands: {
            ...commands,
            // A provider's model list takes a moment over the network.
            coach_models: { ...commands.coach_models, delay: 1500 },
        },
    });
    // The board's own Coach tab was opened once before, so the window knows the model list; its
    // conversation stays empty.
    await page.getByRole("tab", { name: "Coach", exact: true }).click();
    const body = page.getByTestId("personal-coach-body");
    await expect(body).toBeVisible();
    await expect(body.getByRole("button", { name: /GPT Test/ })).toBeVisible();
    await page.getByRole("tab", { name: "Report", exact: true }).click();
    await panel.getByTestId("report-debrief").click();

    // The strip mounts the Coach panel again and reads the list again: the debrief is sent anyway.
    await expect(body).toBeVisible();
    await expect.poll(() => personalTurnCount(page), { timeout: 10_000 }).toBe(1);
    // The panel's own re-read has answered, and nothing was sent a second time.
    await page.waitForTimeout(2000);
    expect(await personalTurnCount(page)).toBe(1);
    await expect(body.getByTestId("personal-coach-start-status")).toHaveCount(0);
});

test("game report: a debrief whose Coach was not ready in time says so until the next start (plan 13, T2)", async ({
    page,
    mockScenario,
    assertAccessible,
}) => {
    const projectName = test.info().project.name;
    // The request's lifetime (30 s) passes in real time: light and dark carry the picture, Dim
    // checks the line's contrast on its lighter card.
    test.skip(
        !["game-report", "game-report-dark", "game-report-dim"].includes(projectName),
        "light, dark and Dim are enough",
    );
    test.setTimeout(120_000);
    await acceptCoachBefore(page);
    const commands = debriefCoachCommands();
    const panel = await openReportTab(page, mockScenario, {
        engine: true,
        storedAnalysisJson: STORED_ANALYSIS_DOCUMENT,
        ownNames: ["Schwarz"],
        // The provider's model list never answers.
        extraCommands: { ...commands, coach_models: { ...commands.coach_models, hold: true } },
    });
    await panel.getByTestId("report-debrief").click();
    const body = page.getByTestId("personal-coach-body");
    await expect(body).toBeVisible();
    const line = body.getByTestId("personal-coach-start-status");
    await expect(line).toHaveText(
        "Not started: the Coach was not ready in time. Please try again.",
        { timeout: 45_000 },
    );
    expect(await personalTurnCount(page)).toBe(0);
    await page.mouse.move(10, 10);
    await waitForTransitionsSettled(page);
    await assertAccessible();
    if (projectName === "game-report-dim") return;
    await expect(line).toHaveScreenshot("coach-debrief-not-ready-in-time.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});
