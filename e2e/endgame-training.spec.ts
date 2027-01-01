import type { Page } from "@playwright/test";
import type {
    EndgameCatalog,
    EndgameExerciseAnswer,
    EndgameFamilyEntry,
    EndgameJudgement,
    EndgameSelection,
} from "../src/bindings/generated";
import en from "../src/translation/en-US.json" with { type: "json" };
import {
    expect,
    playBoardMove,
    test,
    waitForTransitionsSettled,
    type MockScenario,
} from "./fixtures";

const text = en.translation;

const catalog: EndgameCatalog = {
    families: [
        {
            family: "kingPawnKing",
            tableSet: "builtin",
            tables: "ready",
            techniques: [
                { technique: "pawnWin", role: "attacker", levels: [7345, 6141, 6516] },
                { technique: "pawnHold", role: "defender", levels: [4658, 2140, 2562] },
            ],
        },
        {
            family: "bishopKnightMate",
            tableSet: "builtin",
            tables: "ready",
            techniques: [{ technique: "bishopKnightMate", role: "attacker", levels: [10, 10, 10] }],
        },
        // More families show the cards as a grid; the table-set tests add the sixth, the rook one.
        {
            family: "queenPawn",
            tableSet: "builtin",
            tables: "ready",
            techniques: [{ technique: "queenPawnWin", role: "attacker", levels: [10, 10, 10] }],
        },
        {
            family: "rookPawn",
            tableSet: "builtin",
            tables: "ready",
            techniques: [{ technique: "rookPawnWin", role: "attacker", levels: [10, 10, 10] }],
        },
        {
            family: "queenRook",
            tableSet: "builtin",
            tables: "ready",
            techniques: [{ technique: "queenRookWin", role: "attacker", levels: [10, 10, 10] }],
        },
    ],
};

const exercise: EndgameExerciseAnswer = {
    kind: "exercise",
    fen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1",
    trainee: "white",
    technique: "pawnWin",
    level: 2,
    index: 0,
};

const judgements: EndgameJudgement[] = [
    { kind: "thrown", reason: "winLost", correctMove: "e1d2" },
    { kind: "continue", reply: "e8d7" },
    { kind: "secured", reason: "materialChanged", reply: null },
];

function scenario(): MockScenario {
    return {
        commands: {
            endgame_catalog: { result: catalog },
            endgame_next_exercise: { result: exercise },
            endgame_judge_move: { outcomes: judgements.map((result) => ({ result })) },
        },
    };
}

async function judgedMoveLists(page: Page) {
    return page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => call.command === "endgame_judge_move")
            .map((call) => (call.args as { request: { moves: string[] } }).request.moves),
    );
}

