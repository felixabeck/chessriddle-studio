import type { Page } from "@playwright/test";
import type { Token } from "../src/bindings/generated";
import {
    activeWorkspaceTab,
    expect,
    expectButtonUncut,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    playBoardMove,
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

// White's repertoire: 1. d4 d5 2. c4 (2. e4?), and 1. e4 e5 ("Open game") 2. Nf3 (2. Bc4) Nc6
// 3. Bb5. After 1... e5 White has two replies, and practice accepts either; 2. e4? is a "why not"
// line practice refuses. The whole repertoire's first card stands after 1... d5, the Open game
// part's after 1... e5.
const pgn =
    '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "Repertoire"]\n[Black "?"]\n[Result "*"]\n\n' +
    "1. d4 (1. e4 e5 {[%crname Open%20game]} 2. Nf3 (2. Bc4) 2... Nc6 3. Bb5) 1... d5 2. c4 (2. e4?) *";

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
    { type: "ParenOpen" },
    { type: "San", value: "e4" },
    { type: "Nag", value: "$2" },
    { type: "ParenClose" },
    { type: "Outcome", value: "*" },
];

// 1. e4 e5 2. Nf3 with the player's and the Coach's comment on the move practice teaches.
const commentedPgn =
    '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "Repertoire"]\n[Black "?"]\n[Result "*"]\n\n' +
    "1. e4 e5 2. Nf3 {Attacks the pawn on e5 and prepares to castle, so that the king is safe before the centre opens. [%crcoach Develop before you attack.]} *";

const commentedTokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "Repertoire" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    { type: "San", value: "e4" },
    { type: "San", value: "e5" },
    { type: "San", value: "Nf3" },
    {
        type: "Comment",
        value: "Attacks the pawn on e5 and prepares to castle, so that the king is safe before the centre opens. [%crcoach Develop before you attack.]",
    },
    { type: "Outcome", value: "*" },
];

function chapterCommands(chapters: { text: string; lexed: Token[] }[]) {
    const games = chapters.map(({ text }, index) => ({
        pgn: text,
        stamp: "def"[index].repeat(64),
        revision: REVISION,
        present: true,
    }));
    return filesWorkspaceCommands([[{ ...repertoireFile, gameCount: chapters.length }]], {
        count_pgn_games: { result: chapters.length },
        read_games: { pgnGames: games },
        read_game: { pgnGames: games },
        file_revision: { result: REVISION },
        lex_pgn: {
            pgnTokens: Object.fromEntries(chapters.map(({ text, lexed }) => [text, lexed])),
        },
    });
}

function buildCommands(text = pgn, lexed = tokens) {
    return chapterCommands([{ text, lexed }]);
}

/** A White chapter of plain moves, named and optionally starting a section. */
function plainChapter(white: string, black: string, moves: string[], section?: string) {
    const headers = Object.entries({
        White: white,
        Black: black,
        Result: "*",
        Orientation: "white",
        ...(section ? { Section: section } : {}),
    });
    return {
        text: `${headers.map(([tag, value]) => `[${tag} "${value}"]`).join("\n")}\n\n${moves.join(" ")} *`,
        lexed: [
            ...headers.map(([tag, value]) => ({ type: "Header", value: { tag, value } })),
            ...moves.map((value) => ({ type: "San", value })),
            { type: "Outcome", value: "*" },
        ] as Token[],
    };
}

async function openRepertoirePanel(page: Page) {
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
    await page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }).click();
}

