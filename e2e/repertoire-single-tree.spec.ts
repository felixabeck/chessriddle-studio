import type { Page } from "@playwright/test";
import type { Token } from "../src/bindings/generated";
import {
    activeWorkspaceTab,
    chooseBoardMoreAction,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    moveBackground,
    newWorkspaceTabButton,
    playBoardMove,
    preserveStorageForReload,
    scrollbarFreeScreenshot,
    seedBoardLayouts,
    selectFilesTreeRow,
    test,
    waitForFontsSettled,
} from "./fixtures";
import type { MockScenario } from "./fixtures";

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

/** The tree file's commands: one game, read and lexed, plus `extra`. */
function treeCommands(extra: Record<string, unknown> = {}) {
    const games = [{ pgn, stamp: "d".repeat(64), revision: REVISION, present: true }];
    return filesWorkspaceCommands([[treeFile]], {
        // The Library and the repertoire index both list the workspace: a standing answer.
        list_file_workspace: { result: { entries: [treeFile], unread: [] } },
        count_pgn_games: { result: 1 },
        read_games: { pgnGames: games },
        read_game: { pgnGames: games },
        file_revision: { result: REVISION },
        // A tree save reads the games it writes back before it writes them.
        lex_pgn: { pgnTokens: { [pgn]: tokens }, lexUnknown: true },
        ...extra,
    });
}

/** Light theme, letter notation (the container lacks the figurine font subset), no autosave. */
async function seedSettings(page: Page) {
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "light");
        localStorage.setItem("letters", JSON.stringify("letters"));
        localStorage.setItem("auto-save", "false");
    });
}

/**
 * Releases the held tree save: from now on the mock serves the written game under `revision`,
 * lexed as `writtenTokens`. Returns the file's new commands.
 */
async function releaseTreeWrite(
    page: Page,
    written: string,
    stamp: string,
    revision: string,
    writtenTokens: Token[],
) {
    const game = { pgn: written, stamp, revision, present: true };
    const writtenFile = treeCommands({
        read_games: { pgnGames: [game] },
        read_game: { pgnGames: [game] },
        file_revision: { result: revision },
        lex_pgn: { result: writtenTokens },
    });
    await page.evaluate(
        ({ commands, held }) => {
            window.__E2E_TAURI__.configure({ commands });
            window.__E2E_TAURI__.release(held);
        },
        { commands: writtenFile, held: "apply_pgn_batch" },
    );
    return writtenFile;
}

/** Opens the Library on the tree file's card. */
async function openTreeCard(page: Page) {
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, treeFile.name);
}

test("repertoire-single-tree: the Library card lists named positions and opens the tree at one", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: treeCommands() });
    await seedSettings(page);
    await openTreeCard(page);

    // The card lists the tree's named positions with their line counts above its games.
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
    // The file's one game stays listed below the names (f-20261212-08).
    await expect(page.locator('[data-line-index="0"]')).toHaveCount(1);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    // The names share the card with the game list and scroll in their own box.
    await expect(page.locator('[class*="namedPositions"]')).toHaveScreenshot(
        "single-tree-card-named-positions.png",
        { stylePath: scrollbarFreeScreenshot },
    );

    // Activating one opens the tree in Read with the cursor there: the notation shows the line
    // to it. Edit shows the focus on that part.
    await list.locator('[data-named-position="Ruy Lopez"]').getByRole("button").click();
    await expect(page).toHaveURL("/");
    const notation = page.locator("#bottomRight");
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();
    await expect(notation.getByRole("button", { name: "Bb5", exact: true })).toHaveCount(1);
    await expect(notation.getByRole("button", { name: "Bc4", exact: true })).toHaveCount(0);
    await expect(notation.locator("[data-notation-focus-header]")).toHaveCount(0);
    await notation.locator('[data-repertoire-mode="read"]').click();
    await expect(notation.locator("[data-notation-focus-header]")).toContainText(
        "Showing only lines after Ruy Lopez",
    );
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: Add lines to a repertoire adds the board as a new game and the open tree shows it", async ({
    page,
    mockScenario,
}) => {
    const added = `${REVISION}-added`;
    await mockScenario({
        commands: treeCommands({
            apply_pgn_batch: {
                result: { revision: added, stamps: ["d".repeat(64), "e".repeat(64)] },
            },
        }),
    });
    await seedSettings(page);

    // The tree is open, unedited, in its own tab.
    await openTreeCard(page);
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
    // The board becomes a new game: there is no game to pick (f-20261212-07).
    await expect(dialog.locator("[data-add-lines-chapter]")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(dialog).toHaveScreenshot("single-tree-add-lines-dialog.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await submit.click();
    await expect(page.getByText("Lines added", { exact: true })).toBeVisible();
    await expect(page.getByText(`Added to “${treeFile.name}” as chapter 2.`)).toBeVisible();
    await expect(dialog).toHaveCount(0);

    // One native write appends the board as a game of its own; no game is rewritten.
    const writes = await page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "apply_pgn_batch" || command === "write_game"),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0].command).toBe("apply_pgn_batch");
    expect(writes[0].args).toMatchObject({ file: treeFile.handle, revision: REVISION });
    const batch = (
        writes[0].args as { batch: { replace: unknown[]; delete: unknown[]; append: string[] } }
    ).batch;
    expect(batch.replace).toEqual([]);
    expect(batch.delete).toEqual([]);
    expect(batch.append).toHaveLength(1);
    const appended = batch.append[0];
    expect(appended).toMatch(/1\. d4/);
    expect(appended).not.toContain("1. e4");
    expect(appended).not.toContain("[%crreview]");

    // The file now holds two games: the unedited tree tab reloads it through the poll.
    const games = [
        { pgn, stamp: "d".repeat(64), revision: added, present: true },
        { pgn: appended, stamp: "e".repeat(64), revision: added, present: true },
    ];
    const changedFile = treeCommands({
        count_pgn_games: { result: 2 },
        read_game: { pgnGames: games },
        read_games: { pgnGames: games },
        file_revision: { result: added },
    });
    await page.evaluate((commands) => window.__E2E_TAURI__.configure({ commands }), changedFile);
    await page
        .locator("header [role='tablist'] [role='tab']")
        .filter({ hasText: treeTabName })
        .click();
    // The reloaded tree is in Read at the open game, so the new move is not on its line; Edit
    // shows the whole tree with 1. d4 beside 1. e4.
    await expect(page.locator('#bottomRight [data-repertoire-mode="read"]')).toBeVisible();
    await expect(
        page.locator("#bottomRight").getByRole("button", { name: "e5", exact: true }),
    ).toHaveCount(1, { timeout: 10_000 });
    await page.locator('#bottomRight [data-repertoire-mode="read"]').click();
    // Edit may open on the named part the card opened (the landing's focus); the whole tree is
    // one click away, and the added move stands at its start.
    const notation = page.locator("#bottomRight");
    await expect
        .poll(
            async () => {
                const whole = notation.getByRole("button", {
                    name: "Show whole repertoire",
                    exact: true,
                });
                if ((await whole.count()) > 0) await whole.click();
                return notation.getByRole("button", { name: "d4", exact: true }).count();
            },
            { timeout: 10_000 },
        )
        .toBe(1);
    await expect(page.locator("#bottomRight [data-notation-review-mark]")).toHaveCount(0);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