test("the Endgames tab picks a position, stops a thrown move, takes it back and is solved", async ({
    page,
    mockScenario,
}) => {
    await mockScenario(scenario());
    await page.goto("/");
    await page.getByRole("button", { name: text["Home.Card.Endgames.Title"], exact: true }).click();

    const panel = page.locator("[data-endgame-panel]");
    const selection = panel.locator("[data-endgame-selection]");
    const families = selection.getByRole("radiogroup", {
        name: text["Endgames.FamilyLabel"],
        exact: true,
    });
    await expect(
        families.getByRole("radio", { name: text["Endgames.Family.KingPawnKing"], exact: true }),
    ).toBeChecked();
    // The icons stand beside the plain names: attack and defence, the two kings, a random side.
    for (const [name, icon] of [
        [text["Endgames.Attacker"], "🏹"],
        [text["Endgames.Defender"], "🧱"],
        [text["Endgames.White"], ""],
        [text["Endgames.Black"], ""],
        [text["Endgames.Random"], "🔀"],
    ]) {
        await expect(selection.getByRole("radio", { name, exact: true })).toHaveCount(1);
        const label = selection
            .locator("label")
            .filter({ has: page.getByText(name, { exact: true }) });
        await expect(label.locator('[aria-hidden="true"]')).toHaveText(icon);
    }
    await expect(
        panel.getByRole("heading", { name: text["Endgames.Title"], exact: true }),
    ).toHaveText(`⏳${text["Endgames.Title"]}`);
    // Each card shows the endgame's material: the stronger side in White, the other in Black.
    const kingPawnKing = families.locator('[data-endgame-family="kingPawnKing"]');
    await expect(kingPawnKing.locator('[data-endgame-family-side="white"] > div')).toHaveCount(2);
    await expect(kingPawnKing.locator('[data-endgame-family-side="black"] > div')).toHaveCount(1);
    await expect(families.getByRole("radio")).toHaveCount(catalog.families.length);
    // The tab opens with a position for the stored selection: the board is never left empty.
    await expect(panel).toHaveAttribute("data-endgame-phase", "playing");
    await expect(page.locator("#left cg-board piece")).toHaveCount(3);
    expect(await requestedSelections(page)).toEqual([
        { family: "kingPawnKing", role: "attacker", technique: null, level: null, colour: "white" },
    ]);
    // The bishop and knight mate has no defender role.
    await selection
        .getByRole("radio", { name: text["Endgames.Family.BishopKnightMate"], exact: true })
        .click();
    await expect(
        selection.getByRole("radio", { name: text["Endgames.Defender"], exact: true }),
    ).toBeDisabled();
    await selection
        .getByRole("radio", { name: text["Endgames.Family.KingPawnKing"], exact: true })
        .click();
    // An unplayed position is replaced at once by one of the chosen level.
    await selection.getByText(text["Endgames.Level.Hard"], { exact: true }).click();
    await expect
        .poll(async () => (await requestedSelections(page)).at(-1))
        .toEqual({
            family: "kingPawnKing",
            role: "attacker",
            technique: null,
            level: 2,
            colour: "white",
        });
    await expect(panel).toHaveAttribute("data-endgame-phase", "playing");
    await expect(panel.locator("[data-endgame-exercise]")).toContainText(
        `${text["Endgames.YouPlayWhite"]} ${text["Endgames.Goal.Win"]}`,
    );
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("selection.png");

    const board = page.locator("#left cg-board");
    await playBoardMove(page, board, "e2", "e4");
    const thrown = panel.locator('[data-verdict="thrown"]');
    await expect(thrown).toContainText(text["Endgames.Thrown.WinLost"]);
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("thrown.png");

    await thrown.getByRole("button", { name: text["Endgames.TakeBack"], exact: true }).click();
    await expect(thrown).toHaveCount(0);
    await playBoardMove(page, board, "e1", "d2");
    await expect(panel).toHaveAttribute("data-endgame-moves", "e1d2 e8d7");
    await playBoardMove(page, board, "d2", "d3");
    const secured = panel.locator('[data-verdict="secured"]');
    await expect(secured).toContainText(text["Endgames.Secured.MaterialWon"]);
    await expect(panel.locator("[data-endgame-results]")).toContainText(
        text["Endgames.Results.WithTakeBacks"],
    );
    expect(await judgedMoveLists(page)).toEqual([["e2e4"], ["e1d2"], ["e1d2", "e8d7", "d2d3"]]);
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("secured.png");

    // Analyse opens the played line in a new analysis tab.
    await secured.getByRole("button", { name: text["Endgames.Analyse"], exact: true }).click();
    await expect(
        page.getByRole("tab", { name: new RegExp(text["Endgames.AnalysisTitle"]) }),
    ).toBeVisible();
    await expect(page.locator("#bottomRight")).toContainText("d3");
});

async function requestedSelections(page: Page) {
    return page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) => call.command === "endgame_next_exercise")
            .map((call) => (call.args as { selection: EndgameSelection }).selection),
    );
}

