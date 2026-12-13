import type { Page } from "@playwright/test";
import type { Token } from "../src/bindings/generated";
import {
    activeWorkspaceTab,
    chooseBoardMoreAction,
    expect,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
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
        "Lines from Ruy Lopez",
    );
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-single-tree: Add lines to a repertoire merges a board into the tree and the open tree shows it", async ({
    page,
    mockScenario,
}) => {
    const stamp = "d".repeat(64);
    await mockScenario({
        commands: treeCommands({
            write_game: { result: { stamp: "e".repeat(64), revision: `${REVISION}-added` } },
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
    // A repertoire with one game has no game to pick.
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

    const gameWrites = await page.evaluate(() =>
        window.__E2E_TAURI__.invocations().filter(({ command }) => command === "write_game"),
    );
    expect(gameWrites).toHaveLength(1);
    expect(gameWrites[0].args).toMatchObject({
        file: treeFile.handle,
        n: 0,
        expected: { kind: "gameAtRevision", stamp, revision: REVISION },
    });
    const written = (gameWrites[0].args as { pgn: string }).pgn;
    // The tag stays in a file that has it; nothing adds or removes it.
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
    const changedFile = treeCommands({
        read_game: { pgnGames: [changed] },
        read_games: { pgnGames: [changed] },
        file_revision: { result: changed.revision },
        lex_pgn: { pgnTokens: { [changed.pgn]: writtenTokens }, lexUnknown: true },
    });
    await page.evaluate((commands) => window.__E2E_TAURI__.configure({ commands }), changedFile);
    await page
        .locator("header [role='tablist'] [role='tab']")
        .filter({ hasText: treeTabName })
        .click();
    // The reloaded tree is in Read at the open game, so the new side line is not on its line;
    // Edit shows the whole tree with the added side line as a plain move.
    await expect(page.locator('#bottomRight [data-repertoire-mode="read"]')).toBeVisible();
    await expect(
        page.locator("#bottomRight").getByRole("button", { name: "e5", exact: true }),
    ).toHaveCount(1, { timeout: 10_000 });
    await page.locator('#bottomRight [data-repertoire-mode="read"]').click();
    // Edit may open on the named part the card opened (the landing's focus); the whole tree is
    // one click away, and the added side line stands at its start.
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

test("repertoire-single-tree: Read shows the line, refuses a move it does not hold, and Add this move keeps it", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: treeCommands({
            apply_pgn_batch: {
                result: { revision: `${REVISION}-added`, stamps: ["e".repeat(64)] },
            },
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

    // 3... Nf6 is not in the repertoire: it is not played, the knight goes back to g8, and the
    // notice names the move.
    const board = page.locator("cg-board").first();
    await playBoardMove(page, board, "g8", "f6");
    const notice = page.locator("[data-read-refusal]");
    await expect(notice).toContainText("Nf6 is not in the repertoire.");
    await expect(notation.getByRole("button", { name: "Nf6", exact: true })).toHaveCount(0);
    await expect
        .poll(() =>
            page.evaluate(() =>
                [...document.querySelectorAll("cg-board piece")]
                    .filter((piece) => !piece.classList.contains("ghost"))
                    .map((piece) => (piece as HTMLElement & { cgKey?: string }).cgKey)
                    .filter((key) => key === "g8" || key === "f6"),
            ),
        )
        .toEqual(["g8"]);
    expect(await writes(page)).toHaveLength(0);

    // Add this move switches to Edit and adds it; the tab keeps it across a reload, in Edit, and
    // Done writes it to the file and returns to Read.
    await notice.getByRole("button", { name: "Add this move", exact: true }).click();
    await expect(notation.locator('[data-repertoire-mode="edit"]')).toBeVisible();
    await expect(notation.getByRole("button", { name: "Nf6", exact: true })).toHaveCount(1);
    await preserveStorageForReload(page);
    await expect(notation.locator('[data-repertoire-mode="edit"]')).toBeVisible({
        timeout: 10_000,
    });
    await expect(notation.getByRole("button", { name: "Nf6", exact: true })).toHaveCount(1);
    await notation.locator('[data-repertoire-mode="edit"]').click();
    await expect.poll(async () => (await writes(page)).length).toBe(1);
    const save = (await writes(page))[0];
    expect(save.command).toBe("apply_pgn_batch");
    const batch = (save.args as { batch: { replace: { n: number; pgn: string }[] } }).batch;
    expect(batch.replace.map(({ n }) => n)).toEqual([0]);
    const written = batch.replace[0].pgn;
    expect(written).toMatch(/3\. Bb5 .*Nf6/s);
    // The game keeps its tag, and saving adds nothing else to its headers.
    expect(written).toContain('[RepertoireLayout "tree"]');
    await expect(notation.locator('[data-repertoire-mode="read"]')).toBeVisible();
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
    const game = { pgn: written, stamp, revision: ordered, present: true };
    const writtenFile = treeCommands({
        read_games: { pgnGames: [game] },
        read_game: { pgnGames: [game] },
        file_revision: { result: ordered },
        lex_pgn: { result: writtenTokens },
    });
    await page.evaluate(
        ({ commands, held }) => {
            window.__E2E_TAURI__.configure({ commands });
            window.__E2E_TAURI__.release(held);
        },
        { commands: writtenFile, held: "apply_pgn_batch" },
    );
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

test("repertoire-single-tree: a file of three games opens as one tree, lists the outside game and saves into the game that held a move", async ({
    page,
    mockScenario,
}) => {
    await openThreeGameTree(page, mockScenario);

    // Games: the black game is not part of the white tree, and says why.
    await page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }).click();
    await page.locator("[data-repertoire-view]").getByText("Games", { exact: true }).click();
    const outside = page.locator("[data-repertoire-games-outside]");
    await expect(outside).toContainText("Not part of the tree:");
    await expect(outside.locator("[data-outside-game]")).toHaveCount(1);
    await expect(outside).toContainText("Game 3: it is a repertoire for the other color");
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
    await expect(page.getByRole("group", { name: /^Chessboard, / })).toHaveCount(0);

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
            "This repertoire is too large to show as one tree. Its games are listed below.",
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
