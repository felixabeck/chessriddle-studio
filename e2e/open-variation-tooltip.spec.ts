import type { Page } from "@playwright/test";
import type { Token } from "../src/bindings/generated";
import {
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    seedBoardLayouts,
    selectFilesTreeRow,
    test,
} from "./fixtures";

const REVISION = "e2e-open-variation-rev-1";
const pgn =
    '[Event "?"]\n[White "Weiss"]\n[Black "Schwarz"]\n[Result "*"]\n' +
    '[RepertoireLayout "tree"]\n\n' +
    "1. e4 e5 {[%crname Open%20game]} 2. Nf3 (2. Nc3 {More stable.}) 2... Nc6 *";
const tokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "Weiss" } },
    { type: "Header", value: { tag: "Black", value: "Schwarz" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    { type: "Header", value: { tag: "RepertoireLayout", value: "tree" } },
    { type: "San", value: "e4" },
    { type: "San", value: "e5" },
    { type: "Comment", value: "[%crname Open%20game]" },
    { type: "San", value: "Nf3" },
    { type: "ParenOpen" },
    { type: "San", value: "Nc3" },
    { type: "Comment", value: "More stable." },
    { type: "ParenClose" },
    { type: "San", value: "Nc6" },
    { type: "Outcome", value: "*" },
];

function commands(type: "game" | "repertoire") {
    const games = [{ pgn, stamp: "c".repeat(64), revision: REVISION, present: true }];
    const file = {
        ...filesWorkspaceFixture.pgnFile,
        metadata: { type, tags: [] },
        readError: null,
    };
    return filesWorkspaceCommands([[file]], {
        list_file_workspace: { result: { entries: [file], unread: [] } },
        count_pgn_games: { result: 1 },
        read_games: { pgnGames: games },
        read_game: { pgnGames: games },
        file_revision: { result: REVISION },
        lex_pgn: { pgnTokens: { [pgn]: tokens } },
    });
}

async function openFile(page: Page, asTree = false) {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "dark");
        localStorage.setItem("letters", JSON.stringify("letters"));
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, filesWorkspaceFixture.pgnFile.name);
    // A named position opens the repertoire's games as one tree, in Read.
    if (asTree) await page.locator('[data-named-position="Open game"]').getByRole("button").click();
    else await page.locator('[data-line-index="0"] [role="button"]').dblclick();
    await expect(page).toHaveURL("/");
    return page.locator("#bottomRight");
}

/** The look of the one tooltip shown, after its fade-in. */
async function tooltipLook(page: Page) {
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toHaveCount(1);
    await expect(tooltip).toHaveCSS("opacity", "1");
    return tooltip.evaluate((element) => {
        const style = getComputedStyle(element);
        return [
            style.color,
            style.backgroundColor,
            style.border,
            style.borderRadius,
            style.boxShadow,
            style.font,
            style.padding,
        ];
    });
}

test("a game's one-move side line carries no mark and no hint, and U does not jump to it", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: commands("game") });
    const notation = await openFile(page);
    const sideMove = notation.getByRole("button", { name: "Nc3", exact: true });
    await expect(sideMove).toBeVisible();
    await expect(notation.locator("[data-notation-open-variation]")).toHaveCount(0);
    await expect(sideMove).not.toHaveAttribute("data-tooltip");
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    await expect(page.getByText("Variations: 2", { exact: true })).toBeVisible();
    await expect(page.getByText(/^Open variations/)).toHaveCount(0);

    await page.keyboard.press("u");
    await expect(
        notation.locator('[data-notation-current="true"]').filter({ hasText: "Nc3" }),
    ).toHaveCount(0);
});

test("a repertoire's one-move side line is marked, and its hint looks like every other tooltip", async ({
    page,
    mockScenario,
}, testInfo) => {
    await mockScenario({ commands: commands("repertoire") });
    const notation = await openFile(page);
    const sideMove = notation.getByRole("button", { name: "Nc3", exact: true });
    await expect(sideMove).toHaveAttribute("data-notation-open-variation", "true");
    await expect(sideMove).toHaveAccessibleDescription("Open variation: only one move so far");
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    await expect(page.getByText("Open variations: 1", { exact: true })).toBeVisible();

    await sideMove.hover();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toHaveText("Open variation: only one move so far");
    const look = await tooltipLook(page);
    const [move, hint] = [await sideMove.boundingBox(), await tooltip.boundingBox()];
    // Directly above the move, over its middle.
    expect(hint!.y + hint!.height).toBeLessThanOrEqual(move!.y);
    expect(move!.y - (hint!.y + hint!.height)).toBeLessThan(12);
    expect(hint!.x).toBeLessThan(move!.x + move!.width / 2);
    expect(hint!.x + hint!.width).toBeGreaterThan(move!.x + move!.width / 2);
    await page.screenshot({ path: testInfo.outputPath("open-variation-tooltip.png") });

    // An icon button's tooltip is Mantine's own.
    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);
    await page.getByRole("button", { name: "Go to start", exact: true }).hover();
    await expect(tooltip).toHaveText("Go to start");
    expect(await tooltipLook(page)).toEqual(look);

    await page.keyboard.press("u");
    await expect(
        notation.locator('[data-notation-current="true"]').filter({ hasText: "Nc3" }),
    ).toHaveCount(1);
});

test("a disabled control still says why", async ({ page, mockScenario }) => {
    await mockScenario({ commands: commands("repertoire") });
    const notation = await openFile(page, true);
    // In Read the items that change it are disabled.
    await notation.getByRole("button", { name: "e5", exact: true }).click({ button: "right" });
    const item = page.getByRole("menuitem", { name: "Promote variation", exact: false });
    await expect(item).toBeDisabled();
    const reason = await item.getAttribute("data-tooltip");
    await item.hover({ force: true });
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toHaveText(reason!);

    // The Info tab's locked fields share one hint on a fieldset without a box of its own, so it
    // stands at the field the pointer is on.
    await page.keyboard.press("Escape");
    await expect(tooltip).toHaveCount(0);
    await page.getByRole("tab", { name: "Info", exact: true }).click();
    const field = page.locator("fieldset[data-read-locked] input:visible").first();
    await expect(field).toBeDisabled();
    await field.hover({ force: true });
    await expect(tooltip).toHaveText(reason!);
    const [fieldBox, hint] = [(await field.boundingBox())!, (await tooltip.boundingBox())!];
    const gap = Math.max(
        fieldBox.y - (hint.y + hint.height),
        hint.y - (fieldBox.y + fieldBox.height),
    );
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(40);
});