test("a changed selection loads a position at once, and asks first once a position is started", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...scenario().commands,
            endgame_judge_move: { result: { kind: "continue", reply: "e8d7" } },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: text["Home.Card.Endgames.Title"], exact: true }).click();
    const panel = page.locator("[data-endgame-panel]");
    const selection = panel.locator("[data-endgame-selection]");
    const offer = panel.locator("[data-endgame-switch]");
    await expect(panel).toHaveAttribute("data-endgame-phase", "playing");

    // Before the first move a new level loads a matching position straight away.
    await selection.getByText(text["Endgames.Level.Hard"], { exact: true }).click();
    await expect
        .poll(async () => (await requestedSelections(page)).map((s) => s.level))
        .toEqual([null, 2]);
    await expect(panel).toHaveAttribute("data-endgame-phase", "playing");

    // Once the trainee has moved, the panel asks instead of replacing the position.
    await playBoardMove(page, page.locator("#left cg-board"), "e1", "d2");
    await expect(panel).toHaveAttribute("data-endgame-moves", "e1d2 e8d7");
    await selection.getByText(text["Endgames.Level.Easy"], { exact: true }).click();
    await expect(offer).toContainText(text["Endgames.SwitchQuestion"]);
    expect(await requestedSelections(page)).toHaveLength(2);
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("switch-offer.png");

    await offer.getByRole("button", { name: text["Endgames.KeepPlaying"], exact: true }).click();
    await expect(offer).toHaveCount(0);
    await expect(panel).toHaveAttribute("data-endgame-moves", "e1d2 e8d7");

    // The reply speed is a choice of its own: it never replaces the position.
    await selection.getByText(text["Training.Reply.Slow"], { exact: true }).click();
    await expect(
        selection.getByRole("radio", { name: text["Training.Reply.Slow"], exact: true }),
    ).toBeChecked();
    await expect(offer).toHaveCount(0);

    await selection.getByText(text["Endgames.Level.Medium"], { exact: true }).click();
    await offer.getByRole("button", { name: text["Endgames.NewPosition"], exact: true }).click();
    await expect
        .poll(async () => (await requestedSelections(page)).map((s) => s.level))
        .toEqual([null, 2, 1]);
    await expect(panel).toHaveAttribute("data-endgame-moves", "");
    await expect(offer).toHaveCount(0);

    // Slow holds Studio's reply back, and the choice is stored.
    await playBoardMove(page, page.locator("#left cg-board"), "e1", "d2");
    await expect(panel).toHaveAttribute("data-endgame-phase", "replying");
    await expect(panel).toHaveAttribute("data-endgame-moves", "e1d2");
    await expect(panel).toHaveAttribute("data-endgame-moves", "e1d2 e8d7");
    expect(await page.evaluate(() => localStorage.getItem("endgame-reply-pace"))).toBe('"slow"');

    // The level declined in the last position is asked for again in this one.
    await selection.getByText(text["Endgames.Level.Easy"], { exact: true }).click();
    await expect(offer).toContainText(text["Endgames.SwitchQuestion"]);

    // On a focused card the arrows move between the endgames and leave the position alone. (Tab
    // first: the board takes back focus that did not come from the keyboard.)
    const blackKing = () =>
        page
            .locator("#left cg-board piece.black.king")
            .evaluate((piece) => (piece as HTMLElement & { cgKey: string }).cgKey);
    expect(await blackKing()).toBe("d7");
    await page.keyboard.press("Tab");
    await selection
        .getByRole("radio", { name: text["Endgames.Family.KingPawnKing"], exact: true })
        .focus();
    await page.keyboard.press("ArrowRight");
    const bishopKnight = selection.getByRole("radio", {
        name: text["Endgames.Family.BishopKnightMate"],
        exact: true,
    });
    await expect(bishopKnight).toBeChecked();
    await expect(bishopKnight).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(
        selection.getByRole("radio", { name: text["Endgames.Family.KingPawnKing"], exact: true }),
    ).toBeChecked();
    expect(await blackKing()).toBe("d7");
    await expect(panel).toHaveAttribute("data-endgame-moves", "e1d2 e8d7");
});

