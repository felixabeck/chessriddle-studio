import type { Token } from "../src/bindings/generated";
import {
    chooseBoardMoreAction,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    newWorkspaceTabButton,
    playBoardMove,
    scrollbarFreeScreenshot,
    seedBoardLayouts,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
} from "./fixtures";

const REVISION = "e2e-repertoire-single-tree-rev-1";

const treeFile = {
    ...filesWorkspaceFixture.pgnFile,
    handle: { id: { id: "single-tree-repertoire" }, kind: "fileWorkspace" as const },
    name: "White tree",
    metadata: { type: "repertoire" as const, tags: [] },
    gameCount: 1,
    // The native listing always says whether the file could be read; the repertoire index treats
    // a missing answer as unreadable.
    readError: null,
};

const pgn =
    '[Event "?"]\n[White "White tree"]\n[Result "*"]\n[RepertoireLayout "tree"]\n\n' +
    "1. e4 e5 {[%crname Open%20game]} (1... c5 {[%crname Sicilian]} 2. Nf3 d6 " +
    "{[%crname Main%20line]}) 2. Nf3 Nc6 3. Bb5 {[%crname Ruy%20Lopez]} (3. Bc4 Bc5) a6 " +
    "{[%crname Main%20line]} *";

const tokens: Token[] = [
    { type: "Header", value: { tag: "Event", value: "?" } },
    { type: "Header", value: { tag: "White", value: "White tree" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    { type: "Header", value: { tag: "RepertoireLayout", value: "tree" } },
    { type: "San", value: "e4" },
    { type: "San", value: "e5" },
    { type: "Comment", value: "[%crname Open%20game]" },
    { type: "ParenOpen" },
    { type: "San", value: "c5" },
    { type: "Comment", value: "[%crname Sicilian]" },
    { type: "San", value: "Nf3" },
    { type: "San", value: "d6" },
    { type: "Comment", value: "[%crname Main%20line]" },
    { type: "ParenClose" },
    { type: "San", value: "Nf3" },
    { type: "San", value: "Nc6" },
    { type: "San", value: "Bb5" },
    { type: "Comment", value: "[%crname Ruy%20Lopez]" },
    { type: "ParenOpen" },
    { type: "San", value: "Bc4" },
    { type: "San", value: "Bc5" },
    { type: "ParenClose" },
    { type: "San", value: "a6" },
    { type: "Comment", value: "[%crname Main%20line]" },
    { type: "Outcome", value: "*" },
];

test("repertoire-single-tree: the Library card lists named positions and opens the tree at one", async ({
    page,
    mockScenario,
}) => {
    const games = [{ pgn, stamp: "d".repeat(64), revision: REVISION, present: true }];
    await mockScenario({
        commands: filesWorkspaceCommands([[treeFile]], {
            // The Library and the repertoire index both list the workspace: a standing answer.
            list_file_workspace: { result: { entries: [treeFile], unread: [] } },
            count_pgn_games: { result: 1 },
            read_games: { pgnGames: games },
            read_game: { pgnGames: games },
            file_revision: { result: REVISION },
            lex_pgn: { pgnTokens: { [pgn]: tokens } },
        }),
    });
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        // Letter notation: the preview's figurines need a font subset the container lacks.
        localStorage.setItem("letters", JSON.stringify("letters"));
        localStorage.setItem("auto-save", "false");
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, treeFile.name);

    // The card lists the tree's named positions with their line counts instead of one chapter.
    const list = page.locator("[data-named-positions]");
    await expect(list.locator("[data-named-position]")).toHaveCount(5);
    await expect(list.locator('[data-named-position="Open game"]')).toHaveAttribute(
        "data-lines",
        "2",
    );
    await expect(list.locator('[data-named-position="Sicilian"]')).toHaveAttribute(
        "data-lines",
        "1",
    );
    await expect(list.locator('[data-named-position="Ruy Lopez"]')).toHaveAttribute(
        "data-lines",
        "1",
    );
    // A name the tree holds twice shows the move each one sits on; a unique name shows none.
    const mainLines = list.locator('[data-named-position="Main line"]');
    await expect(mainLines).toHaveCount(2);
    await expect(mainLines.nth(0)).toHaveAttribute("data-moves", "3...\u00a0a6");
    await expect(mainLines.nth(0).locator("button > span:first-child")).toHaveText(
        "Main line3...\u00a0a6",
    );
    await expect(mainLines.nth(1)).toHaveAttribute("data-moves", "2...\u00a0d6");
    await expect(list.locator('[data-named-position="Ruy Lopez"]')).not.toHaveAttribute(
        "data-moves",
        /./,
    );
    await expect(page.locator('[data-line-index="0"]')).toHaveCount(0);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(list).toHaveScreenshot("single-tree-card-named-positions.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Activating one opens the tree with the cursor and the focus there.
    await list.locator('[data-named-position="Ruy Lopez"]').getByRole("button").click();
    await expect(page).toHaveURL("/");
    const notation = page.locator("#bottomRight");
    await expect(notation.locator("[data-notation-focus-header]")).toContainText(
        "Lines from Ruy Lopez",
    );
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: Add lines to a repertoire merges a board into the tree and the open tree shows it", async ({
    page,
    mockScenario,
}) => {
    const stamp = "d".repeat(64);
    const games = [{ pgn, stamp, revision: REVISION, present: true }];
    await mockScenario({
        commands: filesWorkspaceCommands([[treeFile]], {
            list_file_workspace: { result: { entries: [treeFile], unread: [] } },
            count_pgn_games: { result: 1 },
            read_games: { pgnGames: games },
            read_game: { pgnGames: games },
            file_revision: { result: REVISION },
            lex_pgn: { pgnTokens: { [pgn]: tokens } },
            write_game: { result: { stamp: "e".repeat(64), revision: `${REVISION}-added` } },
        }),
    });
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("letters", JSON.stringify("letters"));
        localStorage.setItem("auto-save", "false");
    });

    // The tree is open, unedited, in its own tab.
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, treeFile.name);
    await page.locator('[data-named-position="Open game"]').getByRole("button").click();
    await expect(page).toHaveURL("/");
    const treeTab = page.locator("header [role='tablist'] [role='tab'][aria-selected='true']");
    const treeTabName = (await treeTab.textContent()) ?? "";

    // Another board plays 1. d4, an own reply the tree does not hold.
    await newWorkspaceTabButton(page).click();
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await playBoardMove(page, page.locator("cg-board").first(), "d2", "d4");
    await expect(page.getByRole("cell", { name: "d4, White Pawn", exact: true })).toHaveCount(1);

    await chooseBoardMoreAction(page, "Add lines to a repertoire…");
    const dialog = page.getByRole("dialog", { name: "Add lines to a repertoire" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("textbox", { name: "Repertoire", exact: true }).click();
    await page.getByRole("option", { name: treeFile.name, exact: true }).click();
    const submit = dialog.getByRole("button", { name: "Add lines", exact: true });
    await expect(submit).toBeEnabled();
    // A single-tree repertoire has no chapter to pick.
    await expect(dialog.locator("[data-add-lines-chapter]")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(dialog).toHaveScreenshot("single-tree-add-lines-dialog.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await submit.click();
    await expect(page.getByText("Lines added", { exact: true })).toBeVisible();
    // A plain count: the differing own reply is added, not marked for review (2026-12-02).
    await expect(page.getByText(/New moves: 1$/)).toBeVisible();
    await expect(page.getByText(/review/i)).toHaveCount(0);
    await expect(dialog).toHaveCount(0);

    const writes = await page.evaluate(() =>
        window.__E2E_TAURI__.invocations().filter(({ command }) => command === "write_game"),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0].args).toMatchObject({
        file: treeFile.handle,
        n: 0,
        expected: { kind: "gameAtRevision", stamp, revision: REVISION },
    });
    const written = (writes[0].args as { pgn: string }).pgn;
    expect(written).toContain('[RepertoireLayout "tree"]');
    expect(written).toMatch(/1\. e4\s+\(1\. d4\s*\)/);
    expect(written).not.toContain("[%crreview]");

    // The file now holds the merged tree: the unedited tree tab reloads it through the poll.
    const writtenTokens: Token[] = [
        ...tokens.slice(0, 5),
        { type: "ParenOpen" },
        { type: "San", value: "d4" },
        { type: "ParenClose" },
        ...tokens.slice(5),
    ];
    const changed = {
        pgn: written,
        stamp: "e".repeat(64),
        revision: `${REVISION}-added`,
        present: true,
    };
    await page.evaluate(
        ({ game, lexed }) => {
            window.__E2E_TAURI__.configure({
                commands: {
                    read_game: { pgnGames: [game] },
                    read_games: { pgnGames: [game] },
                    file_revision: { result: game.revision },
                    lex_pgn: { pgnTokens: { [game.pgn]: lexed } },
                },
            });
        },
        { game: changed, lexed: writtenTokens },
    );
    await page
        .locator("header [role='tablist'] [role='tab']")
        .filter({ hasText: treeTabName })
        .click();
    // The notation shows the added side line as a plain move.
    await expect(
        page.locator("#bottomRight").getByRole("button", { name: "d4", exact: true }),
    ).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator("#bottomRight [data-notation-review-mark]")).toHaveCount(0);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});
