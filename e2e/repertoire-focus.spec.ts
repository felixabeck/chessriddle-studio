import type { Page } from "@playwright/test";
import type { PositionStats, Token } from "../src/bindings/generated";
import {
    activeWorkspaceTab,
    expect,
    expectButtonUncut,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    gotoPreservingStorage,
    preserveStorageForReload,
    scrollbarFreeScreenshot,
    seedBoardLayouts,
    selectFilesTreeRow,
    test,
    toggleNotationViewOption,
    waitForFontsSettled,
} from "./fixtures";

const REVISION = "e2e-repertoire-focus-rev-1";
// Opening centres the current move and re-checks it at most 10 times, two animation frames apart
// (NOTATION_INDEX_SCROLL_MAX_ATTEMPTS in useNotationScroll.ts), resetting any scroll made meanwhile.
// Waiting frames rather than milliseconds holds on a slow runner too.
const CENTRING_FRAMES = 24;
// A toggle, a scroll or a fold has re-rendered and been measured.
const LAYOUT_SETTLE_MS = 300;
// Searching the virtual list for a row: one step, the frames to let it render, and the most steps.
const SEARCH_STEP_PX = 300;
const SEARCH_STEP_FRAMES = 4;
const SEARCH_MAX_STEPS = 200;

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

function buildCommands(gameTokens = tokens) {
    const chapters = [{ pgn, stamp: "c".repeat(64), revision: REVISION, present: true }];
    return filesWorkspaceCommands([[repertoireFile]], {
        count_pgn_games: { result: 1 },
        read_games: { pgnGames: chapters },
        read_game: { pgnGames: chapters },
        file_revision: { result: REVISION },
        lex_pgn: { pgnTokens: { [pgn]: gameTokens } },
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

    // Show lines from 1...e5: the lead-in and everything below, no side lines above.
    await notation.getByRole("button", { name: "e5", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show lines from here", exact: true }).click();
    const header = notation.locator("[data-notation-focus-header]");
    await expect(header).toContainText("Showing only lines after Open game");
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

    // However narrow the panel, the way back keeps its whole label; it moves below the text.
    const showWhole = header.getByRole("button", { name: "Show whole repertoire", exact: true });
    await expect(showWhole).toHaveAttribute(
        "data-tooltip",
        "Other lines are hidden. Click to show them again.",
    );
    const text = header.getByText(/^Showing only lines after/);
    await expect(text).toHaveAttribute("data-tooltip", "1. e4 e5");
    // 90 px is narrower than the label itself.
    await expectButtonUncut(header, showWhole, [90, 220]);
    await header.evaluate((element) => (element.style.width = "220px"));
    const [textBox, buttonBox] = [await text.boundingBox(), await showWhole.boundingBox()];
    expect(buttonBox!.y).toBeGreaterThanOrEqual(textBox!.y + textBox!.height);
    await header.evaluate((element) => element.style.removeProperty("width"));

    await showWhole.click();
    await expect(header).toHaveCount(0);
    await expect(notation.getByRole("button", { name: "c5", exact: true })).toHaveCount(1);

    // Collapse all headings: with the cursor on 3...Bc5 under "Open game" every heading folds
    // again, the list goes back to its top and the cursor's line is not opened again by itself.
    await notation.getByRole("button", { name: "Bc5", exact: true }).click();
    await notation.getByRole("button", { name: "Collapse all headings", exact: true }).click();
    await expect(fold("Open game")).toHaveAttribute("data-notation-fold", "folded");
    await expect(fold("Sicilian")).toHaveAttribute("data-notation-fold", "folded");
    await expect(notation.getByRole("button", { name: "Bc5", exact: true })).toHaveCount(0);
    await expect
        .poll(() =>
            notation
                .locator(".mantine-ScrollArea-viewport")
                .first()
                .evaluate((element) => element.scrollTop),
        )
        .toBe(0);
    // The next move opens the headings above it.
    await page.getByRole("button", { name: "Previous move", exact: true }).click();
    await expect(fold("Open game")).toHaveAttribute("data-notation-fold", "open");
    await expect(notation.locator('[data-notation-current="true"]')).toContainText("Bc4");
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-focus: the right arrow follows the line shown above the focus, without a list", async ({
    page,
    mockScenario,
}) => {
    await mockScenario({ commands: buildCommands() });
    await openRepertoire(page);
    const notation = page.locator("#bottomRight");
    const chooser = page.getByRole("listbox", { name: "Choose a continuation" });
    const current = notation.locator('[data-notation-current="true"]');
    const next = page.getByRole("button", { name: "Next move", exact: true });
    await notation.getByRole("button", { name: "c5", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show lines from here", exact: true }).click();
    await page.getByRole("button", { name: "Go to start", exact: true }).click();

    await next.click();
    await expect(current).toContainText("e4");
    // 1...e5 is hidden here, so 1...c5 is played at once.
    await next.click();
    await expect(chooser).toHaveCount(0);
    await expect(current).toContainText("c5");

    await page.getByRole("button", { name: "Go to start", exact: true }).click();
    await page.getByRole("button", { name: "Go to end", exact: true }).click();
    await expect(current).toContainText("d6");
    await expect(notation.locator("[data-notation-focus-header]")).toContainText(
        "Showing only lines after Sicilian",
    );

    // With the whole repertoire in view, the same step asks again.
    await notation.getByRole("button", { name: "Show whole repertoire", exact: true }).click();
    await notation.getByRole("button", { name: "e4", exact: true }).click();
    await next.click();
    await expect(chooser).toBeVisible();
});

/** A repertoire built from lexer tokens: the PGN text and its tokens from one source. */
function repertoireScenario(body: Token[], extra: Record<string, unknown> = {}) {
    const text = body
        .map((part) =>
            part.type === "San"
                ? part.value
                : part.type === "Comment"
                  ? `{${part.value}}`
                  : part.type === "ParenOpen"
                    ? "("
                    : part.type === "ParenClose"
                      ? ")"
                      : "",
        )
        .filter(Boolean)
        .join(" ");
    const treePgn = '[Event "?"]\n[White "Repertoire"]\n[Result "*"]\n\n' + text + " *";
    const treeTokens: Token[] = [
        { type: "Header", value: { tag: "Event", value: "?" } },
        { type: "Header", value: { tag: "White", value: "Repertoire" } },
        { type: "Header", value: { tag: "Result", value: "*" } },
        ...body,
        { type: "Outcome", value: "*" },
    ];
    const chapters = [{ pgn: treePgn, stamp: "c".repeat(64), revision: REVISION, present: true }];
    return filesWorkspaceCommands([[repertoireFile]], {
        count_pgn_games: { result: 1 },
        read_games: { pgnGames: chapters },
        read_game: { pgnGames: chapters },
        file_revision: { result: REVISION },
        lex_pgn: { pgnTokens: { [treePgn]: treeTokens } },
        ...extra,
    });
}

const san = (value: string): Token => ({ type: "San", value });

/** Lets the page run `frames` animation frames, so the list has rendered what came before. */
async function waitForFrames(page: Page, frames: number) {
    await page.evaluate(
        (frames) =>
            new Promise<void>((resolve) => {
                let left = frames;
                const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step));
                requestAnimationFrame(step);
            }),
        frames,
    );
}

/** Waits past opening's centring checks. */
const waitForCentring = (page: Page) => waitForFrames(page, CENTRING_FRAMES);

test("repertoire-focus: in the table view headings stand in the column of the move numbers", async ({
    page,
    mockScenario,
}) => {
    // A finished game, so its result stands below the heading "Ruy Lopez".
    const finished = tokens.map(
        (token): Token =>
            token.type === "Outcome"
                ? { type: "Outcome", value: "1-0" }
                : token.type === "Header" && token.value.tag === "Result"
                  ? { type: "Header", value: { tag: "Result", value: "1-0" } }
                  : token,
    );
    await mockScenario({ commands: buildCommands(finished) });
    await page.addInitScript(() => localStorage.setItem("table-view", JSON.stringify(true)));
    await openRepertoire(page);
    const notation = page.locator("#bottomRight");
    await expect(notation.locator("[data-notation-game-end]")).toHaveCount(1);
    await waitForFontsSettled(page);
    const measure = () =>
        notation.locator("[data-notation-rows]").evaluate((list: HTMLElement) => {
            const origin = list.getBoundingClientRect().left;
            const columns = (row: Element) =>
                parseFloat(getComputedStyle(row).getPropertyValue("--notation-columns"));
            const end = list.querySelector("[data-notation-game-end]")!;
            const text = document.createRange();
            text.selectNodeContents(end.querySelector("p")!);
            return {
                folds: [...list.querySelectorAll("[data-notation-fold]")].map((row) => {
                    const icon = row.querySelector("svg")!.getBoundingClientRect();
                    return { columns: columns(row), centre: icon.left + icon.width / 2 - origin };
                }),
                result: {
                    columns: columns(end.parentElement!),
                    left: text.getBoundingClientRect().left - origin,
                },
            };
        });
    const table = await measure();
    // The numbers are centred 18px from the left; a level is 24px wide in this panel.
    expect(table.folds.some(({ columns }) => columns === 0)).toBe(true);
    for (const { columns, centre } of table.folds)
        expect(Math.abs(centre - 18 - columns * 24)).toBeLessThan(4);
    expect(table.result.columns).toBe(0);
    expect(table.result.left).toBeCloseTo(42, 0);

    // In the inline view the result stands inside the headings' blocks and is set in once, not twice.
    await toggleNotationViewOption(page, "Table view");
    await expect(notation.locator("[data-notation-table]")).toHaveCount(0);
    await waitForFrames(page, CENTRING_FRAMES);
    const inline = await measure();
    expect(inline.result.columns).toBeGreaterThan(0);
    expect(inline.result.left).toBeCloseTo(10 + inline.result.columns * 24, 0);
});

test("repertoire-focus: a heading toggle and a side-line toggle far from the current move keep the view", async ({
    page,
    mockScenario,
}) => {
    // A 160-ply line of knight dances (legal by construction) with a four-move side line (Nc3 for
    // White's knight move) every fourth ply, so the list is many screens tall. The side line at ply
    // 41 is longer and carries a heading; the main line goes on below it, so folding it leaves rows
    // under the heading and nothing has to shift. The current move stays at the start.
    const dance = ["Nf3", "Nf6", "Ng1", "Ng8"];
    const body: Token[] = [];
    for (let ply = 0; ply < 160; ply += 1) {
        body.push(san(dance[ply % 4]));
        if (ply === 40) {
            body.push(
                { type: "ParenOpen" },
                san("Nc3"),
                { type: "Comment", value: "[%crname Late%20heading]" },
                ...["Nc6", "Nb1", "Nb8", "Nc3", "Nc6", "Nb1", "Nb8"].map(san),
                { type: "ParenClose" },
            );
        } else if (ply % 4 === 0) {
            // One move more than a folded line still shows, so it has a toggle.
            body.push({ type: "ParenOpen" }, ...["Nc3", "Nc6", "Nb1", "Nb8"].map(san), {
                type: "ParenClose",
            });
        }
    }
    await mockScenario({ commands: repertoireScenario(body) });
    await openRepertoire(page);
    const notation = page.locator("#bottomRight");
    const viewport = notation.locator(".mantine-ScrollArea-viewport:has([data-index])");
    const heading = notation.locator("[data-notation-fold]").filter({ hasText: "Late heading" });
    // The list is virtual: once opening has centred the current move, scroll down until the
    // heading's row is mounted.
    await waitForCentring(page);
    for (let step = 0; step < SEARCH_MAX_STEPS && (await heading.count()) === 0; step += 1) {
        await viewport.evaluate((element, px) => (element.scrollTop += px), SEARCH_STEP_PX);
        // The virtual list mounts the new rows a few frames later; on a slow runner a fixed pause
        // let the search scroll past the heading before its row was ever mounted.
        await waitForFrames(page, SEARCH_STEP_FRAMES);
    }
    await heading.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(LAYOUT_SETTLE_MS);
    const scrollBefore = await viewport.evaluate((element) => element.scrollTop);
    expect(scrollBefore).toBeGreaterThan(0);
    const topOf = (locator: typeof heading) =>
        locator.evaluate((element) => Math.round(element.getBoundingClientRect().top));
    const headingTop = await topOf(heading);

    await heading.getByRole("button").click();
    await expect(heading).toHaveAttribute("data-notation-fold", "folded");
    await page.waitForTimeout(LAYOUT_SETTLE_MS);
    expect(await topOf(heading)).toBe(headingTop);
    expect(await viewport.evaluate((element) => element.scrollTop)).toBe(scrollBefore);

    await heading.getByRole("button").click();
    await expect(heading).toHaveAttribute("data-notation-fold", "open");
    await page.waitForTimeout(LAYOUT_SETTLE_MS);
    expect(await topOf(heading)).toBe(headingTop);

    // A toggle in the middle of the mounted rows, with rows below it to stay above.
    const toggles = notation.locator("[data-notation-line]");
    const toggleRow = toggles.nth(Math.floor((await toggles.count()) / 2));
    await toggleRow.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(LAYOUT_SETTLE_MS);
    const toggleTop = await topOf(toggleRow);
    await toggleRow.getByRole("button", { name: "Toggle variation" }).click();
    await page.waitForTimeout(LAYOUT_SETTLE_MS);
    expect(await topOf(toggleRow)).toBe(toggleTop);
});

test("repertoire-focus: one guide line per block, also between sibling side lines and through a diagram", async ({
    page,
    mockScenario,
}) => {
    // "Open game" folds 2.Nf3 Nc6 3.Bb5 (with a diagram) and its two sibling side lines 3.Bc4 and
    // 3.Nc3, which come before the alternative 1...c5.
    const body: Token[] = [
        san("e4"),
        san("e5"),
        { type: "Comment", value: "[%crname Open%20game]" },
        { type: "ParenOpen" },
        san("c5"),
        san("Nf3"),
        { type: "ParenClose" },
        san("Nf3"),
        san("Nc6"),
        san("Bb5"),
        { type: "Comment", value: "[#] The Spanish" },
        { type: "ParenOpen" },
        san("Bc4"),
        san("Bc5"),
        { type: "ParenClose" },
        { type: "ParenOpen" },
        san("Nc3"),
        san("Nf6"),
        { type: "ParenClose" },
        san("a6"),
    ];
    await mockScenario({ commands: repertoireScenario(body) });
    await openRepertoire(page);
    const notation = page.locator("#bottomRight");
    const rows = notation.locator("[data-notation-rows]");
    await expect(notation.locator("[data-notation-diagram]")).toHaveCount(1);
    // The sibling side lines draw two separate segments at their level.
    const siblingStarts = await rows.evaluate(
        (element) =>
            [...element.querySelectorAll('[data-notation-guide="1"][data-guide-start]')].length,
    );
    expect(siblingStarts).toBe(2);
    // The diagram row continues the heading block's line.
    await expect(
        notation
            .locator("[data-notation-diagram]")
            .locator("xpath=..")
            .locator('[data-notation-guide="0"]'),
    ).toHaveCount(1);
    // The comment under the diagram starts at the board's edge.
    const [board, comment] = await notation.locator("[data-notation-diagram]").evaluate((row) => {
        const range = document.createRange();
        range.selectNodeContents(
            [...row.querySelectorAll("p, span, div")].find(
                (element) => element.children.length === 0 && element.textContent === "The Spanish",
            )!,
        );
        return [row.querySelector("button")!, range].map(
            (part) => part.getBoundingClientRect().left,
        );
    });
    expect(Math.abs(comment - board)).toBeLessThan(1);
    // Scroll to the end, once opening has centred the current move and the fonts have settled:
    // the diagram's comment, the two sibling side lines and 1...c5.
    const viewport = notation.locator(".mantine-ScrollArea-viewport:has([data-index])");
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    // A centring that a late re-render starts again takes the scroll back; scroll once more then.
    await expect
        .poll(async () => {
            await waitForCentring(page);
            await viewport.evaluate((element) => (element.scrollTop = element.scrollHeight));
            await waitForCentring(page);
            return viewport.evaluate(
                (element) =>
                    element.scrollTop > 0 &&
                    element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
            );
        })
        .toBe(true);
    await expect(notation).toHaveScreenshot("repertoire-focus-guides.png", {
        stylePath: scrollbarFreeScreenshot,
    });
});

test("repertoire-focus: Collapse all headings far down a long list goes back to its top and keeps the cursor", async ({
    page,
    mockScenario,
}) => {
    // "Open game" folds 2.Nf3 Nc6 3.Bb5 a6; fourteen unnamed first moves are side lines outside any
    // heading, so the list stays taller than the panel after every heading folded.
    const alternatives: [string, string][] = [
        ["d4", "d5"],
        ["c4", "e5"],
        ["Nf3", "d5"],
        ["g3", "d5"],
        ["b3", "e5"],
        ["f4", "d5"],
        ["b4", "e5"],
        ["Nc3", "d5"],
        ["a3", "e5"],
        ["h3", "e5"],
        ["d3", "d5"],
        ["e3", "e5"],
        ["c3", "d5"],
        ["g4", "d5"],
    ];
    const body: Token[] = [
        san("e4"),
        ...alternatives.flatMap(([white, black]): Token[] => [
            { type: "ParenOpen" },
            san(white),
            san(black),
            { type: "ParenClose" },
        ]),
        san("e5"),
        { type: "Comment", value: "[%crname Open%20game]" },
        san("Nf3"),
        san("Nc6"),
        san("Bb5"),
        san("a6"),
    ];
    await mockScenario({ commands: repertoireScenario(body) });
    await openRepertoire(page);
    const notation = page.locator("#bottomRight");
    const viewport = notation.locator(".mantine-ScrollArea-viewport:has([data-index])");
    const fold = notation.locator("[data-notation-fold]").filter({ hasText: "Open game" });
    // At the start no name lies on the way and no book name is known: no opening row at all.
    await expect(notation.locator("[data-notation-name-path]")).toHaveCount(0);
    await expect(notation.locator("[data-notation-opening-row]")).toBeHidden();
    await notation.getByRole("button", { name: "Nc6", exact: true }).click();
    await waitForCentring(page);
    // Far down the list: the end, once opening and the click have centred the cursor.
    await expect
        .poll(async () => {
            await viewport.evaluate((element) => (element.scrollTop = element.scrollHeight));
            await waitForFrames(page, SEARCH_STEP_FRAMES);
            return viewport.evaluate((element) => element.scrollTop);
        })
        .toBeGreaterThan(0);

    await notation.getByRole("button", { name: "Collapse all headings", exact: true }).click();
    await expect(fold).toHaveAttribute("data-notation-fold", "folded");
    await expect(notation.getByRole("button", { name: "Nc6", exact: true })).toHaveCount(0);
    // Still taller than the panel, so only the action can have put the list at its top.
    expect(
        await viewport.evaluate((element) => element.scrollHeight > element.clientHeight + 30),
    ).toBe(true);
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(0);
    // A second click after scrolling down again does the same, once the first one's scroll checks
    // have finished.
    await expect
        .poll(async () => {
            await waitForCentring(page);
            await viewport.evaluate((element) => (element.scrollTop = element.scrollHeight));
            await waitForFrames(page, SEARCH_STEP_FRAMES);
            return viewport.evaluate((element) => element.scrollTop);
        })
        .toBeGreaterThan(0);
    await notation.getByRole("button", { name: "Collapse all headings", exact: true }).click();
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBe(0);

    // The cursor stayed on 2...Nc6: one move back is 2.Nf3, shown again with the heading open.
    await page.getByRole("button", { name: "Previous move", exact: true }).click();
    await expect(fold).toHaveAttribute("data-notation-fold", "open");
    await expect(notation.locator('[data-notation-current="true"]')).toContainText("Nf3");
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-focus: the path of names leads back up and stays one line with long names", async ({
    page,
    mockScenario,
}) => {
    const name = (text: string): Token => ({
        type: "Comment",
        value: `[%crname ${text.replace(/ /g, "%20")}]`,
    });
    // Three long names nested on the main line (1...c6, 3.e5, 4.Nf3), 5.Be2 below the innermost one.
    const body: Token[] = [
        san("e4"),
        san("c6"),
        name("Caro-Kann Defence as I play it against every first move"),
        san("d4"),
        san("d5"),
        san("e5"),
        name("Advance Variation with the early bishop development"),
        san("Bf5"),
        san("Nf3"),
        name("Short System and the quiet set-ups after it"),
        san("e6"),
        san("Be2"),
        san("c5"),
    ];
    // Every line, the start included, has the same long book name.
    await mockScenario({
        commands: repertoireScenario(body, {
            get_opening_from_fens: {
                result: "Caro-Kann Defense: Advance Variation, Short Variation",
            },
        }),
    });
    await openRepertoire(page);
    const notation = page.locator("#bottomRight");
    const pathRow = notation.locator("[data-notation-name-path]");
    // At the start no name lies on the way: the row is the book name alone, without a path.
    await expect(pathRow).toHaveCount(0);

    await notation.getByRole("button", { name: "Be2", exact: true }).click();
    const links = pathRow.locator("nav button");
    await expect(links).toHaveText([
        "Caro-Kann Defence as I play it against every first move",
        "Advance Variation with the early bishop development",
        "Short System and the quiet set-ups after it",
    ]);
    // The book name after the path is one truncated line with its full text as the tooltip.
    const bookName = pathRow.locator("p").last();
    await expect(bookName).toHaveText("Caro-Kann Defense: Advance Variation, Short Variation");
    await expect(bookName).toHaveAttribute(
        "data-tooltip",
        "Caro-Kann Defense: Advance Variation, Short Variation",
    );
    /** One line, nothing sticking out sideways, the innermost name in view. */
    const oneLine = () =>
        pathRow.evaluate((row) => {
            const box = row.getBoundingClientRect();
            const lineHeight = parseFloat(getComputedStyle(row).lineHeight) || 21;
            const parts = row.querySelector("nav")!;
            const innermost = row.querySelector("nav > span:last-child")!.getBoundingClientRect();
            return {
                oneLine: box.height < lineHeight * 1.8,
                rowFits: row.scrollWidth <= row.clientWidth + 1,
                partsFit: parts.scrollWidth <= parts.clientWidth + 1,
                innermostShown: innermost.width > 40 && innermost.right <= box.right + 1,
            };
        });
    const fits = { oneLine: true, rowFits: true, partsFit: true, innermostShown: true };
    expect(await oneLine()).toEqual(fits);

    // A click goes back up to that named position, which becomes the current part.
    await links.nth(1).click();
    await expect(notation.locator('[data-notation-current="true"]')).toContainText("e5");
    await expect(pathRow.locator('[aria-current="location"]')).toHaveText(
        "Advance Variation with the early bishop development",
    );
    expect(await oneLine()).toEqual(fits);
    // A narrow panel: the same, with every name given way down to an ellipsis if need be.
    await notation.evaluate((element) => (element.style.width = "320px"));
    await expect.poll(() => notation.evaluate((element) => element.clientWidth)).toBeLessThan(330);
    expect(await oneLine()).toEqual(fits);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(notation).toHaveScreenshot("repertoire-name-path.png", {
        stylePath: scrollbarFreeScreenshot,
    });
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-focus: the Repertoire panel's table goes to a move, adds a database move and sets the threshold", async ({
    page,
    mockScenario,
}) => {
    // 1.e4 (1.d4) e5 "Open game" (1...c5) 2.Nf3 Nc6, against a reference database.
    const body: Token[] = [
        san("e4"),
        { type: "ParenOpen" },
        san("d4"),
        { type: "ParenClose" },
        san("e5"),
        { type: "Comment", value: "[%crname Open%20game]" },
        { type: "ParenOpen" },
        san("c5"),
        { type: "ParenClose" },
        san("Nf3"),
        san("Nc6"),
    ];
    const stats = (move: string, games: number): PositionStats => ({
        move,
        white: Math.round(games * 0.4),
        draw: Math.round(games * 0.3),
        black: games - Math.round(games * 0.4) - Math.round(games * 0.3),
        unknown: 0,
        last_played: null,
        rating_bands: [],
        year_counts: [],
        recent: [],
    });
    const rootFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
    const e4Fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
    const d4Fen = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq -";
    const database = { id: { id: "focus-reference" }, kind: "database" } as const;
    await page.addInitScript((database) => {
        localStorage.setItem("reference-database", JSON.stringify(database));
    }, database);
    await mockScenario({
        commands: repertoireScenario(body, {
            collection_for_database: {
                result: {
                    id: "33333333-3333-4333-8333-333333333333",
                    name: "Focus reference",
                    file: { id: { id: "focus-reference-source" }, kind: "fileWorkspace" },
                    database,
                    status: "ready",
                    generation: "ready-focus-generation",
                    omitted: 0,
                    account: null,
                    retiredDatabase: null,
                    fetchSinceMs: null,
                },
            },
            // The store keeps only the positions each call asked for.
            search_positions_counts: {
                result: [
                    {
                        fen: rootFen,
                        moves: [stats("e4", 1000), stats("c4", 300), stats("d4", 100)],
                    },
                    {
                        fen: e4Fen,
                        moves: [stats("e5", 500), stats("c5", 400), stats("e6", 100)],
                    },
                    { fen: d4Fen, moves: [stats("d5", 60)] },
                ],
            },
        }),
    });
    await openRepertoire(page);
    const strip = page.locator("#topRight");
    const repertoireTab = strip.getByRole("tab", { name: "Repertoire", exact: true });
    // A repertoire opens on its Repertoire panel.
    await expect(repertoireTab).toHaveAttribute("aria-selected", "true");
    const panel = page.getByRole("tabpanel", { name: "Repertoire", exact: true });
    const table = panel.locator("[data-repertoire-table]");
    const row = (san: string) => table.locator(`[data-repertoire-row="${san}"]`);
    const notation = page.locator("#bottomRight");
    const others = table.locator("[data-repertoire-other-moves]");

    // The Practice panel has no sub-tabs any more.
    await strip.getByRole("tab", { name: "Practice", exact: true }).click();
    const practice = page.getByRole("tabpanel", { name: "Practice", exact: true });
    await expect(practice.locator("[data-practice-scroll]")).toBeVisible();
    await expect(practice.getByRole("tab")).toHaveCount(0);
    await repertoireTab.click();

    // At the start: the repertoire's moves by games, the database's other move folded away.
    await expect(table.locator("[data-in-repertoire]")).toHaveCount(2);
    await expect(table.locator("[data-repertoire-row]").first()).toHaveAttribute(
        "data-repertoire-row",
        "e4",
    );
    await expect(row("e4")).toContainText("1,000");
    await expect(row("d4")).toContainText("100");
    await expect(others).toHaveText("Other moves from the database (1)");
    await expect(others).toHaveAttribute("aria-expanded", "false");
    await expect(row("c4")).toHaveCount(0);
    // Below the default threshold of 50 games nothing is rare yet: 1.d4 has its coverage bar.
    const coverageBar = (san: string) =>
        row(san).getByRole("progressbar", { name: "Your coverage", exact: true });
    await expect(coverageBar("d4")).toHaveCount(1);
    await page.mouse.move(0, 0);
    await waitForFontsSettled(page);
    await expect(table).toHaveScreenshot("repertoire-panel-table.png", {
        stylePath: scrollbarFreeScreenshot,
    });

    // 1... e6 is played in 100 games and not held: the panel names it.
    const gaps = panel.locator("[data-repertoire-gaps]");
    await expect(gaps).toContainText("No answer to 1... e6 after 1. e4 · Games: 100");
    const coverageHead = table.getByText("Your coverage", { exact: true });
    await coverageHead.hover();
    await expect(page.getByRole("tooltip")).toContainText("you have an answer to");
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    for (const [part, name] of [
        ["[data-repertoire-gaps]", "repertoire-panel-gaps.png"],
        ["[data-repertoire-checks]", "repertoire-panel-checks.png"],
    ] as const) {
        await panel.locator(part).scrollIntoViewIfNeeded();
        await expect(panel.locator(part)).toHaveScreenshot(name, {
            stylePath: scrollbarFreeScreenshot,
        });
    }

    // The threshold is set where the coverage is shown: Essential (200) puts 1.d4 below it.
    await table.getByRole("button", { name: "Coverage threshold", exact: true }).click();
    const dropdown = page.getByRole("dialog", { name: "Coverage threshold", exact: true });
    await expect(dropdown).toContainText(
        "Opponent moves played in fewer games of the reference database than this are not counted as gaps.",
    );
    await dropdown.getByRole("textbox", { name: "Coverage threshold", exact: true }).click();
    await page.getByRole("option", { name: /^Essential/ }).click();
    await expect(row("d4")).toContainText("Not available");
    await expect(coverageBar("d4")).toHaveCount(0);
    await expect(coverageBar("e4")).toHaveCount(1);
    expect(await page.evaluate(() => localStorage.getItem("coverage-min-games"))).toBe("200");
    await page.keyboard.press("Escape");

    // A click on a row goes to its move: Black's two replies, the named one with its name.
    await row("e4").click();
    await expect(notation.locator('[data-notation-current="true"]')).toContainText("e4");
    await expect(table.locator("[data-in-repertoire]")).toHaveCount(2);
    await expect(row("e5")).toContainText("Open game");

    // The expander shows the database's other move; a click adds it to the repertoire.
    await others.click();
    await expect(others).toHaveAttribute("aria-expanded", "true");
    await expect(row("e6")).toBeVisible();
    await expect(row("e6")).not.toHaveAttribute("data-in-repertoire", /.*/);
    await row("e6").click();
    await expect(notation.locator('[data-notation-current="true"]')).toContainText("e6");
    await page.getByRole("button", { name: "Previous move", exact: true }).click();
    await expect(table.locator("[data-in-repertoire]")).toHaveCount(3);
    await expect(row("e6")).toHaveAttribute("data-in-repertoire", "true");

    // After a reload the repertoire board is on its Repertoire panel again.
    await strip.getByRole("tab", { name: "Info", exact: true }).click();
    await preserveStorageForReload(page);
    await expect(repertoireTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("Unexpected Tauri IPC command", { exact: false })).toHaveCount(0);
});