test("switching to an endgame whose tables are missing shows their download and replaces the unplayed position after it", async ({
    page,
    mockScenario,
}) => {
    const rook = {
        family: "rookPawnRook",
        tableSet: "krpkr",
        techniques: [{ technique: "lucena", role: "attacker", levels: [11, 5, 3] }],
    } as const;
    const lucena: EndgameExerciseAnswer = {
        kind: "exercise",
        fen: "3K4/3P2k1/8/8/8/8/r7/5R2 w - - 0 1",
        trainee: "white",
        technique: "lucena",
        level: 2,
        index: 0,
    };
    await mockScenario({
        commands: {
            ...scenario().commands,
            endgame_catalog: {
                outcomes: [
                    { result: { families: [...catalog.families, { ...rook, tables: "missing" }] } },
                    { result: { families: [...catalog.families, { ...rook, tables: "ready" }] } },
                ],
            },
            endgame_next_exercise: { outcomes: [{ result: exercise }, { result: lucena }] },
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
            issue_endgame_table_download_destination: { result: { id: "endgame-tables" } },
            prepare_download: { result: "endgame-table-ticket" },
            download_file: { result: null },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: text["Home.Card.Endgames.Title"], exact: true }).click();
    const panel = page.locator("[data-endgame-panel]");
    const selection = panel.locator("[data-endgame-selection]");
    await expect(panel).toHaveAttribute("data-endgame-phase", "playing");

    await selection
        .getByRole("radio", { name: text["Endgames.Family.RookPawnRook"], exact: true })
        .click();
    const card = panel.locator('[data-endgame-table-set="krpkr"]');
    await expect(card).toBeVisible();
    // Without the tables nothing is asked for: the pawn position stays.
    expect(await requestedSelections(page)).toHaveLength(1);
    await expect(panel).toHaveAttribute("data-endgame-fen", exercise.fen);
    await expect(panel.locator("[data-endgame-switch]")).toHaveCount(0);

    await card.getByRole("button", { name: en.translation["Common.Install"], exact: true }).click();
    await expect(panel).toHaveAttribute("data-endgame-fen", lucena.fen);
    expect(await requestedSelections(page)).toHaveLength(2);
});

test("show a correct move draws it and the position counts as not solved", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: {
            ...scenario().commands,
            endgame_judge_move: {
                outcomes: [
                    { result: { kind: "thrown", reason: "winLost", correctMove: "e1d2" } },
                    { result: { kind: "secured", reason: "materialChanged", reply: null } },
                ],
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: text["Home.Card.Endgames.Title"], exact: true }).click();
    const panel = page.locator("[data-endgame-panel]");
    await expect(panel).toHaveAttribute("data-endgame-phase", "playing");
    // New position replaces the position the tab opened with.
    await panel.locator("[data-endgame-new]").click();
    await expect.poll(async () => (await requestedSelections(page)).length).toBe(2);
    await expect(panel).toHaveAttribute("data-endgame-phase", "playing");
    const board = page.locator("#left cg-board");
    await playBoardMove(page, board, "e2", "e4");
    await panel.getByRole("button", { name: text["Endgames.ShowMove"], exact: true }).click();
    await expect(panel.locator("[data-endgame-shown-move]")).toHaveText(
        text["Endgames.ShownMoveNote"],
    );
    await expect(page.locator("#left svg.cg-shapes line")).toHaveCount(1);
    await playBoardMove(page, board, "e1", "d2");
    await expect(panel.locator('[data-verdict="secured"]')).toBeVisible();
    const results = panel.locator("[data-endgame-results] div");
    await expect(results.nth(2)).toContainText(`${text["Endgames.Results.NotSolved"]}1`);
});

