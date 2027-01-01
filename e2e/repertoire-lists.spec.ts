import type { Page } from "@playwright/test";
import type { Token } from "../src/bindings/generated";
import {
    activeWorkspaceTab,
    expect,
    expectButtonUncut,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    playBoardMove,
    preserveStorageForReload,
    seedBoardLayouts,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
} from "./fixtures";

const REVISION = "e2e-repertoire-lists-rev-1";

const repertoireFile = {
    ...filesWorkspaceFixture.pgnFile,
    handle: { id: { id: "lists-repertoire" }, kind: "fileWorkspace" as const },
    name: "White repertoire",
    metadata: { type: "repertoire" as const, tags: [] },
    gameCount: 1,
};

// 1. e4 (1. d4 d5) e5 (1... c5 2. Nf3) 2. Nf3 (2. Bc4 "Italian") Nc6: four lines from the start,
// and two positions with two moves of White's own (the start, and after 1. e4 e5).
const pgn =
    '[Event "?"]\n[White "Repertoire"]\n[Result "*"]\n\n' +
    "1. e4 (1. d4 d5) e5 (1... c5 2. Nf3) 2. Nf3 (2. Bc4 {[%crname Italian]}) Nc6 *";

const san = (value: string): Token => ({ type: "San", value });
const tokens: Token[] = [
    { type: "Header", value: { tag: "Event", value: "?" } },
    { type: "Header", value: { tag: "White", value: "Repertoire" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    san("e4"),
    { type: "ParenOpen" },
    san("d4"),
    san("d5"),
    { type: "ParenClose" },
    san("e5"),
    { type: "ParenOpen" },
    san("c5"),
    san("Nf3"),
    { type: "ParenClose" },
    san("Nf3"),
    { type: "ParenOpen" },
    san("Bc4"),
    { type: "Comment", value: "[%crname Italian]" },
    { type: "ParenClose" },
    san("Nc6"),
    { type: "Outcome", value: "*" },
];

/** The game calls of a file with `chapters`, each its PGN and tokens. */
function commands(chapters: Record<string, Token[]> = { [pgn]: tokens }) {
    const games = Object.keys(chapters).map((text, index) => ({
        pgn: text,
        stamp: String(index + 1).repeat(64),
        revision: REVISION,
        present: true,
    }));
    return filesWorkspaceCommands([[{ ...repertoireFile, gameCount: games.length }]], {
        count_pgn_games: { result: games.length },
        read_games: { pgnGames: games },
        read_game: { pgnGames: games },
        file_revision: { result: REVISION },
        lex_pgn: { pgnTokens: chapters },
    });
}

/** A chapter of its own for 2. Bc4, a side line of the first chapter. */
const ownChapter = {
    '[Event "?"]\n[White "Bishop\'s Opening"]\n[Result "*"]\n\n1. e4 e5 2. Bc4 Nf6 *': [
        { type: "Header", value: { tag: "Event", value: "?" } },
        { type: "Header", value: { tag: "White", value: "Bishop's Opening" } },
        { type: "Header", value: { tag: "Result", value: "*" } },
        ...["e4", "e5", "Bc4", "Nf6"].map(san),
        { type: "Outcome", value: "*" },
    ] satisfies Token[],
};

async function openRepertoire(page: Page, open: "chapter" | "tree" = "chapter") {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("letters", JSON.stringify("letters"));
        localStorage.setItem("auto-save", "false");
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    if (open === "chapter") {
        await page.locator('[data-line-index="0"] [role="button"]').dblclick();
    } else {
        // A named position of the file opens the tree there.
        await page.locator('[data-named-position="Italian"]').getByRole("button").click();
    }
    await expect(page).toHaveURL("/");
}

const panel = (page: Page) => page.locator("[data-repertoire-pane]");
const workspaceTab = (page: Page, name: string) =>
    page.locator("header [role='tablist'] [role='tab']").filter({ hasText: name });
const lineRow = (page: Page, text: string) =>
    panel(page).locator("[data-line-row]").filter({ hasText: text });

test("repertoire-lists: Lines from here lists, opens and deletes lines with one undo", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: commands() });
    await openRepertoire(page);
    const repertoireTab = (await activeWorkspaceTab(page))!.name;
    await panel(page).locator("[data-open-lines]").click();
    const lines = panel(page).locator("[data-repertoire-lines]");
    await expect(lines.locator("[data-line-row]")).toHaveCount(4);
    await expect(lines.locator("[data-lines-count]")).toHaveText("4 lines");
    await expect(lineRow(page, "Bc4")).toContainText("Italian");
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(lines).toHaveScreenshot("repertoire-lines-list.png");

    // A double-click opens the line in a new analysis board, named after the line.
    await lineRow(page, "Bc4").dblclick();
    await expect.poll(async () => (await activeWorkspaceTab(page))?.name).toBe("Italian");
    const opened = await activeWorkspaceTab(page);
    expect(opened?.type).toBe("analysis");
    expect(opened?.gameOrigin).toMatchObject({ kind: "none" });
    const notation = page.locator("#bottomRight");
    // Only the line, as its main line: no side line of the repertoire comes along.
    await expect(notation).toContainText("Bc4");
    for (const absent of ["Nc6", "d4", "c5"]) await expect(notation).not.toContainText(absent);
    // The board opens on the position the list was shown for, the start; a move played there stays
    // on that board.
    await playBoardMove(page, page.locator("cg-board").first(), "c2", "c3");
    await expect(notation).toContainText(/1\.\s?c3/);
    await workspaceTab(page, repertoireTab).click();
    await expect.poll(async () => (await activeWorkspaceTab(page))?.name).toBe(repertoireTab);
    await expect(page.locator("#bottomRight")).not.toContainText("c3");

    // Two lines selected and deleted together, then one undo brings both back.
    await panel(page).locator("[data-open-lines]").click();
    await lineRow(page, "Bc4").click();
    await lineRow(page, "c5").click();
    await panel(page).locator("[data-lines-delete]").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Delete 2 lines (3 moves) from the repertoire?");
    await expect(dialog).toContainText("Ctrl+z brings them back.");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    const rowTexts = () => panel(page).locator("[data-line-row] [data-line-moves]");
    await expect(rowTexts()).toHaveText(["1. e4 e5 2. Nf3 Nc6", "1. d4 d5"]);
    // The closing dialog owns the keyboard until it is gone.
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("Control+z");
    await expect(rowTexts()).toHaveText([
        "1. e4 e5 2. Nf3 Nc6",
        "1. e4 e5 2. Bc4",
        "1. e4 c5 2. Nf3",
        "1. d4 d5",
    ]);
});