test("repertoire-practice: several own replies all count, and a focused part in Practice", async ({
    page,
    mockScenario,
}) => {
    // One long scenario: 11.2 s in a local container run, 35.6 to 40.5 s on hosted runners, and
    // red at the global 45 s on a slower one (Test run 46721286198, f-20261201-10). About twice
    // the slowest green hosted run.
    test.setTimeout(90_000);
    await mockScenario({ commands: buildCommands() });
    await openRepertoirePanel(page);
    const notation = page.locator("#bottomRight");

    // Two own replies after 1... e5 are normal (2026-12-02): no count, no jump, nothing to keep.
    await expect(notation.getByRole("button", { name: "Bc4", exact: true })).toBeVisible();
    await expect(page.locator("[data-several-replies], [data-open-replies]")).toHaveCount(0);
    await notation.getByRole("button", { name: "Bc4", exact: true }).click({ button: "right" });
    await expect(
        page.getByRole("menuitem", { name: "Show lines from here", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /Keep|review/ })).toHaveCount(0);
    await page.keyboard.press("Escape");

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
        "Showing only lines after Open game",
    );
    await page.locator("#topRight").getByRole("tab", { name: "Practice", exact: true }).click();
    const part = page.locator("[data-practice-part]");
    await expect(part).toContainText("Training the lines from Open game");
    // Two cards in the part (after 1... e5 and after 2... Nc6), three in the whole repertoire.
    await expect(page.getByRole("button", { name: /Practice whole part/ })).toContainText("2");
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(page.locator("[data-practice-part]")).toHaveScreenshot(
        "repertoire-practice-part.png",
        { stylePath: scrollbarFreeScreenshot },
    );
    await expect(part.getByText("Training the lines from Open game")).toHaveAttribute(
        "data-tooltip",
        "1. e4 e5",
    );
    await expectButtonUncut(
        part,
        part.getByRole("button", { name: "Show whole repertoire", exact: true }),
        [90, 220],
    );

    // A new card is learned first: the prompt names its move; the notation stays hidden.
    const newMove = (move: string) => page.getByText(`New move: ${move}`, { exact: false });
    const left = (count: number) => page.getByText(`${count} left`, { exact: false });
    const practiceTab = page
        .locator("#topRight")
        .getByRole("tab", { name: "Practice", exact: true });
    const repertoireTab = page
        .locator("#topRight")
        .getByRole("tab", { name: "Repertoire", exact: true });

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
    // Leaving the Practice panel ends the session.
    await repertoireTab.click();
    await practiceTab.click();
    await page.getByRole("button", { name: /Practice whole part/ }).click();
    // The full run asks for every card straight away, the part's two only.
    await expect(page.getByText("Make your move on the board...", { exact: true })).toBeVisible();
    await expect(left(2)).toBeVisible();
    // The second own reply, 2. Bc4, counts as correct like 2. Nf3: the card is done.
    await playBoardMove(page, page.locator("cg-board").first(), "f1", "c4");
    await expect(page.getByText(/Not this move|marked this move as a mistake/)).toHaveCount(0);
    await expect(left(1)).toBeVisible();
    await repertoireTab.click();
    await practiceTab.click();

    await part.getByRole("button", { name: "Show whole repertoire", exact: true }).click();
    await expect(part).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Practice whole chapter/ })).toContainText("3");
    await expect(page.getByText("Learned 0 of 3", { exact: true })).toBeVisible();
    // The two start buttons stand side by side, no wider than their labels need.
    const starts = page.locator("[data-practice-start]");
    const boxes = await starts
        .getByRole("button")
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
    expect(boxes).toHaveLength(2);
    expect(boxes[1].top).toBe(boxes[0].top);
    expect(boxes[1].left).toBeGreaterThan(boxes[0].right);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(starts).toHaveScreenshot("repertoire-practice-start.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await expect(figure("New")).toContainText("3");
    // Without the part, the whole repertoire's first card comes first, after 1... d5.
    await page.getByRole("button", { name: /Start Practice/ }).click();
    await expect(newMove("2. c4")).toBeVisible();
    await expect(left(3)).toBeVisible();
    await repertoireTab.click();
    // The full run asks after 1... d5 first: 2. e4?, marked as a mistake, is refused with its own
    // line, never as a move of the repertoire.
    await practiceTab.click();
    await page.getByRole("button", { name: /Practice whole chapter/ }).click();
    await expect(page.getByText("Make your move on the board...", { exact: true })).toBeVisible();
    await playBoardMove(page, page.locator("cg-board").first(), "e2", "e4");
    await expect(
        page.getByText("You marked this move as a mistake in your repertoire. Play another move.", {
            exact: true,
        }),
    ).toBeVisible();
    await expect(page.getByText("That move is in your repertoire", { exact: false })).toHaveCount(
        0,
    );
    await repertoireTab.click();

    // "Train this part" sets the focus, opens the Practice panel and starts the part's cards.
    await entry.getByRole("button", { name: "More options", exact: true }).click();
    await page.getByRole("menuitem", { name: "Train this part", exact: true }).click();
    await expect(practiceTab).toHaveAttribute("aria-selected", "true");
    await expect(notation.locator("[data-notation-focus-header]")).toContainText(
        "Showing only lines after Open game",
    );
    await expect(newMove("2. Nf3")).toBeVisible();
    await expect(left(2)).toBeVisible();
    await repertoireTab.click();

    // A part without cards (the lines after 3. Bb5) has nothing to train.
    await notation.getByRole("button", { name: "Bb5", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show lines from here", exact: true }).click();
    await practiceTab.click();
    await expect(page.getByText("Learned 0 of 0", { exact: true })).toBeVisible();
    await expect(
        page.getByText("You have practiced all positions.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Practice whole part/ })).toBeDisabled();
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-practice: a commented move waits with a prompt that names its key", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: buildCommands(commentedPgn, commentedTokens) });
    await openRepertoirePanel(page);
    await page.locator("#topRight").getByRole("tab", { name: "Practice", exact: true }).click();
    await page.getByRole("button", { name: /Start Practice/ }).click();
    await expect(page.getByText("New move: 2. Nf3", { exact: false })).toBeVisible();
    const comment = page.locator("[data-practice-comment]");
    await expect(comment).toContainText("Develop before you attack.");
    await page.keyboard.press("Space");

    const prompt = page.locator("[data-practice-continue]");
    await expect(prompt).toContainText("Training is paused so you can read the comment.");
    await expect(prompt.getByRole("button", { name: "Continue", exact: true })).toBeInViewport({
        ratio: 1,
    });
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(prompt).toHaveScreenshot("repertoire-practice-continue.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // The comment itself stays in view above the prompt.
    await expect(comment).toBeInViewport({ ratio: 1 });
    // A word longer than a line breaks instead of being cut at the panel's edge.
    await expect(comment.locator("[data-notation-coach-comment]")).toHaveCSS(
        "overflow-wrap",
        "anywhere",
    );
    await expect(comment).toHaveScreenshot("repertoire-practice-comment.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // Space goes on: the new move is asked.
    await page.keyboard.press("Space");
    await expect(prompt).toHaveCount(0);
    await expect(page.getByText("Make your move on the board...", { exact: true })).toBeVisible();
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

// Eight sentences just fill the panel: when the "New move" box above them goes away, Continue is in
// view until scroll anchoring moves the panel. Twelve are taller than the panel.
for (const [grading, sentences] of [
    ["auto", 8],
    ["manual", 12],
] as const) {
    test(`repertoire-practice: a comment fills a small panel, graded ${grading}`, async ({
        page,
        mockScenario,
    }) => {
        const text = "Attacks the pawn on e5 and prepares to castle. ".repeat(sentences).trim();
        await page.setViewportSize({ width: 1280, height: 700 });
        await mockScenario({
            commands: buildCommands(
                commentedPgn,
                commentedTokens.map((token) =>
                    token.type === "Comment" ? { type: "Comment", value: text } : token,
                ),
            ),
        });
        await page.addInitScript((value) => {
            localStorage.setItem("practice-grading", JSON.stringify(value));
        }, grading);
        await openRepertoirePanel(page);
        const area = page.locator("#topRight");
        const tabs = area.getByRole("tablist");
        const panel = page.locator("[data-practice-scroll]");
        const comment = page.locator("[data-practice-comment]");
        const goesOn = page.getByRole("button", { name: "Continue", exact: true });
        await area.getByRole("tab", { name: "Practice", exact: true }).click();
        await page.getByRole("button", { name: /Start Practice/ }).click();
        await expect(page.getByText("New move: 2. Nf3", { exact: false })).toBeVisible();
        await page.keyboard.press("Space");
        // Continue joins the comment of the guided move and stays in reach below it, although the
        // panel is too small for all of it.
        await expect(goesOn).toBeInViewport({ ratio: 1 });
        await expect(tabs).toBeInViewport({ ratio: 1 });
        expect(
            await panel.evaluate((node) => node.scrollHeight - node.clientHeight),
        ).toBeGreaterThan(0);
        await page.keyboard.press("Space");
        await expect(
            page.getByText("Make your move on the board...", { exact: true }),
        ).toBeVisible();
        // The panel is scrolled past the place of the comment when the answer comes. The waiting
        // panel is too short for that on its own, so the test makes it longer.
        await page.addStyleTag({
            content:
                '[data-practice-scroll]::after { content: ""; display: block; height: 600px; }',
        });
        await panel.evaluate((node) => node.scrollTo(0, 300));
        expect(await panel.evaluate((node) => node.scrollTop)).toBe(300);
        await playBoardMove(page, page.locator("cg-board").first(), "g1", "f3");
        await expect(comment).toBeAttached();
        if (grading === "auto") {
            await expect(goesOn).toBeInViewport({ ratio: 1 });
        } else {
            await expect(page.getByText("How difficult was this?", { exact: true })).toBeAttached();
            const box = (await comment.boundingBox())!;
            const panelBox = (await panel.boundingBox())!;
            expect(box.height).toBeGreaterThan(panelBox.height);
            // The comment starts at the panel's top edge, REVEAL_MARGIN_PX (PracticePanel) below it.
            expect(Math.abs(box.y - panelBox.y - 12)).toBeLessThanOrEqual(1);
        }
        await expect(tabs).toBeInViewport({ ratio: 1 });
    });
}

test("repertoire-practice: one chapter trains from the Library, from Train openings and from a move", async ({
    page,
    mockScenario,
}) => {
    test.setTimeout(90_000);
    await mockScenario({
        commands: chapterCommands([
            plainChapter("Open games", "Italian", ["e4", "e5", "Nf3", "Nc6", "Bc4"], "1.e4"),
            plainChapter("Open games", "Petroff", ["e4", "e5", "Nf3", "Nf6", "Nxe5"]),
            plainChapter("English", "Four knights", ["c4", "e5", "Nc3", "Nf6", "Nf3"], "1.c4"),
        ]),
    });
    await seedBoardLayouts(page);
    await page.addInitScript(() => {
        localStorage.setItem("mantine-color-scheme", "dark");
        localStorage.setItem("letters", JSON.stringify("letters"));
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "Choose folder", exact: true }).click();
    await selectFilesTreeRow(page, repertoireFile.name);
    const newMove = (move: string) => page.getByText(`New move: ${move}`, { exact: false });

    // A chapter that starts a section offers both; the others only themselves.
    await page.locator('[data-line-index="1"]').click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Train", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Train section" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.locator('[data-line-index="2"] [role="button"]').click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Train section", exact: true })).toBeVisible();
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
    await expect(menu).toHaveScreenshot("repertoire-practice-chapter-menu.png");
    await menu.getByRole("menuitem", { name: "Train", exact: true }).click();
    await expect(page).toHaveURL("/");
    // The run asks in the chapter's own tab, against the clock.
    await expect(newMove("2. Nc3")).toBeVisible();
    await expect(page.getByText(/^(30:00|29:\d\d) remaining$/)).toBeVisible();
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ gameNumber: 2 });

    // The only repertoire of the Library: its chapters are offered at once.
    await page
        .getByRole("button", { name: /^New tab/i })
        .first()
        .click();
    await page.getByRole("button", { name: /Train openings/ }).click();
    const popover = page.locator("[data-train-openings]");
    await popover.locator('input[aria-label="Chapters"]').click();
    await expect(page.getByRole("option")).toHaveText([
        "All chapters",
        "1.e4",
        "1.c4",
        "1. Open games – Italian",
        "2. Open games – Petroff",
        "3. English – Four knights",
    ]);
    await waitForFontsSettled(page);
    await page.mouse.move(0, 0);
    await expect(popover).toHaveScreenshot("repertoire-practice-train-chapter.png");
    await page.getByRole("option", { name: "2. Open games – Petroff", exact: true }).click();
    await popover.getByRole("button", { name: "Start", exact: true }).click();
    await expect(newMove("2. Nf3")).toBeVisible();
    expect((await activeWorkspaceTab(page))?.gameOrigin).toMatchObject({ gameNumber: 1 });

    // From 2... Nf6 on only 3. Nxe5 is asked, not 2. Nf3 before it.
    await page.locator("#topRight").getByRole("tab", { name: "Repertoire", exact: true }).click();
    const notation = page.locator("#bottomRight");
    await notation.getByRole("button", { name: "Nf6", exact: true }).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Train from here" })).toBeVisible();
    await waitForFontsSettled(page);
    await expect(page.getByRole("menu")).toHaveScreenshot("repertoire-practice-move-menu.png");
    await page.getByRole("menuitem", { name: "Train from here", exact: true }).click();
    await expect(newMove("3. Nxe5")).toBeVisible();
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-practice: a reply only another chapter holds gets a hint in a chapter's tab", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({
        commands: chapterCommands([
            plainChapter("Open games", "Knight", ["e4", "e5", "Nf3"]),
            plainChapter("Open games", "Bishop", ["e4", "e5", "Bc4"]),
        ]),
    });
    await openRepertoirePanel(page);
    await page.locator("#topRight").getByRole("tab", { name: "Practice", exact: true }).click();
    // The full run asks the chapter's one card, after 1... e5, straight away.
    await page.getByRole("button", { name: /Practice whole chapter/ }).click();
    await expect(page.getByText("Make your move on the board...", { exact: true })).toBeVisible();
    const board = page.locator("cg-board").first();
    await playBoardMove(page, board, "f1", "c4");
    await expect(
        page.getByText("That move is in your repertoire. Play the main move.", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Not this move/)).toHaveCount(0);
    // A move no chapter holds is wrong, and the hint goes.
    await playBoardMove(page, board, "d2", "d4");
    await expect(page.getByText(/Not this move/)).toBeVisible();
    await expect(page.getByText("That move is in your repertoire", { exact: false })).toHaveCount(
        0,
    );
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});