test("failed and unavailable catalogues offer a retry, and a failed judgement offers retry and take back", async ({
    page,
    mockScenario,
}) => {
    const unavailable: EndgameCatalog = {
        families: catalog.families.map((entry) =>
            entry.family === "kingPawnKing" ? { ...entry, tables: "unavailable" } : entry,
        ),
    };
    await mockScenario({
        commands: {
            ...scenario().commands,
            endgame_catalog: {
                outcomes: [
                    {
                        error: {
                            tag: "backend-error",
                            category: "io",
                            message: "catalogue failed",
                        },
                    },
                    { result: unavailable },
                    { result: catalog },
                ],
            },
            endgame_judge_move: {
                outcomes: [
                    { result: { kind: "thrown", reason: "winLost", correctMove: null } },
                    {
                        error: {
                            tag: "backend-error",
                            category: "missing-resource",
                            message: "required wdl table not found: KPvK",
                        },
                    },
                    { result: { kind: "continue", reply: "e8d7" } },
                ],
            },
        },
    });
    // Black was chosen last time.
    await page.addInitScript(() =>
        localStorage.setItem(
            "endgame-selection",
            JSON.stringify({
                family: "kingPawnKing",
                role: "attacker",
                technique: null,
                level: null,
                colour: "black",
            }),
        ),
    );
    await page.goto("/");
    await page.getByRole("button", { name: text["Home.Card.Endgames.Title"], exact: true }).click();
    const panel = page.locator("[data-endgame-panel]");
    const newPosition = panel.getByRole("button", {
        name: text["Endgames.NewPosition"],
        exact: true,
    });
    const catalogFailure = panel.locator('[data-endgame-failure="catalog"]');
    await expect(catalogFailure).toContainText(text["Endgames.Error.Unexpected"]);
    // Without a catalogue there is no position: the board stands empty, from the chosen side.
    await expect(page.locator("#left cg-board")).toBeVisible();
    await expect(page.locator("#left cg-board piece")).toHaveCount(0);
    await expect(page.locator("#left .cg-wrap")).toHaveClass(/orientation-black/);
    await catalogFailure.getByRole("button", { name: text["Endgames.Retry"], exact: true }).click();
    await expect(catalogFailure).toHaveCount(0);
    const unavailableAlert = panel.locator("[data-endgame-unavailable]");
    await expect(unavailableAlert).toContainText(text["Endgames.Error.Tables"]);
    await expect(newPosition).toBeDisabled();
    expect(await requestedSelections(page)).toHaveLength(0);
    await unavailableAlert
        .getByRole("button", { name: text["Endgames.Retry"], exact: true })
        .click();
    await expect(unavailableAlert).toHaveCount(0);
    // Once the tables are there the first position is set up without a click.
    await expect(panel).toHaveAttribute("data-endgame-phase", "playing");
    expect(await requestedSelections(page)).toHaveLength(1);

    const board = page.locator("#left cg-board");
    await playBoardMove(page, board, "e2", "e4");
    const thrown = panel.locator('[data-verdict="thrown"]');
    await expect(thrown).toContainText(text["Endgames.Thrown.WinLost"]);
    // Without a correct move there is nothing to show.
    await expect(thrown.getByRole("button", { name: text["Endgames.ShowMove"] })).toHaveCount(0);
    await thrown.getByRole("button", { name: text["Endgames.TakeBack"], exact: true }).click();

    await playBoardMove(page, board, "e1", "d2");
    const failed = panel.locator('[data-endgame-failure="judge"]');
    await expect(failed).toContainText(text["Endgames.Error.Tables"]);
    await expect(
        failed.getByRole("button", { name: text["Endgames.TakeBack"], exact: true }),
    ).toBeVisible();
    await failed.getByRole("button", { name: text["Endgames.Retry"], exact: true }).click();
    await expect(failed).toHaveCount(0);
    await expect(panel).toHaveAttribute("data-endgame-moves", "e1d2 e8d7");
    await expect(panel).toHaveAttribute("data-endgame-phase", "playing");
});