test("repertoire-lists: a line opened two moves deep starts the new board on that position", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: commands() });
    await openRepertoire(page);
    await panel(page).locator('[data-repertoire-row="e4"]').click();
    await panel(page).locator('[data-repertoire-row="e5"]').click();
    await panel(page).locator("[data-open-lines]").click();
    const rowTexts = panel(page).locator("[data-line-row] [data-line-moves]");
    await expect(rowTexts).toHaveText(["2. Nf3 Nc6", "2. Bc4"]);
    await lineRow(page, "Bc4").dblclick();
    await expect.poll(async () => (await activeWorkspaceTab(page))?.name).toBe("Italian");
    // The board stands after 1. e4 e5: White's knight move there is move 2.
    await playBoardMove(page, page.locator("cg-board").first(), "g1", "f3");
    await expect(page.locator("#bottomRight")).toContainText(/2\.\s?Nf3/);
});

test("repertoire-lists: Several replies goes to a position, and a confirmed entry stays hidden", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: commands() });
    await openRepertoire(page);
    // Before the list is opened its row shows only the count.
    await expect(panel(page)).not.toContainText("Show settled");
    const repliesRow = panel(page).locator("[data-open-several-replies]");
    await expect(repliesRow).toContainText("Positions with several moves of yours");
    // The start and the position after 1. e4 e5.
    await expect(repliesRow).toContainText(/2$/);
    await panel(page).locator("[data-open-several-replies]").click();
    const list = panel(page).locator("[data-several-replies]");
    const entries = list.locator("[data-replies-entry]");
    await expect(entries).toHaveCount(2);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(list).toHaveScreenshot("repertoire-several-replies.png");

    // A click on the entry moves the board there, and the list stays open.
    const afterE5 = list.locator('[data-replies-entry="0.0"]');
    // At 200 px neither button fits beside the replies, and each fits on a row of its own.
    for (const action of ["[data-replies-train-only]", "[data-replies-confirm]"])
        await expectButtonUncut(afterE5, afterE5.locator(action), [200]);
    await afterE5.locator("[data-replies-position]").click();
    await expect(entries).toHaveCount(2);
    await afterE5.locator("[data-replies-confirm]").click();
    await expect(entries).toHaveCount(1);
    await expect(list.locator("input[data-replies-show-settled]")).toHaveCount(1);
    await list.locator("[data-repertoire-list-back]").click();
    // The table shows White's moves after 1. e4 e5.
    await expect(panel(page).locator('[data-repertoire-row="Nf3"]')).toHaveCount(1);
    await expect(panel(page).locator('[data-repertoire-row="Bc4"]')).toHaveCount(1);
    await expect(repliesRow).toContainText(/1$/);

    // After a reload the confirmed entry is still hidden.
    await preserveStorageForReload(page);
    await panel(page).locator("[data-open-several-replies]").click();
    await expect(panel(page).locator("[data-replies-entry]")).toHaveCount(1);
    await expect(panel(page).locator('[data-replies-entry="0.0"]')).toHaveCount(0);
});

