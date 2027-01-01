import type { LexPgnGamesOutcome, Token } from "../src/bindings/generated";
import {
    activeWorkspaceTab,
    assertNothingClipped,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    seedBoardLayouts,
    selectFilesTreeRow,
    test,
} from "./fixtures";

const REVISION = "e2e-repertoire-pgn-import-rev-1";

test("create repertoire from pasted multi-game PGN as Black keeps both own replies without a review mark", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    // The new file holds the two games, each with the chosen colour (f-20261212-08).
    const createdGame = (reply: string) =>
        `[Event "?"]\n[Result "*"]\n[Orientation "black"]\n\n1. e4 c5 2. Nf3 ${reply} *`;
    const createdTokens = (reply: string): Token[] => [
        { type: "Header", value: { tag: "Event", value: "?" } },
        { type: "Header", value: { tag: "Result", value: "*" } },
        { type: "Header", value: { tag: "Orientation", value: "black" } },
        { type: "San", value: "e4" },
        { type: "San", value: "c5" },
        { type: "San", value: "Nf3" },
        { type: "San", value: reply },
        { type: "Outcome", value: "*" },
    ];
    const createdGames = ["d6", "Nc6"].map((reply, index) => ({
        pgn: createdGame(reply),
        stamp: String(index + 1).repeat(64),
        revision: REVISION,
        present: true,
    }));
    const lexOutcome: LexPgnGamesOutcome = {
        status: "games",
        games: [
            {
                status: "ok",
                tokens: [
                    { type: "San", value: "e4" },
                    { type: "San", value: "c5" },
                    { type: "San", value: "Nf3" },
                    { type: "San", value: "d6" },
                    { type: "Outcome", value: "*" },
                ],
            },
            {
                status: "ok",
                tokens: [
                    { type: "San", value: "e4" },
                    { type: "San", value: "c5" },
                    { type: "San", value: "Nf3" },
                    { type: "San", value: "Nc6" },
                    { type: "Outcome", value: "*" },
                ],
            },
        ],
    };

    const createdEntry = {
        handle: { id: { id: "sicilian-rep" }, kind: "fileWorkspace" as const },
        kind: "file" as const,
        name: "Sicilian Defense",
        children: [],
        metadata: { type: "repertoire" as const, tags: [] },
        gameCount: 2,
        lastModified: 1,
    };

    await mockScenario({
        commands: {
            lex_pgn_games: { result: lexOutcome },
            create_workspace_file: { result: createdEntry },
            count_pgn_games: { result: 2 },
            file_revision: { result: REVISION },
            read_games: { pgnGames: createdGames },
            read_game: { pgnGames: createdGames },
            lex_pgn: {
                pgnTokens: {
                    [createdGames[0].pgn]: createdTokens("d6"),
                    [createdGames[1].pgn]: createdTokens("Nc6"),
                },
            },
        },
    });

    await page.goto("/");
    await page.getByRole("button", { name: "New Repertoire", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New Repertoire" });
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Sicilian Defense");
    await dialog.getByText("BLACK", { exact: true }).click();
    await dialog
        .getByRole("textbox", { name: "PGN Game", exact: true })
        .fill("1. e4 c5 2. Nf3 d6 *\n\n1. e4 c5 2. Nf3 Nc6 *");
    await assertNoHorizontalOverflow();
    await assertNothingClipped(dialog);
    await assertAccessible();
    await dialog.getByRole("button", { name: "Create", exact: true }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".mantine-Notification-root")).toContainText("2 chapters");
    await expect(page.locator(".cg-wrap.orientation-black").first()).toBeVisible();
    // The new repertoire opens as its tree: both games merged, both own replies kept.
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({
        kind: "repertoireTree",
    });

    await expect(page.locator(".mantine-Notification-root")).not.toContainText("Conflicts");
    const notation = page.locator("#bottomRight");
    await notation.locator('[data-repertoire-mode="read"]').click();
    await expect(notation.getByText(/^(?:Nc6|♘c6)$/)).toHaveCount(1);
    await expect(notation.getByText(/^d6$/)).toHaveCount(1);
    await expect(notation.locator("[data-notation-review-mark]")).toHaveCount(0);

    const createCalls = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter((item) => item.command === "create_workspace_file"),
    );
    expect(createCalls).toHaveLength(1);
    const content = (createCalls[0].args as { content: { kind: string; pgns: string[] } }).content;
    expect(content.kind).toBe("games");
    expect(content.pgns).toHaveLength(2);
    for (const pgn of content.pgns) {
        expect(pgn).toContain('[Orientation "black"]');
        expect(pgn).not.toContain("[%crreview]");
        expect(pgn).not.toContain("RepertoireLayout");
    }
    expect(content.pgns[1]).toContain("Nc6");
});