test("a rook family whose tables are missing shows their download and starts after it", async ({
    page,
    mockScenario,
}) => {
    const rook: Omit<EndgameFamilyEntry, "tables"> = {
        family: "rookPawnRook",
        tableSet: "krpkr",
        techniques: [
            { technique: "lucena", role: "attacker", levels: [11, 5, 3] },
            { technique: "philidor", role: "defender", levels: [9, 4, 6] },
        ],
    };
    const missing: EndgameCatalog = {
        families: [...catalog.families, { ...rook, tables: "missing" }],
    };
    const installed: EndgameCatalog = {
        families: [...catalog.families, { ...rook, tables: "ready" }],
    };
    const lucena: EndgameExerciseAnswer = {
        kind: "exercise",
        fen: "3K4/3P2k1/8/8/8/8/r7/5R2 w - - 0 1",
        trainee: "white",
        technique: "lucena",
        level: 2,
        index: 0,
    };
    await mockScenario({
        commands: {
            ...scenario().commands,
            endgame_catalog: { outcomes: [{ result: missing }, { result: installed }] },
            endgame_next_exercise: { result: lucena },
            // The bundled catalog's signature is the production one; the mock accepts it.
            verify_signed_bytes: { result: null },
            get_progress: { result: null },
            issue_endgame_table_download_destination: { result: { id: "endgame-tables" } },
            prepare_download: { result: "endgame-table-ticket" },
            download_file: { result: null },
        },
    });
    // The tab opens on the rook family chosen last time.
    await page.addInitScript(() =>
        localStorage.setItem(
            "endgame-selection",
            JSON.stringify({
                family: "rookPawnRook",
                role: "attacker",
                technique: null,
                level: null,
                colour: "white",
            }),
        ),
    );
    await page.goto("/");
    await page.getByRole("button", { name: text["Home.Card.Endgames.Title"], exact: true }).click();
    const panel = page.locator("[data-endgame-panel]");

    const card = panel.locator('[data-endgame-table-set="krpkr"]');
    await expect(card).toContainText(text["Endgames.TableSet.Title"]);
    // Without the tables nothing is set up: the board stands empty beside the download.
    await expect(page.locator("#left cg-board")).toBeVisible();
    await expect(page.locator("#left cg-board piece")).toHaveCount(0);
    await expect(card).toContainText(text["Endgames.TableSet.Credit"]);
    await expect(
        panel.getByRole("button", { name: text["Endgames.NewPosition"], exact: true }),
    ).toHaveCount(0);
    await waitForTransitionsSettled(page);
    await expect(page).toHaveScreenshot("table-set.png");

    await card.getByRole("button", { name: en.translation["Common.Install"], exact: true }).click();
    await expect(panel.locator("[data-endgame-exercise]")).toContainText(
        text["Endgames.Technique.Lucena"],
    );
    const calls = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((call) =>
                ["download_file", "endgame_next_exercise", "endgame_catalog"].includes(
                    call.command,
                ),
            )
            .map((call) => ({ command: call.command, args: call.args })),
    );
    const download = calls.find((call) => call.command === "download_file");
    expect(download?.args).toMatchObject({
        destination: { id: "endgame-tables" },
        filename: "krpkr.tables",
    });
    expect(calls.map((call) => call.command)).toEqual([
        "endgame_catalog",
        "download_file",
        "endgame_catalog",
        "endgame_next_exercise",
    ]);
});

test("a table-set catalog that fails verification offers no download", async ({
    page,
    mockScenario,
}) => {
    const missing: EndgameCatalog = {
        families: [
            ...catalog.families,
            {
                family: "rookPawnRook",
                tableSet: "krpkr",
                tables: "missing",
                techniques: [{ technique: "lucena", role: "attacker", levels: [3, 2, 1] }],
            },
        ],
    };
    await mockScenario({
        commands: {
            ...scenario().commands,
            endgame_catalog: { result: missing },
            verify_signed_bytes: {
                error: {
                    tag: "backend-error",
                    category: "invalid-input",
                    message: "artifact signature verification failed",
                },
            },
        },
    });
    await page.goto("/");
    await page.getByRole("button", { name: text["Home.Card.Endgames.Title"], exact: true }).click();
    const panel = page.locator("[data-endgame-panel]");
    const selection = panel.locator("[data-endgame-selection]");
    await selection
        .getByRole("radio", { name: text["Endgames.Family.RookPawnRook"], exact: true })
        .click();
    await expect(panel.locator("[data-endgame-table-set-error]")).toHaveText(
        text["Endgames.TableSet.CatalogUnverified"],
    );
    await expect(panel.getByRole("button", { name: en.translation["Common.Install"] })).toHaveCount(
        0,
    );
    await expect(
        panel.getByRole("button", { name: text["Endgames.NewPosition"], exact: true }),
    ).toHaveCount(0);
});