test("repertoire-focus: a repertoire opens on the panel chosen in Settings, another board on its own", async ({
    page,
    mockScenario,
    capture,
}) => {
    await mockScenario({
        commands: { ...buildCommands(), coach_available: { result: true } },
    });
    await page.goto("/settings");
    await page.locator('[data-settings-category="analysis"]').click();
    const boards = page.locator('[data-setting-id="default-panel-tab"]');
    const repertoires = page.locator('[data-setting-id="default-repertoire-panel-tab"]');
    await boards.scrollIntoViewIfNeeded();
    await expect(boards.getByRole("textbox")).toHaveValue("Info");
    await expect(repertoires.getByRole("textbox")).toHaveValue("Repertoire");

    await boards.getByRole("textbox").click();
    await page.getByRole("option", { name: "Coach", exact: true }).click();
    await repertoires.getByRole("textbox").click();
    await page.getByRole("option", { name: "Info", exact: true }).click();
    await expect(boards.getByRole("textbox")).toHaveValue("Coach");
    await expect(repertoires.getByRole("textbox")).toHaveValue("Info");
    await waitForFontsSettled(page);
    await expect(boards).toHaveScreenshot("default-panel-setting.png");
    await expect(repertoires).toHaveScreenshot("default-repertoire-panel-setting.png");

    // The library folder is kept with the settings, so none has to be chosen here.
    await gotoPreservingStorage(page, "/library");
    await selectFilesTreeRow(page, repertoireFile.name);
    await page.locator('[data-line-index="0"] [role="button"]').dblclick();
    await expect(page).toHaveURL("/");
    const panelTab = (panel: string) => page.locator(`[data-panel-tab="${panel}"]`);
    await expect(panelTab("info")).toHaveAttribute("aria-selected", "true");
    await expect(panelTab("repertoire")).toHaveAttribute("aria-selected", "false");
    await capture("default-repertoire-panel-info");

    await page.getByRole("button", { name: "New Tab", exact: true }).click();
    await page.getByRole("button", { name: /^Analysis Board$/ }).click();
    await expect(panelTab("coach")).toHaveAttribute("aria-selected", "true");
    await expect(panelTab("repertoire")).toHaveCount(0);
});
