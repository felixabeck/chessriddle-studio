import { chooseBoardMoreAction, expect, playBoardMove, test } from "./fixtures";

const workspaceTabs = (page: import("@playwright/test").Page) =>
    page.locator("header [role='tablist'] [role='tab']");

// What the native clipboard read returns for a copied two-game PGN: the first game's tokens.
const PASTED_GAME = {
    kind: "pgn",
    gameCount: 2,
    tokens: [
        { type: "Header", value: { tag: "White", value: "Alice" } },
        { type: "Header", value: { tag: "Black", value: "Bob" } },
        { type: "San", value: "d4" },
        { type: "San", value: "d5" },
        { type: "Outcome", value: "*" },
    ],
};

test("board-pgn-copy-paste: the board's ⋯ menu copies the game and pastes a PGN into the same board", async ({
    page,
    mockScenario,
}, testInfo) => {
    await mockScenario({ commands: { read_clipboard_game: { result: PASTED_GAME } } });
    // Chromium refuses clipboard writes without a grant; the copied text is what matters here.
    await page.addInitScript(() => {
        const copied: string[] = [];
        Object.defineProperty(window, "__copiedTexts", { value: copied });
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
                writeText: async (text: string) => {
                    copied.push(text);
                },
            },
        });
    });
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const board = page.locator("cg-board");
    await playBoardMove(page, board, "e2", "e4");
    await expect(page.getByRole("cell", { name: "e4, White Pawn", exact: true })).toHaveCount(1);

    // Both entries sit in the menu with their shortcuts.
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    const menu = page.getByRole("menu");
    const copy = menu.getByRole("menuitem", { name: /^Copy PGN/ });
    const paste = menu.getByRole("menuitem", { name: /^Paste PGN or FEN/ });
    await expect(copy).toContainText(/ctrl\s*\+\s*k/i);
    await expect(paste).toContainText(/ctrl\s*\+\s*v/i);
    await expect(menu).toHaveCSS("opacity", "1");
    await expect(menu).toHaveScreenshot("board-more-menu-copy-paste.png");

    await copy.click();
    await expect(page.getByText("PGN copied", { exact: true })).toBeVisible();
    await expect
        .poll(() =>
            page.evaluate(() => (window as unknown as { __copiedTexts: string[] }).__copiedTexts),
        )
        .toEqual([expect.stringMatching(/1\. e4\s+\*/)]);

    // The unsaved move asks first, in the wording of replacing the game.
    await chooseBoardMoreAction(page, /^Paste PGN or FEN/);
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("replacing this game with the pasted one");
    await expect(
        dialog.getByRole("button", { name: "Save and replace", exact: true }),
    ).toBeVisible();
    await expect(dialog).toHaveScreenshot("board-paste-unsaved-dialog.png");
    await page.screenshot({ path: testInfo.outputPath("unsaved-dialog.png") });
    await dialog.getByRole("button", { name: "Replace without saving", exact: true }).click();

    // The pasted game replaces the board in the same tab, named after its players.
    const notation = page.locator("[data-notation-rows]");
    await expect(notation).toContainText("d4");
    await expect(notation).toContainText("d5");
    await expect(notation).not.toContainText("e4");
    await expect(workspaceTabs(page)).toHaveCount(1);
    await expect(workspaceTabs(page).first()).toContainText("Alice - Bob");
    await expect(page.getByText("2 games were on the clipboard", { exact: false })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("pasted-board.png") });
});

test("board-pgn-copy-paste: a null move in a sideline ends that sideline and is reported", async ({
    page,
    mockScenario,
}, testInfo) => {
    const tokens = [
        { type: "San", value: "d4" },
        { type: "San", value: "d5" },
        { type: "ParenOpen" },
        { type: "San", value: "Nf6" },
        { type: "San", value: "--" },
        { type: "San", value: "Ne4" },
        { type: "ParenClose" },
        { type: "San", value: "c4" },
        { type: "Outcome", value: "*" },
    ];
    await mockScenario({
        commands: { read_clipboard_game: { result: { kind: "pgn", gameCount: 1, tokens } } },
    });
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await chooseBoardMoreAction(page, /^Paste PGN or FEN/);

    const notation = page.locator("[data-notation-rows]");
    await expect(notation).toContainText("c4");
    await expect(notation).toContainText("f6");
    await expect(notation).not.toContainText("e4");
    await expect(
        page.getByText("Some moves in the variations were left out", { exact: false }),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("shortened-variation.png") });
});

test("board-pgn-copy-paste: the PGN editor refuses a text with an illegal move, keeps typed text across panels, and an Update can be undone", async ({
    page,
    mockScenario,
}, testInfo) => {
    await mockScenario({ commands: { lex_pgn: { lexUnknown: true } } });
    await page.goto("/");
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    const board = page.locator("cg-board");
    await playBoardMove(page, board, "e2", "e4");
    await playBoardMove(page, board, "e7", "e5");
    const notation = page.locator("[data-notation-rows]");
    await expect(notation).toContainText("e5");

    await page.getByRole("tab", { name: "Info", exact: true }).click();
    const editor = page.locator("#pgn-editor");
    const update = page.getByRole("button", { name: "Update", exact: true });
    await editor.fill("1. e4 Ne5 *");
    await update.click();
    const refusal = page.getByRole("alert").filter({ hasText: "Nothing was changed." });
    await expect(refusal).toHaveText(
        "1... Ne5 is illegal in this position or cannot be read. Nothing was changed.",
    );
    await expect(editor).toHaveValue("1. e4 Ne5 *");
    await expect(notation).toContainText("e5");
    await refusal.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("pgn-editor-refusal.png") });

    await editor.fill("1. d4 *");
    await expect(refusal).toHaveCount(0);

    // Text not yet taken with Update is still there after a look at another panel.
    await page.getByRole("tab", { name: "Annotate", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    await expect(editor).toHaveValue("1. d4 *");
    await page.screenshot({ path: testInfo.outputPath("pgn-editor-kept-draft.png") });
    await update.click();
    await expect(notation).toContainText("d4");
    await expect(notation).not.toContainText("e4");

    await editor.blur();
    await page.keyboard.press("Control+z");
    await expect(notation).toContainText("e4");
    await expect(notation).toContainText("e5");
    await expect(notation).not.toContainText("d4");
    await page.screenshot({ path: testInfo.outputPath("pgn-editor-undone.png") });
});
