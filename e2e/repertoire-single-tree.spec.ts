import type { Token } from "../src/bindings/generated";
import {
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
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
    "1. e4 e5 {[%crname Open%20game]} (1... c5 {[%crname Sicilian]} 2. Nf3 d6) 2. Nf3 Nc6 " +
    "3. Bb5 {[%crname Ruy%20Lopez]} (3. Bc4 Bc5) a6 *";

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
    await expect(list.locator("[data-named-position]")).toHaveCount(3);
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