test("repertoire-lists: Train only the main moves previews, pauses and undoes in one step", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: commands() });
    await openRepertoire(page);
    await panel(page).locator("[data-open-several-replies]").click();
    const list = panel(page).locator("[data-several-replies]");
    const entry = (path: string) => list.locator(`[data-replies-entry="${path}"]`);
    await list.locator("[data-replies-train-main]").click();

    // The first move is left to the player; after 1. e4 e5 the main move stays.
    await expect(entry("").locator("input[data-replies-tick]")).not.toBeChecked();
    await expect(entry("0.0").locator("input[data-replies-tick]")).toBeChecked();
    await expect(entry("0.0").locator('[data-replies-reply="Nf3"]')).toHaveAttribute(
        "aria-pressed",
        "true",
    );
    await expect(list.locator("[data-replies-apply]")).toHaveText("Pause 1 move");
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(list).toHaveScreenshot("repertoire-several-replies-preview.png");

    await list.locator("[data-replies-apply]").click();
    await expect(list.locator("[data-replies-entry]")).toHaveCount(1);
    const paused = page.locator("#bottomRight [data-notation-training-paused]");
    await expect(paused).toHaveCount(1);
    await page.keyboard.press("Control+z");
    await expect(paused).toHaveCount(0);
    await expect(list.locator("[data-replies-entry]")).toHaveCount(2);

    // One position by its menu: the other move stays, and the settled entry shows the paused one.
    await entry("0.0").locator("[data-replies-train-only]").click();
    await page.locator('[data-replies-keep="Bc4"]').click();
    await expect(list.locator("[data-replies-entry]")).toHaveCount(1);
    await list.locator("input[data-replies-show-settled]").click({ force: true });
    await expect(entry("0.0").locator('[data-replies-reply="Nf3"]')).toHaveAttribute(
        "data-replies-paused",
        "true",
    );
    await page.mouse.move(0, 0);
    await expect(list).toHaveScreenshot("repertoire-several-replies-settled.png");
});

test("repertoire-lists: a chapter's own main line starts unticked in the preview and is named", async ({
    page,
    mockScenario,
}) => {
    // The tree opens in Read, where a pause is saved at once: the write is held and read below.
    const chapters = { [pgn]: tokens, ...ownChapter };
    const write = {
        hold: true,
        result: { revision: `${REVISION}-paused`, stamps: ["3".repeat(64)] },
    };
    await mockScenario({
        commands: {
            ...commands(chapters),
            // The save reads the text it is about to write back first.
            lex_pgn: { pgnTokens: chapters, lexUnknown: true },
            apply_pgn_batch: write,
        },
    });
    // Only the repertoire's tree holds both chapters.
    await openRepertoire(page, "tree");
    await panel(page).locator("[data-open-several-replies]").click();
    const list = panel(page).locator("[data-several-replies]");
    await list.locator("[data-replies-train-main]").click();
    const conflict = list.locator('[data-replies-entry="0.0"]');
    const tick = conflict.locator("input[data-replies-tick]");
    await expect(tick).not.toBeChecked();
    await expect(conflict.locator("[data-replies-main-line]")).toHaveText([
        /Nf3: main line of Repertoire/,
        /Bc4: main line of Bishop's Opening/,
    ]);
    await expect(list.locator("[data-replies-main-line]")).toHaveCount(2);
    await expect(list.locator("[data-replies-apply]")).toBeDisabled();
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(conflict).toHaveScreenshot("repertoire-several-replies-conflict.png");

    await conflict.locator('[data-replies-reply="Bc4"]').click();
    await expect(tick).toBeChecked();
    await list.locator("[data-replies-apply]").click();
    await expect(conflict).toHaveCount(0);
    // One chapter changes, and only the move that leaves training is marked.
    const writes = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(({ command }) => command === "apply_pgn_batch"),
        );
    await expect.poll(async () => (await writes()).length).toBe(1);
    const { batch } = (await writes())[0].args as { batch: { replace: { pgn: string }[] } };
    expect(batch.replace).toHaveLength(1);
    expect(batch.replace[0].pgn).toMatch(/Nf3 \{\s*\[%crpause\]\s*\}/);
    expect(batch.replace[0].pgn.match(/crpause/g)).toHaveLength(1);
});