test("Import dialog Save to collection as Repertoire sets chosen colour without preflighting game 0", async ({
    page,
    mockScenario,
    capture,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    const pickedHandle = { id: { id: "picked-pgn" }, kind: "fileWorkspace" as const };
    const sourcePgn = "1. e4 c5 *";
    const createdGame =
        '[Event "French & Sicilian"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "?"]\n[Black "?"]\n[Result "*"]\n[Orientation "black"]\n\n1. e4 c5 *';
    const sourceTokens: Token[] = [
        { type: "San", value: "e4" },
        { type: "San", value: "c5" },
        { type: "Outcome", value: "*" },
    ];
    const createdTokens: Token[] = [
        { type: "Header", value: { tag: "Event", value: "French & Sicilian" } },
        { type: "Header", value: { tag: "Result", value: "*" } },
        { type: "Header", value: { tag: "Orientation", value: "black" } },
        ...sourceTokens,
    ];
    const createdEntry = {
        handle: { id: { id: "imported-rep" }, kind: "fileWorkspace" as const },
        kind: "file" as const,
        name: "French & Sicilian",
        children: [],
        metadata: { type: "repertoire" as const, tags: [] },
        gameCount: 1,
        lastModified: 1,
    };

    await mockScenario({
        commands: {
            issue_pgn_workspace: {
                result: {
                    handle: pickedHandle,
                    displayName: "French & Sicilian.pgn",
                    availability: "available",
                },
            },
            count_pgn_games: { result: 1 },
            read_games: {
                pgnGames: [
                    { pgn: sourcePgn, stamp: "s".repeat(64), revision: REVISION, present: true },
                ],
                // The new file holds the source's game with the chosen colour.
                byDatabase: {
                    "imported-rep": [
                        {
                            pgn: createdGame,
                            stamp: "b".repeat(64),
                            revision: REVISION,
                            present: true,
                        },
                    ],
                },
            },
            create_workspace_file: { result: createdEntry },
            file_revision: { result: REVISION },
            lex_pgn: {
                pgnTokens: {
                    [sourcePgn]: sourceTokens,
                    [createdGame]: createdTokens,
                },
            },
        },
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Import Game" });
    await dialog.getByRole("button", { name: "PGN file", exact: true }).click();
    await expect(dialog.getByRole("button", { name: /^PGN file French & Sicilian/ })).toBeVisible();
    await capture("import-chosen-file");
    await dialog.getByRole("checkbox", { name: "Save to collection", exact: true }).check();
    await dialog.getByText("Repertoire", { exact: true }).click();
    await dialog.getByText("BLACK", { exact: true }).click();
    await assertNoHorizontalOverflow();
    await assertNothingClipped(dialog);
    await assertAccessible();
    await dialog.getByRole("button", { name: "Import", exact: true }).click();

    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".mantine-Notification-root")).toContainText("1 chapter");
    await expect(page.locator(".cg-wrap.orientation-black").first()).toBeVisible();

    const invocations = await page.evaluate(() => window.__E2E_TAURI__.invocations());
    const createIndex = invocations.findIndex((item) => item.command === "create_workspace_file");
    // The new file is read only after it exists: no game of it is preflighted.
    const firstNewFileRead = invocations.findIndex(
        (item) =>
            item.command === "read_games" &&
            (item.args as { file?: { id?: { id?: string } } }).file?.id?.id === "imported-rep",
    );
    expect(createIndex).toBeGreaterThan(-1);
    expect(firstNewFileRead).toBeGreaterThan(createIndex);
    const content = (invocations[createIndex].args as { content: { kind: string; pgns: string[] } })
        .content;
    expect(content.kind).toBe("games");
    expect(content.pgns).toHaveLength(1);
    expect(content.pgns[0]).toContain('[Orientation "black"]');
});

test("import PGN into open repertoire without reference DB adds each game as its own game, and the tree shows a differing own reply as a plain move", async ({
    page,
    mockScenario,
    assertAccessible,
    assertNoHorizontalOverflow,
}) => {
    const repertoireFile = {
        ...filesWorkspaceFixture.pgnFile,
        handle: { id: { id: "open-rep" }, kind: "fileWorkspace" as const },
        name: "White Rep",
        metadata: { type: "repertoire" as const, tags: [] },
        gameCount: 1,
    };
    const initialPgn =
        '[Event "White Rep"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "?"]\n[Black "?"]\n[Result "*"]\n[Orientation "white"]\n\n1. e4 e5 *';
    const initialTokens: Token[] = [
        { type: "Header", value: { tag: "Event", value: "White Rep" } },
        { type: "Header", value: { tag: "Result", value: "*" } },
        { type: "Header", value: { tag: "Orientation", value: "white" } },
        { type: "San", value: "e4" },
        { type: "San", value: "e5" },
        { type: "Outcome", value: "*" },
    ];
    const chapter = { pgn: initialPgn, stamp: "c".repeat(64), revision: REVISION, present: true };

    // The spec is about the import, not the repertoire preset: keep the two-pane default layout.
    await seedBoardLayouts(page);
    await mockScenario({
        commands: filesWorkspaceCommands([[repertoireFile]], {
            count_pgn_games: { result: 1 },
            read_games: { pgnGames: [chapter] },
            read_game: { pgnGames: [chapter] },
            file_revision: { result: REVISION },
            lex_pgn: { pgnTokens: { [initialPgn]: initialTokens }, lexUnknown: true },
            apply_pgn_batch: {
                hold: true,
                result: {
                    revision: `${REVISION}-imported`,
                    stamps: ["c".repeat(64), "f".repeat(64)],
                },
            },
            lex_pgn_games: {
                result: {
                    status: "games",
                    games: [
                        {
                            status: "ok",
                            tokens: [
                                { type: "San", value: "d4" },
                                { type: "San", value: "d5" },
                                { type: "Outcome", value: "*" },
                            ],
                        },
                    ],
                } satisfies LexPgnGamesOutcome,
            },
        }),
    });

    await page.addInitScript(() => {
        localStorage.setItem("auto-save", "false");
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    // Opening the file opens its tree: the import adds games to the file, not to one game's tab.
    const row = await selectFilesTreeRow(page, "White Rep");
    await row.getByText("White Rep", { exact: true }).dblclick();
    await expect(page).toHaveURL("/");
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ kind: "repertoireTree" });

    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    await page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }).click();
    await expect(
        page.getByText("Select a reference database to see how often each move is played.", {
            exact: true,
        }),
    ).toBeVisible();

    await page.getByRole("button", { name: "Import PGN", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Import PGN into repertoire" });
    await dialog.getByRole("textbox", { name: "PGN Game", exact: true }).fill("1. d4 d5 *");
    await assertNoHorizontalOverflow();
    await assertNothingClipped(dialog);
    await assertAccessible();
    await dialog.getByRole("button", { name: "Import", exact: true }).click();

    // One native write appends the PGN's game as a game of its own (f-20261212-07).
    const append = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "apply_pgn_batch" || command === "write_game"),
        );
    await expect.poll(async () => (await append()).length).toBe(1);
    const [write] = await append();
    expect(write.command).toBe("apply_pgn_batch");
    expect(write.args).toMatchObject({ file: repertoireFile.handle, revision: REVISION });
    const batch = (
        write.args as { batch: { replace: unknown[]; delete: unknown[]; append: string[] } }
    ).batch;
    expect(batch.replace).toEqual([]);
    expect(batch.delete).toEqual([]);
    expect(batch.append).toHaveLength(1);
    expect(batch.append[0]).toMatch(/1\. d4 d5/);
    expect(batch.append[0]).not.toContain("1. e4");

    // From now on the file holds both games.
    const games = [
        { ...chapter, revision: `${REVISION}-imported` },
        {
            pgn: batch.append[0],
            stamp: "f".repeat(64),
            revision: `${REVISION}-imported`,
            present: true,
        },
    ];
    await page.evaluate(
        ({ commands }) => {
            window.__E2E_TAURI__.configure({ commands });
            window.__E2E_TAURI__.release("apply_pgn_batch");
        },
        {
            commands: filesWorkspaceCommands([[{ ...repertoireFile, gameCount: 2 }]], {
                count_pgn_games: { result: 2 },
                read_games: { pgnGames: games },
                read_game: { pgnGames: games },
                file_revision: { result: `${REVISION}-imported` },
                lex_pgn: { pgnTokens: { [initialPgn]: initialTokens }, lexUnknown: true },
            }),
        },
    );

    await expect(dialog).toHaveCount(0);
    const notification = page.locator(".mantine-Notification-root");
    await expect(notification).toContainText("1 chapter added to “White Rep”");
    await notification.locator(".mantine-Notification-closeButton").click();
    await expect(notification).toHaveCount(0);

    // The tree rebuilt from the file holds 1. d4 beside 1. e4 as a plain move: Edit shows the
    // whole tree, with no review mark and no Mark as reviewed.
    const notation = page.locator("#bottomRight");
    await notation.locator('[data-repertoire-mode="read"]').click();
    const added = notation.getByRole("button", { name: "d4", exact: true });
    await expect(added).toHaveCount(1, { timeout: 10_000 });
    await expect(notation.getByRole("button", { name: "e4", exact: true })).toHaveCount(1);
    await expect(notation.locator("[data-notation-review-mark]")).toHaveCount(0);

    await assertNoHorizontalOverflow();
    await assertNothingClipped(notation);
    await assertAccessible();

    await added.click({ button: "right" });
    await expect(
        page.getByRole("menuitem", { name: "Show lines from here", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /review|Keep/ })).toHaveCount(0);
});

