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

const REVISION = "e2e-repertoire-focus-rev-1";

const repertoireFile = {
    ...filesWorkspaceFixture.pgnFile,
    handle: { id: { id: "focus-repertoire" }, kind: "fileWorkspace" as const },
    name: "White repertoire",
    metadata: { type: "repertoire" as const, tags: [] },
    gameCount: 1,
};

const pgn =
    '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "Repertoire"]\n[Black "?"]\n[Result "*"]\n\n' +
    "1. e4 e5 {[%crname Open%20game]} (1... c5 {[%crname Sicilian]} 2. Nf3 d6) 2. Nf3 Nc6 " +
    "3. Bb5 {[%crname Ruy%20Lopez]} (3. Bc4 Bc5) a6 *";

const tokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "Repertoire" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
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

function buildCommands() {
    const chapters = [{ pgn, stamp: "c".repeat(64), revision: REVISION, present: true }];
    return filesWorkspaceCommands([[repertoireFile]], {
        count_pgn_games: { result: 1 },
        read_games: { pgnGames: chapters },
        read_game: { pgnGames: chapters },
        file_revision: { result: REVISION },
        lex_pgn: { pgnTokens: { [pgn]: tokens } },
    });
}

async function openRepertoire(page: Page) {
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
}

test("repertoire-focus: named positions fold, a focus shows the lead-in and the part below", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: buildCommands() });
    await openRepertoire(page);
    const notation = page.locator("#bottomRight");
    const fold = (name: string) =>
        notation.locator("[data-notation-fold]").filter({ hasText: name });

    // A small tree opens unfolded; every named position with a continuation has a fold row.
    await expect(fold("Open game")).toHaveAttribute("data-notation-fold", "open");
    await expect(fold("Sicilian")).toContainText("1 line");
    await expect(fold("Ruy Lopez")).toContainText("1 line");
    await expect(fold("Open game")).toContainText("2 lines");
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(notation).toHaveScreenshot("repertoire-whole.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Show lines from 1...e5: the lead-in, the boundary and everything below, no side lines above.
    await notation.getByRole("button", { name: "e5", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show lines from here", exact: true }).click();
    const header = notation.locator("[data-notation-focus-header]");
    await expect(header).toContainText("Lines from Open game");
    await expect(notation.locator("[data-notation-focus-boundary]")).toHaveCount(1);
    await expect(notation.getByRole("button", { name: "c5", exact: true })).toHaveCount(0);
    await expect(fold("Open game")).toHaveCount(0);

    // Folding Ruy Lopez hides its main continuation in place.
    await fold("Ruy Lopez").getByRole("button").click();
    await expect(fold("Ruy Lopez")).toHaveAttribute("data-notation-fold", "folded");
    await expect(notation.getByRole("button", { name: "a6", exact: true })).toHaveCount(0);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(notation).toHaveScreenshot("repertoire-focused-folded.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await header.getByRole("button", { name: "Show whole repertoire", exact: true }).click();
    await expect(header).toHaveCount(0);
    await expect(notation.getByRole("button", { name: "c5", exact: true })).toHaveCount(1);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});
