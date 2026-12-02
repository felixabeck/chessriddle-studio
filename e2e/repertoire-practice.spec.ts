import type { Page } from "@playwright/test";
import type { Token } from "../src/bindings/generated";
import {
    activeWorkspaceTab,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    scrollbarFreeScreenshot,
    seedBoardLayouts,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
} from "./fixtures";

const REVISION = "e2e-repertoire-practice-rev-1";

const repertoireFile = {
    ...filesWorkspaceFixture.pgnFile,
    handle: { id: { id: "practice-repertoire" }, kind: "fileWorkspace" as const },
    name: "White repertoire",
    metadata: { type: "repertoire" as const, tags: [] },
    gameCount: 1,
};

// White's repertoire: 1. d4 d5 2. c4, and 1. e4 e5 ("Open game") 2. Nf3 (2. Bc4) Nc6 3. Bb5.
// After 1... e5 White has two replies: practice does not accept 2. Bc4 until it is kept. The whole
// repertoire's first card stands after 1... d5, the Open game part's after 1... e5.
const pgn =
    '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "Repertoire"]\n[Black "?"]\n[Result "*"]\n\n' +
    "1. d4 (1. e4 e5 {[%crname Open%20game]} 2. Nf3 (2. Bc4) 2... Nc6 3. Bb5) 1... d5 2. c4 *";

const tokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "Repertoire" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    { type: "San", value: "d4" },
    { type: "ParenOpen" },
    { type: "San", value: "e4" },
    { type: "San", value: "e5" },
    { type: "Comment", value: "[%crname Open%20game]" },
    { type: "San", value: "Nf3" },
    { type: "ParenOpen" },
    { type: "San", value: "Bc4" },
    { type: "ParenClose" },
    { type: "San", value: "Nc6" },
    { type: "San", value: "Bb5" },
    { type: "ParenClose" },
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
    });
}

async function openBuildView(page: Page) {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("letters", JSON.stringify("letters"));
        localStorage.setItem("auto-save", "false");
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    await page.locator('[data-line-index="0"] [role="button"]').dblclick();
    await expect(page).toHaveURL("/");
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ gameNumber: 0 });
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    await page.getByRole("tab", { name: "Build", exact: true }).click();
}