/** Where the board's pieces stand on `squares`. */
function piecesOn(page: Page, squares: string[]) {
    return page.evaluate(
        (wanted) =>
            [...document.querySelectorAll("cg-board piece")]
                .filter((piece) => !piece.classList.contains("ghost"))
                .map((piece) => (piece as HTMLElement & { cgKey?: string }).cgKey)
                .filter((key): key is string => key !== undefined && wanted.includes(key))
                .sort(),
        squares,
    );
}

test("repertoire-single-tree: Read shows the line, plays a move it does not hold beside it, and Add this line keeps it (row 75)", async ({
    page,
    mockScenario,
}) => {
    const added = `${REVISION}-added`;
    const stamp = "e".repeat(64);
    await mockScenario({
        commands: treeCommands({
            apply_pgn_batch: { hold: true, result: { revision: added, stamps: [stamp] } },
        }),
    });
    await seedSettings(page);
    await openTreeCard(page);
    await page.locator('[data-named-position="Ruy Lopez"]').getByRole("button").click();
    await expect(page).toHaveURL("/");

    // Read: only the moves to 3. Bb5, with the names on them.
    const notation = page.locator("#bottomRight");
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();
    for (const san of ["e4", "e5", "Nf3", "Nc6", "Bb5"]) {
        await expect(notation.getByRole("button", { name: san, exact: true })).toHaveCount(1);
    }
    for (const san of ["c5", "d6", "Bc4", "Bc5", "a6"]) {
        await expect(notation.getByRole("button", { name: san, exact: true })).toHaveCount(0);
    }
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(notation).toHaveScreenshot("single-tree-read-line.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // 3... Nf6 is not in the repertoire: it is played beside it. The knight stays on f6, the
    // notation shows it as a trial move, the notice names it, and nothing is written.
    const board = page.locator("cg-board").first();
    await playBoardMove(page, board, "g8", "f6");
    const notice = page.locator('[data-read-moves="line"]');
    await expect(notice).toContainText("Nf6 is not in the repertoire.");
    await expect.poll(() => piecesOn(page, ["g8", "f6"])).toEqual(["f6"]);
    const trial = notation.locator("[data-trial-move]");
    await expect(trial).toHaveCount(1);
    await expect(trial).toHaveAttribute("data-notation-current", "true");
    // Play on: 4. d3 follows it.
    await playBoardMove(page, board, "d2", "d3");
    await expect(trial).toHaveCount(2);
    await page.mouse.move(0, 0);
    await expect(notation).toHaveScreenshot("single-tree-read-trial-line.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    // A click on the first trial move shows it again; the later one leaves the line.
    await trial.first().getByRole("button").click();
    await expect(trial).toHaveCount(1);
    await expect.poll(() => piecesOn(page, ["d2", "d3"])).toEqual(["d2"]);
    expect(await writes(page)).toHaveLength(0);

    // A reload drops the trial moves: the tab reopens in Read on 3. Bb5.
    await preserveStorageForReload(page);
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible({
        timeout: 10_000,
    });
    await expect(notation.locator("[data-trial-move]")).toHaveCount(0);
    await expect(page.locator("[data-read-moves]")).toHaveCount(0);
    await expect(notation.getByRole("button", { name: "Bb5", exact: true })).toHaveCount(1);

    // Add this line writes 3... Nf6 to the file at once, and the tab stays in Read on it.
    await playBoardMove(page, board, "g8", "f6");
    await notice.getByRole("button", { name: "Add this line", exact: true }).click();
    await expect.poll(async () => (await writes(page)).length).toBe(1);
    const save = (await writes(page))[0];
    expect(save.command).toBe("apply_pgn_batch");
    const batch = (save.args as { batch: { replace: { n: number; pgn: string }[] } }).batch;
    expect(batch.replace.map(({ n }) => n)).toEqual([0]);
    const written = batch.replace[0].pgn;
    // 3... Nf6 stands beside 3... a6 at the end of the game.
    expect(written).toMatch(/3\. Bb5 .*a6 .*\(3\.\.\. Nf6\s*\)/s);
    // The game keeps its tag, and saving adds nothing else to its headers.
    expect(written).toContain('[RepertoireLayout "tree"]');

    // From now on the file holds what was written: the tab reads it back with 3... Nf6.
    const outcome = tokens.length - 1;
    const writtenTokens: Token[] = [
        ...tokens.slice(0, outcome),
        { type: "ParenOpen" },
        { type: "San", value: "Nf6" },
        { type: "ParenClose" },
        tokens[outcome],
    ];
    await releaseTreeWrite(page, written, stamp, added, writtenTokens);
    // The save ends: the Edit button, disabled while a Read command saves, is enabled again.
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeEnabled();
    await expect(page.getByText("Not saved, the change was taken back")).toHaveCount(0);
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();
    await expect(notation.locator("[data-trial-move]")).toHaveCount(0);
    await expect(notation.getByRole("button", { name: "Nf6", exact: true })).toHaveCount(1);
    await expect(page.locator("[data-read-moves]")).toHaveCount(0);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: moves beside the repertoire that reach a known position offer Add transposition (row 75)", async ({
    page,
    mockScenario,
}) => {
    const added = `${REVISION}-added`;
    const stamp = "e".repeat(64);
    await mockScenario({
        commands: treeCommands({
            apply_pgn_batch: { hold: true, result: { revision: added, stamps: [stamp] } },
        }),
    });
    await seedSettings(page);
    await openTreeCard(page);
    await page.locator('[data-named-position="Ruy Lopez"]').getByRole("button").click();
    await expect(page).toHaveURL("/");
    const notation = page.locator("#bottomRight");
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();
    await notation.getByRole("button", { name: "e4", exact: true }).click();

    // 1... d6 2. Nf3 c5 is the repertoire's 1... c5 2. Nf3 d6 by another move order.
    const board = page.locator("cg-board").first();
    await playBoardMove(page, board, "d7", "d6");
    await expect(page.locator('[data-read-moves="line"]')).toContainText(
        "d6 is not in the repertoire.",
    );
    await playBoardMove(page, board, "g1", "f3");
    await playBoardMove(page, board, "c7", "c5");
    const notice = page.locator('[data-read-moves="transposition"]');
    await expect(notice).toContainText("1... d6 2. Nf3 c5 leads to a position of the repertoire.");
    // Gold of the theme, not Mantine's black tint for a colour it does not know.
    const tint = await moveBackground(notice, "var(--mantine-color-gold-light)");
    expect(tint.actual).toBe(tint.expected);
    // The board is back in the repertoire: its line is 1. e4 c5 2. Nf3 d6.
    await expect(notation.locator("[data-trial-move]")).toHaveCount(0);
    for (const san of ["e4", "c5", "Nf3", "d6"]) {
        await expect(notation.getByRole("button", { name: san, exact: true })).toHaveCount(1);
    }
    expect(await writes(page)).toHaveLength(0);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(notation).toHaveScreenshot("single-tree-read-transposition.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    await notice.getByRole("button", { name: "Add transposition", exact: true }).click();
    await expect.poll(async () => (await writes(page)).length).toBe(1);
    const written = ((await writes(page))[0].args as { batch: { replace: { pgn: string }[] } })
        .batch.replace[0].pgn;
    expect(written).toMatch(/1\. e4 .*\(1\.\.\. d6\s+2\. Nf3 c5\s*\)/s);

    // From now on the file holds what was written: 1... d6 2. Nf3 c5 after the Sicilian line.
    const sicilianEnd = tokens.findIndex((token) => token.type === "ParenClose") + 1;
    const writtenTokens: Token[] = [
        ...tokens.slice(0, sicilianEnd),
        { type: "ParenOpen" },
        { type: "San", value: "d6" },
        { type: "San", value: "Nf3" },
        { type: "San", value: "c5" },
        { type: "ParenClose" },
        ...tokens.slice(sicilianEnd),
    ];
    await releaseTreeWrite(page, written, stamp, added, writtenTokens);
    // The save ends: the Edit button, disabled while a Read command saves, is enabled again.
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeEnabled();
    await expect(page.getByText("Not saved, the change was taken back")).toHaveCount(0);
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();
    await expect(page.locator("[data-read-moves]")).toHaveCount(0);
    // The cursor stays on the position the moves reached.
    for (const san of ["e4", "c5", "Nf3", "d6"]) {
        await expect(notation.getByRole("button", { name: san, exact: true })).toHaveCount(1);
    }
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

/** The tree file with prose comments on 1. e4, 2. Nf3 and 3. Bb5 (sheet row 74). */
function commentedTreeCommands() {
    const commented = pgn
        .replace("1. e4 e5", "1. e4 {Controls the centre.} e5")
        .replace(
            "2. Nf3 Nc6 3. Bb5 {[%crname Ruy%20Lopez]}",
            "2. Nf3 {Attacks e5.} Nc6 3. Bb5 {Pins the knight. [%crname Ruy%20Lopez]}",
        );
    const commentedTokens: Token[] = [];
    let sans = 0;
    for (const token of tokens) {
        if (token.type === "Comment" && token.value === "[%crname Ruy%20Lopez]") {
            commentedTokens.push({
                type: "Comment",
                value: "Pins the knight. [%crname Ruy%20Lopez]",
            });
            continue;
        }
        commentedTokens.push(token);
        if (token.type !== "San") continue;
        sans += 1;
        // The first SAN is 1. e4; the sixth is the main line's 2. Nf3 (after c5 Nf3 d6).
        if (sans === 1) commentedTokens.push({ type: "Comment", value: "Controls the centre." });
        if (sans === 6) commentedTokens.push({ type: "Comment", value: "Attacks e5." });
    }
    const games = [{ pgn: commented, stamp: "d".repeat(64), revision: REVISION, present: true }];
    return treeCommands({
        read_games: { pgnGames: games },
        read_game: { pgnGames: games },
        lex_pgn: { pgnTokens: { [commented]: commentedTokens }, lexUnknown: true },
    });
}

test("repertoire-single-tree: Read shows only the current move's comment until the View menu shows them all", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: commentedTreeCommands() });
    await seedSettings(page);
    await openTreeCard(page);
    await page.locator('[data-named-position="Ruy Lopez"]').getByRole("button").click();
    await expect(page).toHaveURL("/");

    const notation = page.locator("#bottomRight");
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();
    // 3. Bb5 is the current move: its comment shows; 1. e4 and 2. Nf3 carry a marker instead.
    await expect(notation.getByText("Pins the knight.", { exact: true })).toBeVisible();
    await expect(notation.getByText("Controls the centre.", { exact: true })).toHaveCount(0);
    await expect(notation.getByText("Attacks e5.", { exact: true })).toHaveCount(0);
    const markers = notation.locator("[data-notation-hidden-comment]");
    await expect(markers).toHaveCount(2);
    await expect(markers.first()).toHaveAccessibleName("Comment: Controls the centre.");
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(notation).toHaveScreenshot("single-tree-read-current-comment.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // The View menu shows every comment of the line, and turns the rule back on.
    const viewItem = page.getByRole("menuitemcheckbox", {
        name: "Only the current move's comment",
        exact: true,
    });
    await notation.getByRole("button", { name: "View options", exact: true }).click();
    await viewItem.click();
    await expect(notation.getByText("Controls the centre.", { exact: true })).toBeVisible();
    await expect(notation.getByText("Attacks e5.", { exact: true })).toBeVisible();
    await expect(notation.getByText("Pins the knight.", { exact: true })).toBeVisible();
    await expect(notation.locator("[data-notation-hidden-comment]")).toHaveCount(0);
    await viewItem.click();
    await page.keyboard.press("Escape");
    await expect(markers).toHaveCount(2);

    // A marker goes to its move, whose comment then shows; Bb5 is no longer on the line.
    await markers.first().click();
    await expect(notation.getByText("Controls the centre.", { exact: true })).toBeVisible();
    await expect(notation.getByText("Pins the knight.", { exact: true })).toHaveCount(0);
    await expect(markers).toHaveCount(0);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: named positions are dragged into an order that the file keeps", async ({
    page,
    mockScenario,
}) => {
    const ordered = `${REVISION}-ordered`;
    const stamp = "e".repeat(64);
    // The write is held until the mock holds the written file, so the tab's freshness check never
    // sees the old file under the new revision.
    await mockScenario({
        commands: treeCommands({
            apply_pgn_batch: { hold: true, result: { revision: ordered, stamps: [stamp] } },
        }),
    });
    await seedSettings(page);
    await openTreeCard(page);
    await page.locator('[data-named-position="Open game"]').getByRole("button").click();
    await expect(page).toHaveURL("/");
    await expect(page.locator('#bottomRight [data-repertoire-mode="read"]')).toBeVisible();
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    await page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }).click();

    const section = page.locator("[data-named-positions-section]");
    const listed = (list: typeof section) =>
        list
            .locator("[data-named-position]")
            .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-named-position")));
    const before = ["Open game", "Ruy Lopez", "Main line", "Sicilian", "Main line"];
    const after = ["Sicilian", "Main line", "Open game", "Ruy Lopez", "Main line"];
    await expect.poll(() => listed(section)).toEqual(before);
    // Only the two top-level entries share a level: they have grips, the nested ones do not.
    await expect(section.locator("[data-named-position-grip]")).toHaveCount(2);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await section.screenshot({ path: test.info().outputPath("named-positions-grips.png") });

    // In Read, by keyboard: Sicilian moves above Open game, with its own Main line. A keyboard
    // user tabs to the grip; focus that arrives by Tab stays where it lands.
    const grip = section
        .locator('[data-named-position="Sicilian"]')
        .locator("[data-named-position-grip]");
    await page.keyboard.press("Tab");
    await grip.focus();
    await expect(grip).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Space");
    await expect.poll(() => listed(section)).toEqual(after);

    // The reorder is a command: saved at once, the ranks standing beside the names.
    await expect.poll(async () => (await writes(page)).length).toBe(1);
    // While the save runs, no entry can be dragged: a second command would be refused.
    await expect(grip).not.toHaveAttribute("data-rfd-drag-handle-draggable-id");
    const written = ((await writes(page))[0].args as { batch: { replace: { pgn: string }[] } })
        .batch.replace[0].pgn;
    expect(written).toContain("[%crname Open%20game] [%crorder 2]");
    expect(written).toContain("[%crname Sicilian] [%crorder 1]");

    // From now on the file holds what was written.
    const writtenTokens = tokens.map((token) =>
        token.type !== "Comment"
            ? token
            : token.value === "[%crname Open%20game]"
              ? { ...token, value: "[%crname Open%20game] [%crorder 2]" }
              : token.value === "[%crname Sicilian]"
                ? { ...token, value: "[%crname Sicilian] [%crorder 1]" }
                : token,
    );
    const writtenFile = await releaseTreeWrite(page, written, stamp, ordered, writtenTokens);
    await expect(page.locator('#bottomRight [data-repertoire-mode="read"]')).toBeVisible();
    await expect(page.getByText("Not saved, the change was taken back")).toHaveCount(0);
    await expect.poll(() => listed(section)).toEqual(after);
    await expect(grip).toHaveAttribute("data-rfd-drag-handle-draggable-id", "0.1");

    // The order holds in the panel after a reload ...
    await mockScenario({ commands: writtenFile });
    await preserveStorageForReload(page);
    await page.getByRole("tab", { name: "Practice", exact: true }).click();
    await page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }).click();
    await expect.poll(() => listed(section)).toEqual(after);

    // ... and on the Library card, which reads the file.
    await openTreeCard(page);
    const card = page.locator("[data-named-positions]");
    await expect.poll(() => listed(card)).toEqual(after);
    await expect(card.locator("[data-named-position-grip]")).toHaveCount(0);
    expect(await writes(page)).toHaveLength(0);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: two lines become a folder in Folders, saved at once, and its Train asks only their positions", async ({
    page,
    mockScenario,
}) => {
    const foldered = `${REVISION}-foldered`;
    const stamp = "f".repeat(64);
    // The write is held until the mock holds the written file, so the tab's freshness check never
    // sees the old file under the new revision.
    await mockScenario({
        commands: treeCommands({
            apply_pgn_batch: { hold: true, result: { revision: foldered, stamps: [stamp] } },
        }),
    });
    await seedSettings(page);
    await openTreeCard(page);
    // The tree opens at the named position 1... e5 ("Open game"), in Read.
    await page.locator('[data-named-position="Open game"]').getByRole("button").click();
    await expect(page).toHaveURL("/");
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ kind: "repertoireTree" });
    await expect(page.locator('#bottomRight [data-repertoire-mode="read"]')).toBeVisible();
    const practiceTab = page
        .locator("#topRight")
        .getByRole("tab", { name: "Practice", exact: true });
    const repertoireTab = page
        .locator("#topRight")
        .getByRole("tab", { name: "Repertoire", exact: true });
    // The Practice panel loads the file's deck, which the folders' figures read. Opening at the
    // named position focused its part; without it the whole repertoire holds three cards (after
    // 1... e5, 2... Nc6 and 1... c5).
    await practiceTab.click();
    await page
        .locator("[data-practice-part]")
        .getByRole("button", { name: "Show whole repertoire", exact: true })
        .click();
    await expect(page.locator("[data-practice-part]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Practice Full Repertoire/ })).toContainText("3");
    await repertoireTab.click();

    // Lines lists the two lines below 1... e5, both in Main.
    await page.locator("[data-repertoire-view]").getByText("Lines", { exact: true }).click();
    const list = page.locator("[data-repertoire-lines]");
    const folder = (name: string) => list.locator(`[data-folder-header="${name}"]`);
    await expect(list.locator("[data-line-row]")).toHaveCount(2);
    await expect(list.locator("[data-folder-header]")).toHaveCount(1);
    await expect(folder("").locator("[data-folder-lines]")).toHaveText("2 lines");
    await expect(folder("").locator("[data-folder-learned]")).toHaveText("0 learned");
    // Until the first group exists, a note says what lines and groups are.
    await expect(list.locator("[data-groups-hint]")).toBeVisible();
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await list.screenshot({ path: test.info().outputPath("lines-view-without-groups.png") });

    // Both lines go into a new folder: one command, saved at once in Read.
    await folder("").locator("[data-folder-select]").check();
    await list.locator("[data-lines-move]").click();
    const dialog = page.locator("[data-folder-dialog]");
    await dialog.locator("[data-folder-name]").fill("Smith");
    await dialog.locator("[data-folder-create]").click();
    await expect.poll(async () => (await writes(page)).length).toBe(1);
    const written = ((await writes(page))[0].args as { batch: { replace: { pgn: string }[] } })
        .batch.replace[0].pgn;
    // The mark stands on 2. Nf3, the highest move all of whose lines were chosen.
    expect(written).toContain("2. Nf3 {[%crfolder Smith] }");
    expect(written.match(/crfolder/g)).toHaveLength(1);

    // From now on the file holds what was written.
    const writtenTokens = [...tokens];
    writtenTokens.splice(15, 0, { type: "Comment", value: "[%crfolder Smith]" });
    await releaseTreeWrite(page, written, stamp, foldered, writtenTokens);
    await expect(page.getByText("Not saved, the change was taken back")).toHaveCount(0);
    await expect(folder("Smith").locator("[data-folder-lines]")).toHaveText("2 lines");
    await expect(folder("")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await list.screenshot({ path: test.info().outputPath("folders-view.png") });

    // From the start, Main holds the Sicilian (1... c5 2. Nf3 d6) and Smith the two lines.
    await page.getByRole("button", { name: "Go to start", exact: true }).click();
    await expect(list.locator("[data-line-row]")).toHaveCount(3);
    await expect(folder("").locator("[data-folder-lines]")).toHaveText("1 line");
    await expect(folder("Smith").locator("[data-folder-lines]")).toHaveText("2 lines");
    // Train on Smith asks its two positions (after 1... e5 and after 2... Nc6), not the
    // Sicilian's after 1... c5: from here the whole tree, and Main with it, would add a third.
    await folder("Smith").locator("[data-folder-train]").click();
    await expect(practiceTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("2 left", { exact: false })).toBeVisible();
    await expect(page.getByText("New move: 2. Nf3", { exact: false })).toBeVisible();
    await playBoardMove(page, page.locator("cg-board").first(), "g1", "f3");
    // The second card is the folder's other position, after 2... Nc6.
    await expect(page.getByText(/New move: 3\. B(b5|c4)/)).toBeVisible();
    expect(await writes(page)).toHaveLength(1);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

/** The game writes the page made: a tree tab saves its games in one batch (f-20261212-08). */
function writes(page: Page) {
    return page.evaluate(() =>
        window.__E2E_TAURI__
            .invocations()
            .filter(({ command }) => command === "apply_pgn_batch" || command === "write_game"),
    );
}

const threeGames = {
    ...treeFile,
    handle: { id: { id: "three-game-repertoire" }, kind: "fileWorkspace" as const },
    name: "Three games",
    gameCount: 3,
};

/** One game of the three-game file: its text and stamp (lexed by the mock's own lexer). */
function threeGameEntry(index: number, white: string, moves: string[], orientation?: string) {
    const headers: [string, string][] = [
        ["Event", "?"],
        ["White", white],
        ["Result", "*"],
        ...(orientation ? ([["Orientation", orientation]] as [string, string][]) : []),
    ];
    const named = (san: string) => (index === 0 && san === "e4" ? " {[%crname King%20pawn]}" : "");
    const movetext = moves
        .map((san, ply) => `${ply % 2 === 0 ? `${ply / 2 + 1}. ` : ""}${san}${named(san)}`)
        .join(" ");
    const pgn = `${headers.map(([tag, value]) => `[${tag} "${value}"]`).join("\n")}\n\n${movetext} *`;
    return { pgn, stamp: String(index).repeat(64), revision: REVISION, present: true };
}

/** The three games: two White games make it a White repertoire, the Black game stays outside. */
const threeGameTexts = () => [
    threeGameEntry(0, "King pawn", ["e4", "e5", "Nf3"], "white"),
    threeGameEntry(1, "Queen pawn", ["d4", "d5"], "white"),
    threeGameEntry(2, "Black answers", ["e4", "c5"], "black"),
];

/** The mock's commands over `games` of the three-game file at `revision`, counting `count`. */
function threeGameCommands(
    games: ReturnType<typeof threeGameEntry>[],
    revision = REVISION,
    count = games.length,
) {
    return filesWorkspaceCommands([[threeGames]], {
        list_file_workspace: { result: { entries: [threeGames], unread: [] } },
        count_pgn_games: { result: count },
        read_games: { pgnGames: games },
        read_game: { pgnGames: games },
        file_revision: { result: revision },
        lex_pgn: { pgnTokens: {}, lexUnknown: true },
        // The mock's file does not change: the saved games keep their stamps and revision,
        // so the tab's own save is not taken for a change on disk.
        apply_pgn_batch: {
            result: { revision, stamps: games.map(({ stamp }) => stamp) },
        },
    });
}

/** Opens the three-game file's tree from the name on its Library card. */
async function openThreeGameTree(
    page: Page,
    mockScenario: (scenario: MockScenario) => Promise<void>,
) {
    await mockScenario({ commands: threeGameCommands(threeGameTexts()) });
    await seedSettings(page);
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, threeGames.name);

    // The card lists the tree's name above the file's three games; the name opens the tree.
    await expect(page.locator("[data-named-position]")).toHaveCount(1);
    await expect(page.locator("[data-line-index]")).toHaveCount(3);
    await page.locator('[data-named-position="King pawn"]').getByRole("button").click();
    await expect(page).toHaveURL("/");
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({
        kind: "repertoireTree",
    });
}

test("repertoire-single-tree: model games imported with a PGN are ticked in Games, removed in one step, and their moves leave the tree", async ({
    page,
    mockScenario,
}) => {
    // A repertoire of one game; its PGN source also holds two model games (feedback row 38).
    const own = threeGameEntry(0, "King pawn", ["e4", "e5", "Nf3"], "white");
    const imported = `${REVISION}-imported`;
    const removed = `${REVISION}-removed`;
    const san = (...moves: string[]) => [
        ...moves.map((value) => ({ type: "San", value })),
        { type: "Outcome", value: "*" },
    ];
    await mockScenario({
        commands: {
            ...threeGameCommands([own]),
            apply_pgn_batch: {
                hold: true,
                result: { revision: imported, stamps: [own.stamp, "1".repeat(64), "2".repeat(64)] },
            },
            lex_pgn_games: {
                result: {
                    status: "games",
                    games: [
                        { status: "ok", tokens: san("d4", "d5", "c4", "e6") },
                        { status: "ok", tokens: san("c4", "e5", "Nc3") },
                    ],
                },
            },
        },
    });
    await seedSettings(page);
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, threeGames.name);
    await page.locator('[data-named-position="King pawn"]').getByRole("button").click();
    await expect(page).toHaveURL("/");
    const notation = page.locator("#bottomRight");
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();

    // Import PGN adds each model game as a game of its own, in one native write.
    await page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }).click();
    await page.getByRole("button", { name: "Import PGN", exact: true }).click();
    const importDialog = page.getByRole("dialog", { name: "Import PGN into repertoire" });
    await importDialog
        .getByRole("textbox", { name: "PGN Game", exact: true })
        .fill("1. d4 d5 2. c4 e6 *\n\n1. c4 e5 2. Nc3 *");
    await importDialog.getByRole("button", { name: "Import", exact: true }).click();
    const nativeWrites = () =>
        page.evaluate(() =>
            window.__E2E_TAURI__
                .invocations()
                .filter(
                    ({ command }) => command === "apply_pgn_batch" || command === "delete_game",
                ),
        );
    await expect.poll(async () => (await nativeWrites()).length).toBe(1);
    const appended = ((await nativeWrites())[0].args as { batch: { append: string[] } }).batch
        .append;
    expect(appended).toHaveLength(2);
    const models = appended.map((pgn, index) => ({
        pgn,
        stamp: String(index + 1).repeat(64),
        revision: imported,
        present: true,
    }));
    const afterImport = [{ ...own, revision: imported }, ...models];
    await page.evaluate(
        ({ next }) => {
            window.__E2E_TAURI__.configure({ commands: next });
            window.__E2E_TAURI__.release("apply_pgn_batch");
        },
        {
            next: {
                ...threeGameCommands(afterImport, imported),
                apply_pgn_batch: { hold: true, result: { revision: removed, stamps: [own.stamp] } },
            },
        },
    );
    await expect(page.getByText("2 chapters added to", { exact: false })).toBeVisible();

    // Games: tick the two model games and remove them after a confirmation naming the count.
    await page.locator("[data-repertoire-view]").getByText("Chapters", { exact: true }).click();
    await expect(page.locator("#topRight [data-line-index]")).toHaveCount(3, { timeout: 10_000 });
    await page.getByRole("checkbox", { name: "Select chapter 2", exact: true }).check();
    await page.getByRole("checkbox", { name: "Select chapter 3", exact: true }).check();
    await expect(page.locator("[data-games-selection]")).toHaveAttribute(
        "data-games-selection",
        "2",
    );
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Remove 2 chapters" });
    await expect(confirm).toContainText("Remove these 2 chapters from the file?");
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();

    // One native write removes both, pinned to the revision the rows were read at.
    await expect.poll(async () => (await nativeWrites()).length).toBe(2);
    const write = (await nativeWrites())[1];
    expect(write.command).toBe("apply_pgn_batch");
    expect(write.args).toMatchObject({
        file: threeGames.handle,
        revision: imported,
        batch: {
            replace: [],
            delete: [
                { n: 1, stamp: models[0].stamp },
                { n: 2, stamp: models[1].stamp },
            ],
            append: [],
        },
    });

    // From now on the file holds the one game left.
    await page.evaluate(
        ({ next }) => {
            window.__E2E_TAURI__.configure({ commands: next });
            window.__E2E_TAURI__.release("apply_pgn_batch");
        },
        { next: threeGameCommands([{ ...own, revision: removed }], removed) },
    );
    await expect(confirm).toHaveCount(0);
    await expect(page.locator("#topRight [data-line-index]")).toHaveCount(1);

    // Back to Tree: the model games' moves are gone and the rest is unchanged.
    await page.locator("[data-repertoire-view]").getByText("Tree", { exact: true }).click();
    await notation.locator('[data-repertoire-mode="read"]').click();
    const whole = notation.getByRole("button", { name: "Show whole repertoire", exact: true });
    if ((await whole.count()) > 0) await whole.click();
    await expect(notation.getByRole("button", { name: "d4", exact: true })).toHaveCount(0, {
        timeout: 10_000,
    });
    await expect(notation.getByRole("button", { name: "c4", exact: true })).toHaveCount(0);
    for (const move of ["e4", "e5", "Nf3"]) {
        await expect(notation.getByRole("button", { name: move, exact: true })).toHaveCount(1);
    }
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: a file of three games opens as one tree, lists the outside game and saves into the game that held a move", async ({
    page,
    mockScenario,
}) => {
    await openThreeGameTree(page, mockScenario);

    // Games: the black game is not part of the white tree, and says why.
    await page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }).click();
    await page.locator("[data-repertoire-view]").getByText("Chapters", { exact: true }).click();
    // The game's own row says it is not part of the tree and why (f-20261212-07).
    const outside = page.locator("#topRight [data-outside-game]");
    await expect(outside).toHaveCount(1);
    await expect(outside).toHaveAttribute("data-outside-game", "2");
    await expect(outside).toHaveText("Not in the tree: it is a repertoire for the other color");
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(page.locator("#topRight")).toHaveScreenshot("tree-tab-games-view.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Edit shows both white games' moves; deleting 1... d5 saves into game 2 alone.
    const notation = page.locator("#bottomRight");
    await notation.locator('[data-repertoire-mode="read"]').click();
    // Edit opens on the named part the card opened; the whole tree is one click away.
    await notation.getByRole("button", { name: "Show whole repertoire", exact: true }).click();
    await expect(notation.getByRole("button", { name: "d4", exact: true })).toHaveCount(1);
    await expect(notation.getByRole("button", { name: "c5", exact: true })).toHaveCount(0);
    await notation.getByRole("button", { name: "d5", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete Move", exact: true }).click();
    await expect(notation.getByRole("button", { name: "d5", exact: true })).toHaveCount(0);
    await notation.locator('[data-repertoire-mode="edit"]').click();
    await expect.poll(async () => (await writes(page)).length).toBe(1);
    const [save] = await writes(page);
    expect(save.command).toBe("apply_pgn_batch");
    const batch = (
        save.args as {
            batch: { replace: { n: number; pgn: string }[]; delete: unknown[]; append: unknown[] };
        }
    ).batch;
    expect(batch.replace.map(({ n }) => n)).toEqual([1]);
    expect(batch.replace[0].pgn).toContain("1. d4");
    expect(batch.replace[0].pgn).not.toContain("d5");
    expect(batch.replace[0].pgn).not.toContain("RepertoireLayout");
    expect(batch.delete).toEqual([]);
    expect(batch.append).toEqual([]);
    // The save landed: the tab is back in Read, the deletion kept.
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();
    await expect(page.getByText("Not saved", { exact: false })).toHaveCount(0);
    await expect(notation.getByRole("button", { name: "d5", exact: true })).toHaveCount(0);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: the start position is only shown, and the board turns in Read (f-20261224-41)", async ({
    page,
    mockScenario,
}, testInfo) => {
    await openThreeGameTree(page, mockScenario);
    const notation = page.locator("#bottomRight");
    const panel = page.locator("#topRight");
    const board = page.locator(".cg-wrap").first();
    await panel.getByRole("tab", { name: "Info", exact: true }).click();
    const fen = panel.getByLabel("FEN", { exact: true });
    for (const [mode, side] of [
        ["read", "black"],
        ["edit", "white"],
    ]) {
        await expect(notation.locator(`[data-repertoire-mode="${mode}"]`)).toBeVisible();
        await expect(fen).not.toBeEditable();
        await fen.selectText();
        const selected = await fen.evaluate((field: HTMLInputElement) =>
            field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0),
        );
        expect(selected).toBe(await fen.inputValue());

        await page.getByRole("button", { name: "Flip board", exact: false }).click();
        await expect(board).toHaveClass(new RegExp(`orientation-${side}`));
        await page.getByRole("button", { name: "More actions", exact: true }).click();
        await expect(
            page.getByRole("menuitem", { name: "Take Snapshot", exact: false }),
        ).toBeVisible();
        await expect(page.getByText("Edit Position", { exact: true })).toHaveCount(0);
        await page.screenshot({ path: testInfo.outputPath(`tree-tab-info-${mode}.png`) });
        await page.keyboard.press("Escape");
        if (mode === "read") await notation.locator('[data-repertoire-mode="read"]').click();
    }
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: a tree tab follows its file on disk: unsaved changes meet a conflict, a file past the bound lists its games", async ({
    page,
    mockScenario,
}) => {
    await openThreeGameTree(page, mockScenario);
    const notation = page.locator("#bottomRight");
    const gate = page.locator("[data-file-freshness]");
    await expect(gate).toHaveAttribute("data-file-freshness", /^verified:/);

    // An unsaved deletion in Edit, then game 2 changes on disk: the tab keeps its tree and asks.
    await notation.locator('[data-repertoire-mode="read"]').click();
    await notation.getByRole("button", { name: "Show whole repertoire", exact: true }).click();
    await notation.getByRole("button", { name: "d5", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete Move", exact: true }).click();
    await expect(notation.getByRole("button", { name: "d5", exact: true })).toHaveCount(0);
    const changedRevision = `${REVISION}-changed`;
    const changed = threeGameTexts().map((game) => ({ ...game, revision: changedRevision }));
    changed[1] = {
        ...threeGameEntry(1, "Queen pawn", ["d4", "d5", "c4"], "white"),
        stamp: "c".repeat(64),
        revision: changedRevision,
    };
    await page.evaluate(
        (commands) => window.__E2E_TAURI__.configure({ commands }),
        threeGameCommands(changed, changedRevision),
    );
    await expect(gate).toHaveAttribute("data-file-freshness", /^conflict:/, { timeout: 8_000 });
    await expect(gate.getByRole("button", { name: "Reload from disk" })).toBeVisible();
    await expect(page.getByRole("group", { name: /^Chessboard, / })).toBeVisible();
    await expect(notation.getByRole("button", { name: "d5", exact: true })).toHaveCount(0);

    // Reload installs the file's tree: the deleted move is back with the move added on disk.
    await gate.getByRole("button", { name: "Reload from disk" }).click();
    await expect(gate).toHaveAttribute("data-file-freshness", /^verified:/);
    await expect(notation.getByRole("button", { name: "d5", exact: true })).toHaveCount(1);
    await expect(notation.getByRole("button", { name: "c4", exact: true })).toHaveCount(1);

    // The file grows past 2,000 games: the clean tab says why and lists the games instead.
    const grown = threeGameCommands(changed, `${REVISION}-grown`, 2001);
    await page.evaluate((commands) => window.__E2E_TAURI__.configure({ commands }), grown);
    const treeless = page.locator("[data-tree-unavailable]");
    const expectTreeless = async () => {
        await expect(treeless).toContainText(
            "This repertoire is too large to show as one tree. Its chapters are listed below.",
            { timeout: 8_000 },
        );
        await expect(
            treeless.locator("[data-repertoire-games] [data-line-index]").first(),
        ).toBeVisible();
        await expect(page.getByRole("group", { name: /^Chessboard, / })).toHaveCount(0);
    };
    await expectTreeless();
    // After a reload the tab still says why and lists the games.
    await mockScenario({ commands: grown });
    await preserveStorageForReload(page);
    await expectTreeless();
    expect(await writes(page)).toHaveLength(0);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: Games lists the games with the board's position, and a game's tab goes through them", async ({
    page,
    mockScenario,
}) => {
    await openThreeGameTree(page, mockScenario);
    const panel = page.locator("#topRight");
    const notation = page.locator("#bottomRight");
    const rows = panel.locator("[data-line-index]");
    const listed = () =>
        rows.evaluateAll((items) => items.map((item) => item.getAttribute("data-line-index")));
    await panel.getByRole("tab", { name: "Repertoire", exact: true }).click();
    await page.locator("[data-repertoire-view]").getByText("Chapters", { exact: true }).click();
    await expect(rows).toHaveCount(3);

    // The card opened 1. e4: the games with it are game 1 and the black game outside the tree.
    await panel
        .getByRole("switch", { name: "Only chapters with this position", exact: true })
        .click();
    await expect.poll(listed).toEqual(["0", "2"]);
    // Read shows the moves up to the current one, so the board steps on with the arrow keys.
    await notation.getByRole("button", { name: "e4", exact: true }).click();
    await page.keyboard.press("ArrowRight");
    await expect.poll(listed).toEqual(["0"]);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(listed).toEqual(["0", "2"]);

    // A game opened from the list opens at the position, with the list beside it.
    await panel.getByRole("button", { name: /Black answers/ }).dblclick();
    await expect
        .poll(async () => (await activeWorkspaceTab(page))?.gameOrigin)
        .toMatchObject({ kind: "file", gameNumber: 2 });
    await expect(page.locator("[data-repertoire-view]")).toHaveAttribute(
        "data-repertoire-view",
        "games",
    );
    await expect(page.locator("[data-repertoire-view] label")).toHaveText([
        "This chapter",
        "Chapters",
    ]);
    await expect.poll(listed).toEqual(["0", "2"]);
    await expect(panel.locator('[data-line-index="2"] [aria-current="true"]')).toHaveCount(1);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(panel).toHaveScreenshot("game-tab-games-at-position.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // A click shows the other game in the same tab, still at the position.
    const tabs = await page.locator("[data-tab-id]").count();
    await panel.getByRole("button", { name: /King pawn/ }).click();
    await expect
        .poll(async () => (await activeWorkspaceTab(page))?.gameOrigin)
        .toMatchObject({ kind: "file", gameNumber: 0 });
    expect(await page.locator("[data-tab-id]").count()).toBe(tabs);
    await expect.poll(listed).toEqual(["0", "2"]);

    // The button with the repertoire's name goes back to the tree tab that is still open.
    await page.getByRole("button", { name: `Back to ${threeGames.name}`, exact: true }).click();
    await expect
        .poll(async () => (await activeWorkspaceTab(page))?.gameOrigin)
        .toMatchObject({ kind: "repertoireTree" });
    expect(await page.locator("[data-tab-id]").count()).toBe(tabs);
    await expect(page.locator("[data-repertoire-view] label")).toHaveText([
        "Tree",
        "Chapters",
        "Lines",
    ]);
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

for (const tableView of [false, true]) {
    test(`repertoire-single-tree: a move's menu pauses its line, saved at once, and resumes it in ${tableView ? "table" : "inline"} view`, async ({
        page,
        mockScenario,
    }) => {
        const paused = `${REVISION}-paused`;
        const stamp = "f".repeat(64);
        await mockScenario({
            commands: treeCommands({
                apply_pgn_batch: { hold: true, result: { revision: paused, stamps: [stamp] } },
            }),
        });
        await seedSettings(page);
        await page.addInitScript((value) => {
            localStorage.setItem("table-view", JSON.stringify(value));
        }, tableView);
        await openTreeCard(page);
        await page.locator('[data-named-position="Sicilian"]').getByRole("button").click();
        await expect(page).toHaveURL("/");
        const notation = page.locator("#bottomRight");
        await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();
        const move = (san: string) => notation.getByRole("button", { name: san, exact: true });
        const sign = notation.locator("[data-notation-training-paused]");
        const pausedMoves = notation.locator('[data-notation-paused="true"]');
        await expect(sign).toHaveCount(0);

        await move("c5").click({ button: "right" });
        const pause = page.getByRole("menuitem", { name: "Pause training from here", exact: true });
        await expect(pause).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("pause-menu.png") });
        await pause.click();
        await expect.poll(async () => (await writes(page)).length).toBe(1);
        const written = ((await writes(page))[0].args as { batch: { replace: { pgn: string }[] } })
            .batch.replace[0].pgn;
        expect(written).toContain("1... c5 {[%crname Sicilian] [%crpause] }");
        const writtenTokens = [...tokens];
        writtenTokens.splice(10, 0, { type: "Comment", value: "[%crpause]" });
        await releaseTreeWrite(page, written, stamp, paused, writtenTokens);
        await expect(page.getByText("Not saved, the change was taken back")).toHaveCount(0);

        // Edit shows the whole tree: the sign stands at the paused move, and its line is dimmed.
        await notation.getByRole("button", { name: "Edit", exact: true }).click();
        await page.getByRole("button", { name: "Go to start", exact: true }).click();
        await expect(sign).toHaveCount(1);
        await expect(sign).toHaveAttribute("aria-label", "Training is paused from this move on");
        await expect(pausedMoves).toHaveText([/c5/, /Nf3/, /d6/]);
        await page.mouse.move(0, 0);
        await waitForFontsSettled(page);
        for (const scheme of ["light", "dark"]) {
            await page.evaluate(
                (value) =>
                    document.documentElement.setAttribute("data-mantine-color-scheme", value),
                scheme,
            );
            await notation.screenshot({
                path: test.info().outputPath(`paused-line-${scheme}.png`),
            });
        }

        // The part in focus is the paused line: Practice says so. Without it the repertoire asks two positions
        // instead of three.
        await page.locator("#topRight").getByRole("tab", { name: "Practice", exact: true }).click();
        const panel = page.locator("#topRight");
        await expect(panel.getByText("Paused", { exact: true })).toBeVisible();
        await expect(panel).not.toContainText("You have practiced all positions.");
        await panel.screenshot({ path: test.info().outputPath("paused-part.png") });
        await panel
            .locator("[data-practice-part]")
            .getByRole("button", { name: "Show whole repertoire", exact: true })
            .click();
        await expect(page.getByRole("button", { name: /Practice Full Repertoire/ })).toContainText(
            "2",
        );

        // Any move of the line resumes it.
        await move("d6").click({ button: "right" });
        await expect(
            page.getByRole("menuitem", { name: "Train from here", exact: true }),
        ).toHaveCount(0);
        await page.getByRole("menuitem", { name: "Resume training", exact: true }).click();
        await expect(sign).toHaveCount(0);
        await expect(pausedMoves).toHaveCount(0);
        await expect.poll(async () => (await writes(page)).length).toBe(1);
        await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(
            0,
        );
    });
}