// Pasted text without "Save to collection" once always left an "import-<number>" file in the Library
// and a second tab beside the New tab (f-20261230-58).
for (const { text, outcome } of [
    {
        text: "one game",
        outcome: {
            status: "games",
            games: [
                {
                    status: "ok",
                    tokens: [
                        { type: "Header", value: { tag: "White", value: "Ada" } },
                        { type: "Header", value: { tag: "Black", value: "Bea" } },
                        { type: "San", value: "e4" },
                        { type: "Outcome", value: "*" },
                    ],
                },
            ],
        },
    },
    { text: "several games", outcome: { status: "tooManyGames", count: 2 } },
    { text: "no game", outcome: { status: "games", games: [] } },
] satisfies { text: string; outcome: LexPgnGamesOutcome }[]) {
    test(`Import dialog: pasted text with ${text} and Save to collection unticked`, async ({
        page,
        mockScenario,
        assertNoHorizontalOverflow,
        capture,
    }) => {
        const storedPgn = "1. e4 *";
        const storedGames = ["a", "b"].map((stamp) => ({
            pgn: storedPgn,
            stamp: stamp.repeat(64),
            revision: REVISION,
            present: true,
        }));
        await mockScenario({
            commands: {
                lex_pgn_games: { result: outcome },
                create_workspace_file: {
                    result: {
                        handle: { id: { id: "stored-paste" }, kind: "fileWorkspace" as const },
                        kind: "file" as const,
                        name: "import-1798664904896",
                        children: [],
                        metadata: { type: "game" as const, tags: [] },
                        gameCount: 2,
                        lastModified: 1,
                    },
                },
                count_pgn_games: { result: 2 },
                file_revision: { result: REVISION },
                read_games: { pgnGames: storedGames },
                read_game: { pgnGames: storedGames },
                lex_pgn: { pgnTokens: { [storedPgn]: [{ type: "San", value: "e4" }] } },
            },
        });
        await page.goto("/");
        await page.getByRole("button", { name: "Import", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Import Game" });
        const pgn = dialog.getByRole("textbox", { name: "PGN Game", exact: true });
        await pgn.fill("pasted text");
        await dialog.getByRole("button", { name: "Import", exact: true }).click();

        const stored = () =>
            page.evaluate(
                () =>
                    window.__E2E_TAURI__
                        .invocations()
                        .filter(({ command }) => command === "create_workspace_file").length,
            );
        if (text === "no game") {
            await expect(dialog).toContainText("No game could be read from the text.");
            await expect(pgn).toHaveValue("pasted text");
        } else {
            await expect(dialog).toHaveCount(0);
            const tab = await activeWorkspaceTab(page);
            expect(tab).toMatchObject(
                text === "one game"
                    ? { name: "Ada - Bea", gameOrigin: { kind: "none" } }
                    : { gameOrigin: { kind: "file" } },
            );
            // The game took the place of the New tab.
            await expect(page.locator("[data-tab-strip] [data-tab-id]")).toHaveCount(1);
        }
        if (text === "several games") {
            await expect(page.locator(".mantine-Notification-root")).toContainText(
                "2 games were pasted. They are stored as “import-1798664904896” in your Library.",
            );
        } else await expect(page.locator(".mantine-Notification-root")).toHaveCount(0);
        expect(await stored()).toBe(text === "several games" ? 1 : 0);
        await assertNoHorizontalOverflow();
        await capture(`import-pasted-${text.replaceAll(" ", "-")}`);
    });
}