test("repertoire-practice: several replies, Keep this move, Keep both moves and a focused part in Train", async ({
    page,
    mockScenario,
}) => {
    // One long scenario: 11.2 s in a local container run, 35.6 to 40.5 s on hosted runners, and
    // red at the global 45 s on a slower one (Test run 46721286198, f-20261201-10). About twice
    // the slowest green hosted run.
    test.setTimeout(90_000);
    await mockScenario({ commands: buildCommands() });
    await openBuildView(page);
    const notation = page.locator("#bottomRight");

    // The stats line counts the position with two replies and jumps to the one not accepted.
    const several = page.locator("[data-several-replies]");
    await expect(several).toHaveAttribute("data-several-replies", "1");
    await expect(several).toHaveText("Several replies: 1");
    const notAccepted = page.locator("[data-open-replies]");
    await expect(notAccepted).toHaveText("1 not accepted");
    await notAccepted.click();
    await expect(notation.locator('[data-notation-current="true"]')).toContainText("Bc4");

    // With the cursor on it, "Keep this move" keeps 2. Bc4 beside 2. Nf3.
    await page.getByRole("button", { name: "Keep this move", exact: true }).click();
    await expect(notAccepted).toHaveCount(0);
    await expect(several).toHaveAttribute("data-several-replies", "1");
    await notation.getByRole("button", { name: "Bc4", exact: true }).click({ button: "right" });
    await expect(
        page.getByRole("menuitem", { name: "Stop keeping both", exact: true }),
    ).toBeVisible();
    // Stopping brings it back; the menu's "Keep both moves" keeps it again.
    await page.getByRole("menuitem", { name: "Stop keeping both", exact: true }).click();
    await expect(notAccepted).toHaveText("1 not accepted");
    await notation.getByRole("button", { name: "Bc4", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Keep both moves", exact: true }).click();
    await expect(notAccepted).toHaveCount(0);

    // The named-position list focuses its entry; Train then trains only that part.
    const entry = page.locator('[data-named-position="Open game"]');
    await expect(entry).toHaveAttribute("data-lines", "2");
    // The entry keeps its full row: name, counts and its menu button, none of them clipped.
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(page.locator("[data-named-positions-section]")).toHaveScreenshot(
        "repertoire-practice-named-positions.png",
        { stylePath: scrollbarFreeScreenshot },
    );
    await entry.getByRole("button", { name: /Open game/ }).click();
    await expect(notation.locator("[data-notation-focus-header]")).toContainText(
        "Lines from Open game",
    );
    await page.getByRole("tab", { name: "Train", exact: true }).click();
    const part = page.locator("[data-practice-part]");
    await expect(part).toContainText("Training the lines from Open game");
    // Two cards in the part (after 1... e5 and after 2... Nc6), three in the whole repertoire.
    await expect(
        page
            .getByRole("button", { name: /Practice Full Repertoire/ })
            .locator(".mantine-Badge-root"),
    ).toHaveText("2");
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(page.locator("[data-practice-part]")).toHaveScreenshot(
        "repertoire-practice-part.png",
        { stylePath: scrollbarFreeScreenshot },
    );

    // A new card is learned first: the prompt names its move; the notation stays hidden.
    const newMove = (move: string) => page.getByText(`New move: ${move}`, { exact: false });
    const left = (count: number) => page.getByText(`${count} left`, { exact: false });
    const train = page.getByRole("tab", { name: "Train", exact: true });
    const build = page.getByRole("tab", { name: "Build", exact: true });

    // The figures count the part's cards only.
    const figure = (label: string) =>
        page
            .locator("[data-practice-counts] .mantine-Paper-root")
            .filter({ has: page.getByText(label, { exact: true }) });
    await expect(page.getByText("Learned 0 of 2", { exact: true })).toBeVisible();
    // The counts stand in three equal columns.
    expect(
        await page
            .locator("[data-practice-counts]")
            .evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ")),
    ).toHaveLength(3);
    await expect(figure("New")).toContainText("2");
    await expect(figure("Due")).toContainText("0");

    // Both start actions run over the part; Start Practice begins with its first card, 2. Nf3.
    await page.getByRole("button", { name: /Start Practice/ }).click();
    await expect(newMove("2. Nf3")).toBeVisible();
    await expect(left(2)).toBeVisible();
    // Leaving the Train view ends the session.
    await build.click();
    await train.click();
    await page.getByRole("button", { name: /Practice Full Repertoire/ }).click();
    // The full run asks for every card straight away, the part's two only.
    await expect(page.getByText("Make your move on the board...", { exact: true })).toBeVisible();
    await expect(left(2)).toBeVisible();
    await build.click();
    await train.click();

    await part.getByRole("button", { name: "Show whole repertoire", exact: true }).click();
    await expect(part).toHaveCount(0);
    await expect(
        page
            .getByRole("button", { name: /Practice Full Repertoire/ })
            .locator(".mantine-Badge-root"),
    ).toHaveText("3");
    await expect(page.getByText("Learned 0 of 3", { exact: true })).toBeVisible();
    await expect(figure("New")).toContainText("3");
    // Without the part, the whole repertoire's first card comes first, after 1... d5.
    await page.getByRole("button", { name: /Start Practice/ }).click();
    await expect(newMove("2. c4")).toBeVisible();
    await expect(left(3)).toBeVisible();
    await build.click();

    // "Train this part" sets the focus, opens the Train view and starts the part's cards.
    await entry.getByRole("button", { name: "More options", exact: true }).click();
    await page.getByRole("menuitem", { name: "Train this part", exact: true }).click();
    await expect(train).toHaveAttribute("aria-selected", "true");
    await expect(notation.locator("[data-notation-focus-header]")).toContainText(
        "Lines from Open game",
    );
    await expect(newMove("2. Nf3")).toBeVisible();
    await expect(left(2)).toBeVisible();
    await build.click();

    // A part without cards (the lines after 3. Bb5) has nothing to train.
    await notation.getByRole("button", { name: "Bb5", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show lines from here", exact: true }).click();
    await train.click();
    await expect(page.getByText("Learned 0 of 0", { exact: true })).toBeVisible();
    await expect(
        page.getByText("You have practiced all positions.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Practice Full Repertoire/ })).toBeDisabled();
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});
